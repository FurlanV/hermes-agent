// Athena HPC see and steer (F20 slice 07): one job of the user's, from the HPC page: the end of its output file
// (`athena:hpc:view:job-output`) and cancelling it (`athena:hpc:view:job-cancel`).
//
// - **The request is a job id and nothing else.** A window cannot name a path or a user.
// - **Only the user's jobs.** Main first asks the cluster whose the job is (hpc-queue.ts, as `hpc_cancel` does);
//   another user's job is refused, for the output as for the cancel. It is the user's own act in the window, so a
//   refusal is not recorded against the agent.
// - **Where the output is.** The path main kept when Athena submitted the job (`hpc-jobs.json`), else the one Slurm
//   names while it knows the job (`scontrol show job`). Never one from the request.
// - **Never under a denied folder.** The path is resolved on the node with every link followed, and each folder of
//   `hpc.denied_paths` with it, as the file tool does (hpc-files.ts): a file there, also through a link, is refused.
// - **What is shown.** The last 16 KiB, when they are text, through the password scrubber. It goes to the window
//   that asked and nowhere else: not to the daemon, not to a chat, not to a file.
// - Both work while the agent's access is paused, and neither opens a dialog: main signs in with what it holds.
// - Nothing of the path or the content is logged.

import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf } from './hpc-cluster-types'
import { hpcFilePath, hpcResolve, wholeText } from './hpc-files'
import { hpcFilesStep, lineValue } from './hpc-files-node'
import { readHpcKeptJobs } from './hpc-jobs'
import { cancelHpcJob, HPC_JOB_ID, hpcJobOwner } from './hpc-queue'
import {
  HPC_VIEW_OUTPUT_BYTES,
  type HpcViewJobCancelResult,
  type HpcViewJobFailure,
  type HpcViewJobOutputResult
} from './hpc-view-types'

type Cluster = Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>

const STEP_TIMEOUT_MS = 30_000

export interface HpcViewJobOptions {
  athenaDir: string
  /** `hpc.denied_paths` as the signed client config says now: read for every request (default: none). */
  deniedPaths?: () => readonly string[]
  /** Where a cancel was asked, for the log (default: the HPC page). */
  from?: string
  log?: (line: string) => void
  now?: () => number
  /** The job's output file as main kept it elsewhere (project-runs.ts), for one `hpc-jobs.json` no longer has. */
  output?: null | string
  /** How long each step on the login node may take, in ms. */
  stepTimeoutMs?: number
}

/** The job id of a request that is `{ id }` and nothing else; null for any other. */
function jobIdOf(input: unknown): null | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null
  }

  const id = (input as { id?: unknown }).id

  return Object.keys(input).every(name => name === 'id') && typeof id === 'string' && HPC_JOB_ID.test(id) ? id : null
}

/** The cluster's connection, signed in with what main holds; or why there is none. Asks nobody. */
async function signedIn(
  cluster: Cluster
): Promise<{ client: NonNullable<HpcCluster['client']> } | { failure: HpcViewJobFailure }> {
  const failure = await cluster.signInQuietly()
  const client = cluster.client

  if (failure === 'not_configured') {
    return { failure: 'not_configured' }
  }

  return failure || !client ? { failure: 'not_signed_in' } : { client }
}

/** The end of the output file of one job of the user's. */
export async function hpcViewJobOutput(
  cluster: Cluster,
  input: unknown,
  options: HpcViewJobOptions
): Promise<HpcViewJobOutputResult> {
  const no = (failure: Extract<HpcViewJobOutputResult, { ok: false }>['failure']): HpcViewJobOutputResult => ({
    failure,
    ok: false
  })

  const id = jobIdOf(input)

  if (id === null) {
    return no('bad_request')
  }

  const signed = await signedIn(cluster)

  if ('failure' in signed) {
    return no(signed.failure)
  }

  const { client } = signed
  const timeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS
  const owner = await hpcJobOwner(client, id, timeoutMs)

  if (typeof owner === 'string') {
    return no('failed')
  }

  if (owner.owner !== 'user') {
    return no(owner.owner)
  }

  // What main kept at the submission, else Slurm's word. A task of an array is kept under the array's id.
  const kept = readHpcKeptJobs(options.athenaDir).find(job => job.id === id.split('_')[0])?.output
  const named = (typeof kept === 'string' && kept !== '' ? kept : null) ?? options.output ?? owner.output
  const asked = named === null ? null : hpcFilePath(named, '/')

  if (asked === null || !named?.startsWith('/')) {
    return no('no_output_file')
  }

  const resolved = await hpcResolve(
    client,
    'follow',
    asked,
    { workingDirectory: '/', write: [] },
    timeoutMs,
    options.deniedPaths?.() ?? []
  )

  if ('failure' in resolved || !resolved.path) {
    return no('failed')
  }

  if (deniedFolderOf(resolved.path, resolved.denied)) {
    return no('denied_path')
  }

  if (resolved.kind === 'missing') {
    return no('file_missing')
  }

  const limit = HPC_VIEW_OUTPUT_BYTES

  /** One read of the file from `offset`; the step works only while the path still leads where main checked. */
  const read = async (offset: number) => {
    const answer = await hpcFilesStep(client, 'read', [resolved.path!, asked, String(offset), String(limit)], {
      maxBytes: 2 * limit + 4096,
      timeoutMs
    })

    if ('failure' in answer) {
      return no('failed')
    }

    const size = Number(lineValue(answer, 'size'))

    if (answer.lines.includes('missing')) {
      return no('file_missing')
    }

    if (['folder', 'notfile', 'unreadable'].some(word => answer.lines.includes(word))) {
      return no('unreadable')
    }

    if (!answer.payload || !Number.isSafeInteger(size) || answer.lines.includes('changed')) {
      return no('failed')
    }

    return { bytes: answer.payload.subarray(0, limit), size }
  }

  // The file's start says how long it is; a longer file is read again from where its last 16 KiB start.
  let offset = 0
  let part = await read(0)

  if (!('ok' in part) && part.size > limit) {
    offset = part.size - limit
    part = await read(offset)
  }

  if ('ok' in part) {
    return part
  }

  const whole = part.bytes.includes(0)
    ? null
    : wholeText(part.bytes, offset > 0, offset + part.bytes.length < part.size)

  if (!whole) {
    // Not text: nothing of it is shown.
    return no('not_text')
  }

  return {
    at: (options.now ?? Date.now)(),
    ok: true,
    size: part.size,
    text: cluster.scrubber().text(whole.text),
    truncated: offset > 0
  }
}

/**
 * Cancel one job of the user's (`cancelHpcJob`: `scancel` runs only when the queue says the job is the user's).
 * `after` runs once the cluster was asked, whatever it answered: the list main keeps is then out of date.
 */
export async function hpcViewJobCancel(
  cluster: Cluster,
  input: unknown,
  options: HpcViewJobOptions & { after?: () => void }
): Promise<HpcViewJobCancelResult> {
  const id = jobIdOf(input)

  if (id === null) {
    return { failure: 'bad_request', ok: false }
  }

  const signed = await signedIn(cluster)

  if ('failure' in signed) {
    return { failure: signed.failure, ok: false }
  }

  const outcome = await cancelHpcJob(signed.client, id, options.stepTimeoutMs ?? STEP_TIMEOUT_MS)

  options.after?.()

  if (typeof outcome === 'string') {
    return { failure: 'failed', ok: false }
  }

  switch (outcome.outcome) {
    case 'cancelled':
      options.log?.(`[athena] hpc jobs: cancelled ${id} from ${options.from ?? 'the HPC page'}`)

      return { ok: true }

    case 'ended':
      return { failure: 'already_ended', ok: false, state: cluster.scrubber().text(outcome.state) }

    case 'failed':
      return { failure: 'failed', message: cluster.scrubber().text(outcome.message), ok: false }

    default:
      // Another user's job, an unknown one, or no Slurm: nothing was done.
      return { failure: outcome.outcome, ok: false }
  }
}
