// Athena's Project section (F39 slice 13): Pull. The user's own git brings a copy of a repository to what the server has,
// on this computer and on the HPC by the same steps (`GitHost`), and only as a plain step forward: when a file was changed,
// when both sides have commits, or when a new file would take another's place, nothing is done and the answer says why.
//
// **A repository can make git run programs**, and the folder may come from anyone. So:
//
// - *Its hooks and its file watcher* are off (`PINS`), and so is every address but `https` and `ssh`.
// - *Programs its own settings name* (filters, configured hooks, transfers of git-lfs) would run when files are written:
//   with one of these there is no Pull, and the answer names the setting. They are looked at when it begins and once more
//   right before files are written. The filter of git-lfs itself is let through: it is the user's own program.
// - *git-lfs reaches a server while files are written*, by the repository's settings. So where git-lfs is set up, for this
//   repository or for the user, an ssh command, a helper for passwords or another address in the repository's settings
//   stops the Pull too (`REACHES`). A file `.lfsconfig` of a commit can name another server, and git-lfs takes nothing
//   from it that runs.
// - *The network step never reads its settings*. It runs with a repository of our own, made for the moment and removed,
//   that only shares the objects. So an ssh command, a helper for passwords, a proxy or a rewritten address in the
//   folder's settings does nothing there.
// - *Nobody is asked anything*: no password, no key's phrase, no unknown server. Git fails, and the answer says so.
// - The user's own settings, outside the repository, are theirs and hold, with the programs they name. On the HPC they
//   are `~/.gitconfig` and `~/.ssh`, which the agent can write.
//
// **What is left when it stops.** The space is looked at first, and git says whether it could write all of it before it
// writes anything. The branch only moves once all files are written. When the writing stops all the same, what git wrote
// is taken back (project-git-put-back.ts). A file the user saved meanwhile stays as they saved it, and the answer names
// each file that is not as it was (`changed`). When the connection goes while the HPC writes, git goes on there without us,
// and the answer says that this is not known.

import type { PullChanged, PullResult, PullStop } from './project-bring-types'
import { gitAddress } from './project-git-address'
import { type AtPath, type Change, type CommitFile, putBack, seenBefore } from './project-git-put-back'

export interface GitRun {
  code: null | number
  stderr: string
  stdout: string
  /** Why there is no answer: it took too long, the connection went, or there is no git. */
  stopped: 'connection_lost' | 'no_git' | 'timed_out' | null
}

export interface GitRunOptions {
  env?: Readonly<Record<string, string>>
  timeoutMs?: number
}

/** A computer with a copy of a repository, and the user's git there. */
export interface GitHost {
  /** Told the address before files from there are written. One that throws ends the pull. */
  before?: (address: string) => void
  /** Whether a file of the copy is that version of it, or the beginning of it: written, and cut short. */
  begins: (file: string, version: string) => Promise<boolean>
  /** Copy one file (a shallow repository's list of where it ends). Whether it was there. */
  carry: (from: string, to: string) => Promise<boolean>
  drop: (folder: string) => Promise<void>
  /** Where the copy really is. */
  folder: string
  /** Free bytes on its disk; null when nobody can say. */
  free: () => Promise<null | number>
  isThere: (file: string) => Promise<boolean>
  /** What is at these paths of the copy. No link is followed. Null: there was no answer. */
  look: (files: readonly string[]) => Promise<AtPath[] | null>
  /** Remove files and links of the copy, and nothing a link in their path leads to. One that is not there is no matter. */
  remove: (files: readonly string[]) => Promise<void>
  /** Remove the folders of the copy that are empty, in this order. */
  removeEmpty: (folders: readonly string[]) => Promise<void>
  /** Run git in the folder. Never rejects. */
  run: (args: readonly string[], options?: GitRunOptions) => Promise<GitRun>
  /** The user's own ssh for git, when it is named outside git's settings. */
  ssh?: { command?: string; program?: string }
  /** A new empty folder of the user's alone, outside the copy; null when none can be made. */
  temp: () => Promise<null | string>
  /** Remove the lock (`index.lock`) of a git of ours that was stopped. */
  unlock: (lock: string) => Promise<void>
}

/** What git is told before each command. A setting given so counts more than any file's. */
export const PINS: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.quotePath=false',
  'submodule.recurse=false',
  'fetch.recurseSubmodules=false',
  'fetch.writeCommitGraph=false',
  'merge.autostash=false',
  'merge.verifySignatures=false',
  'transfer.bundleURI=false',
  'gc.auto=0',
  'maintenance.auto=false'
].flatMap(pin => ['-c', pin])

/** Nobody is asked, and git speaks English, because its words are read below. */
export const QUIET: Readonly<Record<string, string>> = {
  GCM_INTERACTIVE: 'Never',
  GIT_ALLOW_PROTOCOL: 'https:ssh',
  GIT_ASKPASS: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  SSH_ASKPASS: '',
  SSH_ASKPASS_REQUIRE: 'never'
}

/** How long a question about the repository, the network step and the writing of files may take. */
const ASK_MS = 30_000
const FETCH_MS = 5 * 60_000
const WRITE_MS = 10 * 60_000

/** Room that is left free beside what comes. */
const SPARE_BYTES = 20 * 1024 * 1024

const MAX_NAMES = 5

/** The folder, or git's own part of it, takes nothing from this user. */
const CLOSED = /insufficient permission|(?:unable to|cannot|could not) (?:create|open|unlink|write|lock).*(?:permission denied|read-only)/i

const NEW = 'refs/athena/new'

class Stop extends Error {
  constructor(
    readonly why: PullStop,
    readonly files: readonly string[] = [],
    readonly changed: null | PullChanged = null
  ) {
    super(why)
  }
}

/** Why git could not reach or read the server, or write here, by its own words; null when they say nothing known. */
export function gitTrouble(run: GitRun): Exclude<PullStop, 'address' | 'ahead' | 'diverged'> | null {
  if (run.stopped) {
    return run.stopped === 'connection_lost' ? 'not_connected' : run.stopped
  }

  const said = run.stderr
  const has = (words: RegExp) => words.test(said)

  return has(/no space left on device|disk quota exceeded|not enough space/i)
    ? 'disk_full'
    : has(/host key verification failed|remote host identification has changed|no matching host key/i)
      ? 'host_key'
      : has(/couldn't find remote ref/i)
        ? 'no_branch'
        : has(/repository .*not found|not found\b|does not appear to be a git repository/i)
          ? 'not_found'
          : has(/could not read (username|password)|terminal prompts disabled|authentication failed|permission denied|access denied|error: 40[13]|invalid credentials|too many authentication failures/i)
            ? 'sign_in'
            : has(/could not resolve|connection (refused|timed out|reset|closed)|timed out|unreachable|no route to host|failed to connect|couldn't connect|early eof|unexpected disconnect|hung up|rpc failed|ssl|certificate/i)
              ? 'unreachable'
              : null
}

/** The ssh git uses, told never to ask. Null: leave it as it is, because it is no OpenSSH. */
export function quietSsh(own: string | undefined): null | string {
  const [, program = 'ssh', rest = ''] = /^\s*("[^"]+"|'[^']+'|\S+)(.*)$/s.exec(own ?? '') ?? []

  // The first of two equal options counts, so these come before the user's.
  return /(?:^|[\\/])ssh(?:\.exe)?$/i.test(program.replace(/^["']|["']$/g, ''))
    ? `${program} -o BatchMode=yes -o ConnectTimeout=15${rest}`
    : null
}

/** The environment of the network step. `settings`: a repository whose own settings are ours. */
export async function sshEnvironment(host: GitHost, settings: readonly string[]): Promise<Record<string, string>> {
  const { command, program } = host.ssh ?? {}
  const set = command ?? (await host.run([...settings, 'config', '--get', 'core.sshcommand'])).stdout.trim()

  if (!set && program) {
    return {}
  }

  const quiet = quietSsh(set || undefined)

  return quiet ? { GIT_SSH_COMMAND: quiet } : {}
}

// ── The settings of the repository ──────────────────────────────────────────

/** Settings that make git run a program, or work on files elsewhere, in the steps below. */
const RUNS =
  /^(?:filter\..*\.(?:clean|smudge|process)|hook\..*|lfs\.(?:customtransfer|extension)\..*|(?:lfs\.)(?:.*\.)?standalonetransferagent|core\.worktree|extensions\.partialclone|remote\..*\.(?:promisor|partialclonefilter))$/is

/** Settings by which git-lfs reaches a server while files are written: some name a program, some another server. */
const REACHES =
  /^(?:credential\.(?:.*\.)?helper|core\.(?:sshcommand|askpass|gitproxy)|url\..*|lfs\.(?:.*\.)?(?:push)?url|remote\..*\.lfs(?:push)?url)$/is

/** What `git lfs install --local` writes. */
const LFS = /^git-lfs (?:clean -- %f|smudge (?:--skip )?-- %f|filter-process(?: --skip)?)$/

/** The settings a repository has itself. Stops when some of them name programs. */
async function settingsOf(host: GitHost): Promise<Map<string, string>> {
  const settings = new Map<string, string>()
  const found = new Set<string>()

  const read = async (scope: string) => {
    const said = await host.run([...PINS, 'config', scope, '--includes', '--list', '-z'])

    if (said.code !== 0) {
      throw new Stop(gitTrouble(said) ?? 'failed')
    }

    for (const entry of said.stdout.split('\0').filter(Boolean)) {
      const [key = '', ...value] = entry.split('\n')
      const text = value.join('\n')

      if (!settings.has(key)) {
        settings.set(key, text)
      }

      if (RUNS.test(key) && !(key.toLowerCase().startsWith('filter.lfs.') && LFS.test(text))) {
        found.add(key)
      }
    }
  }

  await read('--local')

  if (/^(?:true|yes|on|1)?$/i.test(settings.get('extensions.worktreeconfig') ?? 'no')) {
    await read('--worktree')
  }

  const reaches = [...settings.keys()].filter(key => REACHES.test(key))

  if (reaches.length > 0 && (await host.run([...PINS, 'config', '--get-regexp', '^filter\\.lfs\\.'])).code !== 1) {
    reaches.forEach(key => found.add(key))
  }

  if (found.size > 0) {
    throw new Stop('programs', [...found])
  }

  return settings
}

// ── The files of two commits ────────────────────────────────────────────────

async function files(host: GitHost, commit: string): Promise<Map<string, CommitFile>> {
  const said = await host.run([...PINS, 'ls-tree', '-r', '-l', '-z', '--full-tree', commit], { timeoutMs: 2 * ASK_MS })

  if (said.code !== 0) {
    throw new Stop(gitTrouble(said) ?? 'failed')
  }

  return new Map(
    said.stdout.split('\0').flatMap((line): [string, CommitFile][] => {
      // Not a repository in the repository: of that only an empty folder is made.
      const [, mode, id, size, path] = /^(\d+) blob ([0-9a-f]+) +(\d+|-)\t(.+)$/s.exec(line) ?? []

      return path ? [[path, { id: id!, mode: mode!, size: Number(size) || 0 }]] : []
    })
  )
}

async function changeOf(host: GitHost, from: string, to: string): Promise<Change> {
  const [old, next] = [await files(host, from), await files(host, to)]
  const isSame = (a?: CommitFile, b?: CommitFile) => a?.id === b?.id && a?.mode === b?.mode
  const written = [...next].filter(([path, file]) => !isSame(old.get(path), file))

  return {
    added: new Map(written.filter(([path]) => !old.has(path))),
    before: new Map(
      [...old]
        .filter(([path, file]) => !isSame(next.get(path), file))
        .map(([path, file]) => [path, { next: next.get(path) ?? null, old: file }])
    ),
    bytes: written.reduce((sum, [, file]) => sum + file.size, 0)
  }
}

// ── The steps ───────────────────────────────────────────────────────────────

const lines = (text: string): string[] => text.split('\n').filter(line => line !== '')

/** The names in a list git makes in a message: one on each line, after a tab. */
const listed = (text: string): string[] =>
  text
    .split('\n')
    .filter(line => line.startsWith('\t'))
    .map(line => line.slice(1))

const isCommit = (text: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text)

async function repositoryOf(host: GitHost) {
  const top = await host.run([...PINS, 'rev-parse', '--is-inside-work-tree', '--show-prefix'])

  if (top.code !== 0) {
    throw new Stop(
      /dubious ownership/i.test(top.stderr)
        ? 'not_yours'
        : /not a git repository/i.test(top.stderr)
          ? 'not_a_repository'
          : (gitTrouble(top) ?? 'failed')
    )
  }

  // A folder in a repository is not its copy: a pull would change files outside the project.
  if (lines(top.stdout).join() !== 'true') {
    throw new Stop('not_a_repository')
  }

  const settings = await settingsOf(host)
  // The full name: git's short one is another where a tag has the same.
  const branch = /^refs\/heads\/(.+)$/.exec((await host.run([...PINS, 'symbolic-ref', '-q', 'HEAD'])).stdout.trim())?.[1]
  const head = (await host.run([...PINS, 'rev-parse', '-q', '--verify', 'HEAD^{commit}'])).stdout.trim()

  if (!branch || !isCommit(head)) {
    throw new Stop('on_no_branch')
  }

  const remote = settings.get(`branch.${branch}.remote`) ?? 'origin'
  const there = settings.get(`branch.${branch}.merge`) ?? `refs/heads/${branch}`
  const address = settings.get(`remote.${remote}.url`)

  if (!address || !/^refs\/heads\/[^\s:*?[\\^~]+$/.test(there)) {
    throw new Stop('no_remote')
  }

  const checked = gitAddress(address, false)

  if ('problem' in checked) {
    throw new Stop('address')
  }

  return { address: checked.address, branch: there, head, tracking: `refs/remotes/${remote}/${there.slice(11)}` }
}

/** The files git keeps that are not as in the version the branch is on. */
async function changedFiles(host: GitHost): Promise<string[]> {
  const said = await host.run([...PINS, 'status', '--porcelain', '-z', '--untracked-files=no', '--ignore-submodules=all'], {
    env: { GIT_OPTIONAL_LOCKS: '0' },
    timeoutMs: 2 * ASK_MS
  })

  if (said.code !== 0) {
    throw new Stop(gitTrouble(said) ?? 'failed')
  }

  const changed: string[] = []
  const entries = said.stdout.split('\0').filter(Boolean)

  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at]!

    changed.push(entry.slice(3))
    // A file that got another name is followed by its old one.
    at += /^[RC]|^.[RC]/.test(entry) ? 1 : 0
  }

  return changed
}

/** The path git means by a name inside its own folder. */
async function gitPath(host: GitHost, name: string): Promise<string> {
  const path = (await host.run([...PINS, 'rev-parse', '--git-path', name])).stdout.trim()

  if (!path) {
    throw new Stop('failed')
  }

  return /^(?:[/\\]|[A-Za-z]:)/.test(path) ? path : `${host.folder}/${path}`
}

/** Get the server's commits into the repository's objects. Answers the newest of the branch. */
async function fetched(host: GitHost, from: { address: string; branch: string; head: string }): Promise<string> {
  const own = await host.temp()

  if (!own) {
    throw new Stop('failed')
  }

  try {
    const git = `${own}/git`
    const format = from.head.length === 64 ? ['--object-format=sha256'] : []
    const made = await host.run([...PINS, 'init', '--quiet', '--bare', '--template=', ...format, git])

    if (made.code !== 0) {
      throw new Stop(gitTrouble(made) ?? 'failed')
    }

    const settings = [`--git-dir=${git}`, ...PINS]
    const shared = { GIT_OBJECT_DIRECTORY: await gitPath(host, 'objects') }

    await host.carry(await gitPath(host, 'shallow'), `${git}/shallow`)
    // What this copy has: the server sends only the rest.
    await host.run([...settings, 'update-ref', 'refs/athena/have', from.head], { env: shared })

    const said = await host.run(
      [...settings, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', from.address, `+${from.branch}:${NEW}`],
      { env: { ...shared, ...(await sshEnvironment(host, settings)) }, timeoutMs: FETCH_MS }
    )

    if (said.code !== 0) {
      throw new Stop(CLOSED.test(said.stderr) ? 'read_only' : (gitTrouble(said) ?? 'failed'))
    }

    const commit = (await host.run([...settings, 'rev-parse', '-q', '--verify', `${NEW}^{commit}`], { env: shared })).stdout.trim()

    if (!isCommit(commit)) {
      throw new Stop('failed')
    }

    return commit
  } finally {
    await host.drop(own)
  }
}

/** Whether `older` is behind `newer` or the same. */
async function isBefore(host: GitHost, older: string, newer: string): Promise<boolean> {
  const said = await host.run([...PINS, 'merge-base', '--is-ancestor', older, newer])

  if (said.code !== 0 && said.code !== 1) {
    throw new Stop(gitTrouble(said) ?? 'failed')
  }

  return said.code === 0
}

/** Git's own look at whether it could write all of it. It writes nothing. */
async function tryFirst(host: GitHost, head: string, next: string): Promise<void> {
  // A copied folder has other times than git kept, which this would take for changes.
  await host.run([...PINS, 'update-index', '-q', '--refresh'], { timeoutMs: 2 * ASK_MS })

  const said = await host.run([...PINS, 'read-tree', '-n', '-m', '-u', head, next], { timeoutMs: 2 * ASK_MS })

  // Which files are in the way is told by the merge, which then writes nothing either.
  if (said.code !== 0 && !/would be overwritten|would lose untracked|not uptodate/i.test(said.stderr)) {
    throw new Stop(gitTrouble(said) ?? 'failed')
  }
}

/** Why git stopped while it wrote. */
const writingTrouble = (said: GitRun): PullStop =>
  CLOSED.test(said.stderr)
    ? 'read_only'
    : // Git does not say why a file could not be written to its end: that is a full disk.
      /unable to write file/i.test(said.stderr)
      ? 'disk_full'
      : (gitTrouble(said) ?? 'failed')

/** Write the new files and move the branch: git's own step forward, which changes nothing when it cannot be plain. */
async function stepForward(host: GitHost, head: string, next: string): Promise<void> {
  const change = await changeOf(host, head, next)
  const free = await host.free()

  if (free !== null && free < change.bytes + SPARE_BYTES) {
    throw new Stop('disk_full')
  }

  const lock = await gitPath(host, 'index.lock')

  if (await host.isThere(lock)) {
    throw new Stop('busy')
  }

  await tryFirst(host, head, next)

  const before = await seenBefore(host, change)

  if (!before) {
    throw new Stop('not_connected')
  }

  // Once more: the server may have taken minutes.
  await settingsOf(host)

  const said = await host.run([...PINS, 'merge', '--ff-only', '--no-stat', '--quiet', '--no-overwrite-ignore', next], {
    timeoutMs: WRITE_MS
  })

  if (said.code === 0) {
    return
  }

  if (/would be overwritten|would lose untracked/i.test(said.stderr)) {
    throw new Stop(/local changes/i.test(said.stderr) ? 'changed_files' : 'in_the_way', listed(said.stderr))
  }

  if (/index\.lock|not concluded your|unmerged files|in the middle of/i.test(said.stderr)) {
    throw new Stop('busy')
  }

  if (said.stopped === 'connection_lost') {
    // Git goes on without us there, and finishes.
    throw new Stop('not_connected', [], 'unknown')
  }

  if (said.stopped === 'timed_out') {
    await host.unlock(lock)
  }

  const run = (args: readonly string[]) => host.run([...PINS, ...args], { env: { GIT_LFS_SKIP_SMUDGE: '1' }, timeoutMs: WRITE_MS })
  const left = await putBack(host, run, change, before, () => changedFiles(host))

  throw new Stop(writingTrouble(said), left ?? [], left === null ? 'unknown' : left.length > 0 ? 'some' : null)
}

/** Bring a copy to what the server has. Never rejects. */
export async function pull(host: GitHost): Promise<PullResult> {
  try {
    const { address, branch, head, tracking } = await repositoryOf(host)

    const changed = await changedFiles(host)

    if (changed.length > 0) {
      throw new Stop('changed_files', changed)
    }

    const next = await fetched(host, { address, branch, head })

    if (next === head) {
      return { status: 'nothing_newer' }
    }

    if (await isBefore(host, next, head)) {
      throw new Stop('ahead')
    }

    if (!(await isBefore(host, head, next))) {
      throw new Stop('diverged')
    }

    const commits = Number((await host.run([...PINS, 'rev-list', '--count', `${head}..${next}`])).stdout.trim()) || 1

    host.before?.(address)
    await stepForward(host, head, next)

    // So that the user's own git knows what the server has. Only where it kept that before.
    if ((await host.run([...PINS, 'rev-parse', '-q', '--verify', tracking])).code === 0) {
      await host.run([...PINS, 'update-ref', tracking, next])
    }

    return { commits, status: 'pulled' }
  } catch (error) {
    if (!(error instanceof Stop)) {
      return { status: 'stopped', why: 'failed' }
    }

    const { changed, files: names, why } = error

    return {
      ...(changed ? { changed } : {}),
      ...(names.length > 0 ? { files: names.slice(0, MAX_NAMES) } : {}),
      ...(names.length > MAX_NAMES ? { more: names.length - MAX_NAMES } : {}),
      status: 'stopped',
      why
    }
  }
}
