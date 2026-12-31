// Athena's Project section (F39 slice 13): the channels by which a window brings a project's files where they are needed:
// Pull and clone (project-git.ts), a copy of a file here or there (project-copies.ts) and a move on the HPC
// (project-move.ts).
//
// - They are the user's own clicks. No socket has an operation for them and no tool of the agent's reaches them, so what
//   Athena may do in a project (project-rules.ts) is as it was, and the pause of its access does not stop them. Results
//   after a run come without a click, and these do wait while it is paused.
// - They are row F39e's and need F39; what is on the HPC needs F19 too. A window names a project and a place by their ids;
//   main reads where that is (project-places.ts).

import os from 'node:os'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { hpcHosts } from './hpc-cluster-config'
import { deniedFolderOf, HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import { hpcResolve } from './hpc-files'
import { policyRefusalMessage } from './policy-seams'
import { type CloneResult, PROJECT_BRING_CHANNELS, type PullResult, type PullStop } from './project-bring-types'
import { ProjectCopies } from './project-copies'
import { PROJECT_FILES_FEATURE } from './project-files'
import { type GitHost, pull } from './project-git'
import { mayBeHpc } from './project-git-address'
import { clone, gitHere } from './project-git-here'
import { gitOnHpc } from './project-git-hpc'
import { ProjectMoves } from './project-move'
import { recordFromHpc } from './project-origins'
import { placeOf, type ProjectPlace } from './project-places'
import { PROJECTS_FEATURE } from './project-run-types'

const STEP_MS = 30_000

export interface InstallProjectBringOptions {
  allWindows: () => readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[]
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  cluster: Pick<HpcCluster, 'client' | 'paused' | 'signInQuietly'>
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths: () => readonly string[]
  /** This computer (tests). */
  env?: NodeJS.ProcessEnv
  homeDir?: string
  ipcMain: Pick<IpcMain, 'handle'>
  log?: (line: string) => void
  platform?: NodeJS.Platform
}

const fields = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}

const stopped = (why: PullStop): PullResult => ({ status: 'stopped', why })

/** Register the channels. `look`: a run may have ended, or the cluster is reached again; `sendTo`: main copies a file of this
 *  computer to the cluster for a slice (project-copies.ts). */
export function installAthenaProjectBring(
  options: InstallProjectBringOptions
): Pick<ProjectCopies, 'look' | 'sendTo'> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const hermesHome = path.dirname(options.athenaDir)
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const isOn = (...rows: string[]): boolean => {
    const current = options.clientConfig()?.snapshot() ?? null
    const states = current && current.variant !== 'stock' ? featureStates(current.config) : null

    return states !== null && rows.every(row => states.flag(row))
  }

  const changed = (project: string) => {
    for (const win of live()) {
      win.webContents.send(PROJECT_BRING_CHANNELS.changed, project)
    }
  }

  const copies = new ProjectCopies({
    athenaDir: options.athenaDir,
    cluster: options.cluster,
    computer: { env, homeDir, platform: options.platform ?? process.platform },
    deniedPaths: options.deniedPaths,
    log: options.log,
    on: () => isOn(PROJECTS_FEATURE, PROJECT_FILES_FEATURE, HPC_CLUSTER_FEATURE) && !options.cluster.paused,
    onChange: changed
  })

  const moves = new ProjectMoves({
    cluster: options.cluster,
    deniedPaths: options.deniedPaths,
    hermesHome,
    log: options.log
  })

  // ── Pull ──────────────────────────────────────────────────────────────────

  const pulling = new Set<string>()

  /** Before files of a repository are written here: whether they may be data of the HPC is kept. */
  const cameFrom = (how: 'clone' | 'pull') => (address: string, folder: string) => {
    if (mayBeHpc(address, hpcHosts(options.clientConfig()?.snapshot() ?? null))) {
      recordFromHpc(options.athenaDir, { how, path: folder, sha256: null })
    }
  }

  const copyOf = async (place: ProjectPlace): Promise<GitHost | PullStop> => {
    if (place.place === 'laptop') {
      const here = gitHere(place.path, env)

      return here ? { ...here, before: address => cameFrom('pull')(address, here.folder) } : 'missing'
    }

    if (place.place !== 'hpc' || !isOn(HPC_CLUSTER_FEATURE)) {
      return 'refused'
    }

    const failure = await options.cluster.signInQuietly()
    const client = options.cluster.client

    if (failure || !client) {
      return 'not_connected'
    }

    const folders = { workingDirectory: place.path, write: [place.path] }
    const found = await hpcResolve(client, 'follow', place.path, folders, STEP_MS, options.deniedPaths())

    if ('failure' in found) {
      return found.failure === 'timed_out' ? 'timed_out' : 'not_connected'
    }

    return !found.path || found.kind !== 'folder'
      ? 'missing'
      : deniedFolderOf(found.path, found.denied)
        ? 'refused'
        : gitOnHpc(client, found.path)
  }

  const pullOne = async (input: unknown): Promise<PullResult> => {
    const at = placeOf(hermesHome, fields(input).project, fields(input).location)

    if (!at) {
      return { status: 'bad_request' }
    }

    if (pulling.has(at.place.id)) {
      return stopped('busy')
    }

    pulling.add(at.place.id)

    try {
      const host = await copyOf(at.place)
      const result = typeof host === 'string' ? stopped(host) : await pull(host)

      if (result.status === 'pulled' || (result.status === 'stopped' && result.changed)) {
        changed(at.project.id)
      }

      return result
    } finally {
      pulling.delete(at.place.id)
    }
  }

  // ── Clone ─────────────────────────────────────────────────────────────────

  let cloning: AbortController | null = null

  const cloneOne = async (input: unknown): Promise<CloneResult> => {
    const { address, name, parent } = fields(input)

    if (typeof address !== 'string' || typeof parent !== 'string' || (name !== undefined && typeof name !== 'string')) {
      return { status: 'bad_request' }
    }

    if (cloning) {
      return { status: 'busy' }
    }

    cloning = new AbortController()

    try {
      return await clone({ address, ...(name === undefined ? {} : { name: name as string }), parent }, {
        athenaDir: options.athenaDir,
        before: cameFrom('clone'),
        env,
        homeDir,
        signal: cloning.signal
      })
    } finally {
      cloning = null
    }
  }

  // ── The channels ──────────────────────────────────────────────────────────

  const guarded = hpcWindowChannel(options.clientConfig, live, PROJECT_FILES_FEATURE)

  const handle = (channel: string, run: (input: unknown) => unknown, ...rows: string[]) =>
    options.ipcMain.handle(
      channel,
      guarded(channel, input => {
        if (!isOn(PROJECTS_FEATURE, ...rows)) {
          throw new Error(policyRefusalMessage('ipc', channel))
        }

        return run(input)
      })
    )

  handle(PROJECT_BRING_CHANNELS.pull, pullOne)
  handle(PROJECT_BRING_CHANNELS.clone, cloneOne)
  handle(PROJECT_BRING_CHANNELS.cloneStop, () => cloning?.abort())
  handle(PROJECT_BRING_CHANNELS.measure, input => copies.measure(input))
  handle(PROJECT_BRING_CHANNELS.copy, input => copies.copy(input), HPC_CLUSTER_FEATURE)
  handle(PROJECT_BRING_CHANNELS.send, input => copies.send(input), HPC_CLUSTER_FEATURE)
  handle(PROJECT_BRING_CHANNELS.results, input => copies.view(input), HPC_CLUSTER_FEATURE)
  handle(PROJECT_BRING_CHANNELS.resultsRule, input => copies.setRule(input), HPC_CLUSTER_FEATURE)
  handle(PROJECT_BRING_CHANNELS.move, input => moves.move(input), HPC_CLUSTER_FEATURE)
  handle(PROJECT_BRING_CHANNELS.moves, input => moves.list(input), HPC_CLUSTER_FEATURE)

  return { look: () => copies.look(), sendTo: ask => copies.sendTo(ask) }
}
