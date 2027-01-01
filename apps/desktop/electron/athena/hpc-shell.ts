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
// - A request does not wait for ever (slice 18): hermes ends a tool call after 420 s. `run` waits for the time it
//   is given and then answers `running` with the output so far. The command goes on, on its open channel, and its
//   output is still collected (up to the limit). `wait` waits again and answers with what came since, or with how
//   the command ended; `interrupt` signals the command's process group (INT, then TERM, then KILL, each after a
//   pause) and answers how it ended. How a command ended is kept until it is read once, for a bounded time.
// - Whoever asked leaving (the plugin closed its connection: hermes cancelled the tool call) stops the waiting and
//   nothing else. What ends a command from here: `interrupt`, and the channel closing, which the driver takes as a
//   hang-up. The channel closes when the connection drops (`cut_off`: the command may or may not have finished)
//   and when the app quits, the cluster's tools are turned off or the user pauses the agent's cluster access
//   (`stop`). While access is paused (`HpcShellOptions.paused`, slice 36) nothing is started either: a command or a
//   reset that got this far is answered as a connection that went.
// - What a window is shown (F20 slice 08, hpc-view-sessions.ts): each command keeps its own text, with the HPC
//   password taken out, and when it started (`running`, `runningCommands`), and listeners are told when one starts
//   or ends (`onChange`). The user can stop a chat's command from the window (`interruptByUser`): whoever waits for
//   it, or reads how it ended, is answered `interrupted` with `by: 'user'`. And the user ending a chat's session
//   there resets its shell while the agent's access is paused (`reset` with `own`).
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
  /** How long a command has to end after INT, before it is sent TERM. */
  interruptMs: number
  /** How long how a command ended is kept for a `wait` that never comes. */
  keepMs: number
  /** How long a command has to end after KILL, before its channel is closed. */
  killMs: number
  /** How long the removal of old state folders may take. */
  pruneTimeoutMs: number
  /** How long a command has to end after TERM, before it is sent KILL. */
  terminateMs: number
}

export const HPC_SHELL_TIMINGS: HpcShellTimings = Object.freeze({
  closeMs: 2000,
  interruptMs: 2000,
  keepMs: 15 * 60_000,
  killMs: 5000,
  pruneTimeoutMs: 30_000,
  terminateMs: 3000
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
  /** Whether the user has paused the agent's cluster access: nothing is started while they have (default: never). */
  paused?: () => boolean
  /** A filter for one command's output that takes the HPC password out (`HpcCluster.scrubber`). */
  scrubber: () => HpcScrubber
  timings?: Partial<HpcShellTimings>
}

/** What a chat's first command starts from: the chat's accepted session says (hpc-agent-session.ts). */
export interface HpcShellStart {
  /** The folder the command starts in. */
  folder: string
}

export interface HpcShellRun {
  /**
   * Hermes's id of the chat the command is run for; null for the Profile's shell. Kept in memory with the command,
   * for the windows (`runningCommands`). It is never sent to the cluster.
   */
  chat?: null | string
  /** The live connection to the login host. */
  client: Client
  command: string
  /** CPU seconds each process of the command may use; 0 for no limit. */
  cpuSeconds: number
  /** Names the chat on the cluster (hex): its state folder, and the one command it may run at a time. */
  key: string
  /** Whether the command runs at the lowest priority. */
  nice: boolean
  /** Aborts when whoever asked for the command left: the waiting stops, the command goes on. */
  signal: AbortSignal
  /** Whether Slurm is off for the command: the agent's own, in a chat of a project (F39 slice 05, hpc-slurm-off.ts). */
  slurmOff?: boolean
  start: HpcShellStart
  /** Main's own part, after the command and outside the chat's shell (hpc-shell-driver.ts). */
  then?: string
  /** How long to wait for the command to end before answering `running`. */
  waitMs: number
}

/**
 * How a command went, or goes:
 * - `done`: it ended, with this exit code;
 * - `running`: it has not ended yet. The output is what came since the last answer;
 * - `interrupted`: it was interrupted, and ended with this exit code (null: it did not end when killed, and its
 *   channel was closed);
 * - `cut_off`: the connection went while it ran. It may or may not have finished;
 * - `busy`: a command of this chat is still running, so this one was not started;
 * - `no_command`: this chat has no command running and no ended one to tell of;
 * - `too_many`: the login host refused one more channel;
 * - `connection_lost`: the connection went before the command could be started;
 * - `start_folder_missing`: the folder a chat's first command starts in cannot be entered. Nothing ran;
 * - `failed_to_start`: the driver did not start (no `bash` or `base64` on the login node, a home that cannot be
 *   written). Nothing ran;
 * - `left`: whoever asked left before there was an answer. The command, if one runs, goes on.
 */
export type HpcShellOutcome =
  | ({ elapsedMs: number; status: 'running' } & HpcOutputSlice)
  /** `by: 'user'`: the user stopped it in the Athena window; without it, whoever asked over the socket did. */
  | ({ by?: 'user'; exitCode: null | number; status: 'interrupted' } & HpcOutputSlice)
  | ({ exitCode: number; status: 'done' } & HpcOutputSlice)
  | ({ status: 'cut_off' } & HpcOutputSlice)
  | {
      status:
        'busy' | 'connection_lost' | 'failed_to_start' | 'left' | 'no_command' | 'start_folder_missing' | 'too_many'
    }

/** How the channel of a command ended: the driver's end line, or the channel closing without one. */
type End = { closed: 'cut' | 'not_started' } | { word: string }

type Pauses = Pick<HpcShellTimings, 'interruptMs' | 'killMs' | 'terminateMs'>

/** A command that runs, as a window is shown it. */
export interface HpcRunningCommand {
  /** When it was started (ms since the epoch). */
  startedAt: number
  /** The command's own text, with the HPC password taken out. */
  text: string
}

/** One command on its channel. */
class ShellCommand {
  readonly collector: HpcOutputCollector
  /** Resolves when the command is over, with how. */
  readonly ended: Promise<End>
  readonly startedAt = Date.now()
  /** How the command ended; null while it runs. */
  end: End | null = null
  /** An interrupt was asked for. */
  interrupted = false
  /** The interrupt was the user's, in the Athena window. */
  byUser = false
  /** Forgets how the command ended, when nobody came to read it. */
  forgetting: ReturnType<typeof setTimeout> | undefined
  private channel: ClientChannel | null = null
  private readonly reader: HpcShellReader
  private settle!: (end: End) => void
  /** The driver's own process ended: with no end line, it never got as far as the command. */
  private exited = false
  /** The next step of an interrupt that is under way. */
  private escalation: ReturnType<typeof setTimeout> | undefined

  /** The command's own text, with the HPC password taken out. */
  readonly text: string

  constructor(
    token: string,
    limits: HpcOutputLimits,
    private readonly scrubber: HpcScrubber,
    text: string,
    /** Hermes's id of the chat; null for the Profile's shell; undefined when whoever started it did not say. */
    readonly chat?: null | string
  ) {
    this.text = scrubber.text(text)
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

  /**
   * Stop the command: INT to its process group, as Ctrl-C does; TERM if it is still there after a pause; then
   * KILL, which nothing can ignore; and the channel closed if even that brought no end line. Asked twice, the
   * steps go on as they were.
   */
  interrupt(pauses: Pauses): void {
    if (this.interrupted || this.end) {
      return
    }

    this.interrupted = true

    const steps: [string, number][] = [
      ['INT', pauses.interruptMs],
      ['TERM', pauses.terminateMs],
      ['KILL', pauses.killMs]
    ]

    const next = () => {
      const step = steps.shift()

      if (!step) {
        this.hangUp()

        return
      }

      this.channel?.write(`${step[0]}\n`)
      this.escalation = setTimeout(next, step[1])
    }

    next()
  }

  /** Close the channel. On the login host that ends the control line, and the driver hangs the command up. */
  hangUp(): void {
    this.channel?.close()
  }

  private finish(end: End): void {
    if (this.end) {
      return
    }

    this.end = end
    clearTimeout(this.escalation)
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
  /** Each chat's command, by the chat's key: the one that runs, or the one that ended and was not read yet. */
  private readonly commands = new Map<string, ShellCommand>()
  /** The connections old state folders were already removed on. */
  private readonly pruned = new WeakSet<Client>()
  /** Told when a command starts or ends. */
  private readonly listeners = new Set<() => void>()

  constructor(private readonly options: HpcShellOptions) {
    this.limits = { ...HPC_SHELL_OUTPUT_LIMITS, ...options.limits }
    this.timings = { ...HPC_SHELL_TIMINGS, ...options.timings }
  }

  /**
   * Start one command of a chat's shell and wait for it, for `waitMs`: answers how it went, or `running`. Never
   * rejects.
   */
  async run(run: HpcShellRun): Promise<HpcShellOutcome> {
    const before = this.commands.get(run.key)

    if (this.options.paused?.()) {
      return { status: 'connection_lost' }
    }

    if (before && !before.end) {
      return { status: 'busy' }
    }

    // How the command before ended was never read: starting the next one is saying it is not wanted.
    clearTimeout(before?.forgetting)

    const token = randomBytes(16).toString('hex')
    const command = new ShellCommand(token, this.limits, this.options.scrubber(), run.command, run.chat)

    this.commands.set(run.key, command)

    const line = hpcShellCommandLine({
      command: run.command,
      cpuSeconds: run.cpuSeconds,
      folder: run.start.folder,
      key: run.key,
      nice: run.nice,
      slurmOff: run.slurmOff,
      then: run.then,
      token
    })

    const refused = await this.open(run.client, line, command)

    if (refused) {
      this.forget(run.key, command)

      return { status: refused }
    }

    this.changed()
    void command.ended.then(() => this.changed())

    if (this.options.paused?.()) {
      // The switch was turned while the channel was being opened: the command is hung up like the others.
      command.hangUp()
    }

    void command.ended.then(() => {
      command.forgetting = setTimeout(() => this.forget(run.key, command), this.timings.keepMs)
      command.forgetting.unref?.()
    })
    this.prune(run.client, run.key)

    return this.follow(run.key, command, run.waitMs, run.signal)
  }

  /** Wait again for a chat's command: what it printed since the last answer and `running`, or how it ended. */
  wait(key: string, waitMs: number, signal: AbortSignal): Promise<HpcShellOutcome> {
    const command = this.commands.get(key)

    return command ? this.follow(key, command, waitMs, signal) : Promise.resolve({ status: 'no_command' })
  }

  /** Interrupt a chat's command and answer how it ended. One that had ended already is answered as it ended. */
  interrupt(key: string, signal: AbortSignal): Promise<HpcShellOutcome> {
    const command = this.commands.get(key)

    if (!command) {
      return Promise.resolve({ status: 'no_command' })
    }

    command.interrupt(this.timings)

    const { closeMs, interruptMs, killMs, terminateMs } = this.timings

    return this.follow(key, command, interruptMs + terminateMs + killMs + closeMs, signal)
  }

  /** The chat's command that runs now; null when none does. */
  running(key: string): HpcRunningCommand | null {
    const command = this.commands.get(key)

    return command && !command.end ? { startedAt: command.startedAt, text: command.text } : null
  }

  /** Every command that runs now, with the key of its chat, and the chat's id when whoever started it said. */
  runningCommands(): ({ chat: null | string | undefined; key: string } & HpcRunningCommand)[] {
    return [...this.commands]
      .filter(([, command]) => !command.end)
      .map(([key, command]) => ({ chat: command.chat, key, startedAt: command.startedAt, text: command.text }))
  }

  /**
   * The user stops a chat's command in the Athena window. Answers whether one was running. It takes nothing of the
   * output: whoever waits for the command (the agent's `hpc_run`), or reads how it ended later, is answered
   * `interrupted` with `by: 'user'`. Not stopped by the pause: it starts nothing.
   */
  interruptByUser(key: string): boolean {
    const command = this.commands.get(key)

    if (!command || command.end) {
      return false
    }

    if (!command.interrupted) {
      command.byUser = true
    }

    command.interrupt(this.timings)

    return true
  }

  /**
   * Resolves when the chat has no running command: at once when none runs, else when the one that runs ends, or
   * after the longest an interrupt takes. Answers whether none runs then.
   */
  async idle(key: string): Promise<boolean> {
    const command = this.commands.get(key)

    if (!command || command.end) {
      return true
    }

    const { closeMs, interruptMs, killMs, terminateMs } = this.timings
    let timer: ReturnType<typeof setTimeout> | undefined

    await Promise.race([
      command.ended,
      new Promise(resolve => {
        timer = setTimeout(resolve, interruptMs + terminateMs + killMs + closeMs)
      })
    ])
    clearTimeout(timer)

    return command.end !== null
  }

  /** Tell `listener` when a command starts or ends. Returns the removal. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A listener's failure is not the command's.
      }
    }
  }

  /**
   * Forget a chat's shell: its state on the cluster is removed, so the chat's next command is a first one. Not
   * while a command of the chat runs (`busy`): that command would write the state back when it ends. `own`: the
   * user's own act in the Athena window (ending a session), which the pause does not stop.
   */
  async reset(client: Client, key: string, how: { own?: boolean } = {}): Promise<'busy' | 'connection_lost' | 'ok'> {
    const before = this.commands.get(key)

    if (!/^[0-9a-f]+$/.test(key)) {
      throw new Error('not a shell key')
    }

    if (!how.own && this.options.paused?.()) {
      return 'connection_lost'
    }

    if (before && !before.end) {
      return 'busy'
    }

    if (before) {
      // How the command before ended was never read: it belonged to the shell that goes.
      this.forget(key, before)
    }

    try {
      const script = `rm -rf "$HOME/${HPC_SHELL_STATE_ROOT}/${key}"`
      const result = await hpcExec(client, `sh -c ${shellQuote(script)}`, { timeoutMs: this.timings.pruneTimeoutMs })

      return result.code === 0 ? 'ok' : 'connection_lost'
    } catch {
      return 'connection_lost'
    }
  }

  /**
   * The app quits, the cluster's tools are turned off, or the user paused the agent's cluster access: every command
   * that is running is hung up.
   */
  stop(): void {
    const had = this.commands.size > 0

    for (const [key, command] of this.commands) {
      command.hangUp()
      this.forget(key, command)
    }

    if (had) {
      this.changed()
    }
  }

  private forget(key: string, command: ShellCommand): void {
    clearTimeout(command.forgetting)

    if (this.commands.get(key) === command) {
      this.commands.delete(key)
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

  /** Wait for a command, for `waitMs` at most, and answer where it stands. How it ended is told once. */
  private async follow(
    key: string,
    command: ShellCommand,
    waitMs: number,
    signal: AbortSignal
  ): Promise<HpcShellOutcome> {
    const end = await new Promise<'left' | 'running' | End>(resolve => {
      const settle = (how: 'left' | 'running' | End) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', left)
        resolve(how)
      }

      const left = () => settle('left')
      const timer = setTimeout(() => settle('running'), waitMs)

      signal.addEventListener('abort', left)
      void command.ended.then(settle)

      if (signal.aborted) {
        left()
      }
    })

    if (end === 'left') {
      // Nothing is taken of the output: nobody is there to read it.
      return { status: 'left' }
    }

    if (end === 'running') {
      return { ...command.collector.take(false), elapsedMs: Date.now() - command.startedAt, status: 'running' }
    }

    this.forget(key, command)

    if ('closed' in end && end.closed === 'not_started') {
      return { status: 'failed_to_start' }
    }

    const code = 'word' in end && /^\d{1,3}$/.test(end.word) ? Number(end.word) : null

    if ('word' in end && code === null) {
      return { status: DRIVER_WORDS[end.word] ?? 'failed_to_start' }
    }

    const output = command.collector.take(true)

    if (command.interrupted) {
      return { ...output, ...(command.byUser ? { by: 'user' as const } : {}), exitCode: code, status: 'interrupted' }
    }

    return code === null ? { ...output, status: 'cut_off' } : { ...output, exitCode: code, status: 'done' }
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
