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
// - Slices 31 to 33 add a schedule or a parent job, running a job again and changing one; the names they will take are
//   kept out of the proposal for now (expedition-submit.ts `EXPEDITION_SUBMIT_LATER`): a proposal that names one is
//   told so, not run.

import type { ExpeditionRuntime, ExpeditionSessionOptions } from './expedition-session-types'

export const EXPEDITION_SUBMIT_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer to one open request. The only thing that can create a job. */
  answer: 'athena:expedition:submit:answer',
  /** main → every window: the open requests, after each change. */
  changed: 'athena:expedition:submit:changed',
  /** renderer → main: the open requests (a window that opened, or reloaded, after one was made). */
  pending: 'athena:expedition:submit:pending'
} as const)

export type ExpeditionJobField = 'arguments' | 'cpu' | 'gpu' | 'memory' | 'name' | 'runtime' | 'timeout'

/** The values of a job, in the order the dialog shows them. */
export const EXPEDITION_JOB_FIELDS: readonly ExpeditionJobField[] = [
  'name',
  'runtime',
  'cpu',
  'memory',
  'gpu',
  'arguments',
  'timeout'
]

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
}

/** What the dialog offers, read from the workbench when the job was proposed (the session dialog's, less projects). */
export type ExpeditionSubmitOptions = Pick<
  ExpeditionSessionOptions,
  'cpuProfiles' | 'gpuProfiles' | 'quota' | 'runtimes'
>

/** One proposed job waiting for the user in the Athena window. */
export interface ExpeditionSubmitRequest {
  /** Made by main for this request; an answer names it. */
  id: string
  options: ExpeditionSubmitOptions
  projectId: string
  projectName: string
  /** The agent's words for the user: what the job does and how it chose the sizes. */
  reason: string
  /** The script the job runs, its path in the project. */
  script: string
  /** The session's largest job, shown beside the sizes. */
  session: { cpu: number; gpu: number; memory: number }
  values: ExpeditionJobValues
}

/** What the window sends back. On `submit`, the values as the user left them: numbers, or the dialog's text for them. */
export type ExpeditionSubmitAnswer =
  | {
      action: 'submit'
      /**
       * "Do not ask again in this chat for jobs of this size or smaller": later jobs of the chat in the same project,
       * with the same runtime, at or under these sizes, are created with no dialog until the app quits.
       */
      dontAskAgain?: boolean
      id: string
      values: { [Field in ExpeditionJobField]?: null | number | string }
    }
  | { action: 'decline'; id: string }

/**
 * Why a value is refused: `required` (no name; no runtime where the workbench offers some), `invalid` (not a value of
 * its kind), `not_listed` (a runtime the workbench did not offer) and `too_large` (past `EXPEDITION_JOB_LIMITS`, or
 * more GPUs than any GPU profile gives one job).
 */
export type ExpeditionJobProblem = 'invalid' | 'not_listed' | 'required' | 'too_large'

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

/**
 * A job's values as they take effect, or what is wrong with each field. With the options the dialog offered, the
 * runtime must be one of them (and is needed when there are any), and the GPUs no more than a GPU profile gives one
 * job. Without options only the kinds and the limits are checked.
 */
export function checkExpeditionJobValues(
  input: unknown,
  options?: Pick<ExpeditionSubmitOptions, 'gpuProfiles' | 'runtimes'>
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

  if (Object.keys(problems).length > 0 || cpu === null || memory === null || gpu === null) {
    return { problems }
  }

  return { values: { arguments: args, cpu, gpu, memory, name, runtime, timeout } }
}

/** Whether two jobs have the same value of one field. */
export const sameExpeditionJobField = (a: ExpeditionJobValues, b: ExpeditionJobValues, field: ExpeditionJobField) =>
  a[field] === b[field]

/**
 * Whether a job is at or under what the user allowed with "Do not ask again": no more CPU, memory or GPUs, a timeout
 * no longer (none is the longest), and the same runtime. Job by job: nothing is added up (the workbench's quota does
 * that). The project is the caller's to compare.
 */
export function expeditionJobWithin(values: ExpeditionJobValues, allowed: ExpeditionJobValues): boolean {
  const timeoutWithin = allowed.timeout === null || (values.timeout !== null && values.timeout <= allowed.timeout)

  return (
    values.cpu <= allowed.cpu &&
    values.memory <= allowed.memory &&
    values.gpu <= allowed.gpu &&
    timeoutWithin &&
    values.runtime === allowed.runtime
  )
}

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
