// Athena Expedition (F28 slice 28, design E): the ids of the jobs Athena created on the workbench. A job has no tag or
// label there, so Athena's jobs are known by their kept ids only (the plan: "Athena's jobs are known by their kept
// ids"). The twin of the HPC's `hpc-jobs.json` (hpc-jobs.ts `readHpcKeptJobs`), in `$HERMES_HOME/athena/
// expedition-jobs.json`, readable by the user only, written whole and renamed into place:
//
//   { "v": 1, "jobs": [ { "id": "<job id>", "projectId": "<project id>", "keptAt": "<ISO time>" }, … ] }
//
// - `expedition_jobs` (slice 28, expedition-jobs.ts) marks a job whose id is kept for its project (`athena: true`);
//   the Expedition page (slice 35) does too, and `expedition_cancel` (slice 34) stops a run of such a job with no card.
// - Slice 30 (`expedition_submit`) keeps the id of each job the window's Submit creates (`keepExpeditionJob`). No
//   earlier slice creates a job, so the file is absent until then and no job is marked.
// - The newest first, at most `EXPEDITION_JOBS_KEPT`. It holds ids (F37: the chat's too) and times, (slice 46) whether the job keeps its
//   output and (slice 33) the path of the user's script the job runs, which the workbench lists as Athena's wrapper
//   for a job that keeps its output. Never a script's content, a name or an output.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const EXPEDITION_JOBS_FILE = 'expedition-jobs.json'

/** The most job ids kept: the oldest go first. */
export const EXPEDITION_JOBS_KEPT = 500

/** A job Athena created on the workbench, as it is kept. */
export interface ExpeditionKeptJob {
  /** F37 slice 22: hermes's id of the chat it was submitted from. Left out for a request with no chat, and by earlier builds. */
  chat?: string
  id: string
  /**
   * Slice 46: whether its runs keep their output for Athena to read (`wrapper`: it runs Athena's wrapper under
   * `.athena/runs/`), or not (`none`: its runtime is not one the wrapper serves). Left out by earlier builds.
   */
  output?: 'none' | 'wrapper'
  /** When it was kept (ISO). */
  keptAt: string
  /**
   * Slice 33: the path in the project of the user's script the job runs (through the wrapper when `output` is
   * `wrapper`). Left out by earlier builds.
   */
  script?: string
  /** The project it is in: an id is the job's only within its project. */
  projectId: string
}

const isKept = (value: unknown): value is ExpeditionKeptJob =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ExpeditionKeptJob).id === 'string' &&
  typeof (value as ExpeditionKeptJob).projectId === 'string'

/** The jobs Athena created, newest first. Empty when there is no file, or none this build can read. */
export function readExpeditionKeptJobs(athenaDir: string): ExpeditionKeptJob[] {
  try {
    const data = JSON.parse(readFileSync(path.join(athenaDir, EXPEDITION_JOBS_FILE), 'utf8')) as {
      jobs?: unknown
      v?: unknown
    }

    return data.v === 1 && Array.isArray(data.jobs) ? data.jobs.filter(isKept) : []
  } catch {
    return []
  }
}

/** Whether Athena created the job `id` in the project `projectId`, by the ids it keeps. */
export function expeditionJobIsAthenas(kept: readonly ExpeditionKeptJob[], projectId: string, id: string): boolean {
  return kept.some(job => job.id === id && job.projectId === projectId)
}

/** Keep a job Athena created: the newest first, `EXPEDITION_JOBS_KEPT` at most (slice 30 calls it on Submit). */
export function keepExpeditionJob(athenaDir: string, job: ExpeditionKeptJob): void {
  const all = [job, ...readExpeditionKeptJobs(athenaDir).filter(known => known.id !== job.id)]
  const file = path.join(athenaDir, EXPEDITION_JOBS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify({ v: 1, jobs: all.slice(0, EXPEDITION_JOBS_KEPT) }, null, 2)}\n`, {
    mode: 0o600
  })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)
}
