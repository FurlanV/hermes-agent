// Athena's Project section (F39 slice 22): the jobs in a project's folders on the HPC that were not started from here.
// Athena asks about each one, once: the user started it, or it is cancelled and Athena asks before each job again.
//
// - **No look of its own.** The watch's read of the queue (hpc-job-watch.ts) has each job's folder too, at the watch's
//   pace. It is made while a project that is not archived has a folder on the HPC, also when no job of Athena's runs.
//   When the queue cannot be read, nothing is asked and nothing here changes.
// - **Whose jobs.** Only the signed-in user's: the read drops every other line (hpc-queue.ts).
// - **Which project.** The one with the longest folder that holds the job's, with the links of both followed. Where the
//   cluster cannot follow them, the paths are compared as they are written.
// - **A job Athena submitted is never asked about**: one main keeps, or has a run of; one in the folder of a run whose
//   submission is not settled yet; one with the tag (hpc-jobs.ts `hpcJobTag`) of a run whose job main still looks for; and
//   one that a workflow run may have submitted, which gets no tag: it was submitted while the approved command ran, in its
//   folder or its project. A tag that main does not know is a comment like any other: whoever submits a job writes it. So a
//   job of Athena on another computer is asked about, and one of here after main's records were lost.
// - **Once.** A job is written down when it is first seen, an array as one, and is known by its id from then on, also
//   after a restart. The answer "I started it" is the plugin's to keep. The cancel is main's own.
// - **The file** is `$HERMES_HOME/athena/project-foreign-jobs.json`, readable by the user only, written whole and renamed
//   into place, the newest first (`ForeignJob`). Only main writes it. The plugin `athena_projects` reads it and makes the
//   tickets. A job that ended is kept for `KEPT_DAYS`.
// - A job's name and folder are the user's data: they pass the password scrubber and are in no log.
// - Off with row F39, and by `hpc.ask_unknown_jobs` of the signed client config: then the read has no folder in it.

import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { AthenaClientConfig } from './client-config'
import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { hpcAskUnknownJobs } from './hpc-cluster-config'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import { hpcEndState, NOT_ENDED } from './hpc-job-watch'
import { hpcEndedAt, type HpcJobsRead, type HpcQueuedJob, hpcTaskCount } from './hpc-queue'
import type { HpcSocketOp, HpcSocketOps } from './hpc-socket-types'
import { hpcViewJobCancel } from './hpc-view-job'
import { projectHpcFolders } from './project-chats'
import { PROJECT_FOREIGN_CANCEL } from './project-foreign-job-types'
import { type InstallOptions, liveWindows, whileRow } from './project-locations'
import type { ProjectRules } from './project-rules'
import { type ProjectRun, type ProjectRunCancelResult, PROJECTS_FEATURE } from './project-run-types'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_FOREIGN_JOBS_FILE = 'project-foreign-jobs.json'

const VERSION = 1
const DAY_MS = 86_400_000

/** For how long a job that ended is kept, and the most jobs kept. */
const KEPT_DAYS = 90
const MAX_JOBS = 1000

/** How much the clock of the cluster and the time an `sbatch` takes may put a job before or after what started it. */
const SLACK_MS = 120_000

/** For how long a run that nobody can settle keeps the jobs of its folder from being asked about. */
const UNSETTLED_MS = DAY_MS

/** Athena's tag in a job's comment (`hpcJobTag`), with the token of the job's run. */
const TAG = /^athena:[^:\s]+:([0-9a-f]{16})$/

const TOKEN = /^[0-9a-f]{16}$/

/** A job in a project's folder that was not started from here. */
export interface ForeignJob {
  /**
   * The user said that they did not start it: `cancelled` once Slurm took the cancel, `over` when there was nothing
   * left to cancel. Null: they did not say so. The job has ended only when `end` says so.
   */
  cancel: { at: string; how: 'cancelled' | 'over' } | null
  cpus: string
  /** Null while it is in the queue. `state`: Slurm's word, empty when it did not say. */
  end: { at: string; state: string } | null
  folder: string
  /** The array's id, or the job's. */
  jobId: string
  memory: string
  name: string
  partition: string
  place: 'hpc'
  project: string
  /** When main first saw it. */
  seenAt: string
  state: 'running' | 'waiting'
  /** Null when Slurm did not say. */
  submittedAt: null | string
  /** How many tasks an array has in the queue; null for a job that is none, and when Slurm cut the list. */
  tasks: null | number
  timeLimit: string
  /** 16 hex characters, made by main. */
  token: string
}

/** A workflow run the user approved: the jobs it submits have no tag. `until` is null while its command runs. */
interface Workflow {
  folder: string
  from: string
  until: null | string
}

interface Kept {
  jobs: ForeignJob[]
  workflows: Workflow[]
}

/** What the file has. Nothing when there is no file, or none this build can read. */
export function readForeignJobs(athenaDir: string): Kept {
  try {
    const data = JSON.parse(readFileSync(path.join(athenaDir, PROJECT_FOREIGN_JOBS_FILE), 'utf8')) as {
      jobs?: unknown
      v?: unknown
      workflows?: unknown
    }

    if (data.v === VERSION && Array.isArray(data.jobs)) {
      return {
        jobs: data.jobs.filter(
          (job): job is ForeignJob =>
            typeof job?.token === 'string' && typeof job.jobId === 'string' && typeof job.project === 'string'
        ),
        workflows: (Array.isArray(data.workflows) ? data.workflows : []).filter(
          (run): run is Workflow => typeof run?.folder === 'string' && typeof run.from === 'string'
        )
      }
    }
  } catch {
    // Not there, or damaged: the plugin still knows the jobs it asked about.
  }

  return { jobs: [], workflows: [] }
}

function writeForeignJobs(athenaDir: string, kept: Kept): void {
  const file = path.join(athenaDir, PROJECT_FOREIGN_JOBS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify({ ...kept, v: VERSION }, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)
}

const trimmed = (folder: string): string => folder.replace(/\/+$/, '')
const holds = (folder: string, other: string): boolean => other === folder || other.startsWith(`${folder}/`)

/** Whether one folder holds another on the cluster: both with their links followed, else both as they are written. */
export function folderHolds(folder: string, other: string, resolved: ReadonlyMap<string, string> = new Map()): boolean {
  const outer = resolved.get(folder)
  const inner = resolved.get(other)

  return outer !== undefined && inner !== undefined
    ? holds(outer, inner)
    : holds(trimmed(path.posix.normalize(folder)), path.posix.normalize(other))
}

export interface ForeignJobsOptions {
  athenaDir: string
  cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>
  log: (line: string) => void
  now?: () => number
  /** Whether Athena asks about these jobs: row F39 on, and not switched off by the admin. */
  on: () => boolean
  /** Something the windows show changed. */
  onChange: () => void
  /** A job was cancelled: the lists of jobs are read again. */
  onQueueChanged: () => void
  rules: Pick<ProjectRules, 'fallBack'>
  /** The command that runs in a chat's shell now (hpc-shell.ts). */
  running: (key: string) => null | { startedAt: number }
  /** The jobs that are Athena's own, by their ids, and the runs whose submission is not settled (project-runs.ts). */
  runs: { knownJobs: () => ReadonlySet<string>; soughtTokens: () => ReadonlySet<string>; unsettledRuns: () => readonly Pick<ProjectRun, 'folder' | 'intendedAt'>[] }
}

export class ForeignJobs {
  private readonly now: () => number
  /** Jobs not in the queue that the accounting did not know yet: seen once. */
  private readonly missed = new Set<string>()
  /** The workflow runs whose command goes on in a chat's shell, by when each began. */
  private readonly going = new Map<string, { key: string; startedAt: number }>()

  constructor(private readonly options: ForeignJobsOptions) {
    this.now = options.now ?? Date.now
    this.endWorkflows()
  }

  /**
   * What the watch reads for this beside its own: the folders to follow the links of, and the jobs whose end is not
   * known. Null when nothing is asked: no project has a folder on the HPC, or it is off.
   */
  asks(): null | { folders: string[]; jobIds: string[] } {
    if (!this.options.on()) {
      return null
    }

    const over = [...this.going].filter(([, { key, startedAt }]) => this.options.running(key)?.startedAt !== startedAt)

    if (over.length > 0) {
      over.forEach(([from]) => this.going.delete(from))
      this.endWorkflows(run => over.some(([from]) => from === run.from))
    }

    const projects = projectHpcFolders(path.dirname(this.options.athenaDir))
    const { jobs, workflows } = readForeignJobs(this.options.athenaDir)
    const jobIds = jobs.filter(job => !job.end).map(job => job.jobId)

    return projects.length === 0 && jobIds.length === 0
      ? null
      : {
          folders: [
            ...new Set([
              ...projects.map(({ folder }) => folder),
              ...this.options.runs.unsettledRuns().flatMap(({ folder }) => folder ?? []),
              ...workflows.map(({ folder }) => folder)
            ])
          ],
          jobIds
        }
  }

  /** What a read of the queue says: the jobs nobody was asked about, and how those of before go on. Never throws. */
  seen(read: HpcJobsRead): void {
    const { queue } = read

    if (!queue || !this.options.on()) {
      return
    }

    const lines = new Map<string, HpcQueuedJob[]>()

    for (const job of queue) {
      lines.set(job.jobId, [...(lines.get(job.jobId) ?? []), job])
    }

    this.change(({ jobs, workflows }) => {
      const known = new Set(jobs.map(job => job.jobId))
      const since = this.now() - KEPT_DAYS * DAY_MS

      return {
        jobs: [
          ...this.found([...lines].filter(([id]) => !known.has(id)).map(([, tasks]) => tasks), read, workflows),
          ...jobs.map(job => this.goesOn(job, lines.get(job.jobId), read))
        ]
          .filter(job => !job.end || Date.parse(job.end.at) >= since)
          .slice(0, MAX_JOBS),
        workflows: workflows.filter(({ until }) => !until || Date.parse(until) >= since)
      }
    })
  }

  /**
   * A workflow run the user approved starts in this folder, in the shell of this key. Answers what is told once the
   * command was started: whether it goes on. When it does, each look asks the shell whether it still runs.
   */
  workflow(folder: string, key: string): (goesOn: boolean) => void {
    if (!this.options.on()) {
      return () => {}
    }

    const from = new Date(this.now()).toISOString()

    this.change(({ jobs, workflows }) => ({ jobs, workflows: [{ folder, from, until: null }, ...workflows] }))

    return goesOn => {
      const command = goesOn ? this.options.running(key) : null

      if (command) {
        this.going.set(from, { key, startedAt: command.startedAt })
      } else {
        this.endWorkflows(run => run.from === from)
      }
    }
  }

  /**
   * The user did not start this job: cancel it, and Athena asks before each job in the project again. Nothing changes
   * when Slurm did not take the cancel. The job has ended when a later look says so.
   */
  async cancel(input: unknown): Promise<ProjectRunCancelResult> {
    const token = input && typeof input === 'object' ? (input as { token?: unknown }).token : undefined

    if (typeof token !== 'string' || !TOKEN.test(token)) {
      return { status: 'bad_request' }
    }

    const job = readForeignJobs(this.options.athenaDir).jobs.find(known => known.token === token)

    if (!job) {
      return { status: 'unknown_run' }
    }

    if (job.end) {
      this.disowned(job, 'over')

      return { state: job.end.state, status: 'already_ended' }
    }

    const answer = await hpcViewJobCancel(
      this.options.cluster,
      { id: job.jobId },
      { athenaDir: this.options.athenaDir, from: 'a ticket', log: this.options.log }
    )

    if (!('failure' in answer)) {
      this.disowned(job, 'cancelled')
      this.options.onQueueChanged()

      return { status: 'cancelled' }
    }

    switch (answer.failure) {
      case 'already_ended':
        this.disowned(job, 'over', answer.state)

        return { state: answer.state, status: 'already_ended' }

      case 'not_found':
        this.disowned(job, 'over', '')

        return { status: 'not_found' }

      case 'not_configured':

      case 'not_signed_in':
        return { reason: answer.failure, status: 'not_connected' }

      case 'failed':
        return { ...(answer.message === undefined ? {} : { message: answer.message }), status: 'failed' }

      default:
        return { status: answer.failure }
    }
  }

  /** What the user said is written down, and the project's level goes back. `state`: how the job had ended. */
  private disowned(job: ForeignJob, how: 'cancelled' | 'over', state?: string): void {
    const at = new Date(this.now()).toISOString()

    this.change(({ jobs, workflows }) => ({
      jobs: jobs.map(known =>
        known.token === job.token
          ? { ...known, cancel: known.cancel ?? { at, how }, end: known.end ?? (state === undefined ? null : { at, state }) }
          : known
      ),
      workflows
    }))
    this.options.rules.fallBack(job.project, job.jobId)
  }

  /** The jobs of these lines that are in a project's folder and are not Athena's. */
  private found(jobs: readonly HpcQueuedJob[][], read: HpcJobsRead, workflows: readonly Workflow[]): ForeignJob[] {
    const projects = projectHpcFolders(path.dirname(this.options.athenaDir))
    const athenas = this.options.runs.knownJobs()
    const unsettled = this.options.runs.unsettledRuns()
    const sought = this.options.runs.soughtTokens()
    const inside = (folder: string, job: string) => folderHolds(folder, job, read.resolved)
    const where = (folder: string) => read.resolved?.get(folder) ?? folder

    const projectOf = (folder: string) =>
      projects
        .filter(one => inside(one.folder, folder))
        .sort((a, b) => where(b.folder).length - where(a.folder).length)[0]?.project

    const between = (job: HpcQueuedJob, from: string, until: null | number) =>
      job.submittedAt === undefined ||
      (job.submittedAt >= Date.parse(from) - SLACK_MS && (until === null || job.submittedAt <= until + SLACK_MS))

    return jobs.flatMap(lines => {
      const [job] = lines as [HpcQueuedJob]
      const folder = job.folder ?? ''
      const project = folder === '' ? undefined : projectOf(folder)

      const isAthenas =
        // Whoever submits a job writes its comment: a tag says something only while main looks for the job of its run.
        lines.some(line => sought.has(TAG.exec(line.comment)?.[1] ?? '')) ||
        athenas.has(job.jobId) ||
        unsettled.some(
          run =>
            run.folder !== null &&
            inside(run.folder, folder) &&
            between(job, run.intendedAt, Date.parse(run.intendedAt) + UNSETTLED_MS)
        ) ||
        workflows.some(
          run =>
            between(job, run.from, run.until === null ? null : Date.parse(run.until)) &&
            (inside(run.folder, folder) || projectOf(run.folder) === project)
        )

      if (!project || isAthenas) {
        return []
      }

      this.options.log(`[athena] project jobs: ${job.jobId} was not started from here`)

      return [
        {
          cancel: null,
          end: null,
          jobId: job.jobId,
          place: 'hpc' as const,
          project,
          seenAt: new Date(this.now()).toISOString(),
          token: randomBytes(8).toString('hex'),
          ...this.facts(lines)
        }
      ]
    })
  }

  /** What the queue says of a job, all its tasks as one. */
  private facts(lines: readonly HpcQueuedJob[]) {
    const [job] = lines as [HpcQueuedJob]
    const clean = (text: string) => this.options.cluster.scrubber().text(text)
    const tasks = lines.map(line => hpcTaskCount(line.id))

    return {
      cpus: job.cpus,
      folder: clean(job.folder ?? ''),
      memory: job.memory,
      name: clean(job.name),
      partition: job.partition,
      state: lines.every(line => line.state === 'PENDING') ? ('waiting' as const) : ('running' as const),
      submittedAt: job.submittedAt === undefined ? null : new Date(job.submittedAt).toISOString(),
      tasks: lines.every(line => line.id === line.jobId) || tasks.includes(null) ? null : tasks.reduce<number>((sum, count) => sum + (count ?? 0), 0),
      timeLimit: job.timeLimit
    }
  }

  /** A job of before, as a read has it. It has ended once it is not in the queue and the accounting says how. */
  private goesOn(job: ForeignJob, lines: readonly HpcQueuedJob[] | undefined, read: HpcJobsRead): ForeignJob {
    if (lines) {
      this.missed.delete(job.jobId)

      const { state } = this.facts(lines)

      return job.end || job.state !== state ? { ...job, end: null, state } : job
    }

    if (job.end || !read.accounting) {
      return job
    }

    const ended = read.accounting.filter(line => line.jobId === job.jobId)

    if (ended.some(line => NOT_ENDED.has(line.state))) {
      return job
    }

    // The accounting may lag the queue: a second look first.
    if (ended.length === 0 && !this.missed.has(job.jobId)) {
      this.missed.add(job.jobId)

      return job
    }

    this.missed.delete(job.jobId)

    return {
      ...job,
      end: {
        at: new Date(hpcEndedAt(read, job.jobId) ?? this.now()).toISOString(),
        state: ended.length > 0 ? hpcEndState(ended).state : ''
      }
    }
  }

  /** The commands of these workflow runs are over. At a start of the app, all of them: none outlives it. */
  private endWorkflows(which: (run: Workflow) => boolean = () => true): void {
    const until = new Date(this.now()).toISOString()

    this.change(({ jobs, workflows }) => ({
      jobs,
      workflows: workflows.map(run => (run.until === null && which(run) ? { ...run, until } : run))
    }))
  }

  /** Change what is kept. It is written, and the windows are told, only when that changed something. Never throws. */
  private change(next: (kept: Kept) => Kept): void {
    const { athenaDir } = this.options
    const before = readForeignJobs(athenaDir)
    const after = next(before)
    const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((one, at) => one === b[at])

    if (same(after.jobs, before.jobs) && same(after.workflows, before.workflows)) {
      return
    }

    try {
      writeForeignJobs(athenaDir, after)
    } catch (error) {
      this.options.log(`[athena] project jobs: not kept: ${error instanceof Error ? error.message : String(error)}`)

      return
    }

    if (!same(after.jobs, before.jobs)) {
      this.options.onChange()
    }
  }
}

// ── What the agent is told ──────────────────────────────────────────────────

/** For how long after a level went back the chats of the project are told. */
const TOLD_FOR_MS = DAY_MS

/** The operations whose answer the agent reads; the others answer the plugin's own hooks. */
const TOLD_IN = new Set(['files', 'jobs', 'run', 'session', 'submit', 'transfer'])

/**
 * The operations of the agent's tools, whose next answer in each chat of a project says once that the project's level
 * went back to asking, and after which job (`project_level_back`).
 */
export function projectLevelBack(
  rules: Pick<ProjectRules, 'back' | 'forChat'>,
  ops: HpcSocketOps,
  now: () => number = Date.now
): HpcSocketOps {
  /** When the change was that each chat was told of. */
  const told = new Map<string, string>()

  const telling = (op: HpcSocketOp): HpcSocketOp => ({
    ...op,
    run: async (args, call) => {
      const result = await op.run(args, call)
      const chat = typeof args.chat === 'string' && args.chat !== '' ? args.chat : null
      const project = chat === null ? null : rules.forChat(chat)?.project
      const back = project ? rules.back(project.id) : null

      if (chat === null || !back || told.get(chat) === back.at || now() - Date.parse(back.at) > TOLD_FOR_MS) {
        return result
      }

      told.set(chat, back.at)

      return { ...result, project_level_back: { job_id: back.job, project: project!.name } }
    }
  })

  return Object.fromEntries(Object.entries(ops).map(([name, op]) => [name, TOLD_IN.has(name) ? telling(op) : op]))
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallForeignJobsOptions extends InstallOptions, Omit<ForeignJobsOptions, 'on' | 'rules'> {
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  rules: Pick<ProjectRules, 'fallBack' | 'on'>
}

export function installAthenaForeignJobs(options: InstallForeignJobsOptions): ForeignJobs {
  const { rules } = options

  const foreign = new ForeignJobs({
    ...options,
    on: () => rules.on() && hpcAskUnknownJobs(options.clientConfig()?.snapshot() ?? null)
  })

  const guarded = hpcWindowChannel(options.clientConfig, liveWindows(options), PROJECTS_FEATURE)
  const cancel = (payload: unknown) => foreign.cancel(payload)

  // The user's own act: the pause of the agent's access does not stop it.
  options.ipcMain.handle(
    PROJECT_FOREIGN_CANCEL,
    guarded(PROJECT_FOREIGN_CANCEL, whileRow(options, HPC_CLUSTER_FEATURE, PROJECT_FOREIGN_CANCEL, cancel))
  )

  return foreign
}
