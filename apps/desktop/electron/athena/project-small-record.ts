// Athena's Project section (F39 slice 17): main's record of the small jobs it started without asking, and of the scripts the
// user allowed for them.
//
// - **The file** is `$HERMES_HOME/athena/project-small-jobs.json`, readable by the user only, written whole, flushed to
//   disk and renamed into place:
//
//     { "v": 1, "allowed": [SmallAllowed], "ran": [SmallRan], "sig": 64 hex }
//
//   Only main writes it. It is signed with the key of main's note (project-note.ts), so a change by a program that runs
//   as the user is seen. It is made when the user first chooses "Runs small jobs". Where the system has no secret store
//   there is no key, so no record, and every job is asked for.
// - **Main reads it once**, and goes by what it holds from then on. A file that is gone, cannot be read or has another
//   signature is no record: every job is asked for until the user chooses the level again (`renew`).
// - **A write that fails changes nothing**, in memory neither: what it was for does not happen.
// - `project-runs.json` has these jobs too, with `asked: false`. Both are counted (project-small-jobs.ts).

import { timingSafeEqual } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** In `$HERMES_HOME/athena`. */
export const SMALL_JOBS_FILE = 'project-small-jobs.json'

const VERSION = 1

/** How long a job is kept in it after it started: longer than the day that is counted. */
const KEPT_MS = 7 * 86_400_000

/** The most scripts that are allowed at a time: the newest. */
const MAX_ALLOWED = 500

const TEXT = /^[A-Za-z0-9_.:-]{1,128}$/
const SHA256 = /^[0-9a-f]{64}$/

/** A script the user allowed for one job of one slice. The job takes it away. */
export interface SmallAllowed {
  plan: string
  project: string
  sha256: string
  slice: string
}

/** A job that was started without asking. `at`: by the clock of this computer. */
export interface SmallRan {
  at: number
  project: string
  slice: string
  token: string
}

export interface SmallRecord {
  allowed: readonly SmallAllowed[]
  ran: readonly SmallRan[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isText = (value: unknown): value is string => typeof value === 'string' && TEXT.test(value)

const allowedOf = (value: unknown): null | SmallAllowed =>
  isRecord(value) && isText(value.plan) && isText(value.project) && isText(value.slice) && typeof value.sha256 === 'string' && SHA256.test(value.sha256)
    ? { plan: value.plan, project: value.project, sha256: value.sha256, slice: value.slice }
    : null

const ranOf = (value: unknown): null | SmallRan =>
  isRecord(value) && Number.isSafeInteger(value.at) && isText(value.project) && isText(value.slice) && isText(value.token)
    ? { at: value.at as number, project: value.project, slice: value.slice, token: value.token }
    : null

/** What is signed. The first word keeps it apart from the note, which has the same key. */
const signed = ({ allowed, ran }: SmallRecord): string =>
  JSON.stringify([
    'small-jobs',
    VERSION,
    allowed.map(({ plan, project, sha256, slice }) => [plan, project, sha256, slice]),
    ran.map(({ at, project, slice, token }) => [at, project, slice, token])
  ])

/** The signature of a text; null while there is no key, or it cannot be read (`ProjectNote.sign`). */
export type Sign = (text: string) => null | string

const same = (a: string, b: string): boolean => {
  const [one, other] = [Buffer.from(a), Buffer.from(b)]

  return one.length === other.length && timingSafeEqual(one, other)
}

/** What each file said when it was first asked, and what main wrote since; null: it is no record of main's. */
const held = new Map<string, null | SmallRecord>()

/** The next question reads the file again, as after a start of the app (tests). */
export const forgetSmallJobs = (athenaDir: string): void => {
  held.delete(athenaDir)
}

export class SmallJobRecord {
  constructor(
    private readonly athenaDir: string,
    private readonly sign: Sign,
    private readonly log: (line: string) => void = () => {}
  ) {}

  /** What it says; null when there is none that main wrote. */
  get(): null | SmallRecord {
    const known = held.get(this.athenaDir)

    if (known !== undefined) {
      return known
    }

    const found = this.load()

    // With a locked secret store it is not known yet: asked again.
    if (found !== 'later') {
      held.set(this.athenaDir, found)
    }

    return found === 'later' ? null : found
  }

  /** Write it down. Answers whether it is on disk; when it is not, all stays as it was. Never throws. */
  keep(next: SmallRecord, now: number): boolean {
    const record: SmallRecord = {
      allowed: next.allowed.slice(-MAX_ALLOWED),
      ran: next.ran.filter(({ at }) => at > now - KEPT_MS)
    }

    try {
      this.write(record)
      held.set(this.athenaDir, record)

      return true
    } catch (error) {
      this.log(`[athena] small jobs: not written down: ${error instanceof Error ? error.message : String(error)}`)

      return false
    }
  }

  private load(): 'later' | null | SmallRecord {
    try {
      const data: unknown = JSON.parse(readFileSync(path.join(this.athenaDir, SMALL_JOBS_FILE), 'utf8'))

      if (!isRecord(data) || data.v !== VERSION || !Array.isArray(data.allowed) || !Array.isArray(data.ran)) {
        return null
      }

      const allowed = data.allowed.map(allowedOf)
      const ran = data.ran.map(ranOf)

      if (allowed.includes(null) || ran.includes(null)) {
        return null
      }

      const record = { allowed: allowed as SmallAllowed[], ran: ran as SmallRan[] }
      const own = this.sign(signed(record))

      return own === null ? 'later' : typeof data.sig === 'string' && same(data.sig, own) ? record : null
    } catch {
      return null
    }
  }

  private write(record: SmallRecord): void {
    const sig = this.sign(signed(record))

    if (sig === null) {
      throw new Error('there is no key to sign it with')
    }

    const file = path.join(this.athenaDir, SMALL_JOBS_FILE)
    const tmp = `${file}.${process.pid}.tmp`

    mkdirSync(this.athenaDir, { recursive: true })

    const handle = openSync(tmp, 'w', 0o600)

    try {
      writeFileSync(handle, `${JSON.stringify({ ...record, sig, v: VERSION }, null, 2)}\n`)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }

    try {
      chmodSync(tmp, 0o600)
    } catch {
      // Windows has no mode bits; the file is in the user's own profile.
    }

    renameSync(tmp, file)
  }
}
