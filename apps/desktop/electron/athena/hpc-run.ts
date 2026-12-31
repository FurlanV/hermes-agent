// Athena HPC cluster (F19 slices 17, 18, 19 and 21): the `run` operation of the local socket (hpc-socket.ts), which is what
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
// - Every command passes `check` before it runs (`HpcRunOptions.check`), and before anything else is done: main
//   refuses the few commands of hpc-deny-list.ts (slice 21) with `refused`, the rule's word, the program and one
//   sentence. Nothing is sent to the login node for a refused command. The plugin is no part of this: a request
//   written straight to the socket is refused the same.
// - A chat is named by the id the plugin sends (hermes's session id). On the cluster it is only ever a hash of it
//   (`hpcShellKey`). A request with no chat id uses one shell for the whole Profile, and the answer says so
//   (`shell: 'profile'`).
// - A chat runs nothing before the user accepted its session (slice 19, hpc-agent-session.ts): until then the
//   answer is `session_required`, and the agent proposes one with `hpc_session`. The session says where the chat's
//   shell starts and with what (`HpcRunSessions.prepare`); a session whose environment setup failed is told once,
//   as `session_setup_failed`, before the chat's next command runs.
// - The answer never carries the HPC password: the shell takes it out of the output before it gets here.
// - The user can stop a chat's command in the Athena window (F20 slice 08, hpc-view-sessions.ts): the answer is then
//   `interrupted` with `by: 'user'`. And they can end the chat's session there: the chat's next request that needs
//   one is answered `session_required` with `ended_by: 'user'`, once (`hpcToldEnded` in hpc-agent-session.ts).
// - In a chat of a project (F39 slice 05) Slurm is off for the command: a script that calls `sbatch` fails with a line
//   that names `hpc_submit`, and `squeue` and the like work (hpc-slurm-off.ts).
// - Each request is told to `HpcRunOptions.record`, with how it went and never with its output: where the list of
//   what the agent did is written from.

import { createHash } from 'node:crypto'

import type { Client } from 'ssh2'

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

/**
 * Whether a command may run: yes, or no with the rule's stable word, the text the agent is told, and the program
 * that was refused when the rule is about one.
 */
export type HpcCommandVerdict =
  { allow: false; code: string; message: string; program?: null | string } | { allow: true }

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

/**
 * A chat's shell, ready for a command (`start`: what its first command starts from), or the answer the command
 * gets instead:
 * - `session_required`: the user accepted no session for this chat;
 * - `session_setup_failed`: the session's environment setup failed (`exit_code`: null when it ran out of time).
 *   Told once: the chat's next command runs;
 * - `start_folder_missing`: the session's working directory cannot be entered;
 * - `busy`, `connection_lost`, `failed_to_start`, `too_many`: as for a command (hpc-shell.ts), met while the shell
 *   was being started from the session.
 */
export type HpcShellReady =
  | { exit_code: null | number; output: string; status: 'session_setup_failed' }
  | { start: HpcShellStart }
  | { status: 'busy' | 'connection_lost' | 'failed_to_start' | 'session_required' | 'too_many' }
  | { status: 'start_folder_missing'; working_directory: string }

/** The sessions the user accepted (hpc-agent-session.ts), as the `run` operation asks them. */
export interface HpcRunSessions {
  /** Whether the chat (by the key of its shell) has an accepted session. Asked before anything else is done. */
  accepted: (key: string) => boolean
  /** Start the chat's shell from its session if that is still to do, and answer what its commands start from. */
  prepare: (key: string, client: Client) => Promise<HpcShellReady>
  /**
   * Whether the user ended the chat's session in the Athena window and its agent was not told yet (F20 slice 08).
   * Asking is telling: it answers true once. `moved`: it is over because the chat is in another project (F39 slice 05).
   */
  toldEnded?: (key: string) => 'moved' | boolean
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
  /** The sessions the user accepted: no chat runs a command without one. */
  sessions: HpcRunSessions
  /** Whether Slurm is off for a chat's commands: it is in a project (F39 slice 05). Default: for none. */
  slurmOff?: (chat: null | string) => boolean
}

/** The `result` of a `run` request. */
export type HpcRunResult =
  | {
      binary: boolean
      /** Only with `interrupted`, and only `user`: the user stopped the command in the Athena window. */
      by?: 'user'
      dropped_bytes: number
      /** Only with `running`: how long the command has run. */
      elapsed_seconds?: number
      exit_code: null | number
      output: string
      shell: 'chat' | 'profile'
      status: 'cut_off' | 'done' | 'interrupted' | 'running'
      truncated: boolean
    }
  | { code: string; message: string; program: null | string; status: 'refused' }
  | { exit_code: null | number; output: string; status: 'session_setup_failed' }
  /**
   * `ended_by`: the chat had a session, and the user ended it in the Athena window, or the chat is in another project
   * now (`moved`). Said once.
   */
  | { ended_by?: 'moved' | 'user'; status: 'session_required' }
  | { status: 'busy' | 'connection_lost' | 'failed_to_start' | 'no_command' | 'too_many' }
  | { status: 'start_folder_missing'; working_directory: string }
  | { status: Exclude<HpcStatusWord, 'connected'> }

const allowEveryCommand: HpcCommandCheck = () => ({ allow: true })

/** The name of a chat's shell on the cluster: a hash, so the chat's id is not written there. */
export const hpcShellKey = (kind: 'chat' | 'profile' | 'ticket', name: string): string =>
  createHash('sha256').update(`athena-hpc-shell:${kind}:${name}`).digest('hex').slice(0, 32)

/**
 * The key of a request's shell, and of its session: the chat's, or the one of the whole Profile for a request that
 * named no chat. `athenaDir` (`$HERMES_HOME/athena`) names the Profile.
 */
export const hpcChatKey = (athenaDir: string, chat: null | string): string =>
  chat ? hpcShellKey('chat', chat) : hpcShellKey('profile', athenaDir)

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
        ...(outcome.status === 'interrupted' && outcome.by ? { by: outcome.by } : {}),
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
      return { status: outcome.status, working_directory: folder }

    default:
      return { status: outcome.status }
  }
}

export function hpcRunOp(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>,
  shell: Pick<HpcShell, 'interrupt' | 'run' | 'wait'>,
  options: HpcRunOptions
): HpcSocketOp {
  const check = options.check ?? allowEveryCommand
  const keyOf = (chat: null | string) => hpcChatKey(options.athenaDir, chat)

  /** Start a command, once it passed the check and main is signed in. */
  const start = async (request: Request, signal: AbortSignal): Promise<HpcRunResult> => {
    const verdict = check(request.command, request.chat)

    if (verdict.allow === false) {
      return { code: verdict.code, message: verdict.message, program: verdict.program ?? null, status: 'refused' }
    }

    const failure = await cluster.signInQuietly()
    const client = cluster.client
    const key = keyOf(request.chat)

    if (failure === 'not_configured') {
      return { status: 'not_configured' }
    }

    // Asked before the connection: a chat with no session is told to propose one, whatever else is wrong.
    if (!options.sessions.accepted(key)) {
      const ended = options.sessions.toldEnded?.(key)

      return ended
        ? { ended_by: ended === 'moved' ? ended : 'user', status: 'session_required' }
        : { status: 'session_required' }
    }

    if (failure || !client) {
      return { status: statusOf(failure ?? 'unreachable') }
    }

    const ready = await options.sessions.prepare(key, client)

    if (!('start' in ready)) {
      return ready
    }

    const outcome = await shell.run({
      chat: request.chat,
      client,
      command: request.command,
      cpuSeconds: options.cpuSeconds ?? 0,
      key,
      nice: options.nice ?? false,
      signal,
      slurmOff: options.slurmOff?.(request.chat) ?? false,
      start: ready.start,
      waitMs: request.waitMs
    })

    return answer(outcome, request.chat ? 'chat' : 'profile', ready.start.folder)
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
