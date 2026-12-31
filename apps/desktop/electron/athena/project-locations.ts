// Athena's Project section (F39 slice 04): what main says of a project's folder that is not on this computer.
//
// - **A folder on the HPC** (`checkLocation`). The window sends a path the user typed; main answers whether it is there,
//   whether the user may write in it, whether it is a git repository, and the first names in it. One command on the
//   login node, the `look` step of the file script (hpc-files-node.ts), over the connection the cluster has. It reads and
//   changes nothing, and it opens no file: names only.
//   - The rules are those of a session's folder: a full path, not `/`, not a folder other people's folders are in, no
//     `..`; asked of the path as typed and of where it really is.
//   - Under a denied folder (`hpc.denied_paths`) nothing is read: the script compares before it looks, with every link
//     followed, and main compares again.
//   - A repository's address is answered without the name, password or token it may hold.
//   - It is the user's own act in the window, so the pause of the agent's access does not stop it, as on the HPC page.
//     It permits nothing: which folders the agent may use is still the session's (hpc-agent-session.ts).
// - **The projects on Expedition** (`expeditionProjects`): the list the agent's `expedition_projects` gives
//   (expedition-projects.ts), for the user to choose from.
// - Both channels are row F39's, and need the row of the place too (F19, F28). No path is logged.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import { expeditionWindowChannel } from './expedition'
import { EXPEDITION_PROJECTS_MAX_SEARCH, listExpeditionProjects } from './expedition-projects'
import { featureStates } from './feature-registry'
import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, HPC_CLUSTER_FEATURE, projectFolder } from './hpc-cluster-types'
import { type HpcFilesAnswer, hpcFilesStep, lineValue, pathValue } from './hpc-files-node'
import { statusOf } from './hpc-status'
import { policyRefusalMessage } from './policy-seams'
import {
  PROJECT_LOCATION_CHANNELS,
  PROJECT_LOCATION_MAX_NAMES,
  PROJECT_LOCATION_MAX_OTHERS,
  type ProjectExpeditionListResult,
  type ProjectLocationCheck,
  type ProjectLocationCheckResult,
  type ProjectLocationGit
} from './project-location-types'
import { PROJECTS_FEATURE } from './project-run-types'

/** How long the look at a folder may take. */
const LOOK_MS = 20_000

/** The most of a repository's branch, address or commit that is answered. */
const MAX_GIT_TEXT = 1024

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/

/**
 * A repository's address without the name, password or token it may hold; an `ssh` one keeps the name, which git needs
 * there. The same rule as the plugin's and hermes's (`athena_folder_places.clean_remote`).
 */
export function withoutCredentials(remote: string): string {
  const text = remote.trim()

  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) {
    // A path, or user@host:path, which has no place for a password.
    return text
  }

  const [, scheme, authority, path] = /^([^:]+):\/\/([^/?#]*)([^?#]*)/.exec(text)!
  const at = authority!.lastIndexOf('@')
  const name = at > 0 && /^(git\+)?ssh$/i.test(scheme!) ? authority!.slice(0, at).split(':')[0] : ''

  return `${scheme}://${name ? `${name}@` : ''}${authority!.slice(at + 1)}${path}`
}

const isText = (value: unknown): value is string => typeof value === 'string'

function checkOf(input: unknown): null | Required<ProjectLocationCheck> {
  const { others = [], path } = (input && typeof input === 'object' ? input : {}) as Partial<ProjectLocationCheck>

  return isText(path) && Array.isArray(others) && others.length <= PROJECT_LOCATION_MAX_OTHERS && others.every(isText)
    ? { others, path }
    : null
}

/** What is wrong with a path as typed, before anything is asked. One under `~` is checked once its place is known. */
function typedProblem(path: string) {
  const text = path.trim()
  const checked = projectFolder(/^~(\/|$)/.test(text) ? `/home/user${text.slice(1)}` : text)

  return 'problem' in checked ? checked.problem : null
}

const gitText = (value: string | undefined): string => {
  const text = pathValue(value ?? '')?.trim() ?? ''

  return text.length > MAX_GIT_TEXT || HAS_CONTROL.test(text) ? '' : text
}

/** The repository of a folder, from the answer of the script; null for a folder that has none. */
export function gitOf(answer: HpcFilesAnswer): null | ProjectLocationGit {
  const git = lineValue(answer, 'git')

  if (git === undefined) {
    return null
  }

  const [branch, head, remote] = git.split(':')

  return { branch: gitText(branch), head: gitText(head), remote: withoutCredentials(gitText(remote)) }
}

const namesOf = (answer: HpcFilesAnswer): string[] =>
  (answer.payload?.toString('utf8').split('\n') ?? [])
    .filter(name => name !== '' && name !== './' && name !== '../' && !HAS_CONTROL.test(name))
    .slice(0, PROJECT_LOCATION_MAX_NAMES)
    .sort()

/** The script's answer about a folder, held to main's own rules again. */
function lookResult(
  answer: HpcFilesAnswer,
  others: readonly string[],
  denied: readonly string[]
): ProjectLocationCheckResult {
  const failure = (['unresolvable', 'unreadable'] as const).find(word => answer.lines.includes(word))

  if (failure) {
    return { status: failure }
  }

  const asked = projectFolder(pathValue(lineValue(answer, 'asked') ?? ''))
  const real = projectFolder(pathValue(lineValue(answer, 'path') ?? ''))

  if (answer.lines.includes('denied') || [asked, real].some(at => 'folder' in at && deniedFolderOf(at.folder, denied))) {
    return { problem: 'denied_path', status: 'refused' }
  }

  if ('problem' in asked) {
    return { problem: asked.problem, status: 'refused' }
  }

  if ('problem' in real) {
    return { problem: real.problem, status: 'refused' }
  }

  const kind = lineValue(answer, 'kind')

  if (kind !== 'folder') {
    return { status: kind === 'missing' ? 'not_found' : 'not_a_folder' }
  }

  // Cut short: nothing is said on half an answer.
  if (!answer.lines.includes('done') || !answer.payload) {
    return { reason: 'connection_lost', status: 'not_connected' }
  }

  const same = answer.lines.filter(line => line.startsWith('other:')).map(line => pathValue(line.slice('other:'.length)))

  return {
    git: gitOf(answer),
    names: namesOf(answer),
    path: asked.folder,
    sameAs: others.find((_, at) => same[at] === real.folder) ?? null,
    status: 'ok',
    writable: answer.lines.includes('writable')
  }
}

/** What a folder on the cluster is. Never rejects. */
export async function checkHpcLocation(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>,
  input: unknown,
  deniedPaths: () => readonly string[]
): Promise<ProjectLocationCheckResult> {
  const asked = checkOf(input)

  if (!asked) {
    return { status: 'bad_request' }
  }

  const problem = typedProblem(asked.path)

  if (problem) {
    return { problem, status: 'refused' }
  }

  const failure = await cluster.signInQuietly()
  const client = cluster.client

  if (failure || !client) {
    const reason = failure === 'not_configured' ? failure : statusOf(failure ?? 'unreachable')

    return { reason, status: 'not_connected' }
  }

  const denied = deniedPaths()

  const answer = await hpcFilesStep(
    client,
    'look',
    [asked.path.trim(), String(PROJECT_LOCATION_MAX_NAMES), String(denied.length), ...denied, ...asked.others],
    { timeoutMs: LOOK_MS }
  )

  if ('failure' in answer) {
    return answer.failure === 'timed_out'
      ? { status: 'timed_out' }
      : { reason: 'connection_lost', status: 'not_connected' }
  }

  return lookResult(answer, asked.others, denied)
}

/** The projects the user's key can open on Expedition, by a part of their name when one is given. */
export async function expeditionProjectList(
  expedition: Pick<Expedition, 'call'>,
  input: unknown
): Promise<ProjectExpeditionListResult> {
  const search = ((input && typeof input === 'object' ? input : {}) as { search?: unknown }).search ?? ''

  if (!isText(search) || search.length > EXPEDITION_PROJECTS_MAX_SEARCH || HAS_CONTROL.test(search)) {
    return { status: 'bad_request' }
  }

  const result = await listExpeditionProjects(expedition, search.trim() || null)

  return result.status === 'listed'
    ? { projects: result.projects, status: 'listed', truncated: result.truncated }
    : result
}

// ── Installing them in main ─────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallOptions {
  allWindows: () => readonly Window[]
  /** The running client-config source: its snapshot says whether the rows are on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
}

export const liveWindows = (options: InstallOptions) => () =>
  options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

/** Run a call only while this other row is on too. */
export function whileRow<T>(options: InstallOptions, feature: string, channel: string, run: (payload: unknown) => T) {
  return (payload: unknown): T => {
    const current = options.clientConfig()?.snapshot() ?? null

    if (!current || !featureStates(current.config).flag(feature)) {
      throw new Error(policyRefusalMessage('ipc', channel))
    }

    return run(payload)
  }
}

export function installHpcLocationCheck(
  options: InstallOptions & {
    cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>
    /** `hpc.denied_paths` as the signed client config says now. */
    deniedPaths: () => readonly string[]
  }
): void {
  const channel = PROJECT_LOCATION_CHANNELS.check
  const guarded = hpcWindowChannel(options.clientConfig, liveWindows(options), PROJECTS_FEATURE)
  const check = (payload: unknown) => checkHpcLocation(options.cluster, payload, options.deniedPaths)

  options.ipcMain.handle(channel, guarded(channel, whileRow(options, HPC_CLUSTER_FEATURE, channel, check)))
}

export function installExpeditionLocationList(options: InstallOptions & { expedition: Pick<Expedition, 'call'> }): void {
  const channel = PROJECT_LOCATION_CHANNELS.expedition
  // It only reads, so a role that may only read has it.
  const guarded = expeditionWindowChannel(options.clientConfig, liveWindows(options), { levels: { [channel]: 'read' } })
  const list = (payload: unknown) => expeditionProjectList(options.expedition, payload)

  options.ipcMain.handle(channel, guarded(channel, whileRow(options, PROJECTS_FEATURE, channel, list)))
}
