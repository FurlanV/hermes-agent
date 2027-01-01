// Athena's Project section (F39 slices 01 and 02): the runs of the projects' work. Main keeps the record of every job Athena
// submitted and submits, cancels and reads the log of a job for a ticket of a project.
//
// - **The record** is `$HERMES_HOME/athena/project-runs.json`, `{ "v": 1, "runs": [ProjectRun, …] }`, the newest first:
//   readable by the user only, written whole, flushed to disk and renamed into place. Only main writes it. The plugin
//   `athena_projects` reads it and makes the tickets; main makes none.
//   - Every job is in it, a chat's and a ticket's, and in `hpc-jobs.json`, whose format does not change. A job of that
//     file the record does not have (an older Athena submitted it, or the row was off) is taken over when the row is on
//     at the start, or goes on.
//   - An ended run is dropped after 90 days; one that is not over never is.
//   - **Written before it is sent** (slice 02). A run is `intended`, on disk, before anything of it reaches the cluster; a
//     run that cannot be written is not sent. One step checks that no run of the same work is not over and writes it
//     (`begin`): two windows, two chats, or a ticket and a chat at once get one job.
//   - **A record that cannot be read whole is not written over**: a damaged file, or a newer Athena's, may hold runs that
//     are not over. Nothing is submitted then (`not_recorded`, with `record`), and the user is told which file it is.
// - **After a crash, or an answer that never came** (slice 02), main asks the cluster (project-run-lost.ts, `look`): at
//   the start, each time the connection is up, and again some minutes later while a run is not settled. The answer is
//   the job, or that nothing was submitted, or that nobody can know: the run is `unknown`, and stays in its ticket's way
//   until the user says what became of it (`settle`). Main never decides that. While access is paused, or with no
//   connection, nothing is asked and the run stays as it is.
//   - **The user's word is written into the receipt** before it counts, so an `sbatch` that still tries, and gets its job
//     after all, cancels it (hpc-receipt.ts). For a day the looks ask about such a run too: what the command did is kept
//     with it (`late`). A job nobody cancelled is the run's after all, unless the work was submitted again since: then
//     main cancels it.
// - **The state** follows from what the watch of Athena's jobs reads anyway (hpc-job-watch.ts, `onRead`): no read of its
//   own. How long a job ran and the most memory it held are in the same lines of the accounting.
// - **Submit on a ticket.** The window names the ticket, the run to repeat and the values the user saw. The script and
//   the folder are that run's: a window cannot name a path. The user's press is the approval, so no dialog opens;
//   everything else is as for the agent's `hpc_submit` (hpc-jobs.ts `submitTicket`), and is refused as there: while
//   access is paused or the cluster is not connected, a script outside the session's folders or in a denied one, a
//   `#SBATCH` line the values do not cover, what `sbatch` refuses. No model is part of it, so F26 has nothing to check.
//   - A ticket has no chat, so its session is the one the user last accepted for the script's folder
//     (hpc-saved-sessions.ts). With none the answer is `no_folder`.
//   - A ticket has one run at a time: a second Submit, also of another window, is answered `already_running`, or
//     `checking` while it is not known whether the one before was submitted. A chat's job of the ticket's script counts
//     when it was submitted after the job that the ticket repeats had ended, by Slurm's word: main sees an end later.
//     Where Slurm did not say when, every one submitted after that job counts. `checking` names the run in the way, so the
//     user can settle a chat's too.
//   - The script must be the one of the run it repeats, by its SHA-256. Another one is submitted when the user says so for
//     that very script (`script_changed`, `scriptSha256`).
// - **A chat's `hpc_submit`** is refused `already_running` for a script that a ticket runs now. A job of the chat's own
//   whose answer was lost, and that was found later, is told the same way, once: the agent asks again because it never
//   heard of it. While nobody can say what became of such a job, the user is asked in the dialog, once for each.
// - **Cancel and log** are the HPC page's (hpc-view-job.ts), for the job of a run named by its token.
// - **The channels** (`athena:projects:*`) are row F39's: not registered while it is off, and each call asks the row
//   again and must come from the main frame of one of the app's own windows. What reaches the cluster needs row F19 too.
// - **A job on Expedition** (F39 slice 18) is in the same record, with its place, and a ticket has one job at a time in
//   both. What is asked of one goes to expedition-project-runs.ts; nothing here asks the cluster about it.
// - **A small job of a slice** (slice 17, project-small-jobs.ts): the user started the slice, and the window asks to send its
//   job (`runSmall`). It names the slice, and the script that was on the screen by its SHA-256: the values are the slice's
//   worst case, with the account and the partition of a session the user accepted for the project in this run of the app.
//   It is one try: whatever it answers, another job needs another Start. When it is no small job, nothing is sent (`asks`)
//   and the window shows the form of a Submit. Its run has `asked: false`.
// - With the row off nothing is written. No path, value or title is logged: a job's id and the word of the answer only.

import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { type HpcAgentSessions, hpcWindowChannel } from './hpc-agent-session'
import { type HpcSessionValues, hpcWriteFolders, sameHpcSession } from './hpc-agent-session-types'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, HPC_CLUSTER_FEATURE, insideFolder } from './hpc-cluster-types'
import { hpcResolve } from './hpc-files'
import { hpcJobTime } from './hpc-job-types'
import {
  type HpcJobs,
  type HpcKeptJob,
  type HpcRunRecord,
  type HpcRunStart,
  type HpcSubmitResult,
  type HpcSubmittedJob,
  type HpcTicketRun,
  type HpcTicketSubmit,
  keepHpcJob,
  readHpcKeptJobs,
  updateHpcKeptJobs
} from './hpc-jobs'
import {
  cancelHpcJob,
  type HpcAccountedJob,
  hpcEndedAt,
  hpcJobOwner,
  hpcJobPlaces,
  type HpcJobsRead,
  hpcMemoryBytes
} from './hpc-queue'
import { closeHpcReceipt } from './hpc-receipt'
import { hpcChatKey, hpcShellKey } from './hpc-run'
import { readHpcSavedSessions } from './hpc-saved-sessions'
import { statusOf } from './hpc-status'
import { hpcViewJobCancel, type HpcViewJobOptions, hpcViewJobOutput } from './hpc-view-job'
import { onMainPoliciesChanged } from './main-policy'
import { policyRefusalMessage } from './policy-seams'
import type { ProjectApprovals } from './project-approvals'
import { proposedRun } from './project-proposals'
import { findResults, readResult, type ResultPlaces } from './project-results'
import { notConnected, settleOf, submitAnswer, tokenOf } from './project-run-asks'
import { findLostRuns, type LostRunsAsk, runCandidates, type RunFinding } from './project-run-lost'
import {
  PLANS_FEATURE,
  PROJECT_RUN_CHANNELS,
  type ProjectRecordProblem,
  type ProjectRun,
  type ProjectRunCancelResult,
  type ProjectRunCandidatesResult,
  type ProjectRunLate,
  type ProjectRunLogResult,
  type ProjectRunNotConnected,
  type ProjectRunSettleResult,
  type ProjectRunState,
  type ProjectRunSubmit,
  type ProjectRunSubmitResult,
  type ProjectRunUsage,
  type ProjectRunView,
  PROJECTS_FEATURE
} from './project-run-types'
import {
  overMost,
  PROJECT_SLICE_CHANNELS,
  type ProjectResultFile,
  type ProjectRunFile,
  type ProjectScriptResult,
  type SlicesApproveResult
} from './project-slice-types'
import type { ProjectSlices } from './project-slices'
import type { SmallJobWhy } from './project-small-job-types'
import type { SmallJobs, SmallStart } from './project-small-jobs'
import { askOf, isRecord, newRunToken, type PlannedRun, plannedRun, sentScript, shownScript, submitOf, TOKEN } from './project-submit'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_RUNS_FILE = 'project-runs.json'

/** An ended run is dropped after this many days. */
export const PROJECT_RUNS_DAYS = 90

export interface ProjectRunTimings {
  /** How long after a look the next one comes, while the user has to say what became of a run. */
  againMs: number
  /** A receipt without an id that is newer than this may still get one. */
  freshMs: number
  /** The same while the cluster may still say it: twice as long after each look that did not, up to `againMs`. */
  soonMs: number
  /** How long each step on the login node may take. */
  stepMs: number
}

export const PROJECT_RUN_TIMINGS: ProjectRunTimings = Object.freeze({
  againMs: 10 * 60_000,
  freshMs: 2 * 60_000,
  soonMs: 15_000,
  stepMs: 30_000
})

const VERSION = 1

/** How long the step that looks for the script's folder may take. */
const RESOLVE_MS = 20_000

/** How long a chat's new job waits for the word on an earlier one whose answer was lost. */
const REPEATED_MS = 10_000

/** The most folders of saved sessions that are resolved to find a script's: they share one command line. */
const MAX_RESOLVED_FOLDERS = 64

/** How long the cluster is asked about a run after the user said what became of it. */
const DOUBTED_MS = 86_400_000


const STATES: ReadonlySet<string> = new Set<ProjectRunState>([
  'ended',
  'intended',
  'not_submitted',
  'running',
  'submitted',
  'unknown'
])

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

/** Resolves when `work` is done, or after `ms`: the work goes on. */
async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined

  await Promise.race([
    work,
    new Promise(resolve => {
      timer = setTimeout(resolve, ms)
    })
  ])
  clearTimeout(timer)
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Whether a run is not over: its ticket has no other meanwhile, and it is never dropped. */
export const projectRunActive = (run: Pick<ProjectRun, 'state'>): boolean =>
  run.state !== 'ended' && run.state !== 'not_submitted'

/** Whether main does not know what became of a run. */
const unsettled = (run: Pick<ProjectRun, 'state'>): boolean => run.state === 'intended' || run.state === 'unknown'

// ── The record ──────────────────────────────────────────────────────────────

/** The record is there, and holds what this build cannot read: it is not written over. */
class RecordProblem extends Error {
  constructor(
    readonly record: ProjectRecordProblem,
    file: string
  ) {
    super(
      record === 'newer'
        ? `The record of your jobs is from a newer version of Athena: ${file}. Update Athena.`
        : `The record of your jobs is damaged: ${file}. Check your jobs on the HPC page, then move this file to another ` +
            'folder and restart Athena.'
    )
  }
}

/**
 * The runs this build can read, the newest first, and why others may be lost when the file is written: null when none
 * would be. Throws the system's error when the file is there and cannot be read.
 */
function loadProjectRuns(athenaDir: string): { problem: null | RecordProblem; runs: ProjectRun[] } {
  const file = path.join(athenaDir, PROJECT_RUNS_FILE)
  let text: string

  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (isMissing(error)) {
      return { problem: null, runs: [] }
    }

    throw error
  }

  let data: { runs?: unknown; v?: unknown } | null

  try {
    data = JSON.parse(text) as typeof data
  } catch {
    data = null
  }

  if (data?.v !== VERSION || !Array.isArray(data.runs)) {
    const newer = typeof data?.v === 'number' && data.v > VERSION

    return { problem: new RecordProblem(newer ? 'newer' : 'damaged', file), runs: [] }
  }

  let problem: null | RecordProblem = null

  const runs = data.runs.filter((run): run is ProjectRun => {
    const given = (run ?? {}) as Partial<ProjectRun>

    // Without a token nothing can be asked about it.
    if (typeof given.token !== 'string' || !TOKEN.test(given.token)) {
      return false
    }

    if (typeof given.state === 'string' && !STATES.has(given.state)) {
      problem = new RecordProblem('newer', file)

      return false
    }

    const whole = given.state !== undefined && typeof given.script === 'string' && isRecord(given.values)

    problem ??= whole ? null : new RecordProblem('damaged', file)

    return whole
  })

  return { problem, runs }
}

/** The runs, the newest first. Empty when there is no file, or none this build can read. */
export function readProjectRuns(athenaDir: string): ProjectRun[] {
  try {
    return loadProjectRuns(athenaDir).runs
  } catch {
    return []
  }
}

function writeProjectRuns(athenaDir: string, runs: readonly ProjectRun[]): void {
  const file = path.join(athenaDir, PROJECT_RUNS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })

  const handle = openSync(tmp, 'w', 0o600)

  try {
    writeFileSync(handle, `${JSON.stringify({ v: VERSION, runs }, null, 2)}\n`)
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
  syncFolder(athenaDir)
}

/** The rename too is on disk before a run is sent. */
function syncFolder(folder: string): void {
  try {
    const handle = openSync(folder, 'r')

    try {
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
  } catch {
    // Windows opens no folder; there the rename is the file system's to keep.
  }
}

// ── What Slurm's lines say of a run ─────────────────────────────────────────

/** How long a job ran, in seconds; null when the text is no time. */
const seconds = (text: string): null | number => {
  if (/^[0:-]+$/.test(text)) {
    return 0
  }

  const time = hpcJobTime(text)

  return typeof time === 'number' ? time : null
}

const largest = (values: readonly (null | number)[]): null | number => {
  const known = values.filter(value => value !== null)

  return known.length > 0 ? Math.max(...known) : null
}

/** What a job used, from its lines of the accounting: its longest task, and the most memory one task held. */
export function projectRunUsage(lines: readonly HpcAccountedJob[]): null | ProjectRunUsage {
  const memory = largest(lines.map(line => hpcMemoryBytes(line.maxMemory) || null))

  const usage = {
    elapsedSeconds: largest(lines.map(line => seconds(line.elapsed))),
    maxRssMb: memory === null ? null : Math.max(1, Math.round(memory / 1024 ** 2))
  }

  return usage.elapsedSeconds === null && usage.maxRssMb === null ? null : usage
}

/** A run as its kept job says it ended, with what the read that saw it says of the job. */
function endedRun(run: ProjectRun, job: HpcKeptJob, read: null | Pick<HpcJobsRead, 'accounting' | 'clock'>): ProjectRun {
  const endedAt = read ? hpcEndedAt(read, job.id) : null

  return {
    ...run,
    end: {
      at: job.ended!.at,
      ...(endedAt === null ? {} : { endedAt: new Date(endedAt).toISOString() }),
      exitCode: job.ended!.exitCode,
      state: job.ended!.state
    },
    state: 'ended',
    usage: projectRunUsage(read?.accounting?.filter(line => line.jobId === job.id) ?? [])
  }
}

/** The run of a job, a chat's unless a ticket is named. */
function runOf(job: HpcKeptJob, more: Partial<ProjectRun> = {}): ProjectRun {
  return {
    asked: job.asked,
    end: null,
    folder: null,
    intendedAt: job.submittedAt,
    item: null,
    jobId: job.id,
    origin: 'chat',
    output: job.output ?? null,
    place: 'hpc',
    previous: null,
    project: null,
    script: job.script,
    scriptSha256: null,
    session: job.session ?? null,
    slice: null,
    state: 'submitted',
    submittedAt: job.submittedAt,
    token: newRunToken(),
    usage: null,
    values: job.values,
    ...more
  }
}

// ── The runs ────────────────────────────────────────────────────────────────

export interface ProjectRunsOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cluster: Pick<HpcCluster, 'client' | 'paused' | 'scrubber' | 'signInQuietly'>
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths: () => readonly string[]
  jobs: Pick<HpcJobs, 'submitTicket' | 'ticketValues'>
  log: (line: string) => void
  now?: () => number
  /** Whether row F39 is on. */
  on: () => boolean
  /** Told after each change of the record. */
  onChange?: () => void
  /** Told when the user's act changed the queue: what main keeps of it is out of date. */
  onQueueChanged?: (how: 'cancelled' | 'submitted') => void
  sessions: Pick<HpcAgentSessions, 'acceptedIn' | 'closeForTicket' | 'openForTicket'>
  /** The plans' slices (F39 slice 11). Default: none, and a ticket's job is repeated as it ran. */
  slices?: ProjectSlices
  /** What the user approved of the plans' slices (F39 slice 11). Default: nothing is kept, and none is confirmed. */
  approvals?: ProjectApprovals
  /** The small jobs (F39 slice 17). Default: there are none. */
  small?: Pick<SmallJobs, 'at' | 'over' | 'seen' | 'settled' | 'showed' | 'start' | 'submitted'>
  timings?: Partial<ProjectRunTimings>
}

/** What runs the jobs of the other place, for what a window asks of one (expedition-project-runs.ts, F39 slice 18). */
export interface ProjectRunsElsewhere {
  cancel: (input: unknown) => Promise<ProjectRunCancelResult>
  logOf: (input: unknown) => Promise<ProjectRunLogResult>
  resultOf: (input: unknown) => Promise<ProjectResultFile>
  scriptOf: (input: unknown) => Promise<ProjectScriptResult>
  /** The user's word on a run that is `unknown`. */
  settle: (input: unknown) => Promise<ProjectRunSettleResult>
  /** The app quits: nothing is looked for any more. */
  stop: () => void
  submit: (input: unknown) => Promise<ProjectRunSubmitResult>
}

/** Whether a job is on the HPC: what asks the cluster of a run looks at these only. */
const onHpc = (run: Pick<ProjectRun, 'place'>): boolean => run.place !== 'expedition'

/** The record in this main, by its folder: Expedition is installed after the HPC, and shares it. */
const installed = new Map<string, ProjectRuns>()

export const projectRunsOf = (athenaDir: string): null | ProjectRuns => installed.get(athenaDir) ?? null

export class ProjectRuns implements HpcRunRecord {
  private readonly now: () => number
  private readonly timings: ProjectRunTimings
  /** The Submits on a ticket that are being checked: their run is in the record once they are sent. */
  readonly sending = new Set<HpcTicketRun>()
  /** The runs whose submission is not answered yet: nobody looks for them. */
  readonly underWay = new Set<string>()
  /** The jobs on Expedition; null while main has none there. */
  elsewhere: null | ProjectRunsElsewhere = null
  /** The runs of chats that were found after the chat was told that they may be lost. */
  private readonly foundLater = new Set<string>()
  /** The runs of chats nobody can account for, that the user knows of and went on. */
  private readonly passedOver = new Set<string>()
  /** The look that is under way; the next one starts after it. */
  private looking: Promise<unknown> = Promise.resolve()
  /** The next look by the clock. */
  private lookAgain: { at: number; timer: ReturnType<typeof setTimeout> } | null = null
  /** The runs whose files are being looked for on the cluster. */
  private readonly lookingAt = new Set<string>()
  /** How many looks by the clock there were since the cluster last said what became of every run. */
  private notSaid = 0

  constructor(private readonly options: ProjectRunsOptions) {
    this.now = options.now ?? Date.now
    this.timings = { ...PROJECT_RUN_TIMINGS, ...options.timings }
  }

  /** Whether row F39 is on. */
  on(): boolean {
    return this.options.on()
  }

  /** The slices of the projects' plans. */
  get slices(): null | ProjectSlices {
    return this.options.slices ?? null
  }

  /** What the user approved of them. */
  get approvals(): null | ProjectApprovals {
    return this.options.approvals ?? null
  }

  /** Whether what a window names, a run, a proposal or a slice, is a job on Expedition. */
  isElsewhere(input: unknown): boolean {
    const { previous, slice, token } = isRecord(input) ? input : {}
    const named = token ?? previous

    try {
      if (typeof named === 'string' && TOKEN.test(named)) {
        const { athenaDir } = this.options
        const run = readProjectRuns(athenaDir).find(known => known.token === named) ?? proposedRun(athenaDir, named)

        return run !== undefined && !onHpc(run)
      }

      return typeof slice === 'string' && this.slices?.of(slice)?.place === 'expedition'
    } catch {
      return false
    }
  }

  /** Nothing is looked for any more: the app quits. */
  stop(): void {
    clearTimeout(this.lookAgain?.timer)
  }

  /** Every run, as the windows are told them: without the chat's id. */
  list(): ProjectRunView[] {
    return readProjectRuns(this.options.athenaDir).map(({ notify: _notify, saidAt: _saidAt, session: _session, ...run }) =>
      run.expedition ? { ...run, expedition: { ...run.expedition, before: undefined } } : run
    )
  }

  /**
   * Take over the kept jobs the record does not have, and the ends it missed while the row was off. Only jobs the
   * record would keep: one that ended, or was submitted and never heard of again, more than 90 days ago is left out.
   * A job of a run that is not over and that `hpc-jobs.json` has dropped is kept there again: the watch reads that file.
   */
  takeOver(): void {
    if (!this.options.on()) {
      return
    }

    const jobs = readHpcKeptJobs(this.options.athenaDir)
    const since = this.now() - PROJECT_RUNS_DAYS * 86_400_000

    this.update(runs => {
      const kept = new Map(jobs.map(job => [job.id, job]))
      const known = new Set(runs.filter(onHpc).map(run => run.jobId))

      const missing = jobs
        .filter(job => !known.has(job.id) && Date.parse(job.ended?.at ?? job.submittedAt) >= since)
        .map(job => (job.ended ? endedRun(runOf(job), job, null) : runOf(job)))

      const now = runs.map(run => {
        const job = run.jobId === null || !onHpc(run) ? undefined : kept.get(run.jobId)

        return projectRunActive(run) && job?.ended ? endedRun(run, job, null) : run
      })

      // By their times only when there is no other way to place them: the clock may have been set back.
      return missing.length === 0
        ? now
        : [...missing, ...now].sort((a, b) => b.intendedAt.localeCompare(a.intendedAt))
    })

    const kept = new Set(jobs.map(job => job.id))

    for (const run of readProjectRuns(this.options.athenaDir)) {
      if (onHpc(run) && projectRunActive(run) && run.jobId !== null && !kept.has(run.jobId)) {
        this.keep(run, run.jobId)
      }
    }
  }

  /** A job was proposed for a ticket (project-proposals.ts): the windows ask again. */
  proposed(): void {
    this.options.onChange?.()
  }

  // ── A submission, as hpc-jobs.ts makes it (`HpcRunRecord`) ───────────────

  /** A ticket's Submit began with the row on: its job is recorded also when the row went off meanwhile. */
  keeps(ticket: HpcTicketRun | null): boolean {
    return ticket !== null || this.options.on()
  }

  begin(start: HpcRunStart): HpcSubmitResult | { token: string } {
    const { script, session, slice, ticket } = start
    const token = ticket?.token ?? newRunToken()
    let refused: HpcSubmitResult | null = null

    try {
      // The check and the write are one step: nothing is awaited between them, and only main writes the file.
      this.change(runs => {
        const active = ticket
          ? this.ofTicket(runs, ticket)
          : (this.ofScript(runs, script) ?? this.ofItem(runs, slice?.item ?? null))

        if (active) {
          refused = this.busyWith(active)

          return runs
        }

        const run: ProjectRun = {
          asked: start.asked,
          end: null,
          folder: start.folder,
          intendedAt: ticket?.intendedAt ?? new Date(this.now()).toISOString(),
          item: ticket?.item ?? slice?.item ?? null,
          jobId: null,
          notify: start.notify,
          origin: ticket ? 'ticket' : 'chat',
          output: null,
          place: 'hpc',
          previous: ticket?.previous ?? null,
          project: ticket?.project ?? slice?.project ?? null,
          script,
          scriptSha256: start.scriptSha256,
          session,
          slice: ticket?.slice ?? slice?.id ?? null,
          state: 'intended',
          submittedAt: null,
          token,
          usage: null,
          values: start.values
        }

        this.underWay.add(token)

        return [run, ...runs]
      })
    } catch (error) {
      this.underWay.delete(token)
      this.options.log(`[athena] project runs: a run could not be written down: ${messageOf(error)}`)

      return this.notRecorded(error)
    }

    return refused ?? { token }
  }

  /** The run could not be written down on this computer, so it is not sent. */
  notRecorded(error: unknown): Extract<HpcSubmitResult, { status: 'not_recorded' }> {
    return {
      message: messageOf(error),
      ...(error instanceof RecordProblem ? { record: error.record } : {}),
      status: 'not_recorded',
      where: 'computer'
    }
  }

  over(token: string): void {
    if (this.underWay.delete(token) && readProjectRuns(this.options.athenaDir).some(run => run.token === token && unsettled(run))) {
      this.lookSoon(this.timings.soonMs)
    }
  }

  notSubmitted(token: string): boolean {
    return this.update(runs => runs.map(run => (run.token === token ? { ...run, state: 'not_submitted' } : run)))
  }

  /** A job was submitted, from a chat or for a ticket. */
  submitted({ folder, job, scriptSha256, token }: HpcSubmittedJob): void {
    if (token !== null) {
      this.accept(token, job, folder)
    } else if (this.options.on()) {
      // The row went on while the job was on its way.
      this.update(runs => [
        runOf(job, { folder, scriptSha256 }),
        ...runs
      ])
    }
  }

  async lost(token: string, ms: number): Promise<'not_submitted' | 'unknown' | { jobId: string }> {
    this.underWay.delete(token)

    // The connection may have gone with the answer: signed in again with what main holds, as for a tool of the agent's.
    await within(
      this.options.cluster.signInQuietly().then(failure => (failure ? undefined : this.look())),
      ms
    )

    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (run?.jobId) {
      // Told now, so not once more.
      this.foundLater.delete(token)

      return { jobId: run.jobId }
    }

    return run?.state === 'not_submitted' ? 'not_submitted' : 'unknown'
  }

  async repeated({ item = null, known = [], script, session }: Parameters<HpcRunRecord['repeated']>[0]): ReturnType<HpcRunRecord['repeated']> {
    if (!this.options.on()) {
      return null
    }

    const own = (run: ProjectRun) => onHpc(run) && run.origin === 'chat' && run.session === session && run.script === script

    const lost = () =>
      readProjectRuns(this.options.athenaDir).filter(
        run => own(run) && unsettled(run) && !this.underWay.has(run.token)
      )

    // The chat's last answer for this script was "not known": the cluster may say by now.
    if (lost().length > 0) {
      await within(this.look(), REPEATED_MS)
    }

    const runs = readProjectRuns(this.options.athenaDir)

    const active =
      this.ofScript(runs, script) ??
      this.ofItem(runs, item) ??
      runs.find(run => own(run) && projectRunActive(run) && this.foundLater.has(run.token))

    if (active) {
      this.foundLater.delete(active.token)

      return { refused: this.busyWith(active) }
    }

    for (const token of known) {
      this.passedOver.add(token)
    }

    const earlier = lost().filter(run => !this.passedOver.has(run.token))

    return earlier.length > 0
      ? { earlier: { since: earlier[0]!.intendedAt, tokens: earlier.map(run => run.token) } }
      : null
  }

  unsettled(): string[] {
    return this.unsettledRuns().map(run => run.token)
  }

  /** The jobs on the HPC of the runs that are not over. */
  activeJobs(): ReadonlySet<string> {
    const active = this.options.on()
      ? readProjectRuns(this.options.athenaDir).filter(run => onHpc(run) && projectRunActive(run))
      : []

    return new Set(active.map(run => run.jobId).filter(id => id !== null))
  }

  /** The runs that may have a job on the HPC main does not know of. */
  unsettledRuns(): ProjectRun[] {
    return readProjectRuns(this.options.athenaDir).filter(run => onHpc(run) && unsettled(run))
  }

  /** The tokens of the runs whose job main looks for, also after the user said that nothing was submitted. */
  soughtTokens(): ReadonlySet<string> {
    return new Set(readProjectRuns(this.options.athenaDir).filter(run => onHpc(run) && run.jobId === null && (unsettled(run) || run.saidAt !== undefined)).map(run => run.token))
  }

  /** The run that is in the way of a ticket's: the ticket's own, or one of the job it would repeat. */
  ofTicket(
    runs: readonly ProjectRun[],
    { item, previous: token }: Pick<HpcTicketRun, 'item' | 'previous'>
  ): ProjectRun | undefined {
    const previous = runs.find(run => run.token === token)
    // Slurm's word of when it stopped: main saw it later. Without it, whatever was submitted after it is in the way.
    const over = previous?.end ? Date.parse(previous.end.endedAt ?? previous.submittedAt ?? previous.intendedAt) : NaN

    return runs.find(
      run =>
        projectRunActive(run) &&
        (run.item === item ||
          (token !== null && (run.token === token || run.previous === token)) ||
          // A chat submitted the same script again since the job stopped.
          (run.item === null &&
            run.script === previous?.script &&
            run.place === previous.place &&
            Date.parse(run.intendedAt) > over))
    )
  }

  /** The run that is in the way of a chat's job: a ticket's, of the same script. */
  ofScript(runs: readonly ProjectRun[], script: string, place: ProjectRun['place'] = 'hpc'): ProjectRun | undefined {
    return runs.find(run => projectRunActive(run) && run.item !== null && run.script === script && run.place === place)
  }

  /** The run of a ticket that is not over, for the job of a chat that works on a slice of it. */
  ofItem(runs: readonly ProjectRun[], item: null | string): ProjectRun | undefined {
    return item === null ? undefined : runs.find(run => projectRunActive(run) && run.item === item)
  }

  busyWith(run: ProjectRun): Extract<HpcSubmitResult, { status: 'already_running' | 'checking' }> {
    return {
      job_id: run.jobId,
      since: run.submittedAt ?? run.intendedAt,
      status: unsettled(run) && !this.underWay.has(run.token) ? 'checking' : 'already_running'
    }
  }

  // ── What became of a run ──────────────────────────────────────────────────

  /**
   * Ask the cluster about the runs main does not know the outcome of, except those whose submission is under way. Does
   * nothing with no connection, or while access is paused. Never rejects.
   */
  async look(): Promise<void> {
    const { client, paused } = this.options.cluster

    if (client && !paused && this.options.on()) {
      await this.lookFor(client, run => !this.underWay.has(run.token))
      await this.lookForResults()
    }
  }

  /** Find the files the slices of ended runs named, once each (F39 slice 11). Tried again at the next look. Never rejects. */
  private async lookForResults(): Promise<void> {
    const { cluster, slices } = this.options

    if (!slices?.on()) {
      return
    }

    const waiting = readProjectRuns(this.options.athenaDir).filter(
      run => onHpc(run) && run.slice !== null && run.state === 'ended' && run.results === undefined && !this.lookingAt.has(run.token)
    )

    for (const run of waiting) {
      const { client } = cluster

      if (!client || cluster.paused) {
        return
      }

      this.lookingAt.add(run.token)

      try {
        const slice = slices.of(run.slice!)

        const results: null | ProjectRunFile[] = slice
          ? await findResults(client, slice.names, run.submittedAt ?? run.intendedAt, this.resultPlaces(slices, run))
          : []

        if (results) {
          this.update(runs => runs.map(known => (known.token === run.token ? { ...known, results } : known)))
        }
      } catch (error) {
        this.options.log(`[athena] project runs: the results of a slice were not looked for: ${messageOf(error)}`)
      } finally {
        this.lookingAt.delete(run.token)
      }
    }
  }

  private resultPlaces(slices: ProjectSlices, { folder, project }: Pick<ProjectRun, 'folder' | 'project'>): ResultPlaces {
    const folders = project === null ? [] : slices.folders(project).map(({ path: at }) => at)

    return {
      denied: this.options.deniedPaths(),
      folders: folder === null ? folders : [folder, ...folders],
      timeoutMs: this.timings.stepMs
    }
  }

  /** One small file that the slice of a run made, for its result. */
  async resultOf(input: unknown): Promise<ProjectResultFile> {
    const { name, token } = isRecord(input) ? input : {}
    const { slices } = this.options

    if (!isRecord(input) || Object.keys(input).length !== 2 || typeof name !== 'string' || typeof token !== 'string' || !slices) {
      return { status: 'bad_request' }
    }

    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)
    const file = run?.results?.find(known => known.name === name)

    if (!run || !file) {
      return { status: 'unknown_run' }
    }

    if (file.path === null) {
      return { status: 'missing' }
    }

    const connection = await this.connection()

    return 'status' in connection
      ? connection
      : readResult(connection.client, file.path, this.resultPlaces(slices, run), text => this.options.cluster.scrubber().text(text))
  }

  /**
   * Ask the cluster about these runs, and keep what it says. One look at a time; answers what was found, by the runs'
   * tokens. Never rejects.
   */
  private lookFor(client: Client, which: (run: ProjectRun) => boolean): Promise<ReadonlyMap<string, RunFinding>> {
    const mine = this.looking.then(async () => {
      const runs = readProjectRuns(this.options.athenaDir).filter(
        run => onHpc(run) && (unsettled(run) || this.doubted(run)) && which(run)
      )

      if (runs.length === 0) {
        return new Map<string, RunFinding>()
      }

      const found = await findLostRuns(client, runs, this.ask())

      for (const [token, finding] of found) {
        await this.settled(client, token, finding)
      }

      const left = runs.filter(unsettled).map(run => found.get(run.token))

      if (left.includes('unsure')) {
        this.lookSoon(Math.min(this.timings.againMs, this.timings.soonMs * 2 ** this.notSaid))
      } else {
        this.notSaid = 0

        if (left.includes('unknown')) {
          this.lookSoon(this.timings.againMs)
        }
      }

      this.lookForLate()

      return found
    })

    const safe = mine.catch(error => {
      this.options.log(`[athena] project runs: look failed: ${messageOf(error)}`)

      return new Map<string, RunFinding>()
    })

    this.looking = safe

    return safe
  }

  private ask(): LostRunsAsk {
    return { freshMs: this.timings.freshMs, now: this.now(), timeoutMs: this.timings.stepMs }
  }

  /** Whether the cluster may still have a job for a run the user settled. */
  private doubted(run: ProjectRun): boolean {
    return run.saidAt !== undefined && this.now() - Date.parse(run.saidAt) < DOUBTED_MS
  }

  /** One look once no `sbatch` tries any more for the runs the user settled, and more while Slurm took no cancel. */
  private lookForLate(): void {
    for (const run of readProjectRuns(this.options.athenaDir).filter(known => this.doubted(known))) {
      const wait = Date.parse(run.saidAt!) + 3 * this.timings.freshMs - this.now()

      if (run.late || wait > 0) {
        this.lookSoon(run.late ? this.timings.againMs : wait)
      }
    }
  }

  /** The next look comes `ms` from now, or before that when one was to come sooner: it is for every run. */
  private lookSoon(ms: number): void {
    // Not the time of day, which a clock that is set right changes.
    const at = performance.now() + ms

    if (this.lookAgain && this.lookAgain.at <= at) {
      return
    }

    clearTimeout(this.lookAgain?.timer)

    const timer = setTimeout(() => {
      this.lookAgain = null
      this.notSaid += 1
      void this.look()
    }, ms)

    timer.unref?.()
    this.lookAgain = { at, timer }
  }

  /** What a look found of one run. */
  private async settled(client: Client, token: string, finding: RunFinding): Promise<void> {
    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (!run || finding === 'unsure') {
      return
    }

    if (typeof finding === 'object' && 'late' in finding) {
      await this.late(client, token, finding.late, finding.cancelled)

      return
    }

    if (!unsettled(run)) {
      if (typeof finding === 'object') {
        await this.foundAfterAll(client, run, finding.jobId)
      }

      return
    }

    if (typeof finding === 'string') {
      this.options.log(`[athena] project runs: a run was looked for: ${finding}`)
      this.update(runs =>
        runs.map(run => (run.token === token && unsettled(run) && run.state !== finding ? { ...run, state: finding } : run))
      )

      return
    }

    await this.found(client, token, finding.jobId)
  }

  /** The cluster has a job of a run the user settled. */
  private async foundAfterAll(client: Client, { jobId: said, token }: ProjectRun, jobId: string): Promise<void> {
    if (said === jobId) {
      this.update(runs => runs.map(run => (run.token === token ? { ...run, saidAt: undefined } : run)))

      return
    }

    // It is the run's after all, unless the user named another, or submitted the work again: also while it was looked at.
    const free = said === null && !this.again(token)

    if (!free || (!(await this.found(client, token, jobId)) && this.again(token))) {
      await this.late(client, token, jobId, false)
    }
  }

  /** Whether the work of a run was submitted again since the user said that it was not submitted. */
  private again(token: string): boolean {
    const runs = readProjectRuns(this.options.athenaDir)
    const { saidAt = '', script } = runs.find(run => run.token === token) ?? {}

    return runs.some(
      run => run.token !== token && run.script === script && run.state !== 'not_submitted' && run.intendedAt >= saidAt
    )
  }

  /** `sbatch` had this job after the user said that nothing was submitted: it does not go on, and the run says so. */
  private async late(client: Client, token: string, jobId: string, cancelled: boolean): Promise<void> {
    let how: ProjectRunLate['how'] = 'cancelled'

    if (!cancelled) {
      const answer = await cancelHpcJob(client, jobId, this.timings.stepMs)
      const outcome = typeof answer === 'string' ? answer : answer.outcome

      how = outcome === 'cancelled' ? outcome : outcome === 'ended' || outcome === 'not_found' ? 'ended' : 'runs'
    }

    this.options.log(`[athena] project runs: a run that was said not to be submitted had job ${jobId}: ${how}`)
    this.update(runs =>
      runs.map(run =>
        run.token === token
          ? {
              ...run,
              late: { how, jobId },
              saidAt: how === 'runs' ? (run.saidAt ?? new Date(this.now()).toISOString()) : undefined,
              state: unsettled(run) ? 'not_submitted' : run.state
            }
          : run
      )
    )
    this.options.onQueueChanged?.('cancelled')
  }

  /** The job of a run whose answer was lost: it is kept as if the answer had come. Whether it is in the record. */
  private async found(client: Client, token: string, jobId: string): Promise<boolean> {
    const { cluster } = this.options
    const { folder, output } = await hpcJobPlaces(client, jobId, this.timings.stepMs)
    const clean = (place: null | string) => (place === null ? null : cluster.scrubber().text(place))
    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (!run || run.jobId !== null || (!unsettled(run) && (run.saidAt === undefined || this.again(token)))) {
      return run?.jobId === jobId
    }

    this.options.log(`[athena] project runs: a run whose answer was lost is job ${jobId}`)

    const job = this.keep({ ...run, output: clean(output) }, jobId)

    if (!this.accept(token, job, clean(folder) ?? run.folder)) {
      return false
    }

    if (run.origin === 'chat') {
      this.foundLater.add(token)
    }

    this.options.onQueueChanged?.('submitted')

    return true
  }

  /** Keep the job of a run in `hpc-jobs.json`, unless it is there. */
  private keep(run: ProjectRun, id: string): HpcKeptJob {
    const { athenaDir, log } = this.options
    const known = readHpcKeptJobs(athenaDir).find(job => job.id === id)

    const job: HpcKeptJob = known ?? {
      asked: run.asked,
      chat: run.origin === 'chat' ? hpcChatKey(athenaDir, run.session) : hpcShellKey('ticket', run.item!),
      id,
      notify: run.notify ?? false,
      output: run.output,
      script: run.script,
      session: run.session,
      submittedAt: run.submittedAt ?? run.intendedAt,
      values: run.values
    }

    if (!known) {
      try {
        keepHpcJob(athenaDir, job)
      } catch (error) {
        log(`[athena] project runs: job ${id} not kept: ${messageOf(error)}`)
      }
    }

    return job
  }

  /** The run has its job. One main took over for the same job (`takeOver`) goes: this one says more. */
  private accept(token: string, job: HpcKeptJob, folder: null | string): boolean {
    return this.update(runs =>
      runs
        .filter(run => run.token === token || run.jobId !== job.id)
        .map(run =>
          run.token === token
            ? {
                ...run,
                folder,
                jobId: job.id,
                output: job.output ?? null,
                saidAt: undefined,
                state: 'submitted',
                submittedAt: job.submittedAt
              }
            : run
        )
    )
  }

  /** The jobs one of which may be a run that nobody can settle but the user. */
  async candidates(input: unknown): Promise<ProjectRunCandidatesResult> {
    const token = tokenOf(input)

    if (token === null) {
      return { status: 'bad_request' }
    }

    const run = this.unknownRun(token)

    if ('status' in run) {
      return run
    }

    const client = await this.connection()

    if ('status' in client) {
      return client
    }

    const jobs = await runCandidates(client.client, run, this.knownJobs(), this.options.cluster.scrubber(), this.ask())

    return jobs === null ? { status: 'slurm_unavailable' } : { jobs, status: 'ok' }
  }

  /** The user says what became of a run that is `unknown`. Main looks once more first: the job may be there by now. */
  async settle(input: unknown): Promise<ProjectRunSettleResult> {
    const answer = settleOf(input)

    if (!answer) {
      return { status: 'bad_request' }
    }

    const { token } = answer
    const run = this.unknownRun(token)

    if ('status' in run) {
      return run
    }

    const connection = await this.connection()

    if ('status' in connection) {
      return connection
    }

    const { client } = connection
    const finding = (await this.lookFor(client, known => known.token === token)).get(token)
    const now = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (now?.jobId) {
      return { jobId: now.jobId, status: 'submitted' }
    }

    if (now?.state !== 'unknown') {
      return { status: now?.state === 'not_submitted' ? 'not_submitted' : 'not_unknown' }
    }

    const jobId = 'jobId' in answer ? answer.jobId : null
    // The user's word counts once the queue has been read and does not have the job.
    const refused = jobId === null ? null : await this.notTheirs(client, jobId)

    if (refused || (jobId === null && finding !== 'unknown')) {
      return refused ?? { status: 'slurm_unavailable' }
    }

    // `sbatch` may still be at it: a job it gets from here on is cancelled by the command that asked for it.
    const closed = await closeHpcReceipt(client, token, this.timings.stepMs)

    if (closed === 'unreachable') {
      return notConnected('connection_lost')
    }

    if (typeof closed === 'object' && 'refused' in closed) {
      return { message: this.options.cluster.scrubber().text(closed.refused), status: 'not_recorded', where: 'cluster' }
    }

    // It was faster.
    const its = typeof closed === 'object' ? closed.id : jobId

    if (its !== null && !(await this.found(client, token, its))) {
      return { status: 'failed' }
    }

    const said = closed !== 'closed' || this.said(token, its === null)

    return !said ? { status: 'failed' } : its === null ? { status: 'not_submitted' } : { jobId: its, status: 'submitted' }
  }

  /** The user's word is taken; the cluster is asked for a day whether `sbatch` had a job all the same. */
  private said(token: string, notSubmitted: boolean): boolean {
    const saidAt = new Date(this.now()).toISOString()

    const kept = this.update(runs =>
      runs.map(run => (run.token === token ? { ...run, saidAt, state: notSubmitted ? 'not_submitted' : run.state } : run))
    )

    this.lookForLate()

    return kept
  }

  /** Why a run cannot be this job: another run's, or not one of the user's. */
  private async notTheirs(client: Client, jobId: string): Promise<null | ProjectRunSettleResult> {
    if (this.knownJobs().has(jobId)) {
      return { status: 'known_job' }
    }

    const owner = await hpcJobOwner(client, jobId, this.timings.stepMs)

    if (typeof owner === 'string') {
      return notConnected('connection_lost')
    }

    return owner.owner === 'user' ? null : { status: owner.owner }
  }

  /** The jobs that have a run, or that Athena submitted. */
  knownJobs(): ReadonlySet<string> {
    const { athenaDir } = this.options

    return new Set([
      ...readHpcKeptJobs(athenaDir).map(job => job.id),
      ...readProjectRuns(athenaDir).filter(onHpc).flatMap(run => [run.jobId ?? [], run.late?.jobId ?? []].flat())
    ])
  }

  private unknownRun(token: string): ProjectRun | { status: 'not_unknown' | 'unknown_run' } {
    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    return !run ? { status: 'unknown_run' } : run.state === 'unknown' ? run : { status: 'not_unknown' }
  }

  /** The connection, signed in with what main holds; or why there is none. */
  private async connection(): Promise<ProjectRunNotConnected | { client: Client }> {
    const failure = await this.options.cluster.signInQuietly()
    const { client } = this.options.cluster

    return failure || !client
      ? notConnected(failure === 'not_configured' ? failure : statusOf(failure ?? 'unreachable'))
      : { client }
  }

  /** What a read of the queue and the accounting says of the runs (hpc-job-watch.ts): the kept jobs have their ends. */
  seen(read: HpcJobsRead): void {
    if (!this.options.on()) {
      return
    }

    const jobs = new Map(readHpcKeptJobs(this.options.athenaDir).map(job => [job.id, job]))
    const told = new Set<string>()

    this.update(runs =>
      runs.map(run => {
        if (run.jobId === null || !onHpc(run) || !projectRunActive(run)) {
          return run
        }

        const job = jobs.get(run.jobId)

        if (job?.ended) {
          if (run.origin === 'ticket') {
            told.add(run.jobId)
          }

          return endedRun(run, job, read)
        }

        const queued = read.queue?.filter(line => line.jobId === run.jobId) ?? []
        const state = queued.some(line => line.state !== 'PENDING') ? 'running' : 'submitted'

        return queued.length === 0 || run.state === state ? run : { ...run, state }
      })
    )

    if (told.size > 0) {
      // The ticket tells how its job ended: no chat's agent is told of a job that is not its own.
      updateHpcKeptJobs(this.options.athenaDir, kept => kept.map(job => (told.has(job.id) ? { ...job, told: true } : job)))
    }

    this.options.small?.seen(read, jobId => !jobs.has(jobId) || jobs.get(jobId)!.ended !== undefined)
    void this.lookForResults()
  }

  /** What a Submit would send, for the user to see first (F39 slice 11): nothing is submitted, and nothing is started. */
  async scriptOf(input: unknown): Promise<ProjectScriptResult> {
    const asked = askOf(input)
    const { cluster, slices } = this.options

    if (!asked || !slices) {
      return { status: 'bad_request' }
    }

    if (slices.paused(asked.project)) {
      return { status: 'project_paused' }
    }

    const planned = plannedRun(asked, readProjectRuns(this.options.athenaDir), this.options.athenaDir, slices)

    if ('status' in planned) {
      return planned
    }

    const connection = cluster.paused ? ({ status: 'paused' } as const) : await this.connection()

    if ('status' in connection) {
      return connection
    }

    const sent = await sentScript(connection.client, planned, slices, true)

    if ('status' in sent) {
      return sent.status === 'connection_lost' ? notConnected(sent.status) : sent
    }

    const session = await this.sessionFor(connection.client, { folder: planned.folder, script: sent.script })

    if (session === 'connection_lost') {
      return notConnected(session)
    }

    if (!session) {
      return { status: 'no_folder' }
    }

    const shown = await shownScript(connection.client, planned, sent, slices, session)

    if (shown.status === 'ok' && planned.slice) {
      this.options.small?.showed(planned.slice.id, shown.sha256)
      this.options.approvals?.showed(planned.slice.id, shown.sha256)
    }

    return shown
  }

  /** The user approves the slices of a plan, as the window shows them. */
  approve(input: unknown): SlicesApproveResult {
    const { approvals, slices } = this.options

    return approvals && slices ? approvals.approve(input, id => slices.of(id)) : { status: 'not_saved' }
  }

  /** The user started a slice, and its job is sent without asking when it is a small one (F39 slice 17). */
  async runSmall(input: unknown): Promise<ProjectRunSubmitResult> {
    const { small } = this.options
    const asked = askOf(input, ['sha256'])
    const { sha256 } = isRecord(input) ? input : {}

    if (!asked?.slice || asked.offer !== undefined || typeof sha256 !== 'string') {
      return { status: 'bad_request' }
    }

    // Used up from here on, whatever comes of it.
    const start = small?.start(asked.slice, sha256)

    try {
      return small?.at(asked.project) || this.options.slices?.paused(asked.project)
        ? await this.start({ ...asked, values: {} }, start ?? 'not_allowed')
        : { status: 'asks', why: 'level' }
    } finally {
      if (start) {
        small?.over(start)
      }
    }
  }

  /** The user pressed Submit on a ticket: repeat a run of it, or start one of its slice, with the values they saw. */
  async submit(input: unknown): Promise<ProjectRunSubmitResult> {
    const request = submitOf(input)

    if (request?.slice) {
      this.options.small?.submitted(request.slice)
    }

    return request ? this.start(request) : { status: 'bad_request' }
  }

  /** `small`: nobody was asked, so it goes only as a small job, by this Start; `not_allowed`: by none that counts. */
  private async start(request: ProjectRunSubmit, small?: 'not_allowed' | SmallStart): Promise<ProjectRunSubmitResult> {
    const { item, project } = request
    let runs: ProjectRun[]

    try {
      runs = this.whole()
    } catch (error) {
      return submitAnswer(this.notRecorded(error), '')
    }

    const planned = plannedRun(request, runs, this.options.athenaDir, this.options.slices)

    if ('status' in planned) {
      return planned
    }

    const previous = planned.previous?.token ?? null
    const slice = planned.slice?.id ?? null
    // Asked again as the run is written down (hpc-jobs.ts `submitOnce`).
    const held = this.options.slices?.ticket({ item, project, slice })

    if (held) {
      return { status: held.status }
    }

    // One run at a time: asked here, so that nothing is checked on the cluster for a second one, and again as the run is
    // written down (`begin`).
    const active = this.ofTicket(runs, { item, previous })

    if (active) {
      return submitAnswer(this.busyWith(active), active.token)
    }

    const sending = [...this.sending].find(run => run.item === item || (previous !== null && run.previous === previous))

    if (sending) {
      return { jobId: null, since: sending.intendedAt, status: 'already_running' }
    }

    const run: HpcTicketRun = {
      intendedAt: new Date(this.now()).toISOString(),
      item,
      previous,
      project,
      slice,
      token: newRunToken()
    }

    this.sending.add(run)

    try {
      const answer = await (small ? this.sendSmall(run, planned, small) : this.send(run, planned, request))

      this.options.log(`[athena] project runs: ${small ? 'a small job' : "a ticket's Submit"}: ${answer.status}`)

      if (answer.status === 'submitted') {
        this.options.onQueueChanged?.('submitted')
      }

      return answer
    } finally {
      this.sending.delete(run)
    }
  }

  /** Cancel the job of a run. The run stays active until Slurm says how it ended. */
  async cancel(input: unknown): Promise<ProjectRunCancelResult> {
    const run = this.runNamed(input)

    if ('status' in run) {
      return run
    }

    if (run.end) {
      return { state: run.end.state, status: 'already_ended' }
    }

    const answer = await hpcViewJobCancel(this.options.cluster, { id: run.jobId }, {
      ...this.jobOptions(),
      after: () => this.options.onQueueChanged?.('cancelled'),
      from: 'a ticket'
    })

    if (!('failure' in answer)) {
      return { status: 'cancelled' }
    }

    if (answer.failure === 'already_ended') {
      return { state: answer.state, status: 'already_ended' }
    }

    switch (answer.failure) {
      case 'not_configured':

      case 'not_signed_in':
        return notConnected(answer.failure)

      case 'failed':
        return { ...(answer.message === undefined ? {} : { message: answer.message }), status: 'failed' }

      default:
        return { status: answer.failure }
    }
  }

  /** The end of the output file of a run's job. */
  async logOf(input: unknown): Promise<ProjectRunLogResult> {
    const run = this.runNamed(input)

    if ('status' in run) {
      return run
    }

    const answer = await hpcViewJobOutput(this.options.cluster, { id: run.jobId }, {
      ...this.jobOptions(),
      output: run.output
    })

    if (!('failure' in answer)) {
      return { status: 'ok', text: answer.text, truncated: answer.truncated }
    }

    return answer.failure === 'not_configured' || answer.failure === 'not_signed_in'
      ? notConnected(answer.failure)
      : { status: answer.failure }
  }

  private jobOptions(): HpcViewJobOptions {
    const { athenaDir, deniedPaths, log } = this.options

    return { athenaDir, deniedPaths, log, now: this.now }
  }

  /** The run a request names, when it has a job. */
  private runNamed(
    input: unknown
  ): { jobId: string } & Pick<ProjectRun, 'end' | 'output'> | { status: 'bad_request' | 'unknown_run' } {
    const token = tokenOf(input)

    if (token === null) {
      return { status: 'bad_request' }
    }

    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    return run?.jobId ? { end: run.end, jobId: run.jobId, output: run.output } : { status: 'unknown_run' }
  }

  /** Submit a run that passed the checks of the record. */
  private async send(
    run: HpcTicketRun,
    planned: PlannedRun,
    request: ProjectRunSubmit
  ): Promise<ProjectRunSubmitResult> {
    const { cluster, jobs, slices } = this.options
    const { slice } = planned
    const values = jobs.ticketValues({ ...planned.values, ...request.values })

    if (!values) {
      return { status: 'bad_request' }
    }

    if ('refused' in values) {
      return submitAnswer(values.refused, run.token)
    }

    const over = slice ? overMost(values.values, slice.most) : []

    if (slice && over.length > 0 && !request.above) {
      return { most: slice.most, over, status: 'over_plan' }
    }

    const named = planned.offer?.script ?? planned.previous?.script

    if (named !== undefined && deniedFolderOf(named, this.options.deniedPaths())) {
      return { problem: 'denied_path', script: named, status: 'script_refused' }
    }

    if (cluster.paused) {
      return { status: 'paused' }
    }

    const connection = await this.connection()

    if ('status' in connection) {
      return connection
    }

    // Asked again after the sign-in: the switch may have been turned meanwhile.
    if (cluster.paused) {
      return { status: 'paused' }
    }

    const sent = await sentScript(connection.client, planned, slices, false)

    if ('status' in sent) {
      return sent.status === 'connection_lost'
        ? notConnected(sent.status)
        : sent.status === 'chat'
          ? { status: 'unknown_run' }
          : sent
    }

    const session = await this.sessionFor(connection.client, { folder: planned.folder, script: sent.script })

    if (session === 'connection_lost') {
      return notConnected(session)
    }

    if (!session) {
      return { status: 'no_folder' }
    }

    let { script } = sent

    if (sent.found?.copy) {
      const there = await slices!.bring(connection.client, slice!, sent.found)

      if (!('script' in there && 'sha256' in there)) {
        return 'problem' in there ? there : notConnected('connection_lost')
      }

      script = there.script
    }

    const folder = planned.folder ?? slices?.folderOf(run.project, sent.script) ?? session.workingDirectory

    return this.sendIn(session, folder, { run, script, scriptSha256: request.scriptSha256 ?? sent.expected, values: values.values })
  }

  /**
   * Send the job of a slice without asking, with no session's shell: main gives it the project's folder that holds the
   * script, or the script's own. Nothing is copied to the cluster for it: that is for the user to see.
   */
  private async sendSmall(run: HpcTicketRun, planned: PlannedRun, start: 'not_allowed' | SmallStart): Promise<ProjectRunSubmitResult> {
    const { cluster, jobs, sessions, slices } = this.options
    const slice = planned.slice!
    const asks = (why: SmallJobWhy): ProjectRunSubmitResult => ({ status: 'asks', why })

    if (slice.place !== 'hpc') {
      return asks('size')
    }

    if (start === 'not_allowed') {
      return asks(start)
    }

    const accepted = sessions.acceptedIn(run.project)
    const connection = cluster.paused ? null : await this.connection()

    if (accepted.length === 0 || !connection || 'status' in connection) {
      return asks('session')
    }

    const sent = await sentScript(connection.client, planned, slices, false)

    if (!('expected' in sent) || sent.found?.copy) {
      return asks('script')
    }

    const session = await this.sessionFor(connection.client, { folder: null, script: sent.script }, accepted)

    if (!session || session === 'connection_lost') {
      return asks('session')
    }

    const { account, partition } = session
    const values = jobs.ticketValues({ ...planned.values, account, partition })

    if (!values || 'refused' in values) {
      return asks('size')
    }

    const folder = slices!.folderOf(run.project, sent.script) ?? path.posix.dirname(sent.script)

    if (hpcWriteFolders(session).concat(folder).some(one => deniedFolderOf(one, this.options.deniedPaths()))) {
      return asks('session')
    }

    return this.answered(
      run,
      await jobs.submitTicket({
        key: hpcShellKey('ticket', run.item),
        run,
        script: sent.script,
        // Whether the user approved it, project-small-jobs.ts says.
        scriptSha256: slice.script?.sha256 ?? '',
        small: {
          accepted: () => !cluster.paused && sessions.acceptedIn(run.project).some(now => sameHpcSession(now, session)),
          folder,
          session,
          slice,
          start
        },
        values: values.values
      })
    )
  }

  /** Submit it in the ticket's own shell on the cluster, started afresh for each Submit. */
  private async sendIn(
    session: HpcSessionValues,
    folder: string,
    job: Omit<HpcTicketSubmit, 'key'>
  ): Promise<ProjectRunSubmitResult> {
    const { jobs, sessions } = this.options
    const key = hpcShellKey('ticket', job.run.item)
    const problems = sessions.openForTicket(key, session, folder)

    if (problems) {
      return { problems, status: 'session_refused' }
    }

    try {
      return this.answered(job.run, await jobs.submitTicket({ key, ...job }))
    } finally {
      sessions.closeForTicket(key)
    }
  }

  private answered(run: HpcTicketRun, answer: Awaited<ReturnType<HpcJobs['submitTicket']>>): ProjectRunSubmitResult {
    // Another run of the same work came first.
    const other = answer.status === 'checking' ? this.ofTicket(readProjectRuns(this.options.athenaDir), run) : undefined

    return submitAnswer(answer, other?.token ?? run.token)
  }

  /**
   * The session the user last accepted whose folders hold the run's script: the one of the folder the run was in, else
   * the one whose working directory is the closest above the script. Null when there is none. `among`: of these only.
   */
  private async sessionFor(
    client: Client,
    { folder, script }: Pick<ProjectRun, 'folder' | 'script'>,
    among?: readonly HpcSessionValues[]
  ): Promise<'connection_lost' | HpcSessionValues | null> {
    // A session saved before sessions had folders names none the user accepted.
    const saved =
      among ??
      readHpcSavedSessions(this.options.athenaDir)
        .filter(session => session.foldersAccepted)
        .map(session => session.values)

    const closeness = (values: HpcSessionValues): number =>
      values.workingDirectory === folder
        ? Infinity
        : insideFolder(script, values.workingDirectory)
          ? values.workingDirectory.length
          : 0

    // The newest first, as they are saved, where they are as close.
    const ranked = [...saved].sort((a, b) => (closeness(b) > closeness(a) ? 1 : closeness(b) < closeness(a) ? -1 : 0))
    const holding = ranked.find(values => hpcWriteFolders(values).some(entry => insideFolder(script, entry)))

    if (holding || saved.length === 0) {
      return holding ?? null
    }

    // The script is kept by the path the cluster resolved; a session's folder may be a link to where it is.
    const folders = ranked
      .flatMap(values => hpcWriteFolders(values).map(entry => ({ entry, values })))
      .slice(0, MAX_RESOLVED_FOLDERS)

    const where = { workingDirectory: '/', write: folders.map(({ entry }) => entry) }
    const resolved = await hpcResolve(client, 'follow', script, where, RESOLVE_MS)

    if ('failure' in resolved) {
      return 'connection_lost'
    }

    return folders.find((_, at) => resolved.placed[at] && insideFolder(script, resolved.placed[at]))?.values ?? null
  }

  /** Every run of the record, to change it. Throws when it is there and cannot be read whole. */
  whole(): ProjectRun[] {
    const { problem, runs } = loadProjectRuns(this.options.athenaDir)

    if (problem) {
      throw problem
    }

    return runs
  }

  /**
   * Change the record: `next` answers the runs to keep. It is written, and the windows are told, only when that changed
   * something. Throws when it cannot be read or written: then it is as it was.
   */
  change(next: (runs: ProjectRun[]) => ProjectRun[]): void {
    const { athenaDir } = this.options
    const since = this.now() - PROJECT_RUNS_DAYS * 86_400_000

    const runs = this.whole()

    const kept = next(runs).filter(
      run => projectRunActive(run) || Date.parse(run.end?.at ?? run.intendedAt) >= since
    )

    if (kept.length === runs.length && kept.every((run, at) => run === runs[at])) {
      return
    }

    writeProjectRuns(athenaDir, kept)
    // What main itself found out now, not what the file said before.
    this.options.small?.settled(kept.filter(run => !runs.includes(run)))
    this.options.onChange?.()
  }

  /**
   * As `change`, for what is known of a job already. Never throws: that is in `hpc-jobs.json` too, or the cluster says it
   * again. Answers whether the record has it.
   */
  update(next: (runs: ProjectRun[]) => ProjectRun[]): boolean {
    try {
      this.change(next)

      return true
    } catch (error) {
      this.options.log(`[athena] project runs: not kept: ${messageOf(error)}`)

      return false
    }
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallProjectRunsOptions extends Omit<ProjectRunsOptions, 'on' | 'onChange'> {
  allWindows: () => readonly Window[]
  /** The running client-config source: its snapshot says whether rows F39 and F19 are on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
}

/** Register the channels of the projects' runs, and take over the jobs of before. */
export function installAthenaProjectRuns(options: InstallProjectRunsOptions): ProjectRuns & { close: () => void } {
  const { allWindows, clientConfig, ipcMain, ...rest } = options
  const live = () => allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const row = (feature: string): boolean => {
    const current = clientConfig()?.snapshot() ?? null

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(feature))
  }

  const runs = new ProjectRuns({
    ...rest,
    on: () => row(PROJECTS_FEATURE),
    onChange: () => {
      for (const win of live()) {
        // No runs: the window asks again.
        win.webContents.send(PROJECT_RUN_CHANNELS.changed, null)
      }
    }
  })

  installed.set(options.athenaDir, runs)

  const guarded = hpcWindowChannel(clientConfig, live, PROJECTS_FEATURE)

  const behind =
    <T>(feature: string, channel: string, run: (payload: unknown) => T) =>
    (payload: unknown): T => {
      if (!row(feature)) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    }

  /** A channel that reaches the cluster: with row F19 on too. */
  const clustered = <T>(channel: string, run: (payload: unknown) => T) =>
    guarded(channel, behind(HPC_CLUSTER_FEATURE, channel, run))

  /** One that reaches the place of the job it names: the cluster, or Expedition, with row F28 on (F39 slice 18). */
  const placed = <T>(channel: string, here: (payload: unknown) => T, there: (its: ProjectRunsElsewhere, payload: unknown) => T) => {
    const onCluster = behind(HPC_CLUSTER_FEATURE, channel, here)

    const onExpedition = behind(EXPEDITION_FEATURE, channel, payload => {
      if (!runs.elsewhere) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return there(runs.elsewhere, payload)
    })

    return guarded(channel, payload => (runs.isElsewhere(payload) ? onExpedition(payload) : onCluster(payload)))
  }

  ipcMain.handle(
    PROJECT_RUN_CHANNELS.runs,
    guarded(PROJECT_RUN_CHANNELS.runs, () => runs.list())
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.submit,
    placed(PROJECT_RUN_CHANNELS.submit, payload => runs.submit(payload), (its, payload) => its.submit(payload))
  )
  // The user's own acts, as on the HPC page: the pause of the agent's access does not stop them.
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.cancel,
    placed(PROJECT_RUN_CHANNELS.cancel, payload => runs.cancel(payload), (its, payload) => its.cancel(payload))
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.log,
    placed(PROJECT_RUN_CHANNELS.log, payload => runs.logOf(payload), (its, payload) => its.logOf(payload))
  )

  // A run nobody can settle but the user: their own act too.
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.candidates,
    clustered(PROJECT_RUN_CHANNELS.candidates, payload => runs.candidates(payload))
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.settle,
    placed(PROJECT_RUN_CHANNELS.settle, payload => runs.settle(payload), (its, payload) => its.settle(payload))
  )

  // The slices of plans (F39 slice 11): with row F39c on too.
  ipcMain.handle(
    PROJECT_SLICE_CHANNELS.approve,
    guarded(
      PROJECT_SLICE_CHANNELS.approve,
      behind(PLANS_FEATURE, PROJECT_SLICE_CHANNELS.approve, payload => runs.approve(payload))
    )
  )
  ipcMain.handle(
    PROJECT_SLICE_CHANNELS.script,
    placed(
      PROJECT_SLICE_CHANNELS.script,
      behind(PLANS_FEATURE, PROJECT_SLICE_CHANNELS.script, payload => runs.scriptOf(payload)),
      (its, payload) => behind(PLANS_FEATURE, PROJECT_SLICE_CHANNELS.script, its.scriptOf)(payload)
    )
  )
  ipcMain.handle(
    PROJECT_SLICE_CHANNELS.result,
    placed(
      PROJECT_SLICE_CHANNELS.result,
      behind(PLANS_FEATURE, PROJECT_SLICE_CHANNELS.result, payload => runs.resultOf(payload)),
      (its, payload) => behind(PLANS_FEATURE, PROJECT_SLICE_CHANNELS.result, its.resultOf)(payload)
    )
  )

  const start = () => {
    runs.takeOver()

    if (row(HPC_CLUSTER_FEATURE)) {
      void runs.look()
    }
  }

  // At the start, and when the row goes on.
  start()

  const unsubscribe = onMainPoliciesChanged(start)

  return Object.assign(runs, {
    close: () => {
      unsubscribe()
      runs.stop()
      runs.elsewhere?.stop()

      if (installed.get(options.athenaDir) === runs) {
        installed.delete(options.athenaDir)
      }
    }
  })
}
