// Athena HPC cluster facts (F23 slices 06 and 07): the cluster's wall-time tiers, as main reads them, as the agent is
// told them, and as the job dialog says which one a job's wall time falls in.
//
// On this cluster a job that names no partition goes to the cluster's default partition and gets a QoS from its wall
// time, the shortest tier whose longest time covers it (the cluster check of 2026-12-10, F23 slice 02). Each tier has
// its limits of jobs per user: running at once, and submitted. Which QoSes are tiers is a rule, from that check, and
// is written once, here (`HPC_WALL_TIME_TIERS`). Every number is the cluster's: read from `sacctmgr show qos` at each
// connection (hpc-tiers.ts), never written into Athena, and never taken from the HPC team's FAQ, whose figures are
// out of date.
//
// No runtime imports beyond the job rules (which have none of their own), so the renderer can use these.

import { hpcJobTime, hpcJobTimeText } from './hpc-job-types'

/**
 * The QoSes a wall time chooses, by name: the ones the cluster gave jobs that named no QoS and no partition. Every
 * other QoS `sacctmgr` lists (`normal`, the GPU, large-memory and interactive ones, those of one group) is not a tier.
 */
export const HPC_WALL_TIME_TIERS: readonly string[] = Object.freeze(['short', 'medium', 'long', 'extralong'])

/** One wall-time tier, with the cluster's numbers. */
export interface HpcTier {
  /** The longest wall time a job of this tier may ask for, in seconds. */
  maxSeconds: number
  /** How many of one user's jobs run at once; null when the cluster sets no limit. */
  maxRunning: null | number
  /** How many of one user's jobs may be submitted (waiting or running); null when the cluster sets no limit. */
  maxSubmitted: null | number
  name: string
}

/** What main learned of the cluster's queues on one connection. */
export interface HpcClusterTiers {
  /** The cluster's default partition (`sinfo` marks it with `*`); null when it did not say. */
  defaultPartition: null | string
  /** The tiers, the shortest first. Never empty. */
  tiers: HpcTier[]
}

/** A tier as `hpc_status` tells the agent it (snake case, the time in Slurm's own form). */
export interface HpcTierWire {
  max_running_per_user: null | number
  max_submitted_per_user: null | number
  /** The longest wall time, as `hpc_submit`'s `time` takes it: `HH:MM:SS`, or `D-HH:MM:SS` from a day. */
  max_time: string
  name: string
}

/** A job limit as `sacctmgr -P` prints it: a whole number, or nothing for none. Undefined when it is neither. */
function limit(text: string): null | number | undefined {
  const value = text.trim()

  if (value === '') {
    return null
  }

  return /^\d{1,9}$/.test(value) ? Number(value) : undefined
}

/**
 * The tiers in `sacctmgr -nP show qos format=name,maxwall,maxjobspu,maxsubmitpu`'s lines, the shortest first. A QoS
 * that is not a tier is left out, and so is a tier with no longest wall time, or with a value this cannot read.
 */
export function hpcTiersOf(lines: readonly string[]): HpcTier[] {
  const tiers = new Map<string, HpcTier>()

  for (const line of lines) {
    const [name = '', wall = '', running = '', submitted = '', ...rest] = line.trim().split('|')
    const tier = name.trim().toLowerCase()

    // `-p` would end the line with one more `|`: an empty field after the four is taken, anything else is not.
    if (rest.some(field => field.trim() !== '') || !HPC_WALL_TIME_TIERS.includes(tier) || tiers.has(tier)) {
      continue
    }

    const maxSeconds = hpcJobTime(wall.trim())
    const maxRunning = limit(running)
    const maxSubmitted = limit(submitted)

    if (typeof maxSeconds !== 'number' || maxRunning === undefined || maxSubmitted === undefined) {
      continue
    }

    tiers.set(tier, { maxRunning, maxSeconds, maxSubmitted, name: tier })
  }

  return [...tiers.values()].sort((a, b) => a.maxSeconds - b.maxSeconds)
}

/** The partition `sinfo -h -o %P` marks as the default (`general*`), without the mark; null when none is marked. */
export function hpcDefaultPartitionOf(lines: readonly string[]): null | string {
  const marked = lines.map(line => line.trim()).find(line => /^[A-Za-z0-9_.-]{1,128}\*$/.test(line))

  return marked ? marked.slice(0, -1) : null
}

/** The tiers as `hpc_status` tells the agent them. */
export const hpcTiersWire = (tiers: readonly HpcTier[]): HpcTierWire[] =>
  tiers.map(tier => ({
    max_running_per_user: tier.maxRunning,
    max_submitted_per_user: tier.maxSubmitted,
    max_time: hpcJobTimeText(tier.maxSeconds),
    name: tier.name
  }))

// ── The job dialog's line (F23 slice 07) ────────────────────────────────────

/** The tiers main sent with a job request, when they are well formed; null otherwise. */
export function hpcClusterTiersOf(value: unknown): HpcClusterTiers | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const given = value as Partial<HpcClusterTiers>
  const count = (n: unknown) => n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)

  const ok =
    (given.defaultPartition === null || typeof given.defaultPartition === 'string') &&
    Array.isArray(given.tiers) &&
    given.tiers.length > 0 &&
    given.tiers.every(
      tier =>
        Boolean(tier) &&
        typeof tier.name === 'string' &&
        typeof tier.maxSeconds === 'number' &&
        tier.maxSeconds > 0 &&
        count(tier.maxRunning) &&
        count(tier.maxSubmitted)
    )

  return ok ? (given as HpcClusterTiers) : null
}

/**
 * Whether the tiers hold for a job in this partition, as it will be submitted: none named (the cluster's default
 * then), or the default by name. The cluster check saw them only there; another partition's QoS was not checked.
 */
export function hpcTiersHold(partition: null | string, defaultPartition: null | string): boolean {
  const named = (partition ?? '').trim()

  return named === '' || (defaultPartition !== null && named.toLowerCase() === defaultPartition.toLowerCase())
}

/** The tier a wall time falls in: the shortest whose longest time covers it; null when it is longer than all. */
export function hpcTierFor(tiers: readonly HpcTier[], seconds: number): HpcTier | null {
  return [...tiers].sort((a, b) => a.maxSeconds - b.maxSeconds).find(tier => seconds <= tier.maxSeconds) ?? null
}

/** A tier's longest time as the dialog says it: whole days or hours in words, else Slurm's form. */
export function hpcTierTimeText(seconds: number): string {
  if (seconds % 86_400 === 0) {
    return seconds === 86_400 ? '1 day' : `${seconds / 86_400} days`
  }

  return seconds % 3600 === 0 ? `${seconds / 3600} h` : hpcJobTimeText(seconds)
}
