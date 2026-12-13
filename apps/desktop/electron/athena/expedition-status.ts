// Athena Expedition: what main knows of the connection with the saved key (F28 slice 13, design C "At launch").
//
// - At launch, once the app is ready (the secret store answers only then), main makes one status read with the saved
//   key: `POST /api/v2/auth/validate_key` (expedition-connection.ts), which names the key's user. With no saved key,
//   a key marked refused (`usableKey()` is null then), row F28 off or no workbench configured, nothing is sent.
// - A read the workbench answers with the user: connected, as that user.
// - A read the workbench refuses (`key_refused`, `no_audience`): the key is kept and marked refused (F28 decision
//   11), so it is not sent again until the user tests it or saves another. No read is tried again.
// - Any other end (unreachable off the VPN, a certificate, no answer, a page that is not the workbench, an error of
//   the workbench) keeps the key and tries the read again on a backoff (`EXPEDITION_STATUS_TIMINGS.backoffMs`, the
//   last step repeated), until it is connected, refused, the key goes, or there is no key or workbench to read with.
// - The user's own Test connection (expedition.ts) tells this what it found (`record`): its answer stands for a read.
//   Saving or removing a key forgets what was known (`forget`), and a read that was running or waiting is dropped.
// - The agent's `expedition_status` (slice 14, expedition-status-op.ts) asks for a read now (`readNow`) when nothing is
//   known or the last read failed: a read that is running is waited for, and one that waits for its backoff is made
//   at once.
// - Only the state is kept and told (`ExpeditionConnection`): never the key, and nothing the workbench said but the
//   user name. One log line per read, with a word.

import type { ExpeditionKeyCheck } from './expedition-connection'
import type { ExpeditionTarget } from './expedition-http'
import type { ExpeditionConnection, ExpeditionTestFailure } from './expedition-types'

export interface ExpeditionStatusTimings {
  /** The waits before each read tried again, the last one repeated. */
  backoffMs: readonly number[]
}

/** About half a minute first, then longer, to a quarter of an hour: a laptop off the VPN is not asked every second. */
export const EXPEDITION_STATUS_TIMINGS: ExpeditionStatusTimings = Object.freeze({
  backoffMs: Object.freeze([30_000, 60_000, 120_000, 300_000, 600_000, 900_000])
})

/** What the workbench answers of a key that is not the user's to use: kept and marked refused (decision 11). */
export const EXPEDITION_REFUSING: ReadonlySet<ExpeditionTestFailure> = new Set(['key_refused', 'no_audience'])

export interface ExpeditionStatusOptions {
  /** Ask the workbench about the key (`validateExpeditionKey`, with main's limits). */
  check: (target: ExpeditionTarget, key: string) => Promise<ExpeditionKeyCheck>
  /** The key Athena may send by itself: null with none, while it is refused, or while row F28 is off. */
  key: () => null | string
  log?: (line: string) => void
  /** The workbench refused the key: keep it, and send it no more. */
  markRefused: () => void
  /**
   * Told what a read or a test found, each time (slice 47 reads the user's key list while connected). Not told of
   * `checking`, nor of `forget`.
   */
  onConnection?: (connection: ExpeditionConnection | null) => void
  /** Tell the windows: called after each change this makes by itself. */
  onChange: () => void
  /** Where a read goes: null when no workbench is configured. */
  target: () => ExpeditionTarget | null
  timings?: Partial<ExpeditionStatusTimings>
}

export class ExpeditionStatus {
  private connection: ExpeditionConnection | null = null
  /** How many reads in a row ended neither connected nor refused. */
  private failures = 0
  /** Raised by each `forget`, `record` and `stop`: a read started before answers into nothing. */
  private generation = 0
  private timer: null | ReturnType<typeof setTimeout> = null
  /** The read that runs now (`readNow` waits for it). */
  private reading: null | Promise<void> = null
  private readonly backoffMs: readonly number[]
  private readonly log: (line: string) => void

  constructor(private readonly options: ExpeditionStatusOptions) {
    this.backoffMs = options.timings?.backoffMs ?? EXPEDITION_STATUS_TIMINGS.backoffMs
    this.log = options.log ?? (() => {})
  }

  /** What is known now; null before any read, after `forget`, and while the key is refused. */
  current(): ExpeditionConnection | null {
    return this.connection
  }

  /** The read at launch: one, with the saved key, and only with one. Answers when it ended (tests wait on it). */
  async atLaunch(): Promise<void> {
    await this.read()
  }

  /** Make one read now, if there is a key to read with and a workbench to read from. */
  read(): Promise<void> {
    const reading = this.readOnce().finally(() => {
      if (this.reading === reading) {
        this.reading = null
      }
    })

    this.reading = reading

    return reading
  }

  /**
   * The read that runs now, or a new one (slice 14: the agent's `expedition_status` asks for one when nothing is
   * known yet or the last read failed). A read that is running is waited for, not started again.
   */
  readNow(): Promise<void> {
    return this.reading ?? this.read()
  }

  private async readOnce(): Promise<void> {
    this.cancelRetry()
    const target = this.options.target()
    const key = this.options.key()

    if (target === null || key === null) {
      // Nothing to read with: nothing is sent, and what was said of a read no longer holds.
      const known = this.connection !== null
      this.settle(null)

      if (known) {
        this.options.onChange()
      }

      return
    }

    const generation = ++this.generation
    this.connection = { state: 'checking' }
    this.options.onChange()

    let outcome: ExpeditionKeyCheck

    try {
      outcome = await this.options.check(target, key)
    } catch {
      // An address that is not https: the config's never is.
      outcome = { failure: 'not_configured' }
    }

    if (generation !== this.generation) {
      return
    }

    this.log(`[athena] expedition: status read: ${'failure' in outcome ? outcome.failure : 'connected'}`)

    if ('failure' in outcome && EXPEDITION_REFUSING.has(outcome.failure)) {
      this.options.markRefused()
    }

    this.apply(outcome)
    this.options.onChange()
  }

  /**
   * What the user's own Test connection of the saved key found (expedition.ts calls this before it tells the
   * windows itself). A refusal was marked there already.
   */
  record(outcome: ExpeditionKeyCheck): void {
    this.cancelRetry()
    this.generation++
    this.apply(outcome)
  }

  /** The key was saved anew or removed: nothing is known of it, and no read waits. Tells nobody. */
  forget(): void {
    this.stop()
    this.connection = null
  }

  /** Drop the read that runs or waits. */
  stop(): void {
    this.cancelRetry()
    this.generation++
    this.failures = 0
  }

  private apply(outcome: ExpeditionKeyCheck): void {
    if ('username' in outcome) {
      this.settle({ state: 'connected', username: outcome.username })

      return
    }

    if (EXPEDITION_REFUSING.has(outcome.failure)) {
      // The key's refused mark says it; nothing is read again.
      this.settle(null)

      return
    }

    if (outcome.failure === 'no_key' || outcome.failure === 'not_configured') {
      this.settle(null)

      return
    }

    this.connection = { failure: outcome.failure, state: 'unreachable' }
    this.options.onConnection?.(this.connection)
    this.retryLater()
  }

  private settle(connection: ExpeditionConnection | null): void {
    this.failures = 0
    this.connection = connection
    this.options.onConnection?.(connection)
  }

  private retryLater(): void {
    const delay = this.backoffMs[Math.min(this.failures, this.backoffMs.length - 1)] ?? 900_000
    this.failures++
    this.cancelRetry()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.read()
    }, delay)
    this.timer.unref?.()
  }

  private cancelRetry(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
