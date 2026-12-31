// Athena's Project section (F39 slice 18): the runs of the projects' work on Expedition. They are in the record of the
// others (project-runs.ts), with `place: 'expedition'`, and a ticket has one job at a time in both places.
//
// - **Written down before it is created.** A job on the workbench is two calls: create the job, then create its run. The
//   run of the record is `intended`, on disk, before the first; its token is the end of the job's name
//   (expedition-run-name.ts). When main asked for the run is on disk before the second (`runAskedAt`): it asks once.
//   The calls themselves are expedition-submit.ts's, for a chat's job and for a ticket's.
// - **An answer that never came is asked for, never sent again.** A look reads the project's jobs for the token
//   (expedition-run-find.ts), and the job's runs. "There is none" counts once a call that was on its way has surely
//   ended (`freshMs`). Until the workbench answers the run stays as it is, in its ticket's way.
//   - A job that is there and was never asked to run, as when the app closed between the two calls: main starts it, when
//     the user's Submit is less than an hour old and nothing is in the way now. Else it ended as `NOT_STARTED`.
// - **The state** comes from the job's own run on the workbench, every half minute while one is not over. A project or a
//   job that is gone there ends the run with no result known.
// - **Submit on a ticket.** The window names a run, a proposal or a slice; which script, in which project of the
//   workbench, main looks up. Main reads the script, and opens its own dialog with the project, the script and the
//   size, each time and at every level of the project: the user's Submit there is the approval. It refuses while the
//   role's level is `read`, access is paused, the project is paused or its slice is not started, and looks at all of it
//   again after the dialog.
// - **Where Athena may only suggest**, `expedition_submit` is written down as a proposal (`propose`).
// - Nothing of a job's script, values or output is logged. What the workbench said of a failure is for the user's eyes.

import path from 'node:path'

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import type { ExpeditionAcceptedSession } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { expeditionCancelOps, type ExpeditionCancelResult } from './expedition-cancel'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { expeditionJobReader } from './expedition-jobs'
import { keepExpeditionJob, readExpeditionKeptJobs } from './expedition-kept-jobs'
import { type ExpeditionLevel, expeditionLevelAllows, expeditionLevelOf } from './expedition-level'
import { expeditionKeyUser } from './expedition-owner'
import { findExpeditionResults, fingerprints, readExpeditionResult, readExpeditionScript } from './expedition-run-files'
import { findExpeditionJob } from './expedition-run-find'
import { endedAs, followedRun } from './expedition-run-states'
import { expeditionRunOutputReader, expeditionWrapperOf } from './expedition-runs'
import { readExpeditionSessionOptions } from './expedition-session-options'
import type { ExpeditionSessionOptions } from './expedition-session-types'
import {
  expeditionMayHave,
  type ExpeditionRunRecord,
  type ExpeditionRunRefusal,
  type ExpeditionRunStart,
  type ExpeditionSubmitResult,
  type ExpeditionSubmits
} from './expedition-submit'
import { checkExpeditionJobValues, EXPEDITION_JOB_FIELDS } from './expedition-submit-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import type { HpcTicketRun } from './hpc-jobs'
import { onMainPoliciesChanged } from './main-policy'
import { ticketTitle } from './project-places'
import { projectProposer } from './project-proposals'
import { projectAnswer } from './project-rule-types'
import { projectRules, type ProjectRules } from './project-rules'
import type {
  ProjectRun,
  ProjectRunCancelResult,
  ProjectRunLogResult,
  ProjectRunSubmit,
  ProjectRunSubmitResult,
  ProjectRunValues
} from './project-run-types'
import { projectRunActive, type ProjectRuns, type ProjectRunsElsewhere, projectRunsOf, readProjectRuns } from './project-runs'
import type { ProjectResultFile, ProjectScriptRefusal, ProjectScriptResult } from './project-slice-types'
import { askOf, isRecord as isRequest, newRunToken, type PlannedRun, plannedRun, submitOf, TOKEN } from './project-submit'

export interface ExpeditionRunTimings {
  /** How often the workbench is asked about the runs that are not over. */
  followMs: number
  /** A call that was made this long ago has ended, whatever became of it. */
  freshMs: number
  /** The longest pause between two looks while the workbench does not answer. */
  restMs: number
  /** How old a Submit may be for main to start a job it left without its run. */
  startWithinMs: number
}

export const EXPEDITION_RUN_TIMINGS: ExpeditionRunTimings = Object.freeze({
  followMs: 30_000,
  freshMs: 2 * 60_000,
  restMs: 10 * 60_000,
  startWithinMs: 60 * 60_000
})

/** How long a chat's new job waits for the word on an earlier one whose answer was lost. */
const REPEATED_MS = 10_000

const CANCEL_MS = 120_000

/** The size of a job nobody gave one, where the workbench lists no profile. */
const SMALLEST = { cpu: 1, memory: 2 }

const isMine = (run: ProjectRun): run is { expedition: NonNullable<ProjectRun['expedition']> } & ProjectRun =>
  run.place === 'expedition' && run.expedition !== undefined

const unsettled = (run: ProjectRun): boolean => run.state === 'intended' || run.state === 'unknown'

const isId = (value: unknown): value is string => typeof value === 'string' && EXPEDITION_PARAMETERS.run_id(value)

const noExpedition = (failure: ExpeditionCallFailure) => ({ failure, status: 'expedition' as const })

export interface ExpeditionRunsOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  expedition: Pick<Expedition, 'call' | 'download' | 'downloadTo' | 'paused' | 'scrubber' | 'state'>
  /** The role's level for Expedition as the signed client config says now. */
  level: () => ExpeditionLevel
  log: (line: string) => void
  now?: () => number
  /** Whether row F28 is on. */
  on: () => boolean
  record: ProjectRuns
  rules: Pick<ProjectRules, 'forChat' | 'paused' | 'pausedIn'>
  submits: () => Pick<ExpeditionSubmits, 'confirm' | 'create'>
  timings?: Partial<ExpeditionRunTimings>
}

type Mine = { expedition: NonNullable<ProjectRun['expedition']> } & ProjectRun

/** Where a ticket's job is, and what its script has to be: null when that is not known, empty for one to confirm. */
interface Target {
  expected: null | string
  projectId: string
  script: string
}

export class ExpeditionRuns implements ExpeditionRunRecord, ProjectRunsElsewhere {
  private readonly now: () => number
  private readonly timings: ExpeditionRunTimings
  /** The runs of chats that were found after the chat was told that they may be lost. */
  private readonly foundLater = new Set<string>()
  private looking: null | Promise<void> = null
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | undefined
  /** How many looks in a row the workbench did not answer. */
  private silent = 0

  constructor(private readonly options: ExpeditionRunsOptions) {
    this.now = options.now ?? Date.now
    this.timings = { ...EXPEDITION_RUN_TIMINGS, ...options.timings }
  }

  on(): boolean {
    return this.options.record.on()
  }

  /** When the first look is, once there is a reason for one. */
  get soonMs(): number {
    return Math.min(3000, this.timings.followMs)
  }

  /** Nothing is looked for any more: the app quits. */
  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
  }

  private runs(): Mine[] {
    return readProjectRuns(this.options.athenaDir).filter(isMine)
  }

  private run(token: string): Mine | undefined {
    return this.runs().find(run => run.token === token)
  }

  /** Change one run. Whether that is on disk. */
  private put(token: string, next: (run: Mine) => ProjectRun): boolean {
    return this.options.record.update(runs => runs.map(run => (run.token === token && isMine(run) ? next(run) : run)))
  }

  // ── A job that is created, as expedition-submit.ts makes it (`ExpeditionRunRecord`) ──

  work(chat: null | string): ReturnType<ExpeditionRunRecord['work']> {
    const work = this.on() ? (this.options.record.slices?.work(chat, false, 'expedition') ?? null) : null

    if (work === null) {
      return null
    }

    return 'refused' in work
      ? { refused: work.refused as ExpeditionRunRefusal }
      : { slice: { minutes: work.slice.most.minutes, position: work.slice.position, title: work.slice.title } }
  }

  async begin(start: ExpeditionRunStart): Promise<{ token: string } | ExpeditionRunRefusal | null> {
    const { expedition, record } = this.options

    if (!this.on()) {
      return null
    }

    const { chat, projectId, projectName, script, ticket } = start
    const work = ticket ? null : (record.slices?.work(chat, false, 'expedition') ?? null)

    if (work && 'refused' in work) {
      return work.refused as ExpeditionRunRefusal
    }

    const slice = work && 'slice' in work ? work.slice : null
    const its = ticket ? null : await readExpeditionScript(expedition, projectId, script)
    // What was there before the job, to tell it from what the job makes.
    const seen = slice ? await fingerprints(expedition, projectId, slice.names) : { files: ticket?.before }

    if ('failure' in seen) {
      return { status: seen.failure }
    }

    const token = newRunToken()
    let refused: ExpeditionRunRefusal | null = null

    try {
      // The check and the write are one step, as for a job on the HPC.
      record.change(runs => {
        const active = ticket
          ? record.ofTicket(runs, ticket)
          : (record.ofScript(
              runs.filter(run => run.expedition?.projectId === projectId),
              script,
              'expedition'
            ) ?? record.ofItem(runs, slice?.item ?? null))

        if (active) {
          refused = record.busyWith(active)

          return runs
        }

        const run: ProjectRun = {
          asked: start.asked,
          end: null,
          expedition: { ...(seen.files ? { before: seen.files } : {}), projectId, projectName },
          folder: null,
          intendedAt: new Date(this.now()).toISOString(),
          item: ticket?.item ?? slice?.item ?? null,
          jobId: null,
          origin: ticket ? 'ticket' : 'chat',
          output: null,
          place: 'expedition',
          previous: ticket?.previous ?? null,
          project: ticket?.project ?? slice?.project ?? null,
          script,
          scriptSha256: ticket?.scriptSha256 ?? (its && typeof its === 'object' && 'sha256' in its ? its.sha256 : null),
          session: chat,
          slice: ticket?.slice ?? slice?.id ?? null,
          state: 'intended',
          submittedAt: null,
          token,
          usage: null,
          values: { ...start.values }
        }

        record.underWay.add(token)

        return [run, ...runs]
      })
    } catch (error) {
      record.underWay.delete(token)

      return record.notRecorded(error)
    }

    return refused ?? { token }
  }

  async repeated(chat: null | string, projectId: string, script: string): Promise<ExpeditionRunRefusal | null> {
    const { record } = this.options

    if (!this.on()) {
      return null
    }

    const own = (run: Mine) =>
      run.origin === 'chat' && run.session === chat && run.script === script && run.expedition.projectId === projectId

    const lost = () => this.runs().find(run => own(run) && unsettled(run) && !record.underWay.has(run.token))

    if (lost()) {
      await Promise.race([this.look(), new Promise(resolve => setTimeout(resolve, REPEATED_MS).unref?.())])
    }

    const active = lost() ?? this.runs().find(run => own(run) && projectRunActive(run) && this.foundLater.has(run.token))

    if (!active) {
      return null
    }

    this.foundLater.delete(active.token)

    return record.busyWith(active)
  }

  notSubmitted(token: string): void {
    this.put(token, run => ({ ...run, state: 'not_submitted' }))
  }

  created(token: string, jobId: string): boolean {
    return this.put(token, run => ({ ...run, jobId, state: 'submitted', submittedAt: new Date(this.now()).toISOString() }))
  }

  async lost(token: string, failure: ExpeditionCallFailure): Promise<'not_submitted' | 'unknown' | { jobId: string }> {
    const run = this.run(token)
    const user = await expeditionKeyUser(this.options.expedition)

    if (!run || 'failure' in user) {
      return 'unknown'
    }

    const found = await findExpeditionJob(this.options.expedition, { projectId: run.expedition.projectId, token, username: user.username })

    // An answer, though it was an error, ended the call: a job that is not there now is not on its way.
    return typeof found === 'object' ? { jobId: found.jobId } : found === 'none' && failure === 'workbench_error' ? 'not_submitted' : 'unknown'
  }

  async start(token: string): Promise<'unknown' | { failure: ExpeditionCallFailure } | { runId: string }> {
    const run = this.run(token)
    const jobId = run?.jobId ?? null
    const askedAt = new Date(this.now()).toISOString()

    // On disk before it is sent: a job whose run was asked for is never asked again.
    if (!run || jobId === null || !this.put(token, known => ({ ...known, expedition: { ...known.expedition, runAskedAt: askedAt } }))) {
      return 'unknown'
    }

    const { projectId } = run.expedition

    const answer = await expeditionOpCall(this.options.expedition, 'createJobRun', {
      body: {},
      params: { job_id: jobId, project_id: projectId }
    })

    let runId = 'failure' in answer || !isRecord(answer.body) ? null : answer.body.id

    if (!isId(runId)) {
      const failure = 'failure' in answer ? answer.failure : 'workbench_error'
      const read = expeditionMayHave(failure) ? await expeditionJobReader(this.options.expedition).runsOf(projectId, jobId, 20) : null

      runId = read && !('failure' in read) ? read.runs.at(-1)?.id : null

      if (!isId(runId)) {
        // An error that came back ended the call; without an answer it may still be carried out, and a look says so.
        if (failure === 'unreachable' || (read && 'failure' in read)) {
          return 'unknown'
        }

        this.put(token, known => endedAs(known, 'NOT_STARTED', this.now()))

        return { failure }
      }
    }

    const its = runId

    this.put(token, known => ({ ...known, expedition: { ...known.expedition, runId: its } }))

    return { runId: its }
  }

  over(token: string): void {
    this.options.record.underWay.delete(token)

    if (this.run(token) && projectRunActive(this.run(token)!)) {
      this.lookIn(this.timings.followMs)
    }
  }

  // ── What became of a run ──────────────────────────────────────────────────

  /** Look in `ms`, in place of the look that was to come. */
  lookIn(ms: number): void {
    clearTimeout(this.timer)

    if (this.stopped) {
      return
    }

    this.timer = setTimeout(() => void this.look(), ms)
    this.timer.unref?.()
  }

  /** Ask the workbench about every run that is not over. One look at a time. Never rejects. */
  look(): Promise<void> {
    this.looking ??= this.once()
      .catch(error => {
        this.options.log(`[athena] expedition runs: look failed: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        this.looking = null
      })

    return this.looking
  }

  private waiting(): Mine[] {
    const { record } = this.options

    return this.runs().filter(
      run => !record.underWay.has(run.token) && (projectRunActive(run) || (run.state === 'ended' && run.slice !== null && run.results === undefined))
    )
  }

  private async once(): Promise<void> {
    const { expedition, on } = this.options

    if (!this.on() || !on() || expedition.paused || this.waiting().length === 0) {
      return
    }

    const user = await expeditionKeyUser(expedition)

    this.silent = 'failure' in user ? this.silent + 1 : 0

    if (!('failure' in user)) {
      for (const run of this.waiting()) {
        await (run.jobId === null ? this.search(run, user.username) : run.state === 'ended' ? this.results(run) : this.follow(run))
      }
    }

    if (this.waiting().length > 0) {
      this.lookIn(Math.min(this.timings.restMs, this.timings.followMs * 2 ** this.silent))
    }
  }

  /** Whether a call made at this time has surely ended. */
  private past(at: string): boolean {
    return this.now() - Date.parse(at) >= this.timings.freshMs
  }

  /** The job of a run whose creation was not answered. */
  private async search(run: Mine, username: string): Promise<void> {
    const { athenaDir, expedition, log } = this.options
    const { projectId } = run.expedition
    const past = this.past(run.intendedAt)
    const found = await findExpeditionJob(expedition, { projectId, token: run.token, username })

    if (typeof found !== 'object') {
      if (found === 'none' && past) {
        log('[athena] expedition runs: a run was looked for: not_submitted')
        this.notSubmitted(run.token)
      }

      return
    }

    log(`[athena] expedition runs: a run whose answer was lost is job ${found.jobId}`)

    try {
      keepExpeditionJob(athenaDir, {
        ...(run.session ? { chat: run.session } : {}),
        id: found.jobId,
        keptAt: new Date(this.now()).toISOString(),
        output: expeditionWrapperOf(found.script) ? 'wrapper' : 'none',
        projectId,
        script: run.script
      })
    } catch (error) {
      log(`[athena] expedition runs: job ${found.jobId} not kept: ${error instanceof Error ? error.message : String(error)}`)
    }

    if (this.created(run.token, found.jobId)) {
      if (run.origin === 'chat') {
        this.foundLater.add(run.token)
      }

      await this.follow(this.run(run.token)!)
    }
  }

  private async follow(run: Mine): Promise<void> {
    const { expedition } = this.options
    const { projectId, runAskedAt, runId } = run.expedition
    const jobId = run.jobId!
    const reader = expeditionJobReader(expedition)
    let its: null | ReturnType<typeof reader.wireRun> = null
    let failure: ExpeditionCallFailure | null = null

    if (runId === undefined) {
      const read = await reader.runsOf(projectId, jobId, 20)

      if ('failure' in read) {
        ;({ failure } = read)
      } else {
        // The first of its runs is the one main asked for.
        its = read.runs.at(-1) ?? null
      }
    } else {
      const answer = await expeditionOpCall(expedition, 'getJobRun', {
        params: { job_id: jobId, project_id: projectId, run_id: runId }
      })

      if ('failure' in answer) {
        ;({ failure } = answer)
      } else {
        its = reader.wireRun(answer.body)
        failure = its ? null : 'workbench_error'
      }
    }

    if (failure !== null) {
      if (failure === 'not_found') {
        const job = await expeditionOpCall(expedition, 'getJob', { params: { job_id: jobId, project_id: projectId } })

        if ('failure' in job ? job.failure === 'not_found' : true) {
          this.put(run.token, known => endedAs(known, '', this.now()))
        }
      }

      return
    }

    if (its) {
      const seen = its

      await reader.explain([seen])
      this.put(run.token, known => followedRun(known, seen, this.now()))

      const now = this.run(run.token)

      if (now?.state === 'ended') {
        await this.results(now)
      }
    } else if (runAskedAt === undefined && this.mayStart(run)) {
      await this.start(run.token)
    } else if (runAskedAt === undefined || this.past(runAskedAt)) {
      this.put(run.token, known => endedAs(known, 'NOT_STARTED', this.now()))
    }
  }

  /** Whether main may still start the run of a job that was created without it. The user approved it by its Submit. */
  private mayStart({ intendedAt, origin, project, session }: Mine): boolean {
    const { level, rules } = this.options
    const held = (project !== null && rules.paused(project)) || (origin === 'chat' && this.forbidden(session))

    return !held && expeditionLevelAllows(level(), 'full') && this.now() - Date.parse(intendedAt) < this.timings.startWithinMs
  }

  /** Whether nothing of a chat's may start on Expedition now. */
  private forbidden(chat: null | string): boolean {
    const { rules } = this.options
    const rule = rules.forChat(chat)

    return rules.pausedIn(chat) !== null || (rule !== null && projectAnswer(rule.level, 'expedition') === 'never')
  }

  /** What a slice said it would make, once its job ended. Asked again at the next look when the workbench did not say. */
  private async results({ expedition: { before = {}, projectId }, slice, token }: Mine): Promise<void> {
    const { expedition, record } = this.options

    if (slice === null) {
      return
    }

    const names = record.slices?.of(slice)?.names ?? []
    const results = await findExpeditionResults(expedition, projectId, names, before)

    if (results) {
      this.put(token, run => ({ ...run, results }))
    }
  }

  // ── What a window asks of a ticket's job (`ProjectRunsElsewhere`) ─────────

  /** The script a request is about, where it is, and what stands in the way of it. */
  private target({ previous, slice }: PlannedRun): Target | { status: 'chat' | 'unknown_run' } {
    if (previous) {
      return previous.expedition
        ? { expected: previous.scriptSha256, projectId: previous.expedition.projectId, script: previous.script }
        : { status: 'unknown_run' }
    }

    // One that is somewhere else is put there by a chat, as one that is not written yet (the plugin's `slices.how`).
    if (slice?.script?.place !== 'expedition') {
      return { status: 'chat' }
    }

    const { file, folder, sha256 } = slice.script

    return { expected: sha256 ?? '', projectId: folder, script: file }
  }

  /** The script as it is there now, or why there is none to send. */
  private async script({ projectId, script }: Target): Promise<
    ProjectScriptRefusal | ReturnType<typeof noExpedition> | { sha256: string; text: string }
  > {
    const read = await readExpeditionScript(this.options.expedition, projectId, script)

    return typeof read === 'string'
      ? { problem: read === 'missing' ? 'gone' : 'unread', script, status: 'slice_script' }
      : 'failure' in read
        ? noExpedition(read.failure)
        : read
  }

  /** What the workbench offers for a job in this project, which has to be there for the key's user to write in. */
  private async offered(projectId: string): Promise<{ failure: ExpeditionCallFailure } | { name: string; options: ExpeditionSessionOptions }> {
    const { expedition } = this.options
    const user = await expeditionKeyUser(expedition)
    const read = 'failure' in user ? user : await readExpeditionSessionOptions(expedition, projectId, user.username)

    if ('failure' in read) {
      return read
    }

    const project = read.options.projects.find(({ id }) => id === projectId)

    return !project
      ? { failure: 'not_found' }
      : project.permission === 'read'
        ? { failure: 'not_permitted' }
        : { name: project.name, options: read.options }
  }

  /**
   * The values the dialog starts with: those given, in the smallest size the workbench has for them; without a runtime
   * when the one of before is not offered any more. Or what is wrong with them.
   */
  private values(given: ProjectRunValues, { slice }: PlannedRun, name: string, options: ExpeditionSessionOptions) {
    const { runtime, ...rest } = given
    const cpu = Number(given.cpu ?? 0)
    const memory = Number(given.memory ?? 0)
    const fits = options.cpuProfiles.find(profile => profile.cpu >= cpu && profile.memory >= memory)
    const size = fits ?? { cpu: cpu || SMALLEST.cpu, memory: memory || SMALLEST.memory }

    const checked = checkExpeditionJobValues(
      { ...rest, cpu: size.cpu, memory: size.memory, name: given.name ?? name, runs_after: null, schedule: null, timeout: given.timeout ?? (slice?.most.minutes || null) },
      { gpuProfiles: options.gpuProfiles, jobs: [], runtimes: [] }
    )

    const known = options.runtimes.length === 1 && !runtime ? options.runtimes[0]!.id : runtime

    return 'problems' in checked
      ? { problems: checked.problems as Record<string, string> }
      : { values: { ...checked.values, runtime: options.runtimes.some(({ id }) => id === known) ? String(known) : null } }
  }

  private nameOf({ item, planned }: { item: string; planned: PlannedRun }): string {
    const title = ticketTitle(this.home, item) ?? planned.slice?.title ?? ''

    return title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Athena'
  }

  private get home(): string {
    return path.dirname(this.options.athenaDir)
  }

  /** What a Submit would send, for the user to see first. Nothing is created. */
  readonly scriptOf = async (input: unknown): Promise<ProjectScriptResult> => {
    const asked = askOf(input)
    const { athenaDir, expedition, record } = this.options

    if (!asked || !record.slices) {
      return { status: 'bad_request' }
    }

    if (record.slices.paused(asked.project)) {
      return { status: 'project_paused' }
    }

    const planned = plannedRun(asked, readProjectRuns(athenaDir), athenaDir, record.slices)

    if ('status' in planned) {
      return planned
    }

    const target = this.target(planned)

    if ('status' in target) {
      return target
    }

    if (expedition.paused) {
      return { status: 'paused' }
    }

    const offered = await this.offered(target.projectId)
    const script = 'failure' in offered ? noExpedition(offered.failure) : await this.script(target)

    if ('status' in script || 'failure' in offered) {
      return script as Extract<typeof script, { status: string }>
    }

    const values = this.values(planned.previous?.values ?? {}, planned, this.nameOf({ item: asked.item, planned }), offered.options)
    const same = target.expected === null || target.expected === script.sha256

    return {
      ...(planned.slice ? { most: planned.slice.most } : {}),
      script: target.script,
      sha256: script.sha256,
      state: same ? (planned.previous ? 'ran' : 'approved') : target.expected === '' ? 'new' : 'changed',
      status: 'ok',
      text: script.text,
      values: 'values' in values ? { ...values.values } : (planned.previous?.values ?? {})
    }
  }

  readonly submit = async (input: unknown): Promise<ProjectRunSubmitResult> => {
    const request = submitOf(input, EXPEDITION_JOB_FIELDS)
    const { athenaDir, log, record } = this.options

    if (!request) {
      return { status: 'bad_request' }
    }

    const { item, project } = request
    let runs: ProjectRun[]

    try {
      runs = record.whole()
    } catch (error) {
      return record.notRecorded(error)
    }

    const planned = plannedRun(request, runs, athenaDir, record.slices ?? undefined)

    if ('status' in planned) {
      return planned
    }

    const previous = planned.previous?.token ?? null

    const mine: HpcTicketRun = {
      intendedAt: new Date(this.now()).toISOString(),
      item,
      previous,
      project,
      slice: planned.slice?.id ?? null,
      token: ''
    }

    const held = this.held(mine)

    if (held) {
      return held
    }

    const active = record.ofTicket(runs, mine)

    if (active) {
      return this.busy(record.busyWith(active), active.token)
    }

    const sending = [...record.sending].find(run => run.item === item || (previous !== null && run.previous === previous))

    if (sending) {
      return { jobId: null, since: sending.intendedAt, status: 'already_running' }
    }

    record.sending.add(mine)

    try {
      const answer = await this.send(mine, planned, request)

      log(`[athena] expedition runs: a ticket's Submit: ${answer.status}`)

      return answer
    } finally {
      record.sending.delete(mine)
    }
  }

  /** What stands in the way of a ticket's job now; asked before the dialog, and after it. */
  private held(run: HpcTicketRun): null | ProjectRunSubmitResult {
    const { expedition, level, record } = this.options

    if (!expeditionLevelAllows(level(), 'full')) {
      return { status: 'expedition_level' }
    }

    const held = record.slices?.ticket(run) ?? null

    return held ? { status: held.status } : expedition.paused ? { status: 'paused' } : null
  }

  private busy({ job_id: jobId, since, status }: Extract<ExpeditionRunRefusal, { since: string }>, token: string): ProjectRunSubmitResult {
    return status === 'checking' ? { since, status, token } : { jobId, since, status }
  }

  private async send(run: HpcTicketRun, planned: PlannedRun, request: ProjectRunSubmit): Promise<ProjectRunSubmitResult> {
    const { expedition, submits } = this.options
    const target = this.target(planned)

    if ('status' in target) {
      return { status: 'unknown_run' }
    }

    const { projectId, script } = target
    const offered = await this.offered(projectId)

    if ('failure' in offered) {
      return noExpedition(offered.failure)
    }

    const approved = request.scriptSha256 ?? target.expected
    const refused = await this.notApproved(target, approved)

    if ('status' in refused) {
      return refused
    }

    const { cpuProfiles, gpuProfiles, quota, runtimes } = offered.options
    const name = this.nameOf({ item: run.item, planned })
    const values = this.values({ ...planned.previous?.values, ...request.values }, planned, name, offered.options)

    if ('problems' in values) {
      return { problems: values.problems ?? {}, status: 'invalid' }
    }

    const { cpu, gpu, memory } = values.values
    const { slice } = planned

    const said = await submits().confirm({
      options: { cpuProfiles, gpuProfiles, jobs: [], quota, runtimes },
      projectId,
      projectName: offered.name,
      reason: '',
      script,
      session: { cpu, gpu, memory },
      ...(slice ? { slice: { minutes: slice.most.minutes, position: slice.position, title: slice.title } } : {}),
      ticket: ticketTitle(this.home, run.item) ?? name,
      values: values.values
    })

    if ('status' in said) {
      return { status: 'not_confirmed', why: said.status }
    }

    const held = this.held(run)

    if (held) {
      return held
    }

    // The dialog may have been open for minutes.
    const still = await this.notApproved(target, refused.sha256)

    if ('status' in still) {
      return still
    }

    const before = slice ? await fingerprints(expedition, projectId, slice.names) : { files: undefined }

    if ('failure' in before) {
      return noExpedition(before.failure)
    }

    const answer = await submits().create(
      {
        chat: null,
        projectId,
        projectName: offered.name,
        proposed: values.values,
        runtimes,
        script,
        ticket: { before: before.files, item: run.item, previous: run.previous, project: run.project, scriptSha256: still.sha256, slice: run.slice }
      },
      said.values,
      true
    )

    return this.answered(answer, run)
  }

  /** Whether the script is the one the user knows: its hash, or why not. */
  private async notApproved(target: Target, approved: null | string): Promise<{ sha256: string } | ProjectRunSubmitResult> {
    const read = await this.script(target)

    return 'status' in read
      ? read
      : approved !== null && read.sha256 !== approved
        ? { script: target.script, sha256: read.sha256, status: 'script_changed' }
        : { sha256: read.sha256 }
  }

  /** What became of the creation, as the window is told it. */
  private answered(answer: ExpeditionSubmitResult, run: HpcTicketRun): ProjectRunSubmitResult {
    const { athenaDir, record } = this.options

    switch (answer.status) {
      case 'run_not_started':

      case 'submitted':
        // A job that did not start is the ticket's too: its run says so.
        return { jobId: answer.job_id, status: 'submitted', token: this.runs().find(known => known.jobId === answer.job_id)?.token ?? '' }

      case 'already_running':

      case 'checking':
        return this.busy(answer, record.ofTicket(readProjectRuns(athenaDir), run)?.token ?? '')

      case 'not_recorded':
        return { ...answer, where: 'computer' }

      case 'project_paused':

      case 'slice_not_open':

      case 'submit_unknown':
        return { status: answer.status }

      case 'key_refused':

      case 'no_key':

      case 'not_configured':

      case 'not_found':

      case 'not_permitted':

      case 'unreachable':

      case 'workbench_error':
        return noExpedition(answer.status)

      default:
        return { status: 'failed_to_start' }
    }
  }

  /** The run a request names by its token, when it has a job. */
  private named(input: unknown): { jobId: string; run: Mine } | { status: 'bad_request' | 'unknown_run' } {
    const token = isRequest(input) && Object.keys(input).length === 1 ? input.token : null

    if (typeof token !== 'string' || !TOKEN.test(token)) {
      return { status: 'bad_request' }
    }

    const run = this.run(token)

    return run?.jobId ? { jobId: run.jobId, run } : { status: 'unknown_run' }
  }

  readonly cancel = async (input: unknown): Promise<ProjectRunCancelResult> => {
    const { athenaDir, expedition, level, log } = this.options

    if (!expeditionLevelAllows(level(), 'full')) {
      return { status: 'expedition_level' }
    }

    const named = this.named(input)

    if ('status' in named) {
      return named
    }

    if (named.run.expedition.runId === undefined) {
      await this.look()
    }

    const run = this.run(named.run.token)!
    const { projectId, runId } = run.expedition

    if (run.end) {
      return { state: run.end.state, status: 'already_ended' }
    }

    if (runId === undefined) {
      return { status: 'not_found' }
    }

    const { cancel } = expeditionCancelOps(expedition, { athenaDir, log })

    const answer = (await cancel.run(
      { job_id: named.jobId, project_id: projectId, run_id: runId },
      { signal: AbortSignal.timeout(CANCEL_MS) }
    )) as ExpeditionCancelResult

    this.lookIn(0)

    switch (answer.status) {
      case 'already_ended':
        return { state: answer.state, status: 'already_ended' }

      case 'owner_unknown':

      case 'refused':
        return { status: 'other_user' }

      case 'stopped':
        return { status: 'cancelled' }

      default:
        return noExpedition(answer.status)
    }
  }

  readonly logOf = async (input: unknown): Promise<ProjectRunLogResult> => {
    const { athenaDir, expedition } = this.options
    const named = this.named(input)

    if ('status' in named) {
      return named
    }

    const { jobId, run } = named
    const { projectId, runId } = run.expedition
    const kept = readExpeditionKeptJobs(athenaDir).find(job => job.id === jobId && job.projectId === projectId)
    const job = await expeditionOpCall(expedition, 'getJob', { params: { job_id: jobId, project_id: projectId } })

    if ('failure' in job) {
      return job.failure === 'not_found' ? { status: 'not_found' } : noExpedition(job.failure)
    }

    const script = isRecord(job.body) && typeof job.body.script === 'string' ? job.body.script : ''

    if (!kept || kept.output === 'none' || !expeditionWrapperOf(script)) {
      return { status: 'not_kept' }
    }

    const output = runId
      ? await expeditionRunOutputReader(expedition)({ job: { id: jobId, script }, kept, projectId, run: { id: runId, state: 'unknown' } })
      : null

    return output?.status === 'read'
      ? { status: 'ok', text: output.content, truncated: output.truncated }
      : { status: 'file_missing' }
  }

  readonly resultOf = async (input: unknown): Promise<ProjectResultFile> => {
    const { name, token } = isRequest(input) ? input : {}

    if (!isRequest(input) || Object.keys(input).length !== 2 || typeof name !== 'string' || typeof token !== 'string') {
      return { status: 'bad_request' }
    }

    const run = this.run(token)
    const file = run?.results?.find(known => known.name === name)

    return !run || !file
      ? { status: 'unknown_run' }
      : file.path === null
        ? { status: 'missing' }
        : readExpeditionResult(this.options.expedition, run.expedition.projectId, file.path)
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallExpeditionRunsOptions {
  athenaDir: string
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: { onSaved?: Expedition['onSaved'] } & ExpeditionRunsOptions['expedition']
  log: (line: string) => void
  submits: () => ExpeditionSubmits
  timings?: Partial<ExpeditionRunTimings>
}

/**
 * The jobs on Expedition in the record of the projects' runs, which the HPC's install made; null without it (a test of
 * Expedition alone).
 */
export function installExpeditionRuns(options: InstallExpeditionRunsOptions): ExpeditionRuns | null {
  const record = projectRunsOf(options.athenaDir)

  if (!record) {
    return null
  }

  const snapshot = () => options.clientConfig()?.snapshot() ?? null

  const runs = new ExpeditionRuns({
    athenaDir: options.athenaDir,
    expedition: options.expedition,
    level: () => expeditionLevelOf(snapshot()),
    log: options.log,
    on: () => {
      const current = snapshot()

      return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(EXPEDITION_FEATURE))
    },
    record,
    rules: projectRules(options),
    submits: options.submits,
    timings: options.timings
  })

  record.elsewhere = runs

  // At the start, once the app holds the key; when a key is saved; and when a row goes on.
  const soon = () => runs.lookIn(runs.soonMs)

  soon()
  options.expedition.onSaved?.(soon)
  onMainPoliciesChanged(soon)

  return runs
}

/** What puts a job the agent asked for on Expedition on its project's page, where Athena may start none there. */
export function expeditionProposer(options: {
  athenaDir: string
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  log: (line: string) => void
  submits?: Pick<ExpeditionSubmits, 'suggested'>
}): (args: Record<string, unknown>, session: ExpeditionAcceptedSession | null) => boolean {
  const rules = projectRules(options)

  const propose = projectProposer({
    athenaDir: options.athenaDir,
    log: options.log,
    projectOf: chat => rules.forChat(chat)?.project?.id ?? null,
    told: () => projectRunsOf(options.athenaDir)?.proposed()
  })

  return (args, session) => {
    const job = options.submits?.suggested(args)
    const chat = typeof args.chat === 'string' && args.chat !== '' ? args.chat : null
    // A slice's job is of its own ticket, not of a new one.
    const ofSlice = (projectRunsOf(options.athenaDir)?.slices?.work(chat, false, 'expedition') ?? null) !== null

    return Boolean(
      job &&
        session &&
        !ofSlice &&
        propose({
          chat,
          expedition: { projectId: session.values.projectId, projectName: session.projectName },
          folder: null,
          place: 'expedition',
          reason: job.reason,
          script: job.script,
          // The user confirms the script that is there when they submit it.
          scriptSha256: null,
          values: job.values
        })
    )
  }
}
