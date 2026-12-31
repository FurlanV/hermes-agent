// Athena's Project section (F39 slice 17): the jobs Athena starts without asking, in a project at "Runs small jobs". Main
// decides it here, and in no other place: hpc-jobs.ts asks before it would open its dialog, and again in the one step that
// writes the run down.
//
// **A job runs without asking only while all of this holds.** Whatever is missing, unknown or cannot be read asks.
//
// - Rows F39, F39c, F39d and F19 are on, and no admin turned it off.
// - The project is at `small` by the file and by main's note (project-rules.ts), is not paused, and the chat is in it by
//   main's own answer. A chat that moved and was not accepted there has the level it came from.
// - It is the job of a slice on the HPC that the user started, in an approved plan, within the slice's worst case, and no
//   run of the ticket is under way (project-slices.ts, project-runs.ts).
// - **The script is one the user allowed** (`allow`): main showed its text to a window in this run of the app, and the
//   user then approved or started the plan with it on the screen. Main keeps its SHA-256 and compares it with the plan's,
//   with the file on the HPC, and, in the command that submits, with the bytes `sbatch` gets. What the plugin's database
//   says is never enough: a terminal command of the agent's can write to it. One allowance is one job.
// - **It is small** (project-small-script.ts): the values are main's own flags, the script's lines for Slurm are read
//   strictly, the partition is the one of the session, and the cluster's dry run says the same.
// - The session of the cluster was accepted in this run of the app.
// - Fewer than two of these jobs wait or run, and fewer than twenty started in 24 hours, over all projects. Main counts
//   its own signed record (project-small-record.ts) and the record of the runs, whichever has more. One whose outcome is
//   unknown counts. With the clock set back there is no count.
//
// The job is written down in both records before `sbatch` runs. When either cannot be written, nothing is sent and the
// user is asked. **What this does not hold**: what the script does within its job, the files it reads, and the jobs that a
// program it calls submits. Slice 22 looks for those.

import type { Client } from 'ssh2'

import type { HpcSessionValues } from './hpc-agent-session-types'
import type { HpcJobValues } from './hpc-job-types'
import type { ProjectNamed } from './project-chats'
import type { ProjectRules } from './project-rules'
import type { ProjectRun } from './project-run-types'
import type { ProjectSlices, SliceWork } from './project-slices'
import type {
  SmallJobLimits,
  SmallJobNotice,
  SmallJobRan,
  SmallJobsAllowResult,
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
const SHA256 = /^[0-9a-f]{64}$/

/** A job that is about to be asked for. */
export interface SmallJobAsk {
  /** Whether the session was accepted in this run of the app, and is not over. Asked again as the job is sent. */
  accepted: () => boolean
  /** The chat that asks; undefined: the user started the slice in a window. */
  chat?: null | string
  client: Client
  /** What `sbatch --test-only` said, by Slurm's own program; empty when it said nothing. */
  dryRun: string
  /** As main read it on the cluster, at the path the cluster resolved. */
  script: { path: string; sha256: string; text: string }
  /** The session the user accepted in this run of the app. */
  session: Pick<HpcSessionValues, 'account' | 'partition'>
  slice: SliceWork
  values: HpcJobValues
}

/** A job that may go without asking, as the submission uses it (hpc-jobs.ts). */
export interface SmallJob {
  /** Asked in the step that writes the run down, with the script that was read for it: why it asks after all, or null. */
  asks: (sha256: string) => null | SmallJobWhy
  left: () => SmallJobsLeft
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
  rules: Pick<ProjectRules, 'forChat' | 'level' | 'paused'>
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

  // ── What the user allowed ─────────────────────────────────────────────────

  /** Main gave a window the text of a slice's script. */
  showed(slice: string, sha256: string): void {
    this.shown.delete(slice)
    this.shown.set(slice, sha256)

    if (this.shown.size > MAX_SHOWN) {
      this.shown.delete(this.shown.keys().next().value!)
    }
  }

  /**
   * The user approves or starts a plan with these scripts on the screen. One is taken when main showed exactly it, and it
   * is the one the plan was made with.
   */
  allow(input: unknown): SmallJobsAllowResult {
    const { item, project, scripts } = isRecord(input) ? input : {}

    if (
      typeof item !== 'string' || typeof project !== 'string' || !ID.test(item) || !ID.test(project) || !isRecord(scripts) ||
      Object.keys(input as object).length !== 3 ||
      Object.entries(scripts).some(([slice, sha256]) => !ID.test(slice) || typeof sha256 !== 'string' || !SHA256.test(sha256))
    ) {
      return { status: 'bad_request' }
    }

    if (!this.on() || this.options.rules.level(project) !== 'small') {
      return { status: 'off' }
    }

    const record = this.options.record.get()

    const allowed = Object.entries(scripts).flatMap(([id, sha256]) => {
      const slice = this.sliceOf(id)

      return slice && slice.item === item && slice.project === project && slice.place === 'hpc' &&
        (slice.plan === 'approved' || slice.plan === 'in_review') &&
        this.shown.get(id) === sha256 && slice.script?.sha256 === sha256
        ? [{ plan: slice.planId, project, sha256: sha256 as string, slice: id }]
        : []
    })

    const names = allowed.map(({ slice }) => slice)

    if (!record || !this.options.record.keep({ ...record, allowed: [...record.allowed.filter(({ slice }) => !names.includes(slice)), ...allowed] }, this.now())) {
      return { status: 'not_saved' }
    }

    return { allowed: names, status: 'ok' }
  }

  /**
   * The user chose "Runs small jobs" in a window: the record is there from now on. One that was no record is made anew
   * with the jobs of the last day main still knows of; a time that lies ahead counts as now.
   */
  renew(): void {
    const now = this.now()
    const { allowed = [], ran = [] } = this.options.record.get() ?? {}
    const known = new Set(ran.map(({ token }) => token))
    let more: SmallRan[] = []

    try {
      more = this.options.runs()
        .filter(run => isOurs(run) && !known.has(run.token))
        .map(run => ({ at: Date.parse(run.intendedAt) || now, project: run.project ?? '', slice: run.slice!, token: run.token }))
        .filter(({ project }) => ID.test(project))
    } catch {
      // The other record says it itself, for each job.
    }

    this.options.record.keep({ allowed, ran: [...more, ...ran].map(one => ({ ...one, at: Math.min(one.at, now) })) }, now)
  }

  // ── A job ─────────────────────────────────────────────────────────────────

  /** Whether this job goes without asking, or why not. It asks the cluster for the plan's script. */
  async look(job: SmallJobAsk): Promise<SmallJob | { why: SmallJobWhy }> {
    const { accepted, chat, client, dryRun, script, session, slice, values } = job
    const limits = this.options.limits()

    // Without a word on what it would be: the project asks before each job.
    if (!limits || !this.isLevel(chat, slice)) {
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

    const early = this.asks(chat, slice, script.sha256) ?? scriptAsks(script.text)

    if (early) {
      return { why: early }
    }

    if (!dryRunIsSmall(dryRun, values.partition, limits)) {
      return { why: 'cluster' }
    }

    const planned = await this.options.slices.findScript(client, slice)

    if (!('sha256' in planned) || planned.copy || planned.script !== script.path || planned.sha256 !== script.sha256) {
      return { why: 'script' }
    }

    return {
      asks: sha256 =>
        accepted() ? (sha256 === script.sha256 ? this.asks(chat, this.sliceOf(slice.id), sha256) : 'script') : 'session',
      left: () => this.left() ?? { now: 0, today: 0 },
      sent: (token, jobId) => this.tell(slice, token, jobId),
      took: token => this.took(slice, token)
    }
  }

  /** What can change while a job is checked, without asking the cluster. */
  private asks(chat: null | string | undefined, slice: null | SliceWork, sha256: string): null | SmallJobWhy {
    if (!slice || !this.isLevel(chat, slice)) {
      return 'level'
    }

    const { plan, planId, script } = slice
    const record = this.options.record.get()

    if (!record) {
      return 'record'
    }

    const allowed = record.allowed.find(one => one.slice === slice.id && one.plan === planId && one.project === slice.project)

    if (!allowed || plan !== 'approved' || slice.status !== 'starting') {
      return 'not_allowed'
    }

    if (allowed.sha256 !== sha256 || script?.sha256 !== sha256) {
      return 'script'
    }

    // The plan has another worst case than the one the user approved (project-approvals.ts).
    if (!slice.confirmed) {
      return 'not_allowed'
    }

    const left = this.left()

    return typeof left === 'object' && left !== null ? (left.today < 1 ? 'per_day' : left.now < 1 ? 'at_once' : null) : this.stopped()
  }

  /** The level counts for the slice's own project, and for the chat that asks. */
  private isLevel(chat: null | string | undefined, { project }: SliceWork): boolean {
    if (!this.at(project)) {
      return false
    }

    if (chat === undefined) {
      return true
    }

    const rule = this.options.rules.forChat(chat)

    return rule !== null && rule.level === 'small' && !rule.moved && rule.project?.id === project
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

    // One that the other record has lost is taken for one that runs, as long as a small job can take with a day's wait.
    const now =
      record.ran.filter(({ at, token }) => {
        const run = byToken.get(token)

        return run ? !isOver(run) : at > since
      }).length + others.filter(run => !isOver(run)).length

    return { now: Math.max(limits.atOnce - now, 0), today: Math.max(limits.perDay - today, 0) }
  }

  /** Why nothing can be counted; null when it can. */
  private stopped(): 'clock' | 'record' | null {
    const record = this.options.record.get()

    if (!record) {
      return 'record'
    }

    try {
      this.options.runs()
    } catch {
      return 'record'
    }

    return record.ran.some(({ at }) => at > this.now() + CLOCK_MS) ? 'clock' : null
  }

  private took({ id, project }: SliceWork, token: string): boolean {
    const record = this.options.record.get()

    return (
      record !== null &&
      this.options.record.keep(
        {
          // One allowance is one job.
          allowed: record.allowed.filter(({ slice }) => slice !== id),
          ran: [...record.ran, { at: this.now(), project, slice: id, token }]
        },
        this.now()
      )
    )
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
    let runs: ProjectRun[] = []

    try {
      runs = this.options.runs()
    } catch {
      // `stopped` says so.
    }

    return {
      allowed: (record?.allowed ?? []).filter(one => one.project === project).map(({ slice }) => slice),
      jobs: runs.filter(run => run.project === project && run.item !== null && (isOurs(run) || noted.has(run.token))).map(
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
      ),
      left: this.left() ?? { now: 0, today: 0 },
      limits,
      status: 'ok',
      ...(stopped ? { stopped } : {})
    }
  }
}
