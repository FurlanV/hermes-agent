// Athena HPC cluster (F19 slice 17): the `run` operation of the local socket (hpc-socket.ts), which is what the
// agent's `hpc_run` tool does: run a command in the chat's shell on the login node (hpc-shell.ts) and answer with
// what it printed and its exit code.
//
// - Signed in or not is found as for `status` (`HpcCluster.signInQuietly`): main signs in by itself with what it
//   already holds, the user is never asked from here, and the answer for a cluster that is not set up, not signed
//   in or not reachable is the same word `status` gives, which the plugin turns into the pointer to the settings.
// - Every command passes `check` before it runs (`HpcRunOptions.check`). Today every command is allowed: the rules
//   on what the agent may run on the cluster (the commands that are refused, the session) are added there.
// - A chat is named by the id the plugin sends (hermes's session id). On the cluster it is only ever a hash of it
//   (`hpcShellKey`). A request with no chat id uses one shell for the whole Profile, and the answer says so
//   (`shell: 'profile'`).
// - A chat's first command starts from `initialShellState`: the one place that says where, and later with what.
// - The answer never carries the HPC password: the shell takes it out of the output before it gets here.
// - Each request that names a command is told to `HpcRunOptions.record`, with how it went and never with its
//   output: where the list of what the agent did is written from.

import { createHash } from 'node:crypto'

import type { HpcCluster } from './hpc-cluster'
import type { HpcShell, HpcShellOutcome, HpcShellStart } from './hpc-shell'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'

/** The longest command taken, in bytes. With the driver it must fit one argument of the login node (128 KiB). */
export const HPC_RUN_MAX_COMMAND_BYTES = 64 * 1024

/** The longest chat id taken. */
const MAX_CHAT_LENGTH = 256

/** Room in the request's deadline beside the command's own time limit: the sign-in, and the answer. */
const DEADLINE_ROOM_MS = 45_000

/** Whether a command may run: yes, or no with a stable word and the text the agent is told. */
export type HpcCommandVerdict = { allow: false; code: string; message: string } | { allow: true }

/** Decides whether a command may run. `chat` is null for a request that named none. */
export type HpcCommandCheck = (command: string, chat: null | string) => HpcCommandVerdict

/** What is said of one request: what was asked and how it went. Never the output. */
export interface HpcRunRecord {
  chat: null | string
  command: string
  exitCode: null | number
  /** The answer's status, or `refused:<code>`. */
  outcome: string
}

export interface HpcRunOptions {
  /** `$HERMES_HOME/athena`: names the Profile, for the shell of requests with no chat id. */
  athenaDir: string
  /** Every command passes here before it runs (default: every command is allowed). */
  check?: HpcCommandCheck
  /** The CPU seconds each process of a command may use; 0 (the default) for no limit. */
  cpuSeconds?: number
  /** The room beside the command's time limit, in ms (tests). */
  deadlineRoomMs?: number
  /** The command's time limit, in ms: the shell's `limitMs`. */
  limitMs: number
  /** Whether commands run at the lowest priority (default: no). */
  nice?: boolean
  /** Told of each request once it is answered. */
  record?: (entry: HpcRunRecord) => void
}

/** The `result` of a `run` request. */
export type HpcRunResult =
  | {
      binary: boolean
      dropped_bytes: number
      exit_code: null | number
      output: string
      shell: 'chat' | 'profile'
      status: 'cut_off' | 'done' | 'timed_out'
      truncated: boolean
    }
  | { code: string; message: string; status: 'refused' }
  | { status: 'abandoned' | 'busy' | 'connection_lost' | 'failed_to_start' | 'too_many' }
  | { project_folder: string; status: 'start_folder_missing' }
  | { status: Exclude<HpcStatusWord, 'connected'> }

const allowEveryCommand: HpcCommandCheck = () => ({ allow: true })

/** The name of a chat's shell on the cluster: a hash, so the chat's id is not written there. */
export const hpcShellKey = (kind: 'chat' | 'profile', name: string): string =>
  createHash('sha256').update(`athena-hpc-shell:${kind}:${name}`).digest('hex').slice(0, 32)

/**
 * What a chat's first command starts from: today the project folder of the settings. The session the user
 * accepted takes its place here (its working directory, the Athena tools folder on the PATH, the Slurm account and
 * partition, the environment setup that runs once).
 */
export function initialShellState(settings: { projectFolder: null | string }): HpcShellStart | null {
  return settings.projectFolder ? { folder: settings.projectFolder } : null
}

/** The command and the chat of a request, or the refusal of arguments that are not ones. */
function readArgs(args: Record<string, unknown>): { chat: null | string; command: string } {
  const command = typeof args.command === 'string' ? args.command : ''
  const chat = args.chat ?? null

  if (
    command.trim() === '' ||
    command.includes('\0') ||
    Buffer.byteLength(command) > HPC_RUN_MAX_COMMAND_BYTES ||
    (chat !== null && (typeof chat !== 'string' || chat.length > MAX_CHAT_LENGTH))
  ) {
    throw new HpcSocketError('bad_request')
  }

  return { chat: typeof chat === 'string' && chat !== '' ? chat : null, command }
}

function answer(outcome: HpcShellOutcome, shell: 'chat' | 'profile', start: HpcShellStart): HpcRunResult {
  switch (outcome.status) {
    case 'cut_off':

    case 'done':

    case 'timed_out':
      return {
        binary: outcome.binary,
        dropped_bytes: outcome.droppedBytes,
        exit_code: outcome.status === 'done' ? outcome.exitCode : null,
        output: outcome.output,
        shell,
        status: outcome.status,
        truncated: outcome.truncated
      }

    case 'start_folder_missing':
      return { project_folder: start.folder, status: outcome.status }

    default:
      return { status: outcome.status }
  }
}

export function hpcRunOp(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly' | 'state'>,
  shell: Pick<HpcShell, 'run'>,
  options: HpcRunOptions
): HpcSocketOp {
  const check = options.check ?? allowEveryCommand

  const run = async (request: { chat: null | string; command: string }, signal: AbortSignal): Promise<HpcRunResult> => {
    const verdict = check(request.command, request.chat)

    if (verdict.allow === false) {
      return { code: verdict.code, message: verdict.message, status: 'refused' }
    }

    const failure = await cluster.signInQuietly()
    const client = cluster.client
    const start = failure === 'not_configured' ? null : initialShellState(cluster.state().settings)

    if (!start) {
      return { status: 'not_configured' }
    }

    if (failure || !client) {
      return { status: statusOf(failure ?? 'unreachable') }
    }

    const outcome = await shell.run({
      client,
      command: request.command,
      cpuSeconds: options.cpuSeconds ?? 0,
      key: request.chat ? hpcShellKey('chat', request.chat) : hpcShellKey('profile', options.athenaDir),
      nice: options.nice ?? false,
      signal,
      start
    })

    return answer(outcome, request.chat ? 'chat' : 'profile', start)
  }

  return {
    deadlineMs: options.limitMs + (options.deadlineRoomMs ?? DEADLINE_ROOM_MS),
    run: async (args, { signal }) => {
      const request = readArgs(args)
      const result = await run(request, signal)

      options.record?.({
        chat: request.chat,
        command: request.command,
        exitCode: 'exit_code' in result ? result.exit_code : null,
        outcome: result.status === 'refused' ? `refused:${result.code}` : result.status
      })

      return result
    }
  }
}
