// Athena Expedition (F28 slice 30, design E): a job the agent proposes on the workbench, as main and the renderer both
// see it, and the rules its values must pass. Type imports only, so the renderer and the sandboxed preload can use
// these. Main is the authority: the dialog checks with the same rules only to say sooner what main would refuse.
//
// - A job is the script in the session's project and these values (`ExpeditionJobValues`): its name, the runtime,
//   CPU, memory, GPUs, the arguments the script is started with and a timeout. They are what main sends for the job
//   (expedition-submit.ts `expeditionJobRequestBody`); nothing else is ever sent.
// - The choices are the workbench's own (`ExpeditionSubmitOptions`, read as for the session dialog): its CPU and
//   memory profiles, its GPU profiles, its runtimes and the user's quota. The session's largest job is shown beside
//   them (`ExpeditionSubmitRequest.session`).
// - Slice 31: a job may run on a schedule (a cron line, with its time zone: `America/Toronto` unless the user changes
//   it) or after another job of the project (`runs_after`, the workbench's `parent_id`), never both. The schedule is
//   said in words (`expeditionScheduleWords`, `expeditionRepeatText`), and a job that will run again by itself says
//   so.
// - Slice 32: a request may be to run a job of the project again (`kind: 'run'`, `job`): the dialog shows the job, its
//   last run's state and the new run's values, of which the user may change the sizes (`EXPEDITION_RUN_FIELDS`).
// - Slice 33: a request may be to change a job of the project (`kind: 'change'`, `job`): the dialog shows the old and
//   the new value of each changed field (`expeditionJobChanges`), the job's environment variables by name only, and
//   nothing changes until Submit.

import type { ExpeditionRuntime, ExpeditionSessionOptions } from './expedition-session-types'
import type { ChatShown } from './project-rule-types'

export const EXPEDITION_SUBMIT_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer to one open request. The only thing that can create a job. */
  answer: 'athena:expedition:submit:answer',
  /** main → every window: the open requests, after each change. */
  changed: 'athena:expedition:submit:changed',
  /** renderer → main: the open requests (a window that opened, or reloaded, after one was made). */
  pending: 'athena:expedition:submit:pending'
} as const)

export type ExpeditionJobField =
  'arguments' | 'cpu' | 'gpu' | 'memory' | 'name' | 'runs_after' | 'runtime' | 'schedule' | 'timeout' | 'timezone'

/** The values of a job, in the order the dialog shows them. */
export const EXPEDITION_JOB_FIELDS: readonly ExpeditionJobField[] = [
  'name',
  'runtime',
  'cpu',
  'memory',
  'gpu',
  'arguments',
  'timeout',
  'schedule',
  'timezone',
  'runs_after'
]

/**
 * The time zone a schedule runs in unless the user changes it in the dialog (slice 31). Main always sends one: the
 * workbench's own default is Los Angeles.
 */
export const EXPEDITION_DEFAULT_TIMEZONE = 'America/Toronto'

/** What a job is made of. None of it is a secret. */
export interface ExpeditionJobValues {
  /** What the script is started with, as one line of text; '' for none. */
  arguments: string
  /** vCPU. */
  cpu: number
  /** GPUs (0: none). */
  gpu: number
  /** GiB. */
  memory: number
  /** The job's name on the workbench. */
  name: string
  /** The runtime's image identifier; null only where the workbench offers no runtime. */
  runtime: null | string
  /** The longest a run may take, in minutes; null for no timeout. */
  timeout: null | number
  /** Slice 31: the cron line the job runs on by itself (five fields, `0 2 * * *`); null for none. */
  schedule: null | string
  /** Slice 31: the time zone of the schedule (an IANA name). Always sent; `EXPEDITION_DEFAULT_TIMEZONE` by default. */
  timezone: string
  /** Slice 31: the id of the job of the same project this one runs after, by itself; null for none. */
  runs_after: null | string
}

/** A job of the project, as the dialog offers it to run after (slice 31). */
export interface ExpeditionJobChoice {
  id: string
  name: string
}

/** What the dialog offers, read from the workbench when the job was proposed (the session dialog's, less projects). */
export type ExpeditionSubmitOptions = Pick<
  ExpeditionSessionOptions,
  'cpuProfiles' | 'gpuProfiles' | 'quota' | 'runtimes'
> & {
  /**
   * Slice 31: the jobs of the project a job may run after, read when it was proposed (the project's latest, and the
   * one the agent named). A job runs after one of these or none. Left out by a build before slice 31.
   */
  jobs?: ExpeditionJobChoice[]
}

/** What a request asks: a new job (slice 30), a new run of a job of the project (slice 32), or a change to one (33). */
export type ExpeditionSubmitKind = 'change' | 'create' | 'run'

/**
 * Slice 33: what a change to a job may name: its script and its values, the same short list a new job has. Never who
 * it runs as, who is mailed, attachments or its environment variables.
 */
export const EXPEDITION_CHANGE_FIELDS: readonly ('script' | ExpeditionJobField)[] = ['script', ...EXPEDITION_JOB_FIELDS]

/**
 * Slice 33: the fields a change makes to a job, in the dialog's order: each value of `after` that is not `before`'s,
 * and the script when it is another.
 */
export function expeditionJobChanges(
  before: ExpeditionJobValues,
  after: ExpeditionJobValues,
  scripts: { after: string; before: string }
): ('script' | ExpeditionJobField)[] {
  return EXPEDITION_CHANGE_FIELDS.filter(field =>
    field === 'script' ? scripts.after !== scripts.before : before[field] !== after[field]
  )
}

/** Slice 32: the values of a job the user may change for a new run of it: its sizes. */
export const EXPEDITION_RUN_FIELDS = Object.freeze(['cpu', 'memory', 'gpu'] as const)

/** Slice 32: a job of the workbench a request is about, as main read it when the request was made. */
export interface ExpeditionSubmitJob {
  /** Whether Athena created it (its id is kept): for any other job the dialog always opens. */
  athena: boolean
  /** Its values on the workbench now: what a new run takes, but the sizes the user changes. */
  current: ExpeditionJobValues
  id: string
  /** Slice 33: its environment variables' names, never their values; left out where not read. */
  environment?: string[]
  /** Its latest run, with the state in the agent's word (`failed`, `succeeded`, …); null for none. */
  lastRun: null | { endedAt: null | string; id: string; state: string }
  name: string
  /**
   * Its script: for a new run, the one on the workbench (Athena's wrapper, for a job Athena runs through it); for a
   * change (slice 33), the user's script when Athena kept it, else the workbench's.
   */
  script: string
}

/** One proposed job waiting for the user in the Athena window. */
export interface ExpeditionSubmitRequest extends ChatShown {
  /** There is a project (F39 slice 05): the dialog opens each time in every chat, and has no "Do not ask again". */
  alwaysAsk?: true
  /** Made by main for this request; an answer names it. */
  id: string
  /** Slice 32: what it asks; left out, a new job. */
  kind?: ExpeditionSubmitKind
  /** Slice 32: the job a new run is of; slice 33: the job a change is to, with its values before it. */
  job?: ExpeditionSubmitJob
  options: ExpeditionSubmitOptions
  projectId: string
  projectName: string
  /** The agent's words for the user: what the job does and how it chose the sizes. */
  reason: string
  /** The script the job runs, its path in the project. */
  script: string
  /** The session's largest job, shown beside the sizes. A ticket's job has no session: its own size. */
  session: { cpu: number; gpu: number; memory: number }
  /** The slice of a plan the job is for (F39 slice 18). `minutes`: the longest it may take, as the plan says; 0: it does not. */
  slice?: {
    minutes: number
    /** The script is not the one the user approved with the plan. */
    otherScript?: true
    /** Main cannot say which script they approved (project-approvals.ts). */
    unconfirmed?: true
    position: number
    title: string
  }
  /** The user pressed Submit on this ticket (F39 slice 18): no chat asks, and the job runs once, now. */
  ticket?: string
  values: ExpeditionJobValues
}

/** What the window sends back. On `submit`, the values as the user left them: numbers, or the dialog's text for them. */
export type ExpeditionSubmitAnswer =
  | {
      action: 'submit'
      /**
       * "Do not ask again in this chat for jobs of this size or smaller": later jobs of the chat in the same project,
       * with the same runtime, at or under these sizes, are created with no dialog until the app quits. Slice 32: new
       * runs of Athena's own jobs too; never for a job Athena did not create.
       */
      dontAskAgain?: boolean
      id: string
      values: { [Field in ExpeditionJobField]?: null | number | string }
    }
  | { action: 'decline'; id: string }

/**
 * Why a value is refused: `required` (no name; no runtime where the workbench offers some), `invalid` (not a value of
 * its kind), `not_listed` (a runtime the workbench did not offer, a job to run after that is not one of the project's
 * offered), `too_large` (past `EXPEDITION_JOB_LIMITS`, or more GPUs than any GPU profile gives one job) and `both`
 * (slice 31: a schedule and a job to run after together, which the workbench does not take).
 */
export type ExpeditionJobProblem = 'both' | 'invalid' | 'not_listed' | 'required' | 'too_large'

export type ExpeditionJobProblems = Partial<Record<ExpeditionJobField, ExpeditionJobProblem>>

/**
 * What main says of an answer: taken; refused with what is wrong with each field (the request stays open); or `gone`
 * (the request was answered in another window, or closed).
 */
export type ExpeditionSubmitAnswerResult =
  { ok: false; problems: ExpeditionJobProblems } | { ok: false; reason: 'gone' } | { ok: true }

/** `window.athenaDesktop.expeditionSubmit` (preload-bridge.ts). Every call is refused while feature row F28 is off. */
export interface AthenaExpeditionSubmitApi {
  answer: (answer: ExpeditionSubmitAnswer) => Promise<ExpeditionSubmitAnswerResult>
  onChanged: (callback: (requests: ExpeditionSubmitRequest[]) => void) => () => void
  pending: () => Promise<ExpeditionSubmitRequest[]>
}

// ── The rules ───────────────────────────────────────────────────────────────

/** More than any job of this workbench asks for: a value past these is a mistake. */
export const EXPEDITION_JOB_LIMITS = Object.freeze({
  maxArgumentsChars: 4096,
  maxCpu: 256,
  maxGpu: 16,
  maxMemory: 4096,
  maxNameChars: 200,
  /** A week. */
  maxTimeoutMinutes: 7 * 24 * 60
})

const MAX_RUNTIME_LENGTH = 512

// eslint-disable-next-line no-control-regex -- the point: a control character is refused.
const CONTROL = /[\u0000-\u001f\u007f]/

/** A number from the agent or the dialog (a number, or the text of one); null when it is not one. */
function numberOf(value: unknown): null | number {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN

  return Number.isFinite(number) ? number : null
}

/** The most GPUs one job may take of any GPU profile offered: 0 when none is. */
const maxGpuOf = (options?: Pick<ExpeditionSubmitOptions, 'gpuProfiles'>): number =>
  options
    ? Math.min(EXPEDITION_JOB_LIMITS.maxGpu, Math.max(0, ...options.gpuProfiles.map(profile => profile.maxGpu)))
    : EXPEDITION_JOB_LIMITS.maxGpu

const empty = (value: unknown) => value === undefined || value === null || value === ''

// ── Schedules (slice 31) ────────────────────────────────────────────────────

/** The five fields of a cron line, each with its range: minute, hour, day of the month, month, day of the week. */
const CRON_RANGES: readonly [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7]
]

const CRON_PART = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/

const MAX_CRON_LENGTH = 120

/** Whether one field of a cron line is digits, `*`, ranges, steps and lists within its range. */
function cronFieldOk(field: string, [low, high]: [number, number]): boolean {
  return field.split(',').every(part => {
    const match = CRON_PART.exec(part)

    if (!match) {
      return false
    }

    const [, base = '', step] = match

    if (step !== undefined && Number(step) < 1) {
      return false
    }

    if (base === '*') {
      return true
    }

    const [from, to = from] = base.split('-').map(Number) as [number, number?]

    return from! >= low && to! <= high && from! <= to!
  })
}

/**
 * A cron line as the workbench takes it (five fields: minute, hour, day of the month, month, day of the week), with
 * digits, `*`, ranges, steps and lists only: null when it is not one. Spaces between fields are made single.
 */
export function checkExpeditionCron(input: unknown): null | string {
  if (typeof input !== 'string' || input.length > MAX_CRON_LENGTH) {
    return null
  }

  const fields = input.trim().split(/[ \t]+/)

  return fields.length === 5 && fields.every((field, index) => cronFieldOk(field, CRON_RANGES[index]!))
    ? fields.join(' ')
    : null
}

const TIMEZONE = /^[A-Za-z][A-Za-z0-9_+-]{0,30}(?:\/[A-Za-z0-9_+-]{1,30}){0,2}$/

/** Whether `input` is a time zone this computer knows by its IANA name (`America/Toronto`, `UTC`). */
export function checkExpeditionTimezone(input: unknown): boolean {
  if (typeof input !== 'string' || !TIMEZONE.test(input)) {
    return false
  }

  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: input })

    return true
  } catch {
    return false
  }
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const two = (value: number) => String(value).padStart(2, '0')

const listed = (words: readonly string[]) =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

/** The single number a cron field is, or null. */
const single = (field: string): null | number => (/^\d{1,2}$/.test(field) ? Number(field) : null)

/** The days of the week a field names, when it is days and ranges of days only; null otherwise. */
function daysOf(field: string): null | string[] {
  if (field === '1-5') {
    return ['weekday (Monday to Friday)']
  }

  const days: number[] = []

  for (const part of field.split(',')) {
    const match = /^(\d)(?:-(\d))?$/.exec(part)

    if (!match) {
      return null
    }

    for (let day = Number(match[1]); day <= Number(match[2] ?? match[1]); day += 1) {
      days.push(day % 7)
    }
  }

  return [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(day => DAY_NAMES[day]!)
}

/**
 * A cron line in plain words, for the dialog and the agent: `every day at 02:00`, `every Monday and Thursday at 06:30`,
 * `on day 1 of every month at 04:00`, `every 15 minutes`. A line of another shape is given as it is: `on the cron
 * schedule "…"`. The time zone is the caller's to add (`expeditionRepeatText`).
 */
export function expeditionScheduleWords(cron: string): string {
  const checked = checkExpeditionCron(cron)
  const fallback = `on the cron schedule "${checked ?? cron}"`

  if (!checked) {
    return fallback
  }

  const [minute = '', hour = '', day = '', month = '', weekday = ''] = checked.split(' ')
  const m = single(minute)
  const h = single(hour)
  const every = (field: string) => field === '*'

  if (m !== null && h !== null && every(month)) {
    const at = `at ${two(h)}:${two(m)}`

    if (every(day) && every(weekday)) {
      return `every day ${at}`
    }

    const days = every(day) ? daysOf(weekday) : null

    if (days) {
      return `every ${listed(days)} ${at}`
    }

    const date = single(day)

    if (date !== null && every(weekday)) {
      return `on day ${date} of every month ${at}`
    }
  }

  if (every(day) && every(month) && every(weekday)) {
    const minutes = /^\*\/(\d{1,2})$/.exec(minute)
    const hours = /^\*\/(\d{1,2})$/.exec(hour)

    if (minutes && every(hour)) {
      return `every ${Number(minutes[1])} minutes`
    }

    if (m !== null && every(hour)) {
      return `every hour at ${m} minutes past`
    }

    if (m !== null && hours) {
      return `every ${Number(hours[1])} hours, at ${m} minutes past the hour`
    }
  }

  return fallback
}

/**
 * Whether a job runs again by itself, in words, or null when it does not: `every day at 02:00, America/Toronto time`,
 * or `after the job Load ends` (`parentName`: the name of the job it runs after, else its id).
 */
export function expeditionRepeatText(
  values: Pick<ExpeditionJobValues, 'runs_after' | 'schedule' | 'timezone'>,
  parentName?: null | string
): null | string {
  if (values.schedule) {
    return `${expeditionScheduleWords(values.schedule)}, ${values.timezone} time`
  }

  if (values.runs_after) {
    return `after the job ${parentName || values.runs_after} ends`
  }

  return null
}

/**
 * A job's values as they take effect, or what is wrong with each field. With the options the dialog offered, the
 * runtime must be one of them (and is needed when there are any), and the GPUs no more than a GPU profile gives one
 * job. Without options only the kinds and the limits are checked. Slice 31: a schedule is a cron line
 * (`checkExpeditionCron`), its time zone one this computer knows (none given: `EXPEDITION_DEFAULT_TIMEZONE`), a job to
 * run after one of the options' `jobs` when they are given, and a schedule and a job to run after are never both.
 */
export function checkExpeditionJobValues(
  input: unknown,
  options?: Pick<ExpeditionSubmitOptions, 'gpuProfiles' | 'jobs' | 'runtimes'>
): { problems: ExpeditionJobProblems } | { values: ExpeditionJobValues } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in ExpeditionJobField]?: unknown }
  const problems: ExpeditionJobProblems = {}
  const name = typeof given.name === 'string' ? given.name.trim() : ''

  if (name === '') {
    problems.name = empty(given.name) || typeof given.name === 'string' ? 'required' : 'invalid'
  } else if (name.length > EXPEDITION_JOB_LIMITS.maxNameChars || CONTROL.test(name)) {
    problems.name = 'invalid'
  }

  const cpu = numberOf(given.cpu)
  const memory = numberOf(given.memory)
  const gpu = empty(given.gpu) ? 0 : numberOf(given.gpu)

  if (cpu === null || cpu <= 0) {
    problems.cpu = 'invalid'
  } else if (cpu > EXPEDITION_JOB_LIMITS.maxCpu) {
    problems.cpu = 'too_large'
  }

  if (memory === null || memory <= 0) {
    problems.memory = 'invalid'
  } else if (memory > EXPEDITION_JOB_LIMITS.maxMemory) {
    problems.memory = 'too_large'
  }

  if (gpu === null || gpu < 0 || !Number.isInteger(gpu)) {
    problems.gpu = 'invalid'
  } else if (gpu > maxGpuOf(options)) {
    problems.gpu = 'too_large'
  }

  const runtimeText = typeof given.runtime === 'string' ? given.runtime.trim() : ''
  let runtime: null | string = null

  if (!empty(given.runtime) && typeof given.runtime !== 'string') {
    problems.runtime = 'invalid'
  } else if (runtimeText === '') {
    // A project that uses runtimes needs one (the specification's `runtime_identifier`); the workbench offering
    // runtimes says it does.
    if (options && options.runtimes.length > 0) {
      problems.runtime = 'required'
    }
  } else if (runtimeText.length > MAX_RUNTIME_LENGTH || CONTROL.test(runtimeText)) {
    problems.runtime = 'invalid'
  } else if (options && !options.runtimes.some(entry => entry.id === runtimeText)) {
    problems.runtime = 'not_listed'
  } else {
    runtime = runtimeText
  }

  const args = typeof given.arguments === 'string' ? given.arguments.trim() : ''

  if (!empty(given.arguments) && typeof given.arguments !== 'string') {
    problems.arguments = 'invalid'
  } else if (args.length > EXPEDITION_JOB_LIMITS.maxArgumentsChars || CONTROL.test(args)) {
    problems.arguments = args.length > EXPEDITION_JOB_LIMITS.maxArgumentsChars ? 'too_large' : 'invalid'
  }

  const timeout = empty(given.timeout) ? null : numberOf(given.timeout)

  if (!empty(given.timeout) && (timeout === null || timeout < 1 || !Number.isInteger(timeout))) {
    problems.timeout = 'invalid'
  } else if (timeout !== null && timeout > EXPEDITION_JOB_LIMITS.maxTimeoutMinutes) {
    problems.timeout = 'too_large'
  }

  // Slice 31: a schedule, its time zone, and the job it runs after.
  const schedule = empty(given.schedule) ? null : checkExpeditionCron(given.schedule)

  if (!empty(given.schedule) && schedule === null) {
    problems.schedule = 'invalid'
  }

  const timezone =
    typeof given.timezone === 'string' && given.timezone.trim() !== ''
      ? given.timezone.trim()
      : EXPEDITION_DEFAULT_TIMEZONE

  if ((!empty(given.timezone) && typeof given.timezone !== 'string') || !checkExpeditionTimezone(timezone)) {
    problems.timezone = 'invalid'
  }

  const parent = typeof given.runs_after === 'string' ? given.runs_after.trim() : ''

  if (!empty(given.runs_after) && (typeof given.runs_after !== 'string' || !JOB_ID.test(parent))) {
    problems.runs_after = 'invalid'
  } else if (parent !== '' && options?.jobs && !options.jobs.some(job => job.id === parent)) {
    problems.runs_after = 'not_listed'
  }

  if (schedule !== null && parent !== '' && !problems.runs_after) {
    problems.runs_after = 'both'
  }

  if (Object.keys(problems).length > 0 || cpu === null || memory === null || gpu === null) {
    return { problems }
  }

  return {
    values: {
      arguments: args,
      cpu,
      gpu,
      memory,
      name,
      runs_after: parent === '' ? null : parent,
      runtime,
      schedule,
      timeout,
      timezone
    }
  }
}

/** A job's id as the workbench makes one (expedition-http.ts `EXPEDITION_PARAMETERS.job_id`). */
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/**
 * Slice 32: the sizes of a new run of a job (`EXPEDITION_RUN_FIELDS`), checked as a job's are, or what is wrong with
 * them: positive CPU and memory within the limits, whole GPUs no more than a GPU profile gives one job.
 */
export function checkExpeditionRunSizes(
  input: unknown,
  options?: Pick<ExpeditionSubmitOptions, 'gpuProfiles'>
): { problems: ExpeditionJobProblems } | { sizes: Pick<ExpeditionJobValues, 'cpu' | 'gpu' | 'memory'> } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in ExpeditionJobField]?: unknown }

  const checked = checkExpeditionJobValues(
    { cpu: given.cpu, gpu: given.gpu, memory: given.memory, name: 'run', runtime: null },
    options ? { gpuProfiles: options.gpuProfiles, runtimes: [] } : undefined
  )

  if ('problems' in checked) {
    return { problems: checked.problems }
  }

  return { sizes: { cpu: checked.values.cpu, gpu: checked.values.gpu, memory: checked.values.memory } }
}

/** Whether two jobs have the same value of one field. */
export const sameExpeditionJobField = (a: ExpeditionJobValues, b: ExpeditionJobValues, field: ExpeditionJobField) =>
  a[field] === b[field]

/**
 * Whether a job is at or under what the user allowed with "Do not ask again": no more CPU, memory or GPUs, a timeout
 * no longer (none is the longest), and the same runtime. Job by job: nothing is added up (the workbench's quota does
 * that). The project is the caller's to compare. Slice 31: a job with a schedule or a job to run after is never
 * within: it runs again by itself, so the dialog opens for it every time.
 */
export function expeditionJobWithin(values: ExpeditionJobValues, allowed: ExpeditionJobValues): boolean {
  const timeoutWithin = allowed.timeout === null || (values.timeout !== null && values.timeout <= allowed.timeout)

  return (
    !expeditionJobRepeats(values) &&
    values.cpu <= allowed.cpu &&
    values.memory <= allowed.memory &&
    values.gpu <= allowed.gpu &&
    timeoutWithin &&
    values.runtime === allowed.runtime
  )
}

/** Whether a job runs again by itself: it has a schedule or a job it runs after (slice 31). */
export const expeditionJobRepeats = (values: Pick<ExpeditionJobValues, 'runs_after' | 'schedule'>): boolean =>
  values.schedule !== null || values.runs_after !== null

// ── A run's output (slice 46) ───────────────────────────────────────────────

/**
 * The scripts Athena's run wrapper starts, by their ending: a Python script with the runtime's own Python, a shell
 * script with `bash`. The wrapper is itself a Python script (expedition-runs.ts), so it serves only a runtime whose
 * kernel is Python.
 */
export const EXPEDITION_WRAPPED_SCRIPTS = Object.freeze({ '.py': 'python', '.sh': 'shell' } as const)

export type ExpeditionWrappedKind = (typeof EXPEDITION_WRAPPED_SCRIPTS)[keyof typeof EXPEDITION_WRAPPED_SCRIPTS]

/**
 * How Athena's wrapper would start `script` on `runtime`, or null when it cannot: the runtime's kernel is not Python
 * (an R or Scala runtime, or a workbench that names none), or the script is neither `.py` nor `.sh`. A job the wrapper
 * cannot serve runs the script directly, and its output cannot be read from Athena.
 */
export function expeditionWrapperKind(
  runtime: Pick<ExpeditionRuntime, 'kernel'> | undefined,
  script: string
): ExpeditionWrappedKind | null {
  if (!runtime?.kernel || !/^\s*python/i.test(runtime.kernel)) {
    return null
  }

  const ending = script.slice(script.lastIndexOf('.')).toLowerCase()

  return Object.hasOwn(EXPEDITION_WRAPPED_SCRIPTS, ending)
    ? EXPEDITION_WRAPPED_SCRIPTS[ending as keyof typeof EXPEDITION_WRAPPED_SCRIPTS]
    : null
}

/** Whether a job of `script` with the runtime `runtimeId`, of those offered, keeps its output for Athena to read. */
export const expeditionOutputKept = (
  runtimes: readonly ExpeditionRuntime[],
  runtimeId: null | string,
  script: string
): boolean =>
  expeditionWrapperKind(
    runtimes.find(runtime => runtime.id === runtimeId),
    script
  ) !== null

/** The size of a job in one line: `2 vCPU · 8 GiB memory · no GPU`. */
export function expeditionJobSizeText(values: Pick<ExpeditionJobValues, 'cpu' | 'gpu' | 'memory'>): string {
  const gpu = values.gpu === 0 ? 'no GPU' : values.gpu === 1 ? '1 GPU' : `${values.gpu} GPUs`

  return `${values.cpu} vCPU · ${values.memory} GiB memory · ${gpu}`
}
