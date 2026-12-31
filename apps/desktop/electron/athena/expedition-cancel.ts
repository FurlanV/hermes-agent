// Athena Expedition (F28 slice 34, design E): the agent's `expedition_cancel`, which stops one of the user's runs on
// the workbench. The twin of the HPC's `cancel` and `cancel_ask` (hpc-job-list.ts `hpcCancelOp`, `hpcCancelAskOp`),
// over the workbench's stop call instead of `scancel`.
//
// - `cancel` (level `full`, no session, as `hpc_cancel` needs none: the run is named by its project, its job and its
//   id, which `expedition_jobs` lists across the user's projects). Main confirms on the workbench whose the run is
//   before it stops it (expedition-owner.ts: the run's creator, else its job's) and refuses another user's run
//   (`refused`, `other_user`), recorded as a policy decision with surface `expedition`; a run the workbench names no
//   user for is `owner_unknown`. A run that has ended already is `already_ended`, with its state. Otherwise main sends
//   the closed list's `stopJobRun` (`POST .../runs/{run_id}:stop`, an empty body) and answers `stopped`, with whether
//   Athena created the job (`athena`, its kept id). Athena never deletes a job or a run.
// - `cancel_ask`: whether the run's job is one Athena created, from the ids main keeps (expedition-kept-jobs.ts),
//   without the workbench. The plugin's `pre_tool_call` hook asks it: a run of a job Athena created is stopped with no
//   card, any other run of the user's shows a hermes approval card first. As for the other cards, main never learns
//   whether a card was shown; the card guards against a mistake, and main's own rule is the user's runs only.
// - The workbench's own permission applies too: a project where the user may not stop runs answers `not_permitted`.
// - Nothing of the run's name, script or output is logged.

import type { Expedition } from './expedition'
import type { ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { EXPEDITION_FINISHED_STATES, type ExpeditionRunState, expeditionRunState } from './expedition-jobs'
import { expeditionJobIsAthenas, readExpeditionKeptJobs } from './expedition-kept-jobs'
import { expeditionKeyUser, expeditionRunUser } from './expedition-owner'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import type { ProjectAskRefusal } from './project-asks'
import type { ProjectStops } from './project-stops'

/** The calls of a stop: the user, the run and its job, the stop; each of 30 s at most. */
const DEADLINE_MS = 120_000

const MAX_CHAT_LENGTH = 256

/** The `result` of a `cancel` request. */
export type ExpeditionCancelResult =
  | {
      athena: boolean
      job_id: string
      project_id: string
      run_id: string
      state: ExpeditionRunState
      status: 'stopped'
    }
  | { job_id: string; project_id: string; run_id: string; state: ExpeditionRunState; status: 'already_ended' }
  | { code: 'other_user'; job_id: string; project_id: string; run_id: string; status: 'refused' }
  | { job_id: string; project_id: string; run_id: string; status: 'owner_unknown' }
  | { status: ExpeditionCallFailure }

export interface ExpeditionCancelOptions {
  /** `$HERMES_HOME/athena`: where the ids of Athena's jobs are kept. */
  athenaDir: string
  log?: (line: string) => void
  /** A refusal of the rules, recorded as a policy decision (another user's run). */
  onRefused?: (refusal: { code: string; subject: string }) => void
  /** Whether the user is asked in the Athena window first (F39 slice 05, project-stops.ts). */
  stops?: Pick<ProjectStops, 'deadlineMs' | 'expeditionJob' | 'needed' | 'refused'>
}

const ID = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && EXPEDITION_PARAMETERS.job_id(value)

/** The run a request names, or the refusal of arguments that do not name one. */
function readArgs(args: Record<string, unknown>, names: readonly string[], runNeeded: boolean) {
  const { chat = null, job_id: jobId, project_id: projectId, run_id: runId } = args

  if (
    Object.keys(args).some(name => !names.includes(name)) ||
    !(chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) ||
    !ID(projectId) ||
    !ID(jobId) ||
    (runNeeded ? !ID(runId) : runId !== undefined && runId !== null && !ID(runId))
  ) {
    throw new HpcSocketError('bad_request')
  }

  return { jobId, projectId, runId: (runId ?? null) as null | string }
}

/** The `cancel` and `cancel_ask` operations over `expedition`. */
export function expeditionCancelOps(
  expedition: Pick<Expedition, 'call' | 'state'>,
  options: ExpeditionCancelOptions
): {
  ask: HpcSocketOp & { run: (args: Record<string, unknown>) => Promise<Record<string, unknown>> }
  cancel: HpcSocketOp & {
    run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
  }
} {
  const athenas = (projectId: string, jobId: string) =>
    expeditionJobIsAthenas(readExpeditionKeptJobs(options.athenaDir), projectId, jobId)

  /** `ask`: the user's no, or null; asked when there is something to stop, which is looked at again after it. */
  const stop = async (
    projectId: string,
    jobId: string,
    runId: string,
    ask?: (name: string) => Promise<null | ProjectAskRefusal>
  ): Promise<ExpeditionCancelResult | { status: ProjectAskRefusal }> => {
    const named = { job_id: jobId, project_id: projectId, run_id: runId }
    const user = await expeditionKeyUser(expedition)

    if ('failure' in user) {
      return { status: user.failure }
    }

    const params = { job_id: jobId, project_id: projectId }

    const [run, job] = await Promise.all([
      expeditionOpCall(expedition, 'getJobRun', { params: { ...params, run_id: runId } }),
      expeditionOpCall(expedition, 'getJob', { params })
    ])

    if ('failure' in run) {
      return { status: run.failure }
    }

    if (!isRecord(run.body) || run.body.id !== runId) {
      return { status: 'workbench_error' }
    }

    // Whose the run is, on the workbench: its creator, else its job's.
    const owner = expeditionRunUser(run.body, 'failure' in job ? undefined : job.body)

    if (owner === null) {
      return { ...named, status: 'owner_unknown' }
    }

    if (owner !== user.username) {
      options.onRefused?.({ code: 'other_user', subject: 'run' })
      options.log?.('[athena] expedition cancel: another user`s run; refused')

      return { ...named, code: 'other_user', status: 'refused' }
    }

    const state = expeditionRunState(run.body.status)

    if (EXPEDITION_FINISHED_STATES.includes(state)) {
      return { ...named, state, status: 'already_ended' }
    }

    if (ask) {
      const name = 'failure' in job || !isRecord(job.body) || typeof job.body.name !== 'string' ? '' : job.body.name
      const refused = await ask(name)

      return refused ? { status: refused } : stop(projectId, jobId, runId)
    }

    const stopped = await expeditionOpCall(expedition, 'stopJobRun', { body: {}, params: { ...params, run_id: runId } })

    if ('failure' in stopped) {
      options.log?.(`[athena] expedition cancel: run ${runId} was not stopped (${stopped.failure})`)

      return { status: stopped.failure }
    }

    const athena = athenas(projectId, jobId)
    const now = isRecord(stopped.body) ? expeditionRunState(stopped.body.status) : 'unknown'

    options.log?.(`[athena] expedition cancel: stopped run ${runId}${athena ? ' (Athena`s job)' : ''}`)

    return { ...named, athena, state: now === 'unknown' ? 'stopping' : now, status: 'stopped' }
  }

  return {
    ask: {
      deadlineMs: 5000,
      run: async args => {
        const { jobId, projectId } = readArgs(args, ['chat', 'job_id', 'project_id', 'run_id'], false)

        const chat = typeof args.chat === 'string' ? args.chat : null
        const asks = options.stops?.needed(chat, options.stops.expeditionJob(projectId, jobId))

        return { athena: athenas(projectId, jobId), ...(asks ? { desktop_asks: true } : {}) }
      }
    },
    cancel: {
      deadlineMs: () => options.stops?.deadlineMs(DEADLINE_MS) ?? DEADLINE_MS,
      run: async (args, { signal }) => {
        const { jobId, projectId, runId } = readArgs(args, ['chat', 'job_id', 'project_id', 'run_id'], true)

        const chat = typeof args.chat === 'string' ? args.chat : null
        const { stops } = options
        const from = stops?.expeditionJob(projectId, jobId) ?? {}

        const ask = stops?.needed(chat, from)
          ? (name: string) =>
              stops.refused({ kind: 'stop_run', name, subject: runId! }, from, chat, { callMs: DEADLINE_MS, signal })
          : undefined

        return (await stop(projectId, jobId, runId!, ask)) as Record<string, unknown>
      }
    }
  }
}
