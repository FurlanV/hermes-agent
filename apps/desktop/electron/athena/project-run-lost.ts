// Athena's Project section (F39 slice 02): what became of a run whose answer was lost. Main wrote the run down before it
// reached the cluster; here it asks the cluster, and nothing else decides:
//
//   the receipt has an id            that is the job
//   there is no receipt              nothing was submitted, and nothing will be: known at once (hpc-receipt.ts)
//   the receipt has no id            the queue by the token in the job's comment, then the accounting
//   and nothing has the token        not known: the user decides (project-runs.ts `settle`)
//   the cluster did not say          asked again later
//
// A run the user settled is looked for a day longer (`saidAt`): `sbatch` may have had its job after they said that nothing
// was submitted. The receipt says what the command did with it then (`late`); a job that nobody cancelled has the token.
//
// The laptop's clock decides nothing that is a matter of minutes: how new a receipt is, the cluster says.

import type { Client } from 'ssh2'

import { findHpcJobsByToken, readHpcJobs } from './hpc-queue'
import { lookForHpcReceipts } from './hpc-receipt'
import type { HpcScrubber } from './hpc-scrub'
import type { ProjectRun, ProjectRunCandidate } from './project-run-types'

const DAY_MS = 86_400_000

/** The most days of accounting that are read for a run. */
const MAX_DAYS = 90

/**
 * A look that finds no receipt leaves its own, so that a submission on its way submits nothing. Where it cannot (the home
 * is full), a run this old is taken as not submitted all the same: no command is on its way for so long.
 */
const ON_ITS_WAY_MS = 10 * 60_000

/** The most jobs the user is shown to choose from. */
const MAX_CANDIDATES = 50

/**
 * `unknown`: the cluster has no job of the run, and cannot say that there was none. `unsure`: ask again later. `late`: the
 * job `sbatch` had after the user said that nothing was submitted, and whether the command cancelled it.
 */
export type RunFinding = 'not_submitted' | 'unknown' | 'unsure' | { cancelled: boolean; late: string } | { jobId: string }

type Asked = Pick<ProjectRun, 'intendedAt' | 'saidAt' | 'token'>

export interface LostRunsAsk {
  /** A receipt without an id that is newer than this may still get one. */
  freshMs: number
  now: number
  timeoutMs: number
}

/** Days of accounting that hold a job of `at`, with a day to spare for a clock that is wrong. */
const daysSince = (at: string, now: number): number =>
  Math.min(MAX_DAYS, Math.max(1, Math.ceil((now - Date.parse(at)) / DAY_MS)) + 1) || MAX_DAYS

/** What the cluster says of these runs, by their tokens. */
export async function findLostRuns(
  client: Client,
  runs: readonly Asked[],
  { freshMs, now, timeoutMs }: LostRunsAsk
): Promise<ReadonlyMap<string, RunFinding>> {
  const tokens = runs.map(run => run.token)
  const receipts = await lookForHpcReceipts(client, tokens, { freshSeconds: freshMs / 1000, timeoutMs })
  const all = (finding: RunFinding) => new Map(tokens.map(token => [token, finding]))

  if (receipts === 'unreachable') {
    return all('unsure')
  }

  // A receipt the user closed says `none`, whatever became of the command.
  const open = runs.filter(({ saidAt, token }) => {
    const receipt = receipts.get(token)

    return receipt === 'open' || receipt === 'fresh' || (receipt === 'none' && saidAt !== undefined)
  })

  const jobs =
    open.length > 0
      ? await findHpcJobsByToken(client, open.map(run => run.token), {
          days: Math.max(...open.map(run => daysSince(run.intendedAt, now))),
          timeoutMs
        })
      : null

  return new Map(
    runs.map(({ intendedAt, saidAt, token }): [string, RunFinding] => {
      const receipt = receipts.get(token)

      if (receipt === undefined) {
        return [token, 'unsure']
      }

      if (typeof receipt === 'object') {
        return [token, 'late' in receipt ? receipt : { jobId: receipt.id }]
      }

      if (receipt === 'none' && saidAt === undefined) {
        return [token, 'not_submitted']
      }

      if (receipt === 'absent') {
        return [token, now - Date.parse(intendedAt) >= ON_ITS_WAY_MS ? 'not_submitted' : 'unsure']
      }

      if (jobs === null || typeof jobs === 'string') {
        return [token, 'unsure']
      }

      const jobId = jobs.queue?.get(token) ?? jobs.accounting?.get(token)

      if (jobId !== undefined) {
        return [token, { jobId }]
      }

      if (receipt === 'none') {
        return [token, 'not_submitted']
      }

      // A queue that did not answer may have it. An accounting that did not is no reason to wait: the user may know.
      return [token, receipt === 'fresh' || jobs.queue === null ? 'unsure' : 'unknown']
    })
  )
}

/**
 * The user's jobs one of which may be the run's, newest first: those in the queue, and those that ended since. Without the
 * jobs Athena knows (`known`) and those that carry the token of another run. Null: Slurm did not answer.
 */
export async function runCandidates(
  client: Client,
  run: Asked,
  known: ReadonlySet<string>,
  scrubber: Pick<HpcScrubber, 'text'>,
  { now, timeoutMs }: Pick<LostRunsAsk, 'now' | 'timeoutMs'>
): Promise<null | ProjectRunCandidate[]> {
  const read = await readHpcJobs(client, {
    accounting: { days: daysSince(run.intendedAt, now) },
    queueAlone: true,
    timeoutMs
  })

  if (typeof read === 'string' || read.queue === null) {
    return null
  }

  const jobs = new Map<string, ProjectRunCandidate>()
  const others = new Set(read.queue.filter(job => /^athena:[0-9a-f]+:/.test(job.comment)).map(job => job.jobId))

  for (const { elapsed, jobId, name, partition, state } of [...read.queue, ...(read.accounting ?? [])]) {
    if (!known.has(jobId) && !others.has(jobId) && !jobs.has(jobId)) {
      jobs.set(jobId, { elapsed, jobId, name: scrubber.text(name), partition, state })
    }
  }

  return [...jobs.values()].sort((a, b) => Number(b.jobId) - Number(a.jobId)).slice(0, MAX_CANDIDATES)
}
