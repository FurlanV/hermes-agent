// Athena's Project section (F39 slice 12): what is in a project's folder on the HPC or on Expedition.
//
// - **The HPC.** One command on the login node, the `tree` step of the file script (hpc-files-node.ts), over the
//   connection the cluster has. It reads names, sizes and dates and changes nothing: no file is opened. `TREE_PROGRAM`
//   goes four levels down and stops at 5,000 names or 15 s, nearest the top first, at the lowest priority. Perl does it
//   because `ls` and `find` either cannot stop or start a process for each folder, and it carries any name whole.
//   - Hidden folders, `node_modules`, `__pycache__` and `venv` are not entered, a link is not followed, and a denied
//     folder (`hpc.denied_paths`) is not entered, by its name or by where it really is. Main leaves out what is under
//     one again.
//   - The same command says where the repository stands, and how that is beside the commits the window names, those the
//     other copies are at. Nothing is fetched. What changed since the last commit is not asked: git may run programs of
//     the repository's for that, and it reads all of its files.
// - **Expedition.** One call for each folder, one after the other, with the same limits and at most `MAX_FOLDERS` calls.
// - **Not again within five minutes**, unless the user asks; and one look at a time, whichever window asks.
// - The channels are row F39e's, and need F39 and the row of the place too (F19, F28). The answer goes to the window
//   that asked and from there into the plugin's table on this computer. No name and no path is logged.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import { expeditionWindowChannel } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall } from './expedition-call'
import { expeditionFileItems, insideAthenaFolder } from './expedition-files'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { featureStates } from './feature-registry'
import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, HPC_CLUSTER_FEATURE, projectFolder } from './hpc-cluster-types'
import { type HpcFilesAnswer, hpcFilesStep, lineValue, pathValue } from './hpc-files-node'
import { SYSTEM_PATH } from './hpc-slurm-programs'
import { policyRefusalMessage } from './policy-seams'
import {
  PROJECT_FILE_CHANNELS,
  PROJECT_FILES_AGAIN_MS,
  PROJECT_FILES_MAX_COMMITS,
  PROJECT_FILES_MAX_DEPTH,
  PROJECT_FILES_MAX_NAMES,
  type ProjectFileEntry,
  type ProjectFilesAsk,
  type ProjectFilesGit,
  type ProjectFilesResult,
  type ProjectFilesTrouble
} from './project-file-types'
import { gitOf } from './project-locations'
import { PROJECTS_FEATURE } from './project-run-types'
import { inTurn } from './project-turns'

export const PROJECT_FILES_FEATURE = 'F39e'

/** How long one look may take, and when the program on the login node stops by itself. */
const LOOK_MS = 20_000
const PROGRAM_SECONDS = 15

/** Room for 5,000 long names in base64. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024

/** The most folders of an Expedition project that are read: one call each. */
const MAX_FOLDERS = 60

/** Folders whose content is made again by a tool. */
const REMADE = ['node_modules', '__pycache__', 'venv']

/**
 * Reads the folder and prints one record for each name, each ended by a NUL: first `names`, `time` or nothing (why these
 * are not all), then `<d|r|f|l>/<not read whole>/<size>/<seconds>/<path>`. Its arguments: the folder, the most names, how
 * many words to pass over, these, then the folders not to enter.
 */
const TREE_PROGRAM = String.raw`
use strict; no warnings;
my ($root, $max, $skip, @rest) = @ARGV; splice @rest, 0, $skip;
my %closed = map { $_ => 1 } @rest;
my $end = time + ${PROGRAM_SECONDS}; alarm ${PROGRAM_SECONDS} + 3;
my ($more, @found) = ('');
my @waiting = ([$root, undef, 1]);
LOOK: while (@waiting) {
  my ($dir, $of, $level) = @{shift @waiting};
  my @was = lstat $dir or next;
  opendir(my $open, $dir) or next;
  my @is = stat $open;
  next if @is && ($is[0] != $was[0] || $is[1] != $was[1]);
  my @names;
  while (defined(my $name = readdir $open)) {
    push @names, $name unless $name eq '.' || $name eq '..';
    last if @names > $max;
  }
  closedir $open;
  for my $name (sort @names) {
    if ($name eq '.git') { $of->[0] = 'r' if $of; next }
    next if $name eq '.DS_Store' || $name =~ /^\._/;
    if (@found >= $max) { $more = 'names'; last LOOK }
    if (time > $end) { $more = 'time'; last LOOK }
    my $path = "$dir/$name";
    my @at = lstat $path or next;
    my $type = -l _ ? 'l' : -d _ ? 'd' : -f _ ? 'f' : next;
    next if $type eq 'd' && ($name =~ /^(?:\..*|${REMADE.join('|')})$/s || $closed{$path});
    my $one = [$type, $type eq 'd' ? 1 : 0, $at[7], $at[9], substr($path, length($root) + 1)];
    push @found, $one;
    push @waiting, [$path, $one, $level + 1] if $type eq 'd' && $level < ${PROJECT_FILES_MAX_DEPTH};
  }
  if (@names > $max) { $more = 'names'; last }
  $of->[1] = 0 if $of;
}
print "$more\0", map { join('/', @$_) . "\0" } @found;
`

const KINDS = { d: 'folder', f: 'file', l: 'link', r: 'repository' } as const

const trouble = (word: ProjectFilesTrouble): ProjectFilesResult => ({ status: 'trouble', trouble: word })

const isText = (value: unknown): value is string => typeof value === 'string'

function askOf(input: unknown): null | Required<ProjectFilesAsk> {
  const { again = false, commits = [], path } = (
    input && typeof input === 'object' ? input : {}
  ) as Partial<ProjectFilesAsk>

  return isText(path) &&
    typeof again === 'boolean' &&
    Array.isArray(commits) &&
    commits.length <= PROJECT_FILES_MAX_COMMITS &&
    commits.every(commit => isText(commit) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
    ? { again, commits, path }
    : null
}

/** A name as text. A disk on the cluster keeps bytes: what is not UTF-8 is written as `\xE9`. */
function nameOf(bytes: Buffer): { exact: boolean; path: string } {
  const text = bytes.toString('utf8')

  if (Buffer.from(text, 'utf8').equals(bytes)) {
    return { exact: true, path: text }
  }

  let path = ''

  for (let at = 0; at < bytes.length; ) {
    const long = [1, 2, 3, 4].find(length => {
      const part = bytes.subarray(at, at + length)

      return part.length === length && !part.toString('utf8').includes('�')
    })

    path += long ? bytes.toString('utf8', at, at + long) : `\\x${bytes[at]!.toString(16).toUpperCase().padStart(2, '0')}`
    at += long ?? 1
  }

  return { exact: false, path }
}

/** The records of `TREE_PROGRAM`; null when they are cut short. */
function treeOf(payload: Buffer): null | { files: ProjectFileEntry[]; more: '' | 'names' | 'time' } {
  const records: Buffer[] = []

  for (let start = 0; start < payload.length; ) {
    const end = payload.indexOf(0, start)

    if (end === -1) {
      return null
    }

    records.push(payload.subarray(start, end))
    start = end + 1
  }

  const more = records.shift()?.toString()

  if (more !== '' && more !== 'names' && more !== 'time') {
    return null
  }

  const files = records.flatMap((record): ProjectFileEntry[] => {
    const head = /^([dfrl])\/([01])\/(\d+)\/(-?\d+)\//.exec(record.toString('latin1'))

    if (!head) {
      return []
    }

    const kind = KINDS[head[1] as keyof typeof KINDS]

    return [
      {
        ...nameOf(record.subarray(head[0].length)),
        kind,
        modified: Math.max(0, Number(head[4])),
        more: head[2] === '1',
        size: kind === 'file' ? Number(head[3]) : null
      }
    ]
  })

  return { files, more }
}

function filesGitOf(answer: HpcFilesAnswer): null | ProjectFilesGit {
  const git = gitOf(answer)

  if (!git) {
    return null
  }

  const beside: ProjectFilesGit['beside'] = {}

  for (const line of answer.lines) {
    const [, commit, ahead, behind] = /^beside:([0-9a-f]+):(?:(\d+):(\d+))?$/.exec(line) ?? []

    if (commit) {
      beside[commit] = ahead === undefined ? null : [Number(ahead), Number(behind)]
    }
  }

  const committed = Number(lineValue(answer, 'commit') || NaN)

  return {
    ...git,
    beside,
    committed_at: Number.isSafeInteger(committed) ? committed : null,
    shallow: answer.lines.includes('shallow')
  }
}

/** The script's answer, held to main's own rules again. */
function hpcResult(answer: HpcFilesAnswer, denied: readonly string[]): ProjectFilesResult {
  const failure = (['unresolvable', 'unreadable', 'unsupported'] as const).find(word => answer.lines.includes(word))

  if (failure) {
    return trouble(failure)
  }

  const asked = projectFolder(pathValue(lineValue(answer, 'asked') ?? ''))
  const real = projectFolder(pathValue(lineValue(answer, 'path') ?? ''))

  if (
    answer.lines.includes('denied') ||
    'problem' in asked ||
    'problem' in real ||
    [asked, real].some(at => deniedFolderOf(at.folder, denied))
  ) {
    return trouble('refused')
  }

  if (lineValue(answer, 'kind') !== 'folder') {
    return trouble('missing')
  }

  const tree = answer.lines.includes('done') && answer.payload ? treeOf(answer.payload) : null

  if (!tree) {
    return trouble('failed')
  }

  return {
    files: tree.files.filter(file => !deniedFolderOf(`${real.folder}/${file.path}`, denied)),
    git: filesGitOf(answer),
    more: tree.more,
    status: 'listed'
  }
}

/** What is in a folder on the cluster. `clean`: with the system's own programs only. Never rejects. */
export async function hpcFiles(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>,
  asked: Required<ProjectFilesAsk>,
  deniedPaths: () => readonly string[],
  clean = false
): Promise<ProjectFilesResult> {
  const failure = await cluster.signInQuietly()
  const client = cluster.client

  if (failure || !client) {
    return trouble('not_connected')
  }

  const denied = deniedPaths()

  const answer = await hpcFilesStep(
    client,
    'tree',
    [asked.path, String(PROJECT_FILES_MAX_NAMES), String(denied.length), ...denied, ...asked.commits],
    {
      ...(clean ? { environment: { PATH: SYSTEM_PATH } } : {}),
      input: Buffer.from(TREE_PROGRAM),
      maxBytes: MAX_ANSWER_BYTES,
      timeoutMs: LOOK_MS
    }
  )

  return 'failure' in answer
    ? trouble(answer.failure === 'timed_out' ? 'timed_out' : 'not_connected')
    : hpcResult(answer, denied)
}

export const EXPEDITION_TROUBLES: Readonly<Record<ExpeditionCallFailure, ProjectFilesTrouble>> = {
  key_refused: 'signed_out',
  no_key: 'signed_out',
  not_configured: 'signed_out',
  not_found: 'missing',
  not_permitted: 'refused',
  unreachable: 'not_connected',
  workbench_error: 'failed'
}

const leftOut = (name: string, folder: boolean) =>
  folder ? name.startsWith('.') || REMADE.includes(name) : name === '.DS_Store'

/** What is in a project on Expedition. Never rejects. */
export async function expeditionFiles(
  expedition: Pick<Expedition, 'call'>,
  asked: Required<ProjectFilesAsk>
): Promise<ProjectFilesResult> {
  const files: ProjectFileEntry[] = []
  const waiting: { folder: null | ProjectFileEntry; level: number }[] = [{ folder: null, level: 1 }]
  const ends = Date.now() + LOOK_MS

  for (let calls = 0; waiting.length > 0; calls += 1) {
    const left = ends - Date.now()

    if (calls === MAX_FOLDERS || left <= 0) {
      return { files, git: null, more: 'time', status: 'listed' }
    }

    const { folder, level } = waiting.shift()!
    const project = { project_id: asked.path }
    const limits = { timeoutMs: left }

    const answer = await (folder
      ? expeditionOpCall(expedition, 'listFiles', { limits, params: { ...project, path: folder.path } })
      : expeditionOpCall(expedition, 'listRootFiles', { limits, params: project })
    ).catch(() => ({ failure: 'workbench_error' as const }))

    const items = 'failure' in answer ? null : expeditionFileItems(answer.body, folder?.path ?? '')

    if (!items) {
      if (folder) {
        // One folder that cannot be read does not stop the rest. It stays marked as not read.
        continue
      }

      return trouble('failure' in answer ? EXPEDITION_TROUBLES[answer.failure] : 'failed')
    }

    for (const item of items) {
      const isFolder = item.kind === 'folder'

      if (insideAthenaFolder(item.path) || leftOut(item.name, isFolder)) {
        continue
      }

      if (files.length === PROJECT_FILES_MAX_NAMES) {
        return { files, git: null, more: 'names', status: 'listed' }
      }

      const file: ProjectFileEntry = {
        exact: true,
        kind: item.kind,
        modified: null,
        more: isFolder,
        path: item.path,
        size: item.size
      }

      files.push(file)

      if (isFolder && level < PROJECT_FILES_MAX_DEPTH && EXPEDITION_PARAMETERS.path(item.path)) {
        waiting.push({ folder: file, level: level + 1 })
      }
    }

    if (folder) {
      folder.more = false
    }
  }

  return { files, git: null, more: '', status: 'listed' }
}

/** One look at a time, and none at a place that was listed less than five minutes ago, unless the user asks. */
export function projectFilesTurn(
  look: (asked: Required<ProjectFilesAsk>) => Promise<ProjectFilesResult>,
  isPath: (path: string) => boolean,
  now: () => number = Date.now
): (input: unknown) => Promise<ProjectFilesResult> {
  const looked = new Map<string, number>()
  let before: Promise<unknown> = Promise.resolve()

  const turn = async (asked: Required<ProjectFilesAsk>): Promise<ProjectFilesResult> => {
    if (!asked.again && now() - (looked.get(asked.path) ?? -Infinity) < PROJECT_FILES_AGAIN_MS) {
      return { status: 'recent' }
    }

    const result = await look(asked)

    // A place that was not reached was not asked anything.
    if (result.status !== 'trouble' || !['not_connected', 'signed_out'].includes(result.trouble)) {
      looked.set(asked.path, now())
    }

    return result
  }

  return input => {
    const asked = askOf(input)

    if (!asked || !isPath(asked.path)) {
      return Promise.resolve({ status: 'bad_request' })
    }

    const answer = before.then(() => turn(asked))

    before = answer.catch(() => {})

    return answer
  }
}

// ── Installing them in main ─────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

interface InstallOptions {
  allWindows: () => readonly Window[]
  /** The running client-config source: its snapshot says whether the rows are on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
}

const liveWindows = (options: InstallOptions) => () =>
  options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

/** Run a call only while these other rows are on too. */
function whileRows<T>(
  options: InstallOptions,
  features: readonly string[],
  channel: string,
  run: (payload: unknown) => T
) {
  return (payload: unknown): T => {
    const current = options.clientConfig()?.snapshot() ?? null
    const states = current && featureStates(current.config)

    if (!states || !features.every(feature => states.flag(feature))) {
      throw new Error(policyRefusalMessage('ipc', channel))
    }

    return run(payload)
  }
}

export function installHpcProjectFiles(
  options: InstallOptions & {
    cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>
    /** `hpc.denied_paths` as the signed client config says now. */
    deniedPaths: () => readonly string[]
    now?: () => number
  }
): void {
  const channel = PROJECT_FILE_CHANNELS.hpc
  const guarded = hpcWindowChannel(options.clientConfig, liveWindows(options), PROJECT_FILES_FEATURE)

  const list = projectFilesTurn(
    asked => inTurn(options.cluster, () => hpcFiles(options.cluster, asked, options.deniedPaths)),
    path => 'folder' in projectFolder(path),
    options.now
  )

  options.ipcMain.handle(
    channel,
    guarded(channel, whileRows(options, [PROJECTS_FEATURE, HPC_CLUSTER_FEATURE], channel, list))
  )
}

export function installExpeditionProjectFiles(
  options: InstallOptions & { expedition: Pick<Expedition, 'call'>; now?: () => number }
): void {
  const channel = PROJECT_FILE_CHANNELS.expedition
  // It only reads, so a role that may only read has it.
  const guarded = expeditionWindowChannel(options.clientConfig, liveWindows(options), { levels: { [channel]: 'read' } })

  const list = projectFilesTurn(
    asked => inTurn(options.expedition, () => expeditionFiles(options.expedition, asked)),
    path => EXPEDITION_PARAMETERS.project_id(path),
    options.now
  )

  options.ipcMain.handle(
    channel,
    guarded(channel, whileRows(options, [PROJECT_FILES_FEATURE, PROJECTS_FEATURE], channel, list))
  )
}
