// Athena's Project section: what a window asks of a run, read strictly, and what it is answered (project-runs.ts). Pure.

import type { HpcAsksFirst, HpcSubmitResult } from './hpc-jobs'
import { HPC_JOB_ID } from './hpc-queue'
import type { ProjectRunNotConnected, ProjectRunSettle, ProjectRunSubmitResult } from './project-run-types'
import { isRecord, TOKEN } from './project-submit'

/** The token of a request that is `{ token }` and nothing else. */
export const tokenOf = (input: unknown): null | string =>
  isRecord(input) && Object.keys(input).length === 1 && typeof input.token === 'string' && TOKEN.test(input.token)
    ? input.token
    : null

/** The user's word on a run that is `unknown`: one of the two answers and nothing else. */
export function settleOf(input: unknown): null | ProjectRunSettle {
  if (!isRecord(input) || Object.keys(input).length !== 2 || typeof input.token !== 'string' || !TOKEN.test(input.token)) {
    return null
  }

  if (input.notSubmitted === true) {
    return { notSubmitted: true, token: input.token }
  }

  return typeof input.jobId === 'string' && HPC_JOB_ID.test(input.jobId)
    ? { jobId: input.jobId.split('_')[0]!, token: input.token }
    : null
}

export const notConnected = (reason: ProjectRunNotConnected['reason']): ProjectRunNotConnected => ({
  reason,
  status: 'not_connected'
})

/** The answer of a ticket's submission, as the window is told it. `token`: its run, or the one that is in its way. */
export function submitAnswer(result: HpcAsksFirst | HpcSubmitResult, token: string): ProjectRunSubmitResult {
  switch (result.status) {
    case 'asks_first':
      return { status: 'asks', why: result.why }

    case 'submitted':
      return { jobId: result.job_id, status: 'submitted', token }

    case 'already_running':
      return { jobId: result.job_id, since: result.since, status: 'already_running' }

    case 'checking':
      return { since: result.since, status: 'checking', token }

    case 'connection_lost':

    case 'host_key_mismatch':

    case 'host_key_unknown':

    case 'not_configured':

    case 'not_signed_in':

    case 'unreachable':
      return notConnected(result.status)

    case 'invalid':

    case 'not_recorded':

    case 'refused_by_cluster':

    case 'script_changed':

    case 'script_refused':

    case 'session_setup_failed':

    case 'start_folder_missing':

    case 'submit_failed':
      return result

    case 'busy':

    case 'project_paused':

    case 'scratch_unavailable':

    case 'slice_not_open':

    case 'slurm_not_trusted':

    case 'submit_unknown':

    case 'too_many':
      return { status: result.status }

    case 'session_required':
      // The HPC settings were deleted, or the user name changed, while it was submitted.
      return { status: 'no_folder' }

    default:
      // `failed_to_start`, and the answers of a dialog and of a workflow run, which a ticket never gets.
      return { status: 'failed_to_start' }
  }
}
