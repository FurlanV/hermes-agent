// Athena HPC cluster (F19 slice 17): the agent's shell on the login node, as Electron main runs it.
//
// To the agent each chat has one shell whose directory, variables, functions and aliases carry from one command to
// the next. Main runs each command as its own `exec` channel (no terminal) on the cluster's SSH connection, through
// the driver of hpc-shell-driver.ts, which keeps what carries in a state file on the cluster. So nothing here
// outlives a command: a dropped connection, another login node or a restart of the app lose no state.
//
// - One command per chat at a time: a second one while the first runs is answered `busy`. Chats do not wait for
//   each other; each command has a channel of its own. A login host that refuses one more channel (OpenSSH allows
//   10 sessions a connection by default) is answered `too_many`.
// - The output is read as it comes, with the driver's two lines found in it and the HPC password taken out
//   (hpc-shell-output.ts, hpc-scrub.ts), and kept up to a limit.
// - The command's input stays open as the control line: closing the channel is what hangs the command up. That is
//   what happens to a command that is still running at the time limit, when whoever asked for it left, when the
//   connection drops (`cut_off`: it may or may not have finished) and when the app quits (`stop`).
// - State folders no command touched for 30 days are removed, once per connection, beside the first command on it.
//   A failure there is nobody's problem.
//
// What may run is not decided here: the `run` operation (hpc-run.ts) checks the command first.

import { randomBytes } from 'node:crypto'

import type { Client, ClientChannel } from 'ssh2'

import { hpcExec, shellQuote } from './hpc-exec'
import type { HpcScrubber } from './hpc-scrub'
import { HPC_SHELL_STATE_ROOT, hpcShellCommandLine } from './hpc-shell-driver'
import { HpcOutputCollector, type HpcOutputLimits, type HpcOutputSlice, HpcShellReader } from './hpc-shell-output'

export interface HpcShellTimings {
  /** How long a channel that was closed here is given to say so. */
  closeMs: number
  /** How long a command may run. Past it the command is hung up and the answer is `timed_out`. */
  limitMs: number
  /** How long the removal of old state folders may take. */
  pruneTimeoutMs: number
}

export const HPC_SHELL_TIMINGS: HpcShellTimings = Object.freeze({
  closeMs: 2000,
  limitMs: 300_000,
  pruneTimeoutMs: 30_000
})

/** The start and the end of a command's output that are passed on. Together well under the socket's line limit. */
export const HPC_SHELL_OUTPUT_LIMITS: HpcOutputLimits = Object.freeze({
  headBytes: 32 * 1024,
  tailBytes: 32 * 1024
})

/** A state folder no command touched for this many days is removed. */
export const HPC_SHELL_STATE_DAYS = 30

export interface HpcShellOptions {
  limits?: Partial<HpcOutputLimits>
  /** A filter for one command's output that takes the HPC password out (`HpcCluster.scrubber`). */
  scrubber: () => HpcScrubber
  timings?: Partial<HpcShellTimings>
}

/** What a chat's first command starts from. Built in one place: hpc-run.ts `initialShellState`. */
export interface HpcShellStart {
  /** The folder the command starts in. */
  folder: string
}

export interface HpcShellRun {
  /** The live connection to the login host. */
  client: Client
  command: string
  /** CPU seconds each process of the command may use; 0 for no limit. */
  cpuSeconds: number
  /** Names the chat on the cluster (hex): its state folder, and the one command it may run at a time. */
  key: string
  /** Whether the command runs at the lowest priority. */
  nice: boolean
  /** Aborts when whoever asked for the command left. */
  signal: AbortSignal
  start: HpcShellStart
}

/**
 * How a command went:
 * - `done`: it ended, with this exit code;
 * - `timed_out`: it was still running at the time limit and was hung up;
 * - `abandoned`: whoever asked for it left while it ran, and it was hung up;
 * - `cut_off`: the connection went while it ran. It may or may not have finished;
 * - `busy`: a command of this chat is still running, so this one was not started;
 * - `too_many`: the login host refused one more channel;
 * - `connection_lost`: the connection went before the command could be started;
 * - `start_folder_missing`: the folder a chat's first command starts in cannot be entered. Nothing ran;
 * - `failed_to_start`: the driver did not start (no `bash` or `base64` on the login node, a home that cannot be
 *   written). Nothing ran.
 */
export type HpcShellOutcome =
  | ({ exitCode: number; status: 'done' } & HpcOutputSlice)
  | ({ status: 'cut_off' | 'timed_out' } & HpcOutputSlice)
  | { status: 'abandoned' | 'busy' | 'connection_lost' | 'failed_to_start' | 'start_folder_missing' | 'too_many' }

/** How the channel of a command ended: the driver's end line, or the channel closing without one. */
type End = { closed: 'cut' | 'not_started' } | { word: string }

/** One command on its channel. */
class ShellCommand {
  readonly collector: HpcOutputCollector
  readonly ended: Promise<End>
  private channel: ClientChannel | null = null
  private readonly reader: HpcShellReader
  private settle!: (end: End) => void
  private over = false
  /** The driver's own process ended: with no end line, it never got as far as the command. */
  private exited = false

  constructor(
    token: string,
    limits: HpcOutputLimits,
    private readonly scrubber: HpcScrubber
  ) {
    this.collector = new HpcOutputCollector(limits)
    this.ended = new Promise(resolve => {
      this.settle = resolve
    })
    this.reader = new HpcShellReader(
      token,
      bytes => this.collector.add(this.scrubber.push(bytes)),
      word => this.finish({ word })
    )
  }

  attach(channel: ClientChannel): void {
    this.channel = channel
    channel.on('data', (chunk: Buffer) => this.reader.push(chunk))
    // The driver's own messages (bash's notes on a job that was signalled): not the command's output.
    channel.stderr.resume()
    channel.on('exit', () => {
      this.exited = true
    })
    channel.on('close', () => {
      this.reader.close()
      this.finish({ closed: this.reader.begun || !this.exited ? 'cut' : 'not_started' })
    })
  }

  /** Close the channel. On the login host that ends the control line, and the driver hangs the command up. */
  hangUp(): void {
    this.channel?.close()
  }

  private finish(end: End): void {
    if (this.over) {
      return
    }

    this.over = true
    this.collector.add(this.scrubber.end())
    // After the end line nothing is the command's: a background child may hold the output open for hours.
    this.hangUp()
    this.settle(end)
  }
}

const DRIVER_WORDS: Readonly<Record<string, 'failed_to_start' | 'start_folder_missing'>> = {
  nodir: 'start_folder_missing',
  nostate: 'failed_to_start'
}

export class HpcShell {
  private readonly limits: HpcOutputLimits
  private readonly timings: HpcShellTimings
  /** The command each chat is running, by the chat's key. */
  private readonly running = new Map<string, ShellCommand>()
  /** The connections old state folders were already removed on. */
  private readonly pruned = new WeakSet<Client>()

  constructor(private readonly options: HpcShellOptions) {
    this.limits = { ...HPC_SHELL_OUTPUT_LIMITS, ...options.limits }
    this.timings = { ...HPC_SHELL_TIMINGS, ...options.timings }
  }

  /** Run one command of a chat's shell and answer how it went. Never rejects. */
  async run(run: HpcShellRun): Promise<HpcShellOutcome> {
    if (this.running.has(run.key)) {
      return { status: 'busy' }
    }

    const token = randomBytes(16).toString('hex')
    const command = new ShellCommand(token, this.limits, this.options.scrubber())

    this.running.set(run.key, command)

    try {
      const line = hpcShellCommandLine({
        command: run.command,
        cpuSeconds: run.cpuSeconds,
        folder: run.start.folder,
        key: run.key,
        nice: run.nice,
        token
      })

      const refused = await this.open(run.client, line, command)

      if (refused) {
        return { status: refused }
      }

      this.prune(run.client, run.key)

      const end = await this.wait(command, run.signal)

      if (end === 'left') {
        command.hangUp()

        return { status: 'abandoned' }
      }

      if (end === 'limit') {
        command.hangUp()
        // The channel closes at once on a live connection: what the command printed last is then in the answer.
        await Promise.race([command.ended, new Promise(resolve => setTimeout(resolve, this.timings.closeMs))])

        return { ...command.collector.take(true), status: 'timed_out' }
      }

      return this.outcome(end, command)
    } finally {
      this.running.delete(run.key)
    }
  }

  /** The app quits: every command that is running is hung up. */
  stop(): void {
    for (const command of this.running.values()) {
      command.hangUp()
    }
  }

  /** Open the command's channel. Answers why it could not be opened, or null when it is open. */
  private open(client: Client, line: string, command: ShellCommand): Promise<'connection_lost' | 'too_many' | null> {
    return new Promise(resolve => {
      try {
        client.exec(line, (error, channel) => {
          if (error) {
            // A refusal of the login host's carries its reason; anything else is the connection.
            resolve(typeof (error as { reason?: unknown }).reason === 'number' ? 'too_many' : 'connection_lost')

            return
          }

          command.attach(channel)
          resolve(null)
        })
      } catch {
        resolve('connection_lost')
      }
    })
  }

  /** The command's end, or what came first: the time limit, or whoever asked leaving. */
  private wait(command: ShellCommand, signal: AbortSignal): Promise<'left' | 'limit' | End> {
    return new Promise(resolve => {
      const settle = (how: 'left' | 'limit' | End) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', left)
        resolve(how)
      }

      const left = () => settle('left')
      const timer = setTimeout(() => settle('limit'), this.timings.limitMs)

      signal.addEventListener('abort', left)
      void command.ended.then(settle)

      if (signal.aborted) {
        left()
      }
    })
  }

  private outcome(end: End, command: ShellCommand): HpcShellOutcome {
    if ('closed' in end) {
      return end.closed === 'cut'
        ? { ...command.collector.take(true), status: 'cut_off' }
        : { status: 'failed_to_start' }
    }

    if (/^\d{1,3}$/.test(end.word)) {
      return { ...command.collector.take(true), exitCode: Number(end.word), status: 'done' }
    }

    return { status: DRIVER_WORDS[end.word] ?? 'failed_to_start' }
  }

  /** Remove the state folders no command touched for a long time: once per connection, never this chat's. */
  private prune(client: Client, key: string): void {
    if (this.pruned.has(client)) {
      return
    }

    this.pruned.add(client)

    const script =
      `find "$HOME/${HPC_SHELL_STATE_ROOT}" -mindepth 1 -maxdepth 1 -type d ! -name ${key} ` +
      `-mtime +${HPC_SHELL_STATE_DAYS} -exec rm -rf {} +`

    // Housekeeping: whatever goes wrong with it, the command it runs beside is not touched.
    void hpcExec(client, `sh -c ${shellQuote(script)}`, { timeoutMs: this.timings.pruneTimeoutMs }).catch(() => {})
  }
}
