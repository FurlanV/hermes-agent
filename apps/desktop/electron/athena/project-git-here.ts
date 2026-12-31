// Athena's Project section (F39 slice 13): the user's git on this computer, for Pull (project-git.ts), and a clone of a
// repository into a folder the user chose.
//
// A clone is made under a hidden name beside its place and takes its name once it is whole, only while nothing has that
// name. One that fails, takes too long or is stopped by the user is removed. Its settings are the ones git just made, so
// they name no program; its hooks are off for the clone itself.

import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync
} from 'node:fs'
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { POSIX_SANE_PATH_ENTRIES } from '../backend-env'
import { windowsGitCandidates } from '../git-binary-candidates'
import { resolvePosixGitBinary } from '../mac-clt-git'
import { isNetworkShare } from '../network-share'
import { execGit, hiddenGitSpawnSpec } from '../no-console-git'

import type { CloneResult, CloneStop } from './project-bring-types'
import { type GitHost, type GitRun, type GitRunOptions, gitTrouble, PINS, QUIET, sshEnvironment } from './project-git'
import { gitAddress, isFolderName, repositoryName } from './project-git-address'
import type { AtPath } from './project-git-put-back'
import { isProtectedHere, PART, sweep } from './project-here'

const ASK_MS = 30_000
const CLONE_MS = 10 * 60_000
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024

let found: null | string = null

/** The user's git: the first on their PATH that runs, else where it is usually put. Null: there is none. */
export function desktopGit(env: NodeJS.ProcessEnv = process.env): null | string {
  if (found && existsSync(found)) {
    return found
  }

  const windows = process.platform === 'win32'

  const candidates = (env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .map(folder => path.join(folder, windows ? 'git.exe' : 'git'))
    .filter(existsSync)

  found = windows
    ? ([
        ...windowsGitCandidates(
          {
            localAppData: env.LOCALAPPDATA ?? '',
            programFiles: env.ProgramFiles ?? 'C:\\Program Files',
            programFilesX86: env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
          },
          { existsSync, readdirSync: folder => readdirSync(folder) }
        ).filter(existsSync),
        ...candidates
      ][0] ?? null)
    : resolvePosixGitBinary({
        binaryRuns: () => true,
        candidates,
        fallbackDirs: POSIX_SANE_PATH_ENTRIES,
        fileExists: existsSync
      })

  return found
}

/** The user's own ssh for git, and nothing else that would lead git to another repository or other settings. */
const KEPT = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_SYSTEM', 'GIT_EXEC_PATH', 'GIT_SSH', 'GIT_SSH_VARIANT', 'GIT_SSL_CAINFO']

function environment(base: NodeJS.ProcessEnv, more: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const plain = Object.fromEntries(
    Object.entries(base).filter(([name]) => !name.toUpperCase().startsWith('GIT_') || KEPT.includes(name.toUpperCase()))
  )

  return { ...plain, ...QUIET, ...more }
}

async function run(
  git: null | string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  options: GitRunOptions = {}
): Promise<GitRun> {
  const none = { code: null, stderr: '', stdout: '' }

  if (!git) {
    return { ...none, stopped: 'no_git' }
  }

  try {
    const said = await execGit(git, [...args], {
      cwd,
      env: environment(env, options.env),
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs: options.timeoutMs ?? ASK_MS
    })

    return { ...said, stopped: null }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException

    return { ...none, stopped: code === 'ETIMEDOUT' ? 'timed_out' : code === 'ENOENT' ? 'no_git' : null }
  }
}

/** Free bytes for this user on the disk of a folder; null when it cannot be told. */
export async function freeBytes(folder: string): Promise<null | number> {
  try {
    const { bavail, bsize } = await statfs(folder)

    return bavail * bsize
  } catch {
    return null
  }
}

const temporary = (): string => mkdtempSync(path.join(realpathSync(os.tmpdir()), 'athena-git-'))

const removeTree = (folder: string): void => {
  try {
    rmSync(folder, { force: true, maxRetries: 3, recursive: true })
  } catch {
    // A file another program holds open: the name says what it is.
  }
}

// ── The files of the copy ───────────────────────────────────────────────────

/** Whether git's name for a file stays in the copy, and out of git's own folder. */
const staysIn = (file: string): boolean =>
  !path.isAbsolute(file) &&
  !(process.platform === 'win32' && /[\\:]/.test(file)) &&
  file.split('/').every(part => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')

/** What is at a path of the copy. Each of its folders has to be a real one: no link is followed. */
function lookAt(root: string, file: string): AtPath {
  if (!staysIn(file)) {
    return 'blocked'
  }

  try {
    const parts = file.split('/')
    let at = root

    for (const folder of parts.slice(0, -1)) {
      at = path.join(at, folder)

      const stat = lstatSync(at, { throwIfNoEntry: false })

      if (!stat?.isDirectory()) {
        return stat ? 'blocked' : 'nothing'
      }
    }

    at = path.join(at, parts.at(-1)!)

    const stat = lstatSync(at, { throwIfNoEntry: false })

    return !stat
      ? 'nothing'
      : stat.isSymbolicLink()
        ? { link: readlinkSync(at) }
        : stat.isDirectory()
          ? 'folder'
          : stat.isFile()
            ? 'file'
            : 'other'
  } catch {
    return 'other'
  }
}

/** Do `work` with each path that is `what`, as it is right now. One that does not go stays. */
function each(root: string, files: readonly string[], what: (at: AtPath) => boolean, work: (file: string) => void): void {
  for (const file of files) {
    try {
      if (what(lookAt(root, file))) {
        work(path.join(root, file))
      }
    } catch {
      // It is looked at again, and named.
    }
  }
}

/** Whether a file is what git writes for `version`, or the beginning of it. */
function beginsWith(git: null | string, root: string, env: NodeJS.ProcessEnv, file: string, version: string): Promise<boolean> {
  if (!git || lookAt(root, file) !== 'file') {
    return Promise.resolve(false)
  }

  const spec = hiddenGitSpawnSpec(git, [...PINS, 'cat-file', '--filters', `--path=${file}`, version], {
    cwd: root,
    // What git-lfs keeps elsewhere is not fetched for this.
    env: environment(env, { GIT_LFS_SKIP_SMUDGE: '1' }),
    stdio: ['ignore', 'pipe', 'ignore']
  })

  return new Promise(resolve => {
    const handle = openSync(path.join(root, file), 'r')
    const { size } = fstatSync(handle)
    let at = 0

    const child = spawn(spec.command, spec.args, { ...spec.options, timeout: ASK_MS })

    const done = (is: boolean) => {
      child.removeAllListeners()
      child.stdout?.removeAllListeners()
      child.on('error', () => {})
      child.kill()
      closeSync(handle)
      resolve(is)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const here = Buffer.alloc(Math.min(chunk.length, size - at))

      if (readSync(handle, here, 0, here.length, at) !== here.length || !chunk.subarray(0, here.length).equals(here)) {
        done(false)

        return
      }

      at += here.length

      if (at === size) {
        done(true)
      }
    })
    child.once('error', () => done(false))
    child.once('close', code => done(code === 0 && at === size))
  })
}

/** The copy of a repository in a folder of this computer; null when the folder is not there. */
export function gitHere(folder: string, env: NodeJS.ProcessEnv = process.env, git = desktopGit(env)): GitHost | null {
  let real: string

  try {
    real = realpathSync(folder)

    if (!lstatSync(real).isDirectory()) {
      return null
    }
  } catch {
    return null
  }

  return {
    begins: (file, version) => beginsWith(git, real, env, file, version).catch(() => false),
    carry: async (from, to) => {
      if (!existsSync(from)) {
        return false
      }

      copyFileSync(from, to)

      return true
    },
    drop: async own => removeTree(own),
    folder: real,
    free: () => freeBytes(real),
    isThere: async file => existsSync(path.resolve(real, file)),
    look: async files => files.map(file => lookAt(real, file)),
    remove: async files => each(real, files, at => at === 'file' || typeof at === 'object', unlinkSync),
    removeEmpty: async folders => each(real, folders, at => at === 'folder', rmdirSync),
    run: (args, options) => run(git, real, env, args, options),
    ssh: { command: env.GIT_SSH_COMMAND, program: env.GIT_SSH },
    temp: async () => temporary(),
    unlock: async lock => {
      const file = path.resolve(real, lock)

      if (path.basename(file) === 'index.lock' && lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        rmSync(file, { force: true })
      }
    }
  }
}

// ── Clone ───────────────────────────────────────────────────────────────────

export interface CloneOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  /** Told the address and the new folder before the clone has its name. One that throws ends it. */
  before?: (address: string, folder: string) => void
  env?: NodeJS.ProcessEnv
  git?: null | string
  homeDir?: string
  /** The user stopped it. */
  signal?: AbortSignal
  timeoutMs?: number
}

/** The folder a clone is put in, where it really is; or why none can be there. */
function parentOf(folder: string, options: CloneOptions): { real: string } | { why: CloneStop } {
  if (!path.isAbsolute(folder) || isNetworkShare(folder)) {
    return { why: 'no_parent' }
  }

  try {
    const real = realpathSync(folder)

    if (!lstatSync(real).isDirectory()) {
      return { why: 'no_parent' }
    }

    return isProtectedHere(real, options.athenaDir, options.homeDir ?? os.homedir()) ? { why: 'protected' } : { real }
  } catch {
    return { why: 'no_parent' }
  }
}

/** The end of the words git says; what it answers is not kept. */
const MAX_WORDS = 8192

/** Run a git that the user, or the time limit, can stop: with all it started, and gone before this answers. */
function stoppable(
  git: null | string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs: number }
): Promise<GitRun> {
  if (!git) {
    return Promise.resolve({ code: null, stderr: '', stdout: '', stopped: 'no_git' })
  }

  const windows = process.platform === 'win32'

  const spec = hiddenGitSpawnSpec(git, [...args], { cwd, detached: !windows, env, stdio: ['ignore', 'ignore', 'pipe'] })

  return new Promise(resolve => {
    const child = spawn(spec.command, spec.args, spec.options)
    let stderr = ''
    let stopped: GitRun['stopped'] = null

    const kill = () => {
      if (child.pid === undefined || child.exitCode !== null) {
        return
      }

      if (windows) {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
      } else {
        const group = () => {
          try {
            process.kill(-child.pid!, 'SIGKILL')
          } catch {
            child.kill('SIGKILL')
          }
        }

        // Once more when it is gone: a program it started in that moment can have been missed.
        child.once('exit', group)
        group()
      }
    }

    const timer = setTimeout(() => {
      stopped = 'timed_out'
      kill()
    }, timeoutMs)

    const done = (code: null | number) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      resolve({ code, stderr, stdout: '', stopped })
    }

    signal?.addEventListener('abort', kill, { once: true })
    child.stderr?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString('utf8')).slice(-MAX_WORDS)))
    child.once('error', () => {
      stopped = 'no_git'
      done(null)
    })
    child.once('close', done)

    if (signal?.aborted) {
      kill()
    }
  })
}

/** Clone a repository. Never rejects. */
export async function clone(
  ask: { address: string; name?: string; parent: string },
  options: CloneOptions
): Promise<CloneResult> {
  const checked = gitAddress(ask.address, true)
  const stopped = (why: CloneStop, at?: string): CloneResult => ({ ...(at ? { path: at } : {}), status: 'stopped', why })

  if ('problem' in checked) {
    return stopped(checked.problem)
  }

  const name = ask.name?.trim() || repositoryName(checked.address)

  if (!isFolderName(name)) {
    return stopped('name')
  }

  const parent = parentOf(ask.parent, options)

  if ('why' in parent) {
    return stopped(parent.why)
  }

  const target = path.join(parent.real, name)
  const isTaken = () => lstatSync(target, { throwIfNoEntry: false }) !== undefined

  if (isTaken()) {
    return stopped('exists', target)
  }

  const env = options.env ?? process.env
  const git = options.git === undefined ? desktopGit(env) : options.git
  const part = path.join(parent.real, `${PART}${randomBytes(6).toString('hex')}`)
  const own = temporary()

  try {
    sweep(parent.real)
    // Made by us, so that one that is there by now is an error. Git fills an empty folder.
    mkdirSync(part, { mode: 0o755 })

    const host = gitHere(own, env, git)!
    const empty = [`--git-dir=${path.join(own, 'none')}`]

    const said = await stoppable(
      git,
      own,
      environment(env, await sshEnvironment(host, empty)),
      [...PINS, 'clone', '--quiet', '--template=', '--no-recurse-submodules', '--', checked.address, part],
      { signal: options.signal, timeoutMs: options.timeoutMs ?? CLONE_MS }
    )

    if (options.signal?.aborted) {
      return stopped('stopped')
    }

    if (said.code !== 0) {
      const why = gitTrouble(said)

      return stopped(
        /unable to write/i.test(said.stderr)
          ? 'disk_full'
          : why && ['disk_full', 'host_key', 'no_git', 'not_found', 'sign_in', 'timed_out', 'unreachable'].includes(why)
            ? (why as CloneStop)
            : 'failed'
      )
    }

    if (isTaken()) {
      return stopped('exists', target)
    }

    options.before?.(checked.address, target)

    // A folder never takes the place of a file or of a folder that has something in it.
    renameSync(part, target)

    return { path: target, status: 'cloned' }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException

    return stopped(
      code === 'ENOSPC' || code === 'EDQUOT'
        ? 'disk_full'
        : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
          ? 'read_only'
          : code === 'ENOTEMPTY' || code === 'EEXIST'
            ? 'exists'
            : 'failed'
    )
  } finally {
    removeTree(own)
    removeTree(part)
  }
}
