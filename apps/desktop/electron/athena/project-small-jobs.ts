// Athena's Project section (F39 slice 17): the jobs Athena starts without asking, in a project at "Runs small jobs". Main
// decides it here, and in no other place: project-runs.ts `runSmall` is the only way in, and the one step that writes the run
// down asks again.
//
// **A job runs without asking only while all of this holds.** Whatever is missing, unknown or cannot be read asks.
//
// - Rows F39, F39c, F39d and F19 are on, and no admin turned it off.
// - The project is at `small` by the file and by main's note (project-rules.ts), and is not paused.
// - **The user pressed Start** in a window of the app, on the page of an approved plan, with the script on the screen: main
//   showed its text in this run of the app, and the Start names that text by its SHA-256 (`start`). This is in memory only
//   and used up by its answer, whatever that is. A Submit of the slice, a pause and a change of the level end it too, and a
//   Start that is under way with it. **A chat never starts a small job**: what a chat asks for always opens the dialog.
// - It is the job of a slice on the HPC that starts, in the version of the plan that was started, within the slice's worst
//   case, and no run of the ticket is under way (project-slices.ts, project-runs.ts). What the plugin's database says is
//   needed and never enough: a terminal command of the agent's can write to it. The script and the worst case are the ones
//   of main's own signed record of what the user approved (project-approvals.ts, `confirmed`).
// - **The script is that one**: main compares its SHA-256 with the plan's, with the file on the HPC, and, in the command that
//   submits, with the bytes `sbatch` gets.
// - **It is small** (project-small-script.ts): the values are main's own flags, the script's lines for Slurm are read
//   strictly, the script has no letters a reader cannot see and names no program that submits, the partition and the account
//   are the session's, and the cluster's dry run of the same command says the same.
// - **Slurm adds no option by itself**: the cluster says that its `sbatch` has no plugin that can, such as `user_defaults`,
//   which takes options from a file of the account's (hpc-slurm-programs.ts `addsNoOptions`).
// - **It needs no setup**: the session the user accepted has none, and the script takes nothing from one, or from a start
//   file of the account. The job gets a clean environment that main makes, and the project's folder: nothing of a chat's
//   shell (hpc-job-environment.ts).
// - A session of the project was accepted in this run of the app, in a dialog that said that small jobs of this project start
//   without asking (hpc-agent-session.ts). So a level that old files bring back starts nothing by itself.
// - Fewer than two of these jobs wait or run, and fewer than twenty started in 24 hours, over all projects of the Profile.
//   Main counts its own signed record (project-small-record.ts) and the record of the runs, whichever has more. One whose
//   outcome is unknown counts, and one runs until main itself saw in Slurm that it ended (`seen`). One that Slurm does not
//   know any more counts as running for the time it asked for.
// - With the clock set back there is no count. A record that was lost counts as a full day: none starts for 24 hours.
//
// The job is written down in both records before `sbatch` runs. When either cannot be written, nothing is sent and the
// user is asked. **What this does not hold**: what the script does within its job, the files and programs it reads, and the
// jobs that a program it calls submits. Slice 22 looks for those. A clock that is set forward by a day empties the count:
// that needs an administrator of the computer.

import type { Client } from 'ssh2'

import type { HpcSessionValues } from './hpc-agent-session-types'
import type { HpcJobValues } from './hpc-job-types'
import { hpcEndState, NOT_ENDED } from './hpc-job-watch'
import type { HpcJobsRead } from './hpc-queue'
import type { ProjectNamed } from './project-chats'
import type { ProjectRules } from './project-rules'
import type { ProjectRun } from './project-run-types'
import type { ProjectSlices, SliceWork } from './project-slices'
import type {
  SmallJobLimits,
  SmallJobNotice,
  SmallJobRan,
  SmallJobsLeft,
  SmallJobsResult,
  SmallJobWhy
} from './project-small-job-types'
import type { SmallJobRecord, SmallRan } from './project-small-record'
import { dryRunIsSmall, isSmall, scriptAsks } from './project-small-script'
import { isRecord } from './project-submit'

const DAY_MS = 86_400_000

/** The clock may be set right by this much without a word. */
const CLOCK_MS = 60_000

/** The most scripts main remembers to have shown. */
const MAX_SHOWN = 500

const ID = /^[A-Za-z0-9_.:-]{1,128}$/

/** What a run that never reached Slurm ends as, in main's record. */
const NOT_SUBMITTED = 'NOT_SUBMITTED'

/** One press on Start, with the script that was on the screen. */
export interface SmallStart {
  /** The version of the plan that was on the screen; empty when it is not known. */
  plan: string
  sha256: string
  slice: string
}

/** A job that is about to be asked for. */
export interface SmallJobAsk {
  /** Whether the session was accepted for small jobs in this run of the app, and is not over. Asked again as it is sent. */
  accepted: () => boolean
  client: Client
  /** What `sbatch --test-only` said, by Slurm's own program; empty when it said nothing. */
  dryRun: string
  /** Whether `sbatch` gives the job only the options it is asked for. It asks the cluster. */
  plain: () => Promise<boolean>
  /** As main read it on the cluster, at the path the cluster resolved. */
  script: { path: string; sha256: string; text: string }
  /** The session the user accepted in this run of the app. */
  session: Pick<HpcSessionValues, 'account' | 'environmentSetup' | 'partition'>
  slice: SliceWork
  start: SmallStart
  values: HpcJobValues
}

/** A job that may go without asking, as the submission uses it (hpc-jobs.ts). */
export interface SmallJob {
  /** Asked in the step that writes the run down, with the script that was read for it: why it asks after all, or null. */
  asks: (sha256: string) => null | SmallJobWhy
  /** It was sent: the user is told. `jobId` null: the cluster has not said that it has it. */
  sent: (token: string, jobId: null | string) => void
  /** Written down, before it is sent. False: it is not, and nothing may be sent. */
  took: (token: string) => boolean
}

export interface SmallJobsOptions {
  /** The admin's limits, or the built-in ones; null: turned off. */
  limits: () => null | SmallJobLimits
  now?: () => number
  /** Whether rows F39, F39c, F39d and F19 are on. */
  on: () => boolean
  /** A job was sent without asking. */
  onRan?: (notice: SmallJobNotice) => void
  record: SmallJobRecord
  rules: Pick<ProjectRules, 'level' | 'paused'>
  /** Every run of the record, the newest first. Throws when it cannot be read whole. */
  runs: () => ProjectRun[]
  slices: Pick<ProjectSlices, 'findScript' | 'of'>
  /** The project's name. */
  named: (project: string) => null | ProjectNamed
}

const isOver = ({ state }: ProjectRun): boolean => state === 'ended' || state === 'not_submitted'

/** A run that a project's level let go, and not a chat's "Do not ask again". */
const isOurs = (run: ProjectRun): boolean => !run.asked && run.slice !== null

export class SmallJobs {
  private readonly now: () => number
  /** The Starts that are not answered yet, by their slice. */
  private readonly starts = new Map<string, SmallStart>()
  /** The scripts main showed in a window in this run of the app, by their slice. */
  private readonly shown = new Map<string, string>()

  constructor(private readonly options: SmallJobsOptions) {
    this.now = options.now ?? Date.now
  }

  /** Whether a project can have the level now: its row is on, and no admin turned it off. */
  on(): boolean {
    return this.options.on() && this.options.limits() !== null
  }

  /** Whether Athena starts small jobs without asking in this project now. */
  at(project: string): boolean {
    const { rules } = this.options

    return this.on() && rules.level(project) === 'small' && !rules.paused(project)
  }

  // ── The user's Start ──────────────────────────────────────────────────────

  /** Main gave a window the text of a slice's script. */
  showed(slice: string, sha256: string): void {
    this.shown.delete(slice)
    this.shown.set(slice, sha256)

    if (this.shown.size > MAX_SHOWN) {
      this.shown.delete(this.shown.keys().next().value!)
    }
  }

  /**
   * The user pressed Start with this script on the screen. Null: main did not show exactly it since the last Start or
   * Submit of the slice. The caller ends it with its answer (`over`).
   */
  start(slice: string, sha256: string): null | SmallStart {
    const shown = this.shown.get(slice)

    this.shown.delete(slice)

    if (shown !== sha256 || this.starts.has(slice)) {
      return null
    }

    const start = { plan: this.sliceOf(slice)?.planId ?? '', sha256, slice }

    this.starts.set(slice, start)

    return start
  }

  /** It is answered. */
  over(start: SmallStart): void {
    if (this.starts.get(start.slice) === start) {
      this.starts.delete(start.slice)
    }
  }

  /** The user submits the job of this slice: what a Start allowed is used up. */
  submitted(slice: string): void {
    this.shown.delete(slice)
    this.starts.delete(slice)
  }

  /** The user paused a project, or let it go on, or changed its level: no Start from before that counts. */
  changed(): void {
    this.shown.clear()
    this.starts.clear()
  }

  /**
   * The user chose "Runs small jobs" in a window: the record is there from now on. `before`: a project was at it before now.
   * One that was lost is made anew with the jobs main still knows of, and lets none go for a day: what else ran is not
   * known. A time that lies ahead counts as now.
   */
  renew(before: boolean): void {
    const now = this.now()
    const record = this.options.record.get()
    const known = new Set(record?.ran.map(({ token }) => token))
    let more: SmallRan[] = []

    try {
      more = this.options.runs()
        .filter(run => isOurs(run) && !known.has(run.token))
        .map(run => ({
          at: Date.parse(run.intendedAt) || now,
          // How it ended is not known: it counts for the time a job may take.
          end: isOver(run) ? { at: now, state: '' } : null,
          job: run.jobId,
          minutes: this.options.limits()?.minutes ?? 0,
          project: run.project ?? '',
          slice: run.slice!,
          token: run.token
        }))
        .filter(({ project }) => ID.test(project))
    } catch {
      // The other record says it itself, for each job.
    }

    const lost = !record && (before || more.length > 0 || this.options.record.isThere())
    const from = record ? Math.min(record.from, now + DAY_MS) : lost ? now + DAY_MS : 0

    this.options.record.keep({ from, ran: [...more, ...(record?.ran ?? [])].map(one => ({ ...one, at: Math.min(one.at, now) })) }, now)
  }

  // ── A job ─────────────────────────────────────────────────────────────────

  /** Whether this job goes without asking, or why not. It asks the cluster for the plan's script. */
  async look(job: SmallJobAsk): Promise<SmallJob | { why: SmallJobWhy }> {
    const { accepted, client, dryRun, plain, script, session, slice, start, values } = job
    const limits = this.options.limits()

    // Without a word on what it would be: the project asks before each job.
    if (!limits || !this.at(slice.project)) {
      return { why: 'level' }
    }

    if (slice.place !== 'hpc' || !isSmall(values, limits)) {
      return { why: 'size' }
    }

    if (values.partition === null || values.partition !== session.partition || values.account !== session.account) {
      return { why: 'partition' }
    }

    if (!accepted()) {
      return { why: 'session' }
    }

    const early = this.asks(start, slice, script.sha256) ?? scriptAsks(script.text) ?? (session.environmentSetup === '' ? null : 'setup')

    if (early) {
      return { why: early }
    }

    if (!dryRunIsSmall(dryRun, values.partition, limits) || !(await plain())) {
      return { why: 'cluster' }
    }

    const planned = await this.options.slices.findScript(client, slice)

    if (!('sha256' in planned) || planned.copy || planned.script !== script.path || planned.sha256 !== script.sha256) {
      return { why: 'script' }
    }

    return {
      asks: sha256 =>
        accepted() ? (sha256 === script.sha256 ? this.asks(start, this.sliceOf(slice.id), sha256) : 'script') : 'session',
      sent: (token, jobId) => this.sent(slice, token, jobId),
      took: token => this.took(slice, token, Math.ceil(values.timeSeconds / 60))
    }
  }

  /** What can change while a job is checked, without asking the cluster. */
  private asks(start: SmallStart, slice: null | SliceWork, sha256: string): null | SmallJobWhy {
    if (!slice || !this.at(slice.project)) {
      return 'level'
    }

    if (!this.options.record.get()) {
      return 'record'
    }

    // The very press: one that ended meanwhile is no other's.
    if (this.starts.get(slice.id) !== start || slice.planId !== start.plan || slice.plan !== 'approved' || slice.status !== 'starting') {
      return 'not_allowed'
    }

    if (start.sha256 !== sha256 || slice.script?.sha256 !== sha256) {
      return 'script'
    }

    // The plan has another worst case than the one the user approved (project-approvals.ts).
    if (!slice.confirmed) {
      return 'not_allowed'
    }

    const left = this.left()

    return left ? (left.today < 1 ? 'per_day' : left.now < 1 ? 'at_once' : null) : this.stopped()
  }

  /** How many more may start; null when that cannot be counted. */
  private left(): null | SmallJobsLeft {
    const limits = this.options.limits()
    const record = this.options.record.get()

    if (!limits || !record || this.stopped()) {
      return null
    }

    const since = this.now() - DAY_MS
    const runs = this.options.runs()
    const byToken = new Map(runs.map(run => [run.token, run]))
    const noted = new Set(record.ran.map(({ token }) => token))
    // One that only the other record has: the time it says there counts.
    const others = runs.filter(run => isOurs(run) && !noted.has(run.token))

    const today =
      record.ran.filter(({ at }) => at > since).length +
      others.filter(run => !(Date.parse(run.intendedAt) <= since)).length

    const now = record.ran.filter(one => this.goesOn(one, byToken.get(one.token))).length + others.filter(run => !isOver(run)).length

    return { now: Math.max(limits.atOnce - now, 0), today: Math.max(limits.perDay - today, 0) }
  }

  /**
   * Whether a job waits or runs, by main's own record. `run`: what the other record says, which is not signed, so it only
   * keeps one going. With no id nobody can look for it in Slurm: it is taken for one that runs, as long as a small job can
   * take with a day's wait.
   */
  private goesOn({ at, end, job, minutes }: SmallRan, run: ProjectRun | undefined): boolean {
    if (end) {
      // Slurm does not know it any more, which does not say that it is over.
      return end.state === '' && this.now() < at + minutes * 60_000
    }

    return job !== null || at > this.now() - DAY_MS || (run !== undefined && !isOver(run))
  }

  /** Why nothing can be counted; null when it can. */
  private stopped(): 'clock' | 'counting' | 'record' | null {
    const record = this.options.record.get()

    if (!record) {
      return 'record'
    }

    try {
      this.options.runs()
    } catch {
      return 'record'
    }

    const now = this.now()

    return record.ran.some(({ at }) => at > now + CLOCK_MS) || record.from > now + DAY_MS + CLOCK_MS
      ? 'clock'
      : record.from > now
        ? 'counting'
        : null
  }

  private took({ id, project }: SliceWork, token: string, minutes: number): boolean {
    const record = this.options.record.get()
    const now = this.now()

    return (
      record !== null &&
      this.options.record.keep(
        { ...record, ran: [...record.ran, { at: now, end: null, job: null, minutes, project, slice: id, token }] },
        now
      )
    )
  }

  /** Change the jobs of the record that go on; it is written only when that changed something. */
  private follow(next: (one: SmallRan) => SmallRan): void {
    const record = this.options.record.get()
    const ran = record?.ran.map(one => (one.end ? one : next(one)))

    if (record && ran!.some((one, at) => one !== record.ran[at])) {
      this.options.record.keep({ ...record, ran: ran! }, this.now())
    }
  }

  private sent(slice: SliceWork, token: string, jobId: null | string): void {
    if (jobId !== null) {
      this.follow(one => (one.token === token ? { ...one, job: jobId } : one))
    }

    this.tell(slice, token, jobId)
  }

  /** What main itself found out of these runs since it sent them: the id of a job, or that nothing was submitted. */
  settled(runs: readonly Pick<ProjectRun, 'jobId' | 'state' | 'token'>[]): void {
    const byToken = new Map(runs.map(run => [run.token, run]))

    this.follow(one => {
      const run = one.job === null ? byToken.get(one.token) : undefined

      return run?.state === 'not_submitted'
        ? { ...one, end: { at: this.now(), state: NOT_SUBMITTED } }
        : run?.jobId
          ? { ...one, job: run.jobId }
          : one
    })
  }

  /**
   * What main's own look at the queue and the accounting says. A job that is in neither has ended when main looked for it
   * twice (`unknown`, hpc-job-watch.ts), and Slurm's word for it is empty.
   */
  seen({ accounting, queue }: Pick<HpcJobsRead, 'accounting' | 'queue'>, unknown: (jobId: string) => boolean): void {
    if (!queue || !accounting) {
      return
    }

    const queued = new Set(queue.map(({ jobId }) => jobId))

    this.follow(one => {
      const lines = accounting.filter(({ jobId }) => jobId === one.job)

      if (one.job === null || queued.has(one.job) || lines.some(({ state }) => NOT_ENDED.has(state))) {
        return one
      }

      return lines.length > 0 || unknown(one.job)
        ? { ...one, end: { at: this.now(), state: lines.length > 0 ? hpcEndState(lines).state : '' } }
        : one
    })
  }

  private tell({ item, project }: SliceWork, token: string, jobId: null | string): void {
    this.options.onRan?.({
      item,
      jobId,
      left: this.left() ?? { now: 0, today: 0 },
      project: { id: project, name: this.options.named(project)?.name ?? '' },
      token
    })
  }

  private sliceOf(id: string): null | SliceWork {
    try {
      return this.options.slices.of(id)
    } catch {
      return null
    }
  }

  // ── What a window sees ────────────────────────────────────────────────────

  list(input: unknown): SmallJobsResult {
    const { project } = isRecord(input) ? input : {}

    if (typeof project !== 'string' || !ID.test(project) || Object.keys(input as object).length !== 1) {
      return { status: 'bad_request' }
    }

    const limits = this.options.limits()

    if (!limits || !this.on()) {
      return { status: 'off' }
    }

    const record = this.options.record.get()
    const stopped = this.stopped()
    const noted = new Set(record?.ran.map(({ token }) => token))
    const time = (at: string) => Date.parse(at) || 0
    let runs: ProjectRun[] = []

    try {
      runs = this.options.runs()
    } catch {
      // `stopped` says so.
    }

    const known = new Set(runs.map(({ token }) => token))

    const jobs = runs.filter(run => run.project === project && run.item !== null && (isOurs(run) || noted.has(run.token))).map(
      (run): SmallJobRan => ({
        at: run.submittedAt ?? run.intendedAt,
        end: run.end?.state ?? null,
        item: run.item!,
        jobId: run.jobId,
        slice: run.slice!,
        state: run.state,
        token: run.token,
        values: run.values
      })
    )

    // Those that only main's own record still has, which does not say what they asked for.
    const lost = (record?.ran ?? []).filter(one => one.project === project && !known.has(one.token) && one.end?.state !== NOT_SUBMITTED).map(
      ({ at, end, job, slice, token }): SmallJobRan => ({
        at: new Date(at).toISOString(),
        end: end?.state ?? null,
        item: this.sliceOf(slice)?.item ?? '',
        jobId: job,
        slice,
        state: end ? 'ended' : 'running',
        token,
        values: {}
      })
    )

    return {
      jobs: [...jobs, ...lost].sort((a, b) => time(b.at) - time(a.at)),
      left: this.left() ?? { now: 0, today: 0 },
      limits,
      status: 'ok',
      ...(stopped ? { stopped } : {}),
      ...(stopped === 'counting' ? { from: new Date(record!.from).toISOString() } : {})
    }
  }
}
