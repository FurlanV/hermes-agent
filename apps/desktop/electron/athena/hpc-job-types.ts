// Athena HPC cluster (F19 slice 27, "Job resources"): a job the agent proposes, as main and the renderer both see it,
// and the rules its resources must pass. No runtime imports beyond the settings' own rules, so the renderer and the
// sandboxed preload can use these. Main is the authority: the dialog checks with the same rules only to say sooner
// what main would refuse.
//
// The agent asks for a job with `hpc_submit`: a job script and what it needs (tasks, CPUs per task, memory, GPUs, wall
// time, an array), with a reason. The user approves or changes the numbers in a dialog in the Athena window, and main
// submits the job with the approved numbers as `sbatch` flags (`hpcSbatchFlags`), which Slurm puts above the script's
// own `#SBATCH` lines. So the job gets what the user approved, whatever the script says.
//
// - Memory is per node, as `sbatch --mem` is. A job of several tasks may get several nodes; the totals take one node
//   per job, which is what most jobs here are, and the dialog says the memory is per node.
// - GPUs are asked for with `--gres=gpu:<n>`, per node, which every Slurm of the last years takes.
// - An array is Slurm's `--array` list (`0-99`, `1,3,5`, `0-99:2`); how many of its tasks run at once is a field of
//   its own, written as `%<n>` after the list. A list typed with `%<n>` is split into the two.
// - Local scratch (F23 slice 04, behind row F23) is `--tmp`, per node, read like the memory. The cluster turns it into
//   its GRES `localhd` and gives the job a file system of exactly that size on the node, `$SCRATCH` and `$TMPDIR`
//   inside the job. A job that asks for none sends no flag and gets the cluster's small default.
// - The wall-time tiers (F23 slice 07, behind row F23) come with a request for the dialog to show, not as a value:
//   they change nothing that is submitted.

import { slurmName } from './hpc-cluster-types'
import type { HpcClusterTiers } from './hpc-tier-types'
import type { ChatShown } from './project-rule-types'
import type { SliceOver, SliceShown } from './project-slice-types'

export const HPC_JOB_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer to one open request. The only thing that can submit a job. */
  answer: 'athena:hpc:job:answer',
  /** main → every window: the open requests, after each change. */
  changed: 'athena:hpc:job:changed',
  /** main → the primary window: a notice to put into a chat, because a job it submitted ended (slice 31). */
  notice: 'athena:hpc:job:notice',
  /** renderer → main: how the window's delivery of one notice went. */
  noticeAck: 'athena:hpc:job:notice-ack',
  /** renderer → main: the open requests (a window that opened, or reloaded, after one was made). */
  pending: 'athena:hpc:job:pending'
} as const)

/** A notice main asks the primary window to put into a chat (slice 31). */
export interface HpcJobNotice {
  /** Hermes's stored id of the chat that submitted the job. */
  chat: string
  /** Made by main for this delivery; the window's answer names it. */
  id: string
  /** The message, as the agent reads it. */
  text: string
}

/**
 * How the window's delivery went: the chat took the notice (`delivered`); it did not, and nothing was sent
 * (`failed`: main offers it again later); or it was sent and the answer was lost (`unknown`: not offered again,
 * so the chat is never told twice).
 */
export type HpcJobNoticeOutcome = 'delivered' | 'failed' | 'unknown'

/** The values of a job the user may change in the dialog. */
export type HpcJobField =
  'account' | 'array' | 'arrayParallel' | 'cpusPerTask' | 'gpus' | 'memory' | 'partition' | 'scratch' | 'tasks' | 'time'

export const HPC_JOB_FIELDS: readonly HpcJobField[] = [
  'tasks',
  'cpusPerTask',
  'memory',
  'gpus',
  'time',
  'scratch',
  'array',
  'arrayParallel',
  'account',
  'partition'
]

/** A job's resources as they take effect. */
export interface HpcJobValues {
  /** The Slurm account (null: the session's, or the cluster's default). */
  account: null | string
  /** Slurm's `--array` list without `%`; null for a job that is not an array. */
  array: null | string
  /** How many of the array's tasks run at once; null for no limit (or no array). */
  arrayParallel: null | number
  cpusPerTask: number
  /** GPUs per node; 0 for none. */
  gpus: number
  /** Memory per node, in MiB. */
  memoryMb: number
  partition: null | string
  /**
   * Local scratch per node, in MiB (F23 slice 04): `--tmp`. Absent when the job asks for none, which gets the
   * cluster's small default; so a job without it is the same object as before F23.
   */
  scratchMb?: number
  tasks: number
  /** The wall time, in seconds. */
  timeSeconds: number
}

/** What is wrong with a value. */
export type HpcJobProblem = 'invalid' | 'required' | 'too_large'

export type HpcJobProblems = Partial<Record<HpcJobField, HpcJobProblem>>

/**
 * A workflow run (slice 28): a command that starts Snakemake or Nextflow, which submit jobs of their own. The agent
 * declares what the run will submit at most; Athena shows it and does not check each job.
 */
export interface HpcWorkflowRun {
  /** The command main runs in the chat's shell once the user presses Submit. */
  command: string
  /** Where the workflow sets its jobs' resources (its profile or config), as the agent names it; null when it gave none. */
  configFile: null | string
  /** The most jobs the run holds at once. */
  maxJobs: number
}

/** The most jobs at once a workflow run may declare. */
export const HPC_WORKFLOW_MAX_JOBS = 10_000

/**
 * Lines of a script that Athena does not check and Slurm can take as options (`hpcScriptOtherLines`). `ignored`: Slurm is
 * told not to read them. `read`: it reads them, so the job may get more than the numbers of the dialog.
 */
export type HpcOtherLines = 'ignored' | 'read'

/** One proposed job waiting for the user in the Athena window. */
export interface HpcJobRequest extends ChatShown {
  /**
   * When the chat's earlier try of this script was sent (ISO, F39 slice 02): set, and only then, when main cannot say
   * whether that one was submitted. The dialog says that it may be running.
   */
  earlier?: string
  /** What becomes of lines in its script that Athena does not check (F39 slice 17). Absent: it has none. */
  otherLines?: HpcOtherLines
  /** There is a project (F39 slice 05): the dialog opens each time in every chat, and has no "Do not ask again". */
  alwaysAsk?: true
  /** Made by main for this request; an answer names it. */
  id: string
  /**
   * Whether the dialog offers local scratch (F23 slice 04): set, and only then, for a job script while row F23 is on.
   * Absent, the dialog has no scratch line and main takes no scratch amount in the answer.
   */
  offersScratch?: true
  /** Why the agent asks for these numbers, in its own words. */
  reason: string
  /** The job script, a full path on the cluster; empty for a workflow run. */
  script: string
  /** What is in it: for the job of a slice (F39 slice 11), whose script Athena wrote. */
  scriptText?: string
  /** The slice of a plan it is the job of (F39 slice 11), with the most that may use. */
  slice?: SliceShown
  /**
   * The cluster's wall-time tiers and default partition (F23 slice 07), read on this connection (hpc-tiers.ts): set,
   * and only then, for a job script while row F23 is on and they are known. The dialog says under the wall time which
   * tier it falls in. Absent, the dialog has no such line.
   */
  tiers?: HpcClusterTiers
  /** For a workflow run, the largest job it will submit; for a job script, the job's own numbers. */
  values: HpcJobValues
  /** A workflow run (slice 28); null for a job script. */
  workflow: HpcWorkflowRun | null
  /** The session's working directory: where `sbatch` runs, so where the job starts. */
  workingDirectory: string
}

/** The values as the dialog's fields hold them: text. */
export type HpcJobTexts = { [Field in HpcJobField]?: null | number | string }

/** What the window sends back. On `submit`, the values as the user left them. */
export type HpcJobAnswer =
  | { action: 'decline'; id: string }
  | {
      action: 'submit'
      /**
       * Slice 33: "Do not ask again in this chat for jobs of this size or smaller". Later jobs of that chat at or
       * under these numbers, with the same account and partition, are submitted with no dialog.
       */
      dontAskAgain?: boolean
      id: string
      /** The user was told that the values are more than the slice's worst case (`over_plan`), and wants them. */
      overPlan?: true
      values: HpcJobTexts
    }

/**
 * What main says of an answer: taken; refused with what is wrong with each field, or because the values are more than the
 * slice's worst case (`over_plan`, F39 slice 11), and the request stays open; or `gone` (the request was answered in
 * another window, or closed).
 */
export type HpcJobAnswerResult =
  | { ok: false; over: SliceOver[]; reason: 'over_plan' }
  | { ok: false; problems: HpcJobProblems }
  | { ok: false; reason: 'gone' }
  | { ok: true }

/** `window.athenaDesktop.hpcJob` (preload-bridge.ts). Every call is refused while feature row F19 is off. */
export interface AthenaHpcJobApi {
  /** Tell main how the delivery of a notice went (slice 31). */
  ackNotice: (id: string, outcome: HpcJobNoticeOutcome) => Promise<unknown>
  answer: (answer: HpcJobAnswer) => Promise<HpcJobAnswerResult>
  onChanged: (callback: (requests: HpcJobRequest[]) => void) => () => void
  /** A notice to put into a chat (slice 31): main sends it to the primary window only. */
  onNotice: (callback: (notice: HpcJobNotice) => void) => () => void
  pending: () => Promise<HpcJobRequest[]>
}

// ── The rules ───────────────────────────────────────────────────────────────

/** The largest numbers taken: past them a value is a typing mistake, not a job. The cluster's own limits are lower. */
export const HPC_JOB_LIMITS = Object.freeze({
  arrayIndex: 10_000_000,
  arrayLength: 4096,
  arrayTasks: 1_000_000,
  cpusPerTask: 4096,
  gpus: 64,
  memoryMb: 64 * 1024 * 1024,
  // As the memory's: no node's own disk comes near it, and `100T` typed for `100G` is refused.
  scratchMb: 64 * 1024 * 1024,
  tasks: 100_000,
  timeSeconds: 365 * 24 * 3600
})

/** A whole number from `min` to `max`, from a number or its text; undefined when it is not one, null when empty. */
function count(value: unknown, min: number, max: number): HpcJobProblem | null | number {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : null

  if (value === undefined || value === null || text === '') {
    return null
  }

  if (text === null || !/^\d+$/.test(text)) {
    return 'invalid'
  }

  const number = Number(text)

  if (number < min) {
    return 'invalid'
  }

  return number > max ? 'too_large' : number
}

/** A size as Slurm reads it (a number of MiB, or with K, M, G or T), in MiB; rounded up. Undefined when empty. */
function size(value: unknown, max: number): HpcJobProblem | number | undefined {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''

  if (text === '') {
    return undefined
  }

  const match = /^(\d+(?:\.\d+)?)\s*([KMGT])?B?$/i.exec(text)

  if (!match) {
    return 'invalid'
  }

  const scale = { G: 1024, K: 1 / 1024, M: 1, T: 1024 * 1024 }[(match[2] ?? 'M').toUpperCase() as 'G' | 'K' | 'M' | 'T']
  const mb = Math.ceil(Number(match[1]) * scale)

  if (mb < 1) {
    return 'invalid'
  }

  return mb > max ? 'too_large' : mb
}

/** Memory as Slurm reads it (a number of MiB, or with K, M, G or T), in MiB; rounded up. */
export function hpcJobMemory(value: unknown): HpcJobProblem | number {
  return size(value, HPC_JOB_LIMITS.memoryMb) ?? 'required'
}

/** Local scratch (F23 slice 04), read as the memory is, in MiB; null when empty: none asked for. */
export function hpcJobScratch(value: unknown): HpcJobProblem | null | number {
  return size(value, HPC_JOB_LIMITS.scratchMb) ?? null
}

/** Memory as it is shown and passed to Slurm: whole GiB with `G`, else MiB with `M`. */
export const hpcJobMemoryText = (mb: number): string => (mb % 1024 === 0 ? `${mb / 1024}G` : `${mb}M`)

/**
 * A wall time in one of Slurm's forms (`minutes`, `minutes:seconds`, `hours:minutes:seconds`, `days-hours`,
 * `days-hours:minutes`, `days-hours:minutes:seconds`), in seconds.
 */
export function hpcJobTime(value: unknown): HpcJobProblem | number {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''

  if (text === '') {
    return 'required'
  }

  const days = /^(\d+)-(\d+)(?::(\d+))?(?::(\d+))?$/.exec(text)
  const plain = /^(\d+)(?::(\d+))?(?::(\d+))?$/.exec(text)
  let seconds: number

  if (days) {
    const [, d, h, m = '0', s = '0'] = days
    seconds = ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60 + Number(s)
  } else if (plain) {
    const [, a, b, c] = plain
    // `minutes`, `minutes:seconds`, `hours:minutes:seconds`
    seconds =
      c !== undefined
        ? (Number(a) * 60 + Number(b)) * 60 + Number(c)
        : b !== undefined
          ? Number(a) * 60 + Number(b)
          : Number(a) * 60
  } else {
    return 'invalid'
  }

  if (seconds < 1) {
    return 'invalid'
  }

  return seconds > HPC_JOB_LIMITS.timeSeconds ? 'too_large' : seconds
}

const two = (n: number): string => String(n).padStart(2, '0')

/** A wall time as it is shown and passed to Slurm: `D-HH:MM:SS`, or `HH:MM:SS` under a day. */
export function hpcJobTimeText(seconds: number): string {
  const d = Math.floor(seconds / 86_400)
  const h = Math.floor((seconds % 86_400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60

  return `${d > 0 ? `${d}-` : ''}${two(h)}:${two(m)}:${two(s)}`
}

/** An array list (`0-99`, `1,3,5`, `0-99:2`) tidied, with how many tasks it has; or what is wrong with it. */
export function hpcJobArray(value: unknown): { list: string; tasks: number } | HpcJobProblem | null {
  const text = typeof value === 'string' ? value.replace(/\s+/g, '') : typeof value === 'number' ? String(value) : ''

  if (text === '') {
    return null
  }

  if (text.length > HPC_JOB_LIMITS.arrayLength || !/^[\d,:-]+$/.test(text)) {
    return 'invalid'
  }

  let tasks = 0

  for (const part of text.split(',')) {
    const match = /^(\d+)(?:-(\d+)(?::(\d+))?)?$/.exec(part)

    if (!match) {
      return 'invalid'
    }

    const first = Number(match[1])
    const last = match[2] === undefined ? first : Number(match[2])
    const step = match[3] === undefined ? 1 : Number(match[3])

    if (last < first || step < 1) {
      return 'invalid'
    }

    if (last > HPC_JOB_LIMITS.arrayIndex) {
      return 'too_large'
    }

    tasks += Math.floor((last - first) / step) + 1
  }

  return tasks > HPC_JOB_LIMITS.arrayTasks ? 'too_large' : { list: text, tasks }
}

/**
 * A job's resources as they take effect, or what is wrong with each field. Takes the dialog's text and the
 * agent's numbers alike. An array list with `%<n>` gives the tasks at once when the field for them is empty.
 */
export function checkHpcJobValues(input: unknown): { problems: HpcJobProblems } | { values: HpcJobValues } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in HpcJobField]?: unknown }
  const problems: HpcJobProblems = {}

  let arrayText = given.array
  let parallelText = given.arrayParallel

  if (typeof arrayText === 'string' && arrayText.includes('%')) {
    const [list = '', limit = ''] = arrayText.split('%')

    arrayText = list

    if (parallelText === undefined || parallelText === null || String(parallelText).trim() === '') {
      parallelText = limit
    }
  }

  const tasks = count(given.tasks ?? 1, 1, HPC_JOB_LIMITS.tasks) ?? 1
  const cpus = count(given.cpusPerTask ?? 1, 1, HPC_JOB_LIMITS.cpusPerTask) ?? 1
  const gpus = count(given.gpus ?? 0, 0, HPC_JOB_LIMITS.gpus) ?? 0
  const memory = hpcJobMemory(given.memory)
  const scratch = hpcJobScratch(given.scratch)
  const time = hpcJobTime(given.time)
  const array = hpcJobArray(arrayText)
  const parallel = count(parallelText, 1, HPC_JOB_LIMITS.arrayTasks)
  const account = slurmName(given.account)
  const partition = slurmName(given.partition)

  for (const [field, value] of [
    ['tasks', tasks],
    ['cpusPerTask', cpus],
    ['gpus', gpus],
    ['memory', memory],
    ['scratch', scratch],
    ['time', time],
    ['arrayParallel', parallel]
  ] as const) {
    if (typeof value === 'string') {
      problems[field] = value
    }
  }

  if (typeof array === 'string') {
    problems.array = array
  } else if (array === null && typeof parallel === 'number') {
    // A limit on tasks at once says nothing without an array.
    problems.arrayParallel = 'invalid'
  }

  if (account === undefined) {
    problems.account = 'invalid'
  }

  if (partition === undefined) {
    problems.partition = 'invalid'
  }

  if (Object.keys(problems).length > 0) {
    return { problems }
  }

  return {
    values: {
      account: account as null | string,
      array: array === null ? null : (array as { list: string }).list,
      arrayParallel: array === null ? null : (parallel as null | number),
      cpusPerTask: cpus as number,
      gpus: gpus as number,
      memoryMb: memory as number,
      partition: partition as null | string,
      ...(typeof scratch === 'number' ? { scratchMb: scratch } : {}),
      tasks: tasks as number,
      timeSeconds: time as number
    }
  }
}

/** The dialog's text for each field of a job's values. */
export function hpcJobTexts(values: HpcJobValues): Record<HpcJobField, string> {
  return {
    account: values.account ?? '',
    array: values.array ?? '',
    arrayParallel: values.arrayParallel === null ? '' : String(values.arrayParallel),
    cpusPerTask: String(values.cpusPerTask),
    gpus: String(values.gpus),
    memory: hpcJobMemoryText(values.memoryMb),
    partition: values.partition ?? '',
    scratch: values.scratchMb === undefined ? '' : hpcJobMemoryText(values.scratchMb),
    tasks: String(values.tasks),
    time: hpcJobTimeText(values.timeSeconds)
  }
}

/** Whether two jobs' values are the same in a field. */
export function sameHpcJobField(a: HpcJobValues, b: HpcJobValues, field: HpcJobField): boolean {
  switch (field) {
    case 'memory':
      return a.memoryMb === b.memoryMb

    case 'scratch':
      return a.scratchMb === b.scratchMb

    case 'time':
      return a.timeSeconds === b.timeSeconds

    default:
      return a[field] === b[field]
  }
}

/** What a job holds at most: all of it at the same time, and over its whole life. */
export interface HpcJobTotals {
  /** Tasks of the array (1 for a job that is not one). */
  arrayTasks: number
  /** Array tasks that may run at the same time. */
  atOnce: number
  /** CPU-hours if every task runs for its whole wall time. */
  cpuHours: number
  cpus: number
  gpus: number
  memoryMb: number
}

export function hpcJobTotals(values: HpcJobValues): HpcJobTotals {
  const arrayTasks = values.array === null ? 1 : (hpcJobArray(values.array) as { tasks: number }).tasks
  const atOnce = values.arrayParallel === null ? arrayTasks : Math.min(values.arrayParallel, arrayTasks)
  const perJob = values.tasks * values.cpusPerTask

  return {
    arrayTasks,
    atOnce,
    cpuHours: Math.ceil((arrayTasks * perJob * values.timeSeconds) / 3600),
    cpus: atOnce * perJob,
    gpus: atOnce * values.gpus,
    memoryMb: atOnce * values.memoryMb
  }
}

/** The totals in one sentence, as the dialog and the agent are told them. */
export function hpcJobTotalsText(values: HpcJobValues): string {
  const totals = hpcJobTotals(values)
  // Local scratch the tasks at once hold together (F23 slice 04); said only when the job asks for some.
  const scratchMb = totals.atOnce * (values.scratchMb ?? 0)

  const held = [
    `${totals.cpus} CPU${totals.cpus === 1 ? '' : 's'}`,
    `${hpcJobMemoryText(totals.memoryMb)} of memory`,
    ...(totals.gpus > 0 ? [`${totals.gpus} GPU${totals.gpus === 1 ? '' : 's'}`] : []),
    ...(scratchMb > 0 ? [`${hpcJobMemoryText(scratchMb)} of local scratch`] : [])
  ].join(', ')

  const hours = `at most ${totals.cpuHours.toLocaleString('en-US')} CPU-hour${totals.cpuHours === 1 ? '' : 's'}`

  if (values.array === null) {
    return `One job: up to ${held} for up to ${hpcJobTimeText(values.timeSeconds)}, ${hours}.`
  }

  return `${totals.arrayTasks.toLocaleString('en-US')} tasks, ${totals.atOnce.toLocaleString('en-US')} at once: up to ${held} at the same time, ${hours}.`
}

/** The `sbatch` flags for a job's resources, in a fixed order. Each is one word; the values need no quoting. */
export function hpcSbatchFlags(values: HpcJobValues): string[] {
  return [
    `--ntasks=${values.tasks}`,
    `--cpus-per-task=${values.cpusPerTask}`,
    `--mem=${hpcJobMemoryText(values.memoryMb)}`,
    `--time=${hpcJobTimeText(values.timeSeconds)}`,
    ...(values.scratchMb === undefined ? [] : [`--tmp=${hpcJobMemoryText(values.scratchMb)}`]),
    ...(values.gpus > 0 ? [`--gres=gpu:${values.gpus}`] : []),
    ...(values.array === null
      ? []
      : [`--array=${values.array}${values.arrayParallel === null ? '' : `%${values.arrayParallel}`}`]),
    ...(values.account === null ? [] : [`--account=${values.account}`]),
    ...(values.partition === null ? [] : [`--partition=${values.partition}`])
  ]
}

/**
 * Whether a job is at or under what the user allowed with "Do not ask again" (slice 33): every number at or below,
 * an array of no more tasks and no more at once, and the same account and partition. Job by job: nothing is added
 * up across the queue (the Slurm account does that). Local scratch (F23 slice 04) counts as a number: none asked for
 * is the least, so a job that asks for some is not within an approval that asked for none.
 */
export function hpcJobWithin(values: HpcJobValues, allowed: HpcJobValues): boolean {
  const job = hpcJobTotals(values)
  const limit = hpcJobTotals(allowed)

  return (
    values.tasks <= allowed.tasks &&
    values.cpusPerTask <= allowed.cpusPerTask &&
    values.memoryMb <= allowed.memoryMb &&
    values.gpus <= allowed.gpus &&
    (values.scratchMb ?? 0) <= (allowed.scratchMb ?? 0) &&
    values.timeSeconds <= allowed.timeSeconds &&
    job.arrayTasks <= limit.arrayTasks &&
    job.atOnce <= limit.atOnce &&
    values.account === allowed.account &&
    values.partition === allowed.partition
  )
}

/** What a workflow run holds at most, in one sentence: its jobs at once, each at most the largest job (slice 28). */
export function hpcWorkflowTotalsText(values: HpcJobValues, maxJobs: number): string {
  const perJob = values.tasks * values.cpusPerTask
  const cpus = maxJobs * perJob
  const gpus = maxJobs * values.gpus

  const held = [
    `${cpus.toLocaleString('en-US')} CPU${cpus === 1 ? '' : 's'}`,
    `${hpcJobMemoryText(maxJobs * values.memoryMb)} of memory`,
    ...(gpus > 0 ? [`${gpus} GPU${gpus === 1 ? '' : 's'}`] : [])
  ].join(', ')

  return `Up to ${maxJobs.toLocaleString('en-US')} job${maxJobs === 1 ? '' : 's'} at once, each at most ${perJob} CPU${perJob === 1 ? '' : 's'}, ${hpcJobMemoryText(values.memoryMb)} and ${hpcJobTimeText(values.timeSeconds)}: up to ${held} at the same time, as the agent declared.`
}


// ── The script's own #SBATCH lines ──────────────────────────────────────────
//
// Main's flags win over a script's `#SBATCH` lines, but only for what they set (checked on the cluster, slice 07). A
// job with no array, no GPU, no account or no partition sends no flag for it, so the script's line would stand; and
// Slurm has many more options that change what a job holds (`--nodes`, `--exclusive`, `--gpus`, `--mem-per-cpu`, a
// heterogeneous job). So a script's `#SBATCH` lines may set only what a flag of main's overrides, or what does not
// change what the job holds. Anything else, or a word that is no option, refuses the script, and the agent moves it
// into hpc_submit's fields. Slurm reads these lines up to the first line that is neither blank nor a comment, as this
// does; it also takes a long option's abbreviation, which is refused here: only full names are known.
//
// Slurm takes more lines than those written `#SBATCH --option` (F39 slice 17; Slurm's src/sbatch/opt.c and xlate.c).
// `#SLURM` is the same word, a comment with a blank before it does not end them, and a backslash can make another word of
// what follows it. **For a job of a project** all of that is read (`project`), and a word with a backslash is refused.
// Slurm needs no blank after the word either: `#SBATCH-old --nodes=4` is an option to it, and a note to whoever wrote it.
// Such a line refuses nothing, and the dialog says that Slurm reads it (`hpcScriptJoined`). `#PBS` and `#BSUB` lines are
// options of other schedulers that Slurm translates, also those behind the first commands: `sbatch` is told not to
// (`HPC_OWN_LINES_ONLY`). For any other job the lines are read as before F39, since old scripts have such lines; the
// dialog says so (`hpcScriptOtherLines`).
//
// Local scratch (F23 slice 04) is a resource too: `--tmp` is not on the list, and with row F23 on a `--gres` that asks
// for the cluster's `localhd` is refused even when main sends GPUs, so the agent moves it into the `scratch` field.

/** Long options a script may set: whether each takes a value. Those main always sets come last. */
const HPC_SCRIPT_OPTIONS: Readonly<Record<string, boolean>> = {
  begin: true,
  chdir: true,
  comment: true,
  constraint: true,
  dependency: true,
  error: true,
  export: true,
  hold: false,
  input: true,
  'job-name': true,
  'kill-on-invalid-dep': true,
  'mail-type': true,
  'mail-user': true,
  'no-requeue': false,
  'open-mode': true,
  output: true,
  qos: true,
  requeue: false,
  signal: true,
  'cpus-per-task': true,
  mem: true,
  ntasks: true,
  time: true
}

/** Long options a script may set only when main sends a flag for them, which then wins. */
const HPC_SCRIPT_SENT_OPTIONS: Readonly<Record<string, (values: HpcJobValues) => boolean>> = {
  account: values => values.account !== null,
  array: values => values.array !== null,
  gres: values => values.gpus > 0,
  partition: values => values.partition !== null
}

/** The short options of those, by their letter. */
const HPC_SCRIPT_SHORT: Readonly<Record<string, string>> = {
  A: 'account',
  C: 'constraint',
  D: 'chdir',
  H: 'hold',
  J: 'job-name',
  a: 'array',
  b: 'begin',
  c: 'cpus-per-task',
  d: 'dependency',
  e: 'error',
  i: 'input',
  n: 'ntasks',
  o: 'output',
  p: 'partition',
  q: 'qos',
  t: 'time'
}

/** What the cluster calls local scratch in a GRES request (`--gres=localhd:<MB>`). */
const HPC_SCRATCH_GRES = /localhd/i

/** The word for `sbatch` with which it reads no `#PBS` and no `#BSUB` line. */
export const HPC_OWN_LINES_ONLY = '--ignore-pbs'

/** The most refused options named back. */
const HPC_SCRIPT_MAX_REFUSED = 20

/**
 * The words of one line for Slurm, split as Slurm does: at blanks, with quotes holding a word together. In a project a
 * quote that is not closed holds nothing together, so that no option can stand behind it unseen.
 */
function sbatchWords(text: string, project: boolean): string[] {
  const words: string[] = []
  let word: null | string = null
  let quote: null | string = null
  let opened = 0
  let comment = false

  for (const [at, char] of [...text].entries()) {
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else {
        word = (word ?? '') + char
      }
    } else if (char === '"' || char === "'") {
      quote = char
      opened = at
      word = word ?? ''
    } else if (/\s/.test(char)) {
      if (word !== null) {
        words.push(word)
        word = null
      }
    } else {
      comment ||= word === null && char === '#'
      word = (word ?? '') + char
    }
  }

  if (project && quote !== null && !comment) {
    return sbatchWords([...text].filter((_, at) => at !== opened).join(''), project)
  }

  if (word !== null) {
    words.push(word)
  }

  return words
}

/** The lines where Slurm looks for options: the comments before the script's first line that is neither one nor blank. */
function headLines(script: string, project: boolean): string[] {
  const lines = script.split('\n').map(line => line.replace(/\r$/, ''))
  const command = lines.findIndex(line => line.trim() !== '' && !(project ? line.trimStart() : line).startsWith('#'))

  return command < 0 ? lines : lines.slice(0, command)
}

/** The words of each `#SBATCH` line of a script; in a `project`, of each line that Slurm reads as its own options. */
export const hpcScriptDirectives = (script: string, project = false): string[][] =>
  headLines(script, project).flatMap(line => {
    const directive = (project ? /^#(?:SBATCH|SLURM)(?:\s(.*))?$/s : /^#SBATCH(?:\s+(.*))?$/).exec(line)

    return directive ? [sbatchWords(directive[1] ?? '', project)] : []
  })

/** Whether a script has lines for other schedulers, which Slurm translates wherever they stand. */
export const hpcScriptForeign = (script: string): boolean => /^#(?:PBS|BSUB)/m.test(script)

/** Whether a script has an option that Slurm reads in a line that no reader takes for one: no blank follows its word. */
export const hpcScriptJoined = (script: string): boolean =>
  headLines(script, true).some(line => /^#(?:SBATCH|SLURM)\S/.test(line) && /(?:^#(?:SBATCH|SLURM)|\s)-/.test(line))

/** Whether a script names its job. */
export const hpcScriptNamesJob = (script: string): boolean =>
  hpcScriptDirectives(script, true).some(words => {
    const comment = words.findIndex(word => word.startsWith('#'))

    // Slurm takes a long option by its start as well, and no other one starts with a j.
    return words.slice(0, comment < 0 ? undefined : comment).some(word => /^(?:--j|-J)/.test(word))
  })

/**
 * The options of a script's lines for Slurm that main's flags would not cover for these values, as the script writes
 * them (`--nodes`, `-G`), each once; empty when every line is covered. A word that is no option is named too, unless
 * it comes after a comment (`# memory for bwa`). With `rules.scratch` (row F23 on), a `--gres` that asks for local
 * scratch is refused whatever the values. `rules.project`: it is a job of a project, so every line Slurm reads is read.
 */
export function hpcScriptOptionsRefused(
  script: string,
  values: HpcJobValues,
  rules: { project?: boolean; scratch?: boolean } = {}
): string[] {
  const refused = new Set<string>()

  for (const words of hpcScriptDirectives(script, rules.project)) {
    let comment = false

    for (let at = 0; at < words.length; at += 1) {
      const word = words[at]!

      if (word.startsWith('#')) {
        comment = true

        continue
      }

      if (!word.startsWith('-') || word === '-') {
        if (!comment) {
          refused.add(word)
        }

        continue
      }

      const long = word.startsWith('--')
      const equals = word.indexOf('=')
      const letter = word[1]!
      const name = long ? word.slice(2, equals < 0 ? undefined : equals) : Object.hasOwn(HPC_SCRIPT_SHORT, letter) ? HPC_SCRIPT_SHORT[letter] : undefined
      const written = long ? `--${name}` : word.slice(0, 2)
      const free = name !== undefined && Object.hasOwn(HPC_SCRIPT_OPTIONS, name)
      const sent = name !== undefined && Object.hasOwn(HPC_SCRIPT_SENT_OPTIONS, name)
      const takesValue = free ? HPC_SCRIPT_OPTIONS[name!] : sent ? true : undefined
      const inline = long ? equals >= 0 : word.length > 2
      const next = !inline && at + 1 < words.length && !words[at + 1]!.startsWith('-') ? words[at + 1]! : ''
      const value = inline ? (long ? word.slice(equals + 1) : word.slice(2)) : next

      const allowed =
        takesValue !== undefined &&
        !(rules.project && `${word}${takesValue ? next : ''}`.includes('\\')) &&
        (free || HPC_SCRIPT_SENT_OPTIONS[name!]!(values)) &&
        // A flag with something after it (`-Hn4`, `--hold=1`) is not read here.
        (takesValue || !inline) &&
        // Local scratch goes in its own field, never in a GRES line (F23 slice 04).
        !(rules.scratch && name === 'gres' && HPC_SCRATCH_GRES.test(value))

      if (!allowed) {
        refused.add(written)
      }

      // The next word is this option's value: `--job-name align`, `-N 4`.
      if (!inline && (takesValue ?? true) && at + 1 < words.length && !words[at + 1]!.startsWith('-')) {
        at += 1
      }
    }
  }

  return [...refused].slice(0, HPC_SCRIPT_MAX_REFUSED)
}

/** What the dialog says of the lines of a script that was not refused by these rules. */
export function hpcScriptOtherLines(
  script: string,
  values: HpcJobValues,
  rules: { project?: boolean; scratch?: boolean } = {}
): HpcOtherLines | undefined {
  if (hpcScriptJoined(script)) {
    return 'read'
  }

  if (hpcScriptForeign(script)) {
    return rules.project ? 'ignored' : 'read'
  }

  return hpcScriptOptionsRefused(script, values, { ...rules, project: true }).length > 0 ? 'read' : undefined
}
