// Athena Expedition: a warning before one of the user's workbench keys expires (F28 slice 47, design C "Before a key
// expires").
//
// - Once a day while connected, main reads the user's key list: `GET /api/v2/users/{username}/v2_keys` (the closed
//   list's `listKeys`, a read), with the saved key and the user name the workbench answered to `validate_key`. The
//   workbench answers each key's id, comment, dates and audiences, never a key.
// - The workbench does not say which listed key is the saved one, so every key of the user's that expires within
//   `EXPEDITION_EXPIRY_WARNING_DAYS` (14) is named: its comment and its expiry date (`ExpeditionExpiringKey`), and
//   nothing else of the list is kept. A key already expired, or one with no date Athena can read, is not named.
// - The first read is made when the connection is first known (the read at launch, or a passing Test connection), the
//   next a day after the last one that answered, and only while connected: while the workbench is unreachable or the
//   key refused nothing is read. A read that fails keeps what the last one said and is tried a day later.
// - Saving or removing a key forgets what was read (`forget`).
// - The warnings are for the window only (Settings › Expedition and the status item). They are never passed to the
//   agent, never written to a file and never logged: the log says only `key list read: <word>`.

import type { ExpeditionHttpLimits, ExpeditionTarget } from './expedition-http'
import { expeditionRequest } from './expedition-http'
import { EXPEDITION_EXPIRY_WARNING_DAYS, type ExpeditionExpiringKey } from './expedition-types'

const DAY_MS = 86_400_000

export interface ExpeditionKeyExpiryTimings {
  /** How long after a read that answered the next is made. */
  everyMs: number
}

export const EXPEDITION_KEY_EXPIRY_TIMINGS: ExpeditionKeyExpiryTimings = Object.freeze({ everyMs: DAY_MS })

/** The longest comment passed on. */
const MAX_COMMENT_LENGTH = 200

/** A key of the list, as main keeps it: its comment and its expiry, nothing else. */
export interface ExpeditionListedKey {
  comment: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

/** Why the list could not be read, in one word. */
export type ExpeditionKeyListFailure =
  | 'bad_parameter'
  | 'certificate'
  | 'no_answer'
  | 'not_a_workbench'
  | 'not_permitted'
  | 'refused'
  | 'unreachable'
  | 'workbench_error'

export type ExpeditionKeyList = { failure: ExpeditionKeyListFailure } | { keys: ExpeditionListedKey[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** A comment as the window may show it: one line, no control character, cut short. */
function commentOf(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }

  // eslint-disable-next-line no-control-regex -- the point: control characters are taken out.
  const line = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()

  return line.length > MAX_COMMENT_LENGTH ? `${line.slice(0, MAX_COMMENT_LENGTH - 1)}…` : line
}

/** The user's keys, read from the workbench: each one's comment and expiry. Nothing else of the answer is kept. */
export async function readExpeditionKeyList(
  target: ExpeditionTarget,
  key: string,
  username: string,
  limits?: Partial<ExpeditionHttpLimits>
): Promise<ExpeditionKeyList> {
  let answer: Awaited<ReturnType<typeof expeditionRequest>>

  try {
    answer = await expeditionRequest(target, 'listKeys', key, { limits, params: { username } })
  } catch {
    // A user name that does not pass its pattern, or an address that is not https: nothing was sent.
    return { failure: 'bad_parameter' }
  }

  if ('failure' in answer) {
    return {
      failure:
        answer.failure === 'certificate' || answer.failure === 'no_answer' || answer.failure === 'unreachable'
          ? answer.failure
          : 'not_a_workbench'
    }
  }

  const { body, status } = answer

  if (status === 401) {
    return { failure: 'refused' }
  }

  if (status === 403) {
    return { failure: 'not_permitted' }
  }

  if (status !== 200) {
    return { failure: status === 404 || status === 405 ? 'not_a_workbench' : 'workbench_error' }
  }

  if (!isRecord(body) || (body.keys !== undefined && !Array.isArray(body.keys))) {
    return { failure: 'not_a_workbench' }
  }

  const keys: ExpeditionListedKey[] = []

  for (const item of (body.keys ?? []) as unknown[]) {
    const expiresAt = isRecord(item) && typeof item.expiry_date === 'string' ? Date.parse(item.expiry_date) : NaN

    if (Number.isFinite(expiresAt)) {
      keys.push({ comment: commentOf((item as Record<string, unknown>).comments), expiresAt })
    }
  }

  return { keys }
}

/** The keys that expire within the warning's days from `now`, the soonest first. A key already expired is left out. */
export function expeditionExpiringKeys(
  keys: readonly ExpeditionListedKey[],
  now: number,
  days = EXPEDITION_EXPIRY_WARNING_DAYS
): ExpeditionExpiringKey[] {
  return keys
    .filter(key => key.expiresAt > now && key.expiresAt <= now + days * DAY_MS)
    .sort((a, b) => a.expiresAt - b.expiresAt)
    .map(key => ({ comment: key.comment, expiresAt: new Date(key.expiresAt).toISOString() }))
}

export interface ExpeditionKeyExpiryOptions {
  /** The key Athena may send by itself (`usableKey`): null with none, while it is refused, or with row F28 off. */
  key: () => null | string
  /** Read the user's keys (`readExpeditionKeyList`, with main's limits). */
  list: (target: ExpeditionTarget, key: string, username: string) => Promise<ExpeditionKeyList>
  log?: (line: string) => void
  /** The clock (tests). */
  now?: () => number
  /** Tell the windows: called when the warnings changed. */
  onChange: () => void
  target: () => ExpeditionTarget | null
  timings?: Partial<ExpeditionKeyExpiryTimings>
}

export class ExpeditionKeyExpiry {
  private expiring: ExpeditionExpiringKey[] = []
  /** When the last read that answered was made; null before one. */
  private lastRead: null | number = null
  /** Whose keys were read. */
  private username: null | string = null
  private reading = false
  /** Raised by `pause` and `forget`: a read started before answers into nothing. */
  private generation = 0
  private timer: null | ReturnType<typeof setTimeout> = null
  private readonly everyMs: number
  private readonly log: (line: string) => void
  private readonly now: () => number

  constructor(private readonly options: ExpeditionKeyExpiryOptions) {
    this.everyMs = options.timings?.everyMs ?? EXPEDITION_KEY_EXPIRY_TIMINGS.everyMs
    this.log = options.log ?? (() => {})
    this.now = options.now ?? Date.now
  }

  /** The user's keys that expire soon, the soonest first; empty when none does or before a read. */
  current(): readonly ExpeditionExpiringKey[] {
    return this.expiring
  }

  /** Connected as `username`: read now if a day has passed since the last read, and keep reading once a day. */
  whileConnected(username: string): void {
    if (username === '') {
      return
    }

    if (username !== this.username) {
      // Another user's keys: what was read is not theirs.
      this.forget()
      this.username = username
    }

    if (this.reading || this.timer !== null) {
      return
    }

    const wait = this.lastRead === null ? 0 : this.lastRead + this.everyMs - this.now()

    if (wait <= 0) {
      void this.read()
    } else {
      this.schedule(wait)
    }
  }

  /** Not connected now: no read until it is again. What was read stays. */
  pause(): void {
    this.cancel()
    this.generation++
    this.reading = false
  }

  /** The key was saved anew or removed: forget what was read. Tells nobody. */
  forget(): void {
    this.pause()
    this.expiring = []
    this.lastRead = null
    this.username = null
  }

  private async read(): Promise<void> {
    const target = this.options.target()
    const key = this.options.key()
    const username = this.username

    if (target === null || key === null || username === null) {
      return
    }

    const generation = ++this.generation
    this.reading = true

    const answer = await this.options.list(target, key, username)

    if (generation !== this.generation) {
      return
    }

    this.reading = false
    // A read that failed is tried again a day later too: once a day, whatever it answered.
    this.lastRead = this.now()
    this.log(`[athena] expedition: key list read: ${'failure' in answer ? answer.failure : 'read'}`)

    if ('keys' in answer) {
      const before = JSON.stringify(this.expiring)
      this.expiring = expeditionExpiringKeys(answer.keys, this.now())

      if (JSON.stringify(this.expiring) !== before) {
        this.options.onChange()
      }
    }

    this.schedule(this.everyMs)
  }

  private schedule(wait: number): void {
    this.cancel()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.read()
    }, wait)
    this.timer.unref?.()
  }

  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
