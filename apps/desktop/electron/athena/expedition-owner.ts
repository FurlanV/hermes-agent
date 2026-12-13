// Athena Expedition (F28 slices 32 to 34, design E): whose a job or a run is on the workbench, as main confirms it
// before it runs a job again, changes one or stops a run. The twin of the HPC's check that a Slurm job is the
// signed-in user's (hpc-queue.ts `cancelHpcJob`, `other_user`).
//
// - **The key's user** is the name `POST /api/v2/auth/validate_key` answers (`username`), the one call of the
//   specification that names the caller: the connection's, once main read it (expedition-status.ts), else asked
//   once more (`expeditionKeyUser`).
// - **A job's** user is its `creator` (`ShortUser`, "The user that created the job. Output only."), the
//   specification's `Job`; a job whose creator names nobody falls back to its `owner` (`ShortUser`, which the
//   specification does not describe further). A job that names neither is nobody's Athena can confirm: refused.
// - **A run's** user is its own `creator` (`JobRun.creator`, "The user that created the job run"): a run someone else
//   started of the user's job is theirs. A run that names no creator (a run the workbench's schedule started, maybe)
//   is its job's user's. The spike (slice 41) checks what the workbench fills in for each.
// - Names are compared exactly, as the workbench writes them.

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_AUDIENCE } from './expedition-connection'

const nameOf = (user: unknown): null | string =>
  isRecord(user) && typeof user.username === 'string' && user.username !== '' ? user.username : null

/** The user a workbench `Job` is: its creator, else its owner; null when it names neither. */
export function expeditionJobUser(job: unknown): null | string {
  return isRecord(job) ? (nameOf(job.creator) ?? nameOf(job.owner)) : null
}

/** The user a workbench `JobRun` is: its creator, else its job's user (`job`); null when neither names one. */
export function expeditionRunUser(run: unknown, job?: unknown): null | string {
  return (isRecord(run) ? nameOf(run.creator) : null) ?? (job === undefined ? null : expeditionJobUser(job))
}

/**
 * The key's user, as the workbench names it: the connection's when main is connected, else one `validate_key`. A
 * failure is the call's; a key the workbench does not call valid is `key_refused`.
 */
export async function expeditionKeyUser(
  expedition: Pick<Expedition, 'call' | 'state'>
): Promise<{ failure: ExpeditionCallFailure } | { username: string }> {
  const connection = expedition.state().connection

  if (connection?.state === 'connected' && connection.username) {
    return { username: connection.username }
  }

  const answer = await expeditionOpCall(expedition, 'validateKey', { body: { audience: EXPEDITION_AUDIENCE } })

  if ('failure' in answer) {
    return answer
  }

  const body = isRecord(answer.body) ? answer.body : {}

  if (body.valid !== true) {
    return { failure: 'key_refused' }
  }

  return typeof body.username === 'string' && body.username !== ''
    ? { username: body.username }
    : { failure: 'workbench_error' }
}

/** Whether `user` is the key's user `username`. */
export const expeditionIsUser = (user: null | string, username: string): boolean => user !== null && user === username
