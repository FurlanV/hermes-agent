// Athena's Project section (F39 slice 17): main's record of the small jobs it started without asking, and of how each ended.
//
// - **The file** is `$HERMES_HOME/athena/project-small-jobs.json`, readable by the user only, written whole, flushed to
//   disk and renamed into place:
//
//     { "v": 1, "from": milliseconds, "ran": [SmallRan], "sig": 64 hex }
//
//   Only main writes it. It is signed with the key of main's note (project-note.ts), so a change by a program that runs
//   as the user is seen. It is made when the user first chooses "Runs small jobs". Where the system has no secret store
//   there is no key, so no record, and every job is asked for.
// - **Main reads it once**, and goes by what it holds from then on. A file that is gone, cannot be read or has another
//   signature is no record: every job is asked for until the user chooses the level again (`renew`).
// - **A write that fails changes nothing**, in memory neither: what it was for does not happen.
// - **It holds no permission.** What a Start allows is in memory only (project-small-jobs.ts), so an old file that is put
//   back starts nothing.
// - `project-runs.json` has these jobs too, with `asked: false`, and is not signed. Both are counted: a job runs until this
//   file says that it ended, whatever that one says.

import { timingSafeEqual } from 'node:crypto'
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** In `$HERMES_HOME/athena`. */
export const SMALL_JOBS_FILE = 'project-small-jobs.json'

const VERSION = 1

/** How long a job is kept in it after it started: longer than the day that is counted. */
const KEPT_MS = 7 * 86_400_000

const TEXT = /^[A-Za-z0-9_.:-]{1,128}$/

/** A job that was started without asking. The times are by the clock of this computer, in milliseconds. */
export interface SmallRan {
  at: number
  /** How it ended, as main's own look at Slurm saw it: Slurm's word, empty when Slurm does not know the job any more. */
  end: null | { at: number; state: string }
  /** Slurm's id; null until the cluster said it. */
  job: null | string
  /** How long it may run. */
  minutes: number
  project: string
  slice: string
  token: string
}

export interface SmallRecord {
  /** No job starts without asking before this time: a record was lost, and nobody can say what ran before. 0: any time. */
  from: number
  ran: readonly SmallRan[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isText = (value: unknown): value is string => typeof value === 'string' && TEXT.test(value)

const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

const isEnd = (value: unknown): value is SmallRan['end'] =>
  value === null || (isRecord(value) && isTime(value.at) && typeof value.state === 'string' && value.state.length <= 128)

const isJob = (value: unknown): value is null | string => value === null || isText(value)

const ranOf = (value: unknown): null | SmallRan =>
  isRecord(value) && isTime(value.at) && isTime(value.minutes) && isEnd(value.end) && isJob(value.job) &&
  isText(value.project) && isText(value.slice) && isText(value.token)
    ? {
        at: value.at,
        end: value.end && { at: value.end.at, state: value.end.state },
        job: value.job,
        minutes: value.minutes,
        project: value.project,
        slice: value.slice,
        token: value.token
      }
    : null

/** What is signed. The first word keeps it apart from the note, which has the same key. */
const signed = ({ from, ran }: SmallRecord): string =>
  JSON.stringify([
    'small-jobs',
    VERSION,
    from,
    ran.map(({ at, end, job, minutes, project, slice, token }) => [at, end && [end.at, end.state], job, minutes, project, slice, token])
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

  /** Whether there is a file, whatever it says. */
  isThere(): boolean {
    return existsSync(path.join(this.athenaDir, SMALL_JOBS_FILE))
  }

  /** Write it down. Answers whether it is on disk; when it is not, all stays as it was. Never throws. */
  keep(next: SmallRecord, now: number): boolean {
    const record: SmallRecord = { from: next.from, ran: next.ran.filter(({ at }) => at > now - KEPT_MS) }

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

      if (!isRecord(data) || data.v !== VERSION || !isTime(data.from) || !Array.isArray(data.ran)) {
        return null
      }

      const ran = data.ran.map(ranOf)

      if (ran.includes(null)) {
        return null
      }

      const record = { from: data.from, ran: ran as SmallRan[] }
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
