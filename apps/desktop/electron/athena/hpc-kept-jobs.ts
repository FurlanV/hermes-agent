// The jobs Athena submitted (F19 slices 27 and 31), as `hpc-jobs.json` in `$HERMES_HOME/athena` keeps them: readable by the
// user only, the newest first. hpc-jobs.ts writes one down, hpc-job-watch.ts how it ended, and project-runs.ts reads them
// for the projects' record.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { HpcWireJob } from './hpc-jobs'

/** The jobs Athena submitted, kept on this computer. */
export const HPC_JOBS_FILE = 'hpc-jobs.json'
export const HPC_JOBS_KEPT = 500

/** A job Athena submitted, as it is kept. */
export interface HpcKeptJob {
  /** Whether the user was asked in a dialog: false when "Do not ask again" covered it. */
  asked: boolean
  /** The key of the chat's shell (a hash; never the chat's id). */
  chat: string
  /**
   * Hermes's id of the chat that submitted it, so the chat can be told when the job ends (slice 31). On this
   * computer only: the tag on the cluster carries a piece of `chat`, never this.
   */
  session?: null | string
  id: string
  script: string
  submittedAt: string
  values: HpcWireJob
  /** Where the job writes its output, as Slurm said just after the submission; null when it did not say. */
  output?: null | string
  /**
   * Whether the chat is told when the job ends, with a notice that starts a turn (slice 31): the session's box, as it
   * was when the job was submitted. Absent or false: the user gets the system notification, and the agent hears of
   * the end at its next `hpc_jobs`.
   */
  notify?: boolean
  /** When main saw that the job ended, and how (slice 31). Absent while it is queued or running. */
  ended?: HpcJobEnd
  /** Whether the end was told: to the chat, or in the answer of `hpc_jobs`. */
  told?: boolean
}

/** How a job ended, as the accounting says it. */
export interface HpcJobEnd {
  /** When main saw it. */
  at: string
  /** Slurm's exit code, `0:0`; empty when the accounting did not say. */
  exitCode: string
  /** `COMPLETED`, `FAILED`, `CANCELLED`, `TIMEOUT`…; for an array, the count of its tasks by state. Empty: unknown. */
  state: string
}

/** The jobs Athena submitted, newest first. Empty when there is no file, or none this build can read. */
export function readHpcKeptJobs(athenaDir: string): HpcKeptJob[] {
  try {
    const data = JSON.parse(readFileSync(path.join(athenaDir, HPC_JOBS_FILE), 'utf8')) as { jobs?: unknown; v?: unknown }

    if (data.v !== 1 || !Array.isArray(data.jobs)) {
      return []
    }

    return data.jobs.filter(
      (job): job is HpcKeptJob =>
        Boolean(job) && typeof job === 'object' && typeof (job as HpcKeptJob).id === 'string'
    )
  } catch {
    return []
  }
}

/** Keep a job Athena submitted: the newest first, `HPC_JOBS_KEPT` at most. */
export function keepHpcJob(athenaDir: string, job: HpcKeptJob): void {
  writeHpcKeptJobs(athenaDir, [job, ...readHpcKeptJobs(athenaDir).filter(known => known.id !== job.id)])
}

/** Change the kept jobs: `change` answers the list to keep. Written only when it changed something. */
export function updateHpcKeptJobs(athenaDir: string, change: (jobs: HpcKeptJob[]) => HpcKeptJob[] | null): void {
  const next = change(readHpcKeptJobs(athenaDir))

  if (next) {
    writeHpcKeptJobs(athenaDir, next)
  }
}

function writeHpcKeptJobs(athenaDir: string, all: readonly HpcKeptJob[]): void {
  const file = path.join(athenaDir, HPC_JOBS_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  const jobs = all.slice(0, HPC_JOBS_KEPT)

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify({ v: 1, jobs }, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)
}
