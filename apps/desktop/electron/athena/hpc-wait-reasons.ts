// Athena HPC cluster facts (F23 slice 08): a plain sentence for a waiting job, by the reason Slurm gives.
//
// The one list main matches a pending job's reason against, by its name. Main adds the sentence next to Slurm's
// reason, which stays as it was: in the jobs view of the HPC page (hpc-view.ts) and in what `hpc_jobs` tells the
// agent (hpc-job-list.ts). Only while row F23 is on (hpc-facts.ts), and only for a job that waits. Any other reason
// gets no sentence. No sentence holds a number: the limits are the cluster's, and they change.
//
// No runtime imports, so the renderer can use these.

/**
 * - `limit`: a limit per user, or per account, that ends when one of the user's jobs ends;
 * - `dependency`: the job waits for one that failed, so it will never run;
 * - `busy`: the cluster is busy.
 */
export type HpcWaitKind = 'busy' | 'dependency' | 'limit'

/** The sentence for each kind of reason. */
export const HPC_WAIT_SENTENCES: Readonly<Record<HpcWaitKind, string>> = Object.freeze({
  limit:
    'You already run as many jobs of this kind as the cluster allows one user. This one starts when one of yours ends.',
  dependency:
    'The job this one waits for failed, so this one will never run. Cancel it: it counts against your limit of jobs.',
  busy: 'The cluster is busy. The job starts when its turn comes.'
})

/**
 * The limits a job waits on until one of the user's own jobs ends, from Slurm's documented reason codes
 * (https://slurm.schedmd.com/job_reason_codes.html, read on 2026-12-10):
 * - the QoS's limits per user: jobs running, jobs submitted, and the CPUs, memory, GPUs (GRES), nodes and billing
 *   the user's running jobs hold;
 * - the association's (the user in an account): its jobs running or submitted (`AssocMax…`), and what its jobs
 *   hold together (`AssocGrp…`: jobs, CPUs, memory, GRES, nodes, billing). An account's total may be shared with
 *   the lab; the sentence still holds: one of the jobs must end;
 * - `AssociationJobLimit`, the older name of the association's job count.
 * Left out: limits of one job (`…PerJob…`, `…PerNode`, `…WallDuration…`), which no other job's end lifts; the
 * QoS's totals for every user (`QOSGrp…`), which are not the user's; budgets in minutes (`…Minutes…`), which do not
 * come back when a job ends; and the minimums (`QOSMin…`).
 */
const LIMITS = [
  'QOSMaxJobsPerUserLimit',
  'QOSMaxSubmitJobPerUserLimit',
  'QOSMaxCpuPerUserLimit',
  'QOSMaxMemoryPerUser',
  'QOSMaxGRESPerUser',
  'QOSMaxNodePerUserLimit',
  'QOSMaxBillingPerUser',
  'AssocMaxJobsLimit',
  'AssocMaxSubmitJobLimit',
  'AssocGrpJobsLimit',
  'AssocGrpSubmitJobsLimit',
  'AssocGrpCpuLimit',
  'AssocGrpMemLimit',
  'AssocGrpGRES',
  'AssocGrpNodeLimit',
  'AssocGrpBilling',
  'AssociationJobLimit'
] as const

/** Every reason with a sentence, by its name as Slurm writes it. */
export const HPC_WAIT_REASONS: ReadonlyMap<string, HpcWaitKind> = new Map<string, HpcWaitKind>([
  ...LIMITS.map(name => [name, 'limit'] as const),
  ['DependencyNeverSatisfied', 'dependency'],
  ['Resources', 'busy'],
  ['Priority', 'busy']
])

/** The kind of a pending job's reason (`Priority`, or `(Priority)` as `squeue` prints it), or null. */
export function hpcWaitKind(reason: string): HpcWaitKind | null {
  const name = reason.trim().replace(/^\((.*)\)$/, '$1')

  return HPC_WAIT_REASONS.get(name) ?? null
}

/** The sentence for a pending job's reason, or null when the reason is not on the list. */
export function hpcWaitSentence(reason: string): null | string {
  const kind = hpcWaitKind(reason)

  return kind ? HPC_WAIT_SENTENCES[kind] : null
}
