// Athena HPC cluster (F19 slices 17 and 18): the `run` operation of the local socket (hpc-socket.ts), which is what
// the agent's `hpc_run` tool does: run a command in the chat's shell on the login node (hpc-shell.ts) and answer
// with what it printed and its exit code.
//
// - A request names an action. `run` (the default) starts the command and waits for it, for `wait_seconds`; a
//   command that has not ended by then is answered `running`, with the output so far, and goes on. `wait` waits
//   again for the chat's command and answers with what came since, or with how it ended. `interrupt` stops it and
//   answers how it ended. No request waits longer than `HPC_RUN_MAX_WAIT_SECONDS`: hermes ends a tool call after
//   420 s, and the socket a request after 360 s.
// - The plugin closing its connection (hermes cancelled the tool call) ends the waiting, never the command.
// - Signed in or not is found as for `status` (`HpcCluster.signInQuietly`): main signs in by itself with what it
//   already holds, the user is never asked from here, and the answer for a cluster that is not set up, not signed
//   in or not reachable is the same word `status` gives, which the plugin turns into the pointer to the settings.
//   `wait` and `interrupt` need no sign-in: they are about a command that is already there.
// - Every command passes `check` before it runs (`HpcRunOptions.check`). Today every command is allowed: the rules
//   on what the agent may run on the cluster (the commands that are refused, the session) are added there.
// - A chat is named by the id the plugin sends (hermes's session id). On the cluster it is only ever a hash of it
//   (`hpcShellKey`). A request with no chat id uses one shell for the whole Profile, and the answer says so
//   (`shell: 'profile'`).
// - A chat's first command starts from `initialShellState`: the one place that says where, and later with what.
// - The answer never carries the HPC password: the shell takes it out of the output before it gets here.
// - Each request is told to `HpcRunOptions.record`, with how it went and never with its output: where the list of
//   what the agent did is written from.

import { createHash } from 'node:crypto'

import type { HpcCluster } from './hpc-cluster'
import type { HpcShell, HpcShellOutcome, HpcShellStart } from './hpc-shell'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'

/** The longest command taken, in bytes. With the driver it must fit one argument of the login node (128 KiB). */
export const HPC_RUN_MAX_COMMAND_BYTES = 64 * 1024

/** The longest chat id taken. */
const MAX_CHAT_LENGTH = 256

/** The longest a request waits for a command, in seconds; and how long it waits when it does not say. */
export const HPC_RUN_MAX_WAIT_SECONDS = 300
export const HPC_RUN_WAIT_SECONDS = 120

/** Room in the request's deadline beside the longest wait: the sign-in, and the answer. */
const DEADLINE_ROOM_MS = 45_000

export type HpcRunAction = 'interrupt' | 'run' | 'wait'

/** Whether a command may run: yes, or no with a stable word and the text the agent is told. */
export type HpcCommandVerdict = { allow: false; code: string; message: string } | { allow: true }

/** Decides whether a command may run. `chat` is null for a request that named none. */
export type HpcCommandCheck = (command: string, chat: null | string) => HpcCommandVerdict

/** What is said of one request: what was asked and how it went. Never the output. */
export interface HpcRunRecord {
  action: HpcRunAction
  chat: null | string
  /** Null for `wait` and `interrupt`: they name no command. */
  command: null | string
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
  /** The room beside the longest wait, in ms (tests). */
  deadlineRoomMs?: number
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
      /** Only with `running`: how long the command has run. */
      elapsed_seconds?: number
      exit_code: null | number
      output: string
      shell: 'chat' | 'profile'
      status: 'cut_off' | 'done' | 'interrupted' | 'running'
      truncated: boolean
    }
  | { code: string; message: string; status: 'refused' }
  | { project_folder: string; status: 'start_folder_missing' }
  | { status: 'busy' | 'connection_lost' | 'failed_to_start' | 'no_command' | 'too_many' }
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

interface Request {
  action: HpcRunAction
  chat: null | string
  /** Empty for `wait` and `interrupt`. */
  command: string
  waitMs: number
}

const ACTIONS: readonly string[] = ['interrupt', 'run', 'wait']

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(args: Record<string, unknown>): Request {
  const action = args.action ?? 'run'
  const command = typeof args.command === 'string' ? args.command : ''
  const chat = args.chat ?? null
  const seconds = args.wait_seconds ?? HPC_RUN_WAIT_SECONDS

  const usable =
    typeof action === 'string' &&
    ACTIONS.includes(action) &&
    (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    typeof seconds === 'number' &&
    seconds >= 0 &&
    seconds <= HPC_RUN_MAX_WAIT_SECONDS &&
    // `run` names a command; the other two are about the one that is there, and name none.
    (action === 'run'
      ? command.trim() !== '' && !command.includes('\0') && Buffer.byteLength(command) <= HPC_RUN_MAX_COMMAND_BYTES
      : args.command === undefined)

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    action: action as HpcRunAction,
    chat: typeof chat === 'string' && chat !== '' ? chat : null,
    command,
    waitMs: (seconds as number) * 1000
  }
}

/** What the plugin is answered for how a command went. `left` has no answer: nobody is there to hear it. */
function answer(outcome: HpcShellOutcome, shell: 'chat' | 'profile', folder: string): HpcRunResult {
  switch (outcome.status) {
    case 'cut_off':

    case 'done':

    case 'interrupted':

    case 'running':
      return {
        binary: outcome.binary,
        dropped_bytes: outcome.droppedBytes,
        ...(outcome.status === 'running' ? { elapsed_seconds: Math.round(outcome.elapsedMs / 1000) } : {}),
        exit_code: 'exitCode' in outcome ? outcome.exitCode : null,
        output: outcome.output,
        shell,
        status: outcome.status,
        truncated: outcome.truncated
      }

    case 'left':
      throw new HpcSocketError('timeout')

    case 'start_folder_missing':
      return { project_folder: folder, status: outcome.status }

    default:
      return { status: outcome.status }
  }
}

export function hpcRunOp(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly' | 'state'>,
  shell: Pick<HpcShell, 'interrupt' | 'run' | 'wait'>,
  options: HpcRunOptions
): HpcSocketOp {
  const check = options.check ?? allowEveryCommand
  const keyOf = (chat: null | string) => (chat ? hpcShellKey('chat', chat) : hpcShellKey('profile', options.athenaDir))

  /** Start a command, once it passed the check and main is signed in. */
  const start = async (request: Request, signal: AbortSignal): Promise<HpcRunResult> => {
    const verdict = check(request.command, request.chat)

    if (verdict.allow === false) {
      return { code: verdict.code, message: verdict.message, status: 'refused' }
    }

    const failure = await cluster.signInQuietly()
    const client = cluster.client
    const first = failure === 'not_configured' ? null : initialShellState(cluster.state().settings)

    if (!first) {
      return { status: 'not_configured' }
    }

    if (failure || !client) {
      return { status: statusOf(failure ?? 'unreachable') }
    }

    const outcome = await shell.run({
      client,
      command: request.command,
      cpuSeconds: options.cpuSeconds ?? 0,
      key: keyOf(request.chat),
      nice: options.nice ?? false,
      signal,
      start: first,
      waitMs: request.waitMs
    })

    return answer(outcome, request.chat ? 'chat' : 'profile', first.folder)
  }

  const act = async (request: Request, signal: AbortSignal): Promise<HpcRunResult> => {
    if (request.action === 'run') {
      return start(request, signal)
    }

    const outcome =
      request.action === 'wait'
        ? await shell.wait(keyOf(request.chat), request.waitMs, signal)
        : await shell.interrupt(keyOf(request.chat), signal)

    return answer(outcome, request.chat ? 'chat' : 'profile', '')
  }

  return {
    deadlineMs: HPC_RUN_MAX_WAIT_SECONDS * 1000 + (options.deadlineRoomMs ?? DEADLINE_ROOM_MS),
    run: async (args, { signal }) => {
      const request = readArgs(args)

      const told = (outcome: string, exitCode: null | number = null) =>
        options.record?.({
          action: request.action,
          chat: request.chat,
          command: request.action === 'run' ? request.command : null,
          exitCode,
          outcome
        })

      try {
        const result = await act(request, signal)

        told(
          result.status === 'refused' ? `refused:${result.code}` : result.status,
          'exit_code' in result ? result.exit_code : null
        )

        return result
      } catch (error) {
        // Whoever asked left while the command ran. It goes on: a later `wait` tells how it ended.
        told('left')
        throw error
      }
    }
  }
}
