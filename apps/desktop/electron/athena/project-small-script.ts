// Athena's Project section (F39 slice 17): what main reads in a job, and in its script, before it goes to Slurm with nobody
// asked. Pure. Whatever is not read here as harmless makes Athena ask: it is no proof that a script is good, and a program
// the script calls can do what it likes within the job's own limits.

import { HPC_WORKFLOW_PROGRAMS } from './hpc-deny-list'
import { HPC_OWN_LINES_ONLY, hpcJobTotals, type HpcJobValues } from './hpc-job-types'
import type { SmallJobLimits, SmallJobWhy } from './project-small-job-types'

/**
 * What `sbatch` gets beside the job's values. One node: the memory is for each node, so more of them would be more than
 * was counted. Not again after a node failed: that is another run. No `#PBS` and `#BSUB` lines, which Slurm takes too.
 */
export const SMALL_JOB_WORDS: readonly string[] = Object.freeze(['--nodes=1', '--no-requeue', HPC_OWN_LINES_ONLY])

/**
 * Whether a job is over the limits. Every value is main's own flag for `sbatch`, so it is what the job gets. Local scratch
 * has no limit here, so a job that asks for some is not small.
 */
export function isSmall(values: HpcJobValues, limits: SmallJobLimits): boolean {
  if (values.array !== null || values.arrayParallel !== null || values.scratchMb !== undefined || values.gpus !== 0) {
    return false
  }

  const { cpus, memoryMb } = hpcJobTotals(values)

  return [
    [values.timeSeconds, limits.minutes * 60],
    [cpus, limits.cpus],
    [memoryMb, limits.memoryMb]
  ].every(([value, most]) => Number.isSafeInteger(value) && value! > 0 && value! <= most!)
}

/** The options of a `#SBATCH` line that main's own flags win over, or that say only where output and mail go. */
const LONG = new Set(['cpus-per-task', 'error', 'job-name', 'mail-type', 'mail-user', 'mem', 'ntasks', 'open-mode', 'output', 'time'])
const SHORT = new Set(['J', 'c', 'e', 'n', 'o', 't'])

/** One option with its value, in one word or two. No quote, no backslash: what is read here is what Slurm reads. */
const OPTION = /^(?:--([a-z][a-z-]*)(?:=|[ \t]+)|-([A-Za-z])[ \t]*)([\w./%@:,+=-]+)(?:[ \t]+|$)/

function isHarmless(line: string): boolean {
  const start = /^#SBATCH[ \t]+/.exec(line)
  let rest = start ? line.slice(start[0].length).trimEnd() : ''

  while (rest !== '') {
    const found = OPTION.exec(rest)

    if (!found || !(found[1] === undefined ? SHORT.has(found[2]!) : LONG.has(found[1])) || found[3]!.startsWith('-')) {
      return false
    }

    rest = rest.slice(found[0].length)
  }

  return start !== null
}

/**
 * Programs that give Slurm more jobs, or start something that outlives the job. Their names in the script's own lines are
 * looked for, not those in a comment. A name that is put together, or in a file the script calls, is not seen.
 */
const SUBMITS = new RegExp(
  `(?:^|[^\\w-])(?:${['at', 'batch', 'crontab', 'parsl', 'salloc', 'sbatch', 'scontrol', 'scrontab', 'ssh', ...HPC_WORKFLOW_PROGRAMS].join('|')})(?![\\w=-])`
)

/** Why a script is not sent without asking; null when nothing in its text says so. Each line of it is looked at. */
export function scriptAsks(text: string): Extract<SmallJobWhy, 'lines' | 'submits'> | null {
  const lines = text.split('\n')

  // A line for Slurm, or for another scheduler that Slurm reads, anywhere and however it is written.
  const options = lines.filter(line => /^\s*#(?:SBATCH|SLURM|PBS|BSUB)/i.test(line))

  if (!text.startsWith('#!') || /[^\t\n\x20-\x7e\u00a0-\uffff]/.test(text) || !options.every(isHarmless)) {
    return 'lines'
  }

  return lines.some(line => !/^\s*#/.test(line) && SUBMITS.test(line)) ? 'submits' : null
}

/**
 * Whether the cluster's dry run (`sbatch --test-only`) says that the job gets what it asked for: "Job 12 to start at …
 * using 4 processors on nodes n1 in partition short". A partition that gives whole nodes says so by its number.
 */
export function dryRunIsSmall(said: string, partition: null | string, limits: SmallJobLimits): boolean {
  const found = [...said.matchAll(/\bto start at \S+ using (\d+) processors on (?:nodes? )?\S+ in partition (\S+)/g)]

  return found.length === 1 && Number(found[0]![1]) <= limits.cpus && found[0]![2]!.replace(/\.$/, '') === partition
}
