// Athena Expedition (F28 slice 30, design E): the jobs the agent proposes on the workbench, each created only by the
// user's Submit in the Athena window. The twin of the HPC's `hpc_submit` (hpc-jobs.ts), over the workbench's job calls
// instead of `sbatch`.
//
// The agent asks with the `expedition_submit` tool, which is the `submit` operation of the Expedition socket
// (expedition-socket.ts, level `full`, session `write`): a script in the session's project, the job's values
// (expedition-submit-types.ts) and a reason. Then:
//
// 1. **Only the fields on the list.** A proposal names the script, the reason and the job's values, and nothing else.
//    One that names any other field (`run_as`, `recipients`, `attachments`, `environment`, …) is refused
//    (`fields_refused`, with the names), not dropped in silence, and no dialog opens. The names slices 32 and 33 will
//    take (a job to run again, changes: `EXPEDITION_SUBMIT_LATER`) answer `not_offered`.
// 1b. Slice 31: a job may run on a schedule (`schedule`, a cron line, with its `timezone`) or after another job of the
//    project (`runs_after`), never both: a proposal with both is refused (`invalid`, `both`) before any call, and one
//    whose job to run after is not a job of the session's project (another project's, or none) is refused
//    (`parent_refused`) before any dialog. Main always sends the time zone, `America/Toronto` unless the user changes
//    it in the dialog: the workbench's own default is Los Angeles. The dialog says the schedule in words with its time
//    zone, or the job it runs after by name, and that the job runs again by itself.
// 2. The chat must have an accepted session in a project the user may write (the socket's gate). The script must be a
//    file inside that project (`expeditionFilePath`, then a listing of its folder), never in `.athena`; one that leaves
//    the project, or is not a file, is refused (`script_refused`) before any dialog.
// 3. Main reads what the dialog offers from the workbench, as for the session dialog (expedition-session-options.ts):
//    its CPU and memory profiles, GPU profiles, runtimes and the user's quota. The values the agent leaves out are the
//    smallest profile within the session's largest job, no GPU, the session's runtime, no arguments and no timeout.
//    A proposal larger than the session's largest job is refused (`invalid`, `over_session`) before any dialog.
// 4. Main asks every Athena window to show a dialog: the script, the reason, each value in a field the user can
//    change, with the session's largest job and the quota beside them. The wait is inside the tool call; a dialog
//    nobody answers in `waitMs` is closed and the answer is `timed_out`: nothing is created then.
// 5. **Only the Athena window creates a job.** On Submit, which comes over Electron IPC
//    (`athena:expedition:submit:answer`) from the main frame of one of the app's own windows and names the id main
//    made, main checks the values again with the options the dialog offered, and creates the job with the values the
//    user approved, not the ones the agent sent: the request is built from a short list of fields
//    (`expeditionJobRequestBody`, `EXPEDITION_JOB_REQUEST_FIELDS`), which the closed list's `createJob` also holds
//    (expedition-http.ts refuses any other field before anything is sent). It then starts the job's first run
//    (`createJobRun`, with an empty body). The socket has no operation and no argument that approves a job.
// 6. Main keeps the job's id in `expedition-jobs.json` (`keepExpeditionJob`, mode 0600): a job has no tag, so that is
//    how Athena's jobs are known (`expedition_jobs` marks them, slice 34 stops their runs with no card).
// 6b. Slice 46: on a runtime the run wrapper serves (expedition-runs.ts: a Python kernel, a `.py` or `.sh` script),
//    main first writes the wrapper into `.athena/runs/<stamp>/athena-run.py` and makes it the job's script, so each
//    run's output is kept in `<run id>.log` beside it; the dialog names the user's script and says Athena starts it
//    through a wrapper. On any other runtime the job runs the script directly, and its output cannot be read.
// 7. "Do not ask again in this chat for jobs of this size or smaller" (the dialog's box, not ticked): later jobs of
//    the chat in the same project, with the same runtime and no larger, are created with no dialog, until the app
//    quits (in memory only), the key is removed or row F28 goes off. It never covers a job with a schedule or a job to
//    run after (slice 31): the dialog opens for such a job every time, and ticking the box on one allows nothing.
//
// - "Pause Expedition access" closes the open dialogs (`closed`) and no answer is taken while it is on; removing the
//   key and row F28 going off close them and forget what "Do not ask again" allowed (`drop`).
// - The log says that a job was proposed, created or declined, with its id once created; never a value.
// - The key is in none of this: a reason, a script, a name or arguments that hold it are refused.

import { randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { type Expedition, type ExpeditionChannelLevels, expeditionWindowChannel } from './expedition'
import { type ExpeditionAcceptedSession, expeditionChatOf, type ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { expeditionFilePath, expeditionWhatIsAt, insideAthenaFolder } from './expedition-files'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { keepExpeditionJob } from './expedition-kept-jobs'
import { expeditionRefusalRecorder, type ExpeditionRefusedId } from './expedition-level'
import { expeditionRunsFolder, expeditionRunWrapper, expeditionWrapperPath } from './expedition-runs'
import { readExpeditionSessionOptions } from './expedition-session-options'
import type { ExpeditionRuntime } from './expedition-session-types'
import {
  checkExpeditionJobValues,
  EXPEDITION_DEFAULT_TIMEZONE,
  EXPEDITION_JOB_FIELDS,
  EXPEDITION_SUBMIT_CHANNELS,
  type ExpeditionJobChoice,
  type ExpeditionJobField,
  expeditionJobRepeats,
  type ExpeditionJobValues,
  expeditionJobWithin,
  expeditionRepeatText,
  type ExpeditionSubmitAnswerResult,
  type ExpeditionSubmitOptions,
  type ExpeditionSubmitRequest,
  expeditionWrapperKind,
  sameExpeditionJobField
} from './expedition-submit-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { hpcTrashStamp } from './hpc-files'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'

export interface ExpeditionSubmitTimings {
  /** How long the operation waits for the user's answer before it closes the dialog. */
  waitMs: number
}

// The wait and the room after it stay under the socket's 360 s for a request, which is under hermes's 420 s.
export const EXPEDITION_SUBMIT_TIMINGS: ExpeditionSubmitTimings = Object.freeze({ waitMs: 240_000 })

/** Room in the request's deadline beside the wait: the listing, the options, the creation and the run. */
const DEADLINE_ROOM_MS = 110_000

/** More dialogs than any use opens at once: past it a job is not shown. */
const MAX_OPEN_REQUESTS = 8

/** The longest reason taken: a few sentences. */
export const EXPEDITION_SUBMIT_MAX_REASON_CHARS = 2000

/** The key of the Profile's chat: a request with no chat id. */
const PROFILE = ''

/**
 * What main sends to create a job, and nothing else: the closed list's `createJob` holds the same names
 * (expedition-http.ts), so a field off this list is refused there too. Never `run_as`, `recipients`, `attachments`,
 * `environment`, a kernel or a retry. Slice 31 adds the schedule, its time zone and the parent job (`parent_id`, the
 * specification's name that says "cannot be used alongside schedule"; never its `parent_job_id`).
 */
export const EXPEDITION_JOB_REQUEST_FIELDS = Object.freeze([
  'name',
  'script',
  'cpu',
  'memory',
  'nvidia_gpu',
  'runtime_identifier',
  'arguments',
  'timeout',
  'schedule',
  'timezone',
  'parent_id'
] as const)

export type ExpeditionJobRequestField = (typeof EXPEDITION_JOB_REQUEST_FIELDS)[number]

/**
 * The request that creates a job: the script and the values the user approved, on the list's fields only. The time
 * zone is always sent (slice 31): the workbench would take Los Angeles for a schedule without one.
 */
export function expeditionJobRequestBody(
  script: string,
  values: ExpeditionJobValues
): Partial<Record<ExpeditionJobRequestField, number | string>> {
  return {
    name: values.name,
    script,
    cpu: values.cpu,
    memory: values.memory,
    nvidia_gpu: values.gpu,
    ...(values.runtime === null ? {} : { runtime_identifier: values.runtime }),
    ...(values.arguments === '' ? {} : { arguments: values.arguments }),
    // The workbench takes seconds; the dialog says minutes.
    ...(values.timeout === null ? {} : { timeout: values.timeout * 60 }),
    ...(values.schedule === null ? {} : { schedule: values.schedule }),
    timezone: values.timezone,
    ...(values.runs_after === null ? {} : { parent_id: values.runs_after })
  }
}

/** Everything a `submit` request may carry: the chat, the script, the reason and a job's values. */
const ARGUMENTS: readonly string[] = ['chat', 'script', 'reason', ...EXPEDITION_JOB_FIELDS]

/**
 * The names slices 32 and 33 will take: a job to run again; the changes to a job. Not built yet: a proposal that names
 * one is told so (`not_offered`), and nothing is done.
 */
export const EXPEDITION_SUBMIT_LATER: readonly string[] = ['job_id', 'changes']

/** The most jobs of the project the dialog offers to run after (slice 31): the latest changed. */
export const EXPEDITION_SUBMIT_MAX_JOB_CHOICES = 50

/** The most refused names an answer names. */
const MAX_NAMED_FIELDS = 20

/** A name as the answer may repeat it: a short word, nothing the agent could hide text in. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/

/** A job's values on the socket: the agent's names. */
export type ExpeditionWireJobValues = {
  [Field in ExpeditionJobField]: ExpeditionJobValues[Field]
}

const wire = (values: ExpeditionJobValues): ExpeditionWireJobValues => ({ ...values })

/** Why a script is not run: it leaves the project, it is in `.athena`, or there is no file there. */
export type ExpeditionScriptProblem = 'athena_folder' | 'not_a_file' | 'outside_project'

/**
 * Slice 46: whether the job's runs keep their output for Athena to read (`kept`: it runs Athena's wrapper, under
 * `wrapper`), or not (`not_kept`: its runtime is not one the wrapper serves, so it runs the script directly).
 */
export type ExpeditionSubmitOutput = { output: 'kept'; wrapper: string } | { output: 'not_kept' }

/** The `result` of a `submit` request. */
export type ExpeditionSubmitResult =
  | ({
      /** Whether the user was asked: false when "Do not ask again" covered the job. */
      asked: boolean
      /** The values the user changed in the dialog. */
      changed: string[]
      job_id: string
      project_id: string
      /** Slice 31: whether the job runs again by itself, in words (its schedule with the time zone, or its parent). */
      repeats: null | string
      run_id: string
      /** The user's script, which the job runs (through the wrapper when `output` is `kept`). */
      script: string
      status: 'submitted'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  /** The job was created (and kept), but its run did not start. */
  | ({
      asked: boolean
      failure: ExpeditionCallFailure
      job_id: string
      project_id: string
      repeats: null | string
      script: string
      status: 'run_not_started'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  | { fields: string[]; status: 'fields_refused' | 'not_offered' }
  | { problem: ExpeditionScriptProblem; script: string; status: 'script_refused' }
  /** Slice 31: the job to run after is not a job of the session's project (another project's, or none). */
  | { problem: 'not_in_project'; runs_after: string; status: 'parent_refused' }
  | { problems: Record<string, string>; status: 'invalid' }
  | { status: 'closed' | 'declined' | 'no_window' | 'session_required' | 'timed_out' | 'too_many_dialogs' }
  | { status: ExpeditionCallFailure }

type Settled = { closed: 'closed' | 'declined' } | { dontAskAgain: boolean; values: ExpeditionJobValues }

interface Open extends ExpeditionSubmitRequest {
  key: string
  settle: (how: Settled) => void
  settled: Promise<Settled>
}

interface Proposal {
  chat: null | string
  given: { [Field in ExpeditionJobField]?: number | string }
  reason: string
  script: string
}

export interface ExpeditionSubmitsOptions {
  /** `$HERMES_HOME/athena`: where the ids of Athena's jobs are kept. */
  athenaDir: string
  /** Draw the user's eye to the Athena window without taking the focus (a new request opened). */
  attention?: () => void
  /** Expedition in main: the workbench's calls, the connection (the user's name, for the quota), the pause. */
  expedition: Pick<Expedition, 'call' | 'paused' | 'scrubber' | 'state'>
  /** Whether an Athena window is there to show a dialog in. */
  hasWindow: () => boolean
  log?: (line: string) => void
  /** Called with the open requests after each change: main sends them to every window. */
  onChange?: (requests: ExpeditionSubmitRequest[]) => void
  timings?: Partial<ExpeditionSubmitTimings>
}

/** Resolves after `ms`, or at once when the signal aborts. Answers whether the time passed. */
const pause = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', left)
      resolve(true)
    }, ms)

    const left = () => {
      clearTimeout(timer)
      resolve(false)
    }

    signal.addEventListener('abort', left, { once: true })

    if (signal.aborted) {
      left()
    }
  })

const text = (value: unknown): null | string => (typeof value === 'string' && value !== '' ? value : null)

const emptyValue = (value: unknown) => value === undefined || value === null || value === ''

const ID = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && EXPEDITION_PARAMETERS.job_id(value)

export class ExpeditionSubmits {
  private readonly log: (line: string) => void
  private readonly timings: ExpeditionSubmitTimings
  /** The requests waiting for the user, by their id. */
  private readonly open = new Map<string, Open>()
  /** What the user allowed with "Do not ask again", by the chat's key. In memory only. */
  private readonly allowed = new Map<string, { projectId: string; values: ExpeditionJobValues }>()

  constructor(private readonly options: ExpeditionSubmitsOptions) {
    this.log = options.log ?? (() => {})
    this.timings = { ...EXPEDITION_SUBMIT_TIMINGS, ...options.timings }
  }

  /** The `submit` operation of the socket: propose a job, wait for the user's answer, and create it on Submit. */
  op(): HpcSocketOp & {
    run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
  } {
    return {
      deadlineMs: this.timings.waitMs + DEADLINE_ROOM_MS,
      run: async (args, call) => (await this.propose(args, call)) as Record<string, unknown>
    }
  }

  /** The requests waiting for the user, as the windows are told them. */
  requests(): ExpeditionSubmitRequest[] {
    return [...this.open.values()].map(({ id, options, projectId, projectName, reason, script, session, values }) => ({
      id,
      options,
      projectId,
      projectName,
      reason,
      script,
      session,
      values
    }))
  }

  /**
   * The user's answer to an open request, from the Athena window. The one place a job is approved. The values are
   * checked again, with the options the dialog offered: what the dialog sent is not trusted more than the proposal.
   */
  answer(input: unknown): ExpeditionSubmitAnswerResult {
    const given = (input && typeof input === 'object' ? input : {}) as {
      action?: unknown
      dontAskAgain?: unknown
      id?: unknown
      values?: unknown
    }

    // While access is paused no answer is taken: the dialogs were closed.
    const request = this.options.expedition.paused || typeof given.id !== 'string' ? undefined : this.open.get(given.id)

    if (!request || (given.action !== 'submit' && given.action !== 'decline')) {
      return { ok: false, reason: 'gone' }
    }

    if (given.action === 'decline') {
      this.close(request, { closed: 'declined' })
      this.log('[athena] expedition job: declined in the Athena window')

      return { ok: true }
    }

    const checked = checkExpeditionJobValues(given.values, request.options)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    const scrubber = this.options.expedition.scrubber()

    // The key typed into a field would go to the workbench in the job: refused as it is in a proposal.
    for (const field of ['name', 'arguments'] as const) {
      if (scrubber.text(checked.values[field]) !== checked.values[field]) {
        return { ok: false, problems: { [field]: 'invalid' } }
      }
    }

    // Slice 31: "Do not ask again" never covers a job that runs again by itself; ticked on one, it allows nothing.
    const dontAskAgain = given.dontAskAgain === true && !expeditionJobRepeats(checked.values)

    if (dontAskAgain) {
      this.allowed.set(request.key, { projectId: request.projectId, values: checked.values })
    }

    this.close(request, { dontAskAgain, values: checked.values })

    return { ok: true }
  }

  /** The key was removed, or row F28 went off: the open dialogs close, and "Do not ask again" is forgotten. */
  drop(): void {
    this.closeDialogs()
    this.allowed.clear()
  }

  /** Close the open dialogs, each answered `closed`. Nothing is created. */
  closeDialogs(): void {
    const had = this.open.size > 0

    for (const request of [...this.open.values()]) {
      this.open.delete(request.id)
      request.settle({ closed: 'closed' })
    }

    if (had) {
      this.changed()
    }
  }

  private changed(): void {
    this.options.onChange?.(this.requests())
  }

  private close(request: Open, how: Settled): void {
    if (this.open.delete(request.id)) {
      request.settle(how)
      this.changed()
    }
  }

  /** What a request proposes; the names it may not carry; or the refusal of arguments that are not a proposal. */
  private readArgs(args: Record<string, unknown>): ExpeditionSubmitResult | Proposal {
    const names = Object.keys(args)
    const later = names.filter(name => EXPEDITION_SUBMIT_LATER.includes(name))
    const others = names.filter(name => !ARGUMENTS.includes(name) && !EXPEDITION_SUBMIT_LATER.includes(name))

    // Refused, never dropped: the agent is told which names, so it knows nothing was done with them.
    if (others.length > 0) {
      const shown = others.filter(name => FIELD_NAME.test(name)).slice(0, MAX_NAMED_FIELDS)

      return { fields: shown.length > 0 ? shown : ['(a field Athena does not take)'], status: 'fields_refused' }
    }

    if (later.length > 0) {
      return { fields: later, status: 'not_offered' }
    }

    const { chat = null, reason, script } = args

    let usable =
      (chat === null || (typeof chat === 'string' && chat.length <= 256)) &&
      typeof script === 'string' &&
      script.length <= 8192 &&
      typeof reason === 'string' &&
      reason.length <= 4 * EXPEDITION_SUBMIT_MAX_REASON_CHARS

    const given: Proposal['given'] = {}

    for (const field of EXPEDITION_JOB_FIELDS) {
      const value = args[field]

      if (typeof value === 'string' ? value.length <= 8192 : typeof value === 'number' && Number.isFinite(value)) {
        given[field] = value as number | string
      } else if (value !== undefined && value !== null) {
        usable = false
      }
    }

    if (!usable) {
      throw new HpcSocketError('bad_request')
    }

    return {
      chat: expeditionChatOf(args),
      given,
      reason: (reason as string).replace(/\r\n?/g, '\n').trim(),
      script: script as string
    }
  }

  /** The script as a path in the project, once it passed the rules; or why it does not. */
  private async script(given: string, projectId: string): Promise<ExpeditionSubmitResult | { path: string }> {
    if (given.trim() === '') {
      return { problems: { script: 'required' }, status: 'invalid' }
    }

    const checked = expeditionFilePath(given)

    if ('refused' in checked) {
      return { problem: 'outside_project', script: given.slice(0, 1024), status: 'script_refused' }
    }

    if ('problem' in checked || checked.path === '' || this.options.expedition.scrubber().text(given) !== given) {
      return { problems: { script: 'invalid' }, status: 'invalid' }
    }

    if (insideAthenaFolder(checked.path)) {
      return { problem: 'athena_folder', script: checked.path, status: 'script_refused' }
    }

    const found = await expeditionWhatIsAt(this.options.expedition, checked.path, projectId)

    if ('failure' in found) {
      return { status: found.failure }
    }

    return found.kind === 'file'
      ? { path: checked.path }
      : { problem: 'not_a_file', script: checked.path, status: 'script_refused' }
  }

  /** What is wrong with the reason; null when nothing is. */
  private reasonProblem(reason: string): null | string {
    if (reason === '') {
      return 'required'
    }

    return reason.length > EXPEDITION_SUBMIT_MAX_REASON_CHARS ||
      // eslint-disable-next-line no-control-regex -- one line or several, never a control character.
      /[\u0000-\u0009\u000b-\u001f\u007f]/.test(reason) ||
      this.options.expedition.scrubber().text(reason) !== reason
      ? 'invalid'
      : null
  }

  /**
   * The values the job is proposed with: the agent's, and for what it left out the smallest profile within the
   * session's largest job, no GPU and the session's runtime; or what is wrong with them. Larger than the session's
   * largest job is `over_session`: the agent proposes within what the user accepted; the user may go further.
   */
  private values(
    proposal: Proposal,
    script: string,
    session: ExpeditionAcceptedSession,
    options: ExpeditionSubmitOptions
  ): { problems: Record<string, string> } | { values: ExpeditionJobValues } {
    const largest = session.values
    const fits = options.cpuProfiles.find(profile => profile.cpu <= largest.cpu && profile.memory <= largest.memory)
    const size = fits ?? { cpu: largest.cpu, memory: largest.memory }
    const { given } = proposal

    const checked = checkExpeditionJobValues(
      {
        arguments: given.arguments ?? '',
        cpu: given.cpu ?? size.cpu,
        gpu: given.gpu ?? 0,
        memory: given.memory ?? size.memory,
        name: given.name ?? script.slice(script.lastIndexOf('/') + 1),
        runtime: given.runtime ?? largest.runtime ?? (options.runtimes.length === 1 ? options.runtimes[0]!.id : null),
        timeout: given.timeout ?? null,
        schedule: given.schedule ?? null,
        timezone: given.timezone ?? EXPEDITION_DEFAULT_TIMEZONE,
        runs_after: given.runs_after ?? null
      },
      options
    )

    const problems: Record<string, string> = 'problems' in checked ? { ...checked.problems } : {}

    if ('values' in checked) {
      const scrubber = this.options.expedition.scrubber()

      for (const field of ['name', 'arguments'] as const) {
        if (scrubber.text(checked.values[field]) !== checked.values[field]) {
          problems[field] = 'invalid'
        }
      }

      for (const field of ['cpu', 'memory', 'gpu'] as const) {
        if (checked.values[field] > largest[field]) {
          problems[field] = 'over_session'
        }
      }
    }

    return Object.keys(problems).length > 0 || 'problems' in checked ? { problems } : checked
  }

  /**
   * Slice 31: the jobs of the project the dialog offers to run after: the latest changed, at most
   * `EXPEDITION_SUBMIT_MAX_JOB_CHOICES`, and the one the agent named, which must be a job of this project (the
   * workbench answers it under the project's own path, and names the project); or the refusal when it is not.
   */
  private async jobChoices(
    projectId: string,
    parent: number | string | undefined
  ): Promise<{ jobs: ExpeditionJobChoice[] } | Extract<ExpeditionSubmitResult, { status: string }>> {
    const scrub = (value: string) => this.options.expedition.scrubber().text(value)
    const choices: ExpeditionJobChoice[] = []

    if (typeof parent === 'string' && parent.trim() !== '') {
      const id = parent.trim()

      if (!ID(id)) {
        return { problems: { runs_after: 'invalid' }, status: 'invalid' }
      }

      const found = await expeditionOpCall(this.options.expedition, 'getJob', {
        params: { job_id: id, project_id: projectId }
      })

      if ('failure' in found && found.failure !== 'not_found') {
        return { status: found.failure }
      }

      const body = 'failure' in found || !isRecord(found.body) ? null : found.body
      const project = body && isRecord(body.project) ? text(body.project.public_identifier) : null

      if (!body || text(body.id) !== id || (project !== null && project !== projectId)) {
        this.log('[athena] expedition job: the job to run after is not one of the project`s; refused')

        return { problem: 'not_in_project', runs_after: id.slice(0, 128), status: 'parent_refused' }
      }

      choices.push({ id, name: scrub(text(body.name) ?? id) })
    }

    const listed = await expeditionOpCall(this.options.expedition, 'listJobs', {
      params: { project_id: projectId },
      query: { page_size: EXPEDITION_SUBMIT_MAX_JOB_CHOICES, sort: '-updated_at' }
    })

    // Without the list the dialog offers only the job the agent named.
    const items = 'failure' in listed || !isRecord(listed.body) || !Array.isArray(listed.body.jobs) ? [] : listed.body.jobs

    for (const item of items as unknown[]) {
      const id = isRecord(item) ? text(item.id) : null

      if (isRecord(item) && ID(id) && !choices.some(choice => choice.id === id)) {
        choices.push({ id, name: scrub(text(item.name) ?? id) })
      }
    }

    return { jobs: choices.slice(0, EXPEDITION_SUBMIT_MAX_JOB_CHOICES + 1) }
  }

  private async propose(args: Record<string, unknown>, call: ExpeditionSocketCall): Promise<ExpeditionSubmitResult> {
    const proposal = this.readArgs(args)

    if ('status' in proposal) {
      this.log('[athena] expedition job: the proposal names fields Athena does not send; refused')

      return proposal
    }

    // The socket's gate gave the session; without one nothing is done.
    const session = call.session

    if (!session) {
      return { status: 'session_required' }
    }

    const projectId = session.values.projectId

    // Slice 31: a schedule and a job to run after together are refused before anything is asked of the workbench.
    if (!emptyValue(proposal.given.schedule) && !emptyValue(proposal.given.runs_after)) {
      return { problems: { runs_after: 'both' }, status: 'invalid' }
    }

    const reason = this.reasonProblem(proposal.reason)
    const script = await this.script(proposal.script, projectId)

    if (!('path' in script)) {
      return script.status === 'invalid' && reason
        ? { problems: { ...script.problems, reason }, status: 'invalid' }
        : script
    }

    const connection = this.options.expedition.state().connection
    const username = connection?.state === 'connected' ? (connection.username ?? null) : null
    const read = await readExpeditionSessionOptions(this.options.expedition, projectId, username)

    if ('failure' in read) {
      return { status: read.failure }
    }

    // Slice 31: the job to run after must be a job of the session's project; the dialog offers the project's latest.
    const jobs = await this.jobChoices(projectId, proposal.given.runs_after)

    if ('status' in jobs) {
      return jobs
    }

    const { cpuProfiles, gpuProfiles, quota, runtimes } = read.options
    const options: ExpeditionSubmitOptions = { cpuProfiles, gpuProfiles, jobs: jobs.jobs, quota, runtimes }
    const values = this.values(proposal, script.path, session, options)

    if ('problems' in values || reason) {
      return {
        problems: { ...('problems' in values ? values.problems : {}), ...(reason ? { reason } : {}) },
        status: 'invalid'
      }
    }

    // The switch was turned while main read the workbench: no dialog opens while access is paused.
    if (this.options.expedition.paused) {
      throw new HpcSocketError('paused')
    }

    const key = proposal.chat ?? PROFILE
    const job = { jobs: options.jobs, projectId, proposed: values.values, runtimes: options.runtimes, script: script.path }

    // "Do not ask again": a job at or under what the user allowed in this chat and project goes without a dialog.
    const allowed = this.allowed.get(key)

    // Slice 31: never for a job that runs again by itself (`expeditionJobWithin` says no for one).
    if (allowed && allowed.projectId === projectId && expeditionJobWithin(values.values, allowed.values)) {
      this.log('[athena] expedition job: within what the user allowed in this chat; no dialog')

      return this.create(job, values.values, false)
    }

    const request = this.ask(key, {
      options,
      projectId,
      projectName: session.projectName,
      reason: proposal.reason,
      script: script.path,
      session: { cpu: session.values.cpu, gpu: session.values.gpu, memory: session.values.memory },
      values: values.values
    })

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, call.signal)

    if ('status' in settled) {
      return settled
    }

    return this.create(job, settled.values, true)
  }

  /** The user's answer to an open request, or the answer when there is none: declined, closed, or not in time. */
  private async wait(
    request: Open,
    signal: AbortSignal
  ): Promise<{ values: ExpeditionJobValues } | Extract<ExpeditionSubmitResult, { status: string }>> {
    const settled = await Promise.race([
      request.settled,
      pause(this.timings.waitMs, signal).then(passed => (passed ? ('timed_out' as const) : ('left' as const)))
    ])

    if (settled === 'left' || settled === 'timed_out') {
      // Nothing is created for a job nobody will hear of.
      this.close(request, { closed: 'closed' })
      this.log(`[athena] expedition job: ${settled === 'left' ? 'the agent left' : 'not answered in time'}; closed`)

      if (settled === 'left') {
        throw new HpcSocketError('timeout')
      }

      return { status: 'timed_out' }
    }

    if ('closed' in settled) {
      return { status: settled.closed }
    }

    return settled
  }

  /**
   * Create the approved job with the values the user approved, keep its id, and start its first run. Main's own
   * work: nobody can call it off half way. `asked`: whether the user approved it in a dialog, or "Do not ask again"
   * covered it.
   */
  private async create(
    job: {
      jobs?: readonly ExpeditionJobChoice[]
      projectId: string
      proposed: ExpeditionJobValues
      runtimes: readonly ExpeditionRuntime[]
      script: string
    },
    values: ExpeditionJobValues,
    asked: boolean
  ): Promise<ExpeditionSubmitResult> {
    // Slice 46: on a runtime the wrapper serves, main writes it into `.athena/runs/` and makes it the job's script,
    // so the run's output is kept in a file beside it (expedition-runs.ts). Main's own write: the agent's file tool
    // has no way into `.athena`. A wrapper that cannot be written creates no job.
    const kind = expeditionWrapperKind(
      job.runtimes.find(runtime => runtime.id === values.runtime),
      job.script
    )

    let output: ExpeditionSubmitOutput = { output: 'not_kept' }

    if (kind) {
      const folder = expeditionRunsFolder(hpcTrashStamp(new Date()))
      const wrapper = expeditionWrapperPath(folder)

      const written = await expeditionOpCall(this.options.expedition, 'uploadFile', {
        file: { content: Buffer.from(expeditionRunWrapper(job.script, kind, folder), 'utf8'), path: wrapper },
        params: { project_id: job.projectId }
      })

      if ('failure' in written) {
        this.log(`[athena] expedition job: the run wrapper was not written (${written.failure}); nothing created`)

        return { status: written.failure }
      }

      output = { output: 'kept', wrapper }
    }

    const created = await expeditionOpCall(this.options.expedition, 'createJob', {
      body: expeditionJobRequestBody(output.output === 'kept' ? output.wrapper : job.script, values),
      params: { project_id: job.projectId }
    })

    if ('failure' in created) {
      this.log(`[athena] expedition job: the workbench did not create it (${created.failure})`)

      return { status: created.failure }
    }

    const id = isRecord(created.body) ? text(created.body.id) : null

    if (!ID(id)) {
      return { status: 'workbench_error' }
    }

    try {
      keepExpeditionJob(this.options.athenaDir, {
        id,
        keptAt: new Date().toISOString(),
        output: output.output === 'kept' ? 'wrapper' : 'none',
        projectId: job.projectId
      })
    } catch (error) {
      this.log(`[athena] expedition job: ${id} not kept: ${error instanceof Error ? error.message : String(error)}`)
    }

    const changed = EXPEDITION_JOB_FIELDS.filter(field => !sameExpeditionJobField(values, job.proposed, field))
    const parentName = job.jobs?.find(choice => choice.id === values.runs_after)?.name ?? null

    const common = {
      asked,
      job_id: id,
      project_id: job.projectId,
      repeats: expeditionRepeatText(values, parentName),
      script: job.script,
      values: wire(values),
      ...output
    }

    const run = await expeditionOpCall(this.options.expedition, 'createJobRun', {
      body: {},
      params: { job_id: id, project_id: job.projectId }
    })

    const runId = 'failure' in run || !isRecord(run.body) ? null : text(run.body.id)

    if ('failure' in run || !ID(runId)) {
      this.log(`[athena] expedition job: created ${id}; its run did not start`)

      return { ...common, failure: 'failure' in run ? run.failure : 'workbench_error', status: 'run_not_started' }
    }

    this.log(`[athena] expedition job: created ${id} and started run ${runId}${asked ? '' : ' with no dialog'}`)

    return { ...common, changed, run_id: runId, status: 'submitted' }
  }

  /** Open a request for the user. */
  private ask(key: string, shown: Omit<ExpeditionSubmitRequest, 'id'>): ExpeditionSubmitResult | Open {
    if (!this.options.hasWindow()) {
      return { status: 'no_window' }
    }

    if (this.open.size >= MAX_OPEN_REQUESTS) {
      return { status: 'too_many_dialogs' }
    }

    let settle!: (how: Settled) => void

    const settled = new Promise<Settled>(resolve => {
      settle = resolve
    })

    const request: Open = { ...shown, id: randomBytes(16).toString('hex'), key, settle, settled }

    this.open.set(request.id, request)
    this.log('[athena] expedition job: proposed, waiting in the Athena window')
    this.changed()
    this.options.attention?.()

    return request
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallExpeditionSubmitsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** Draw the user's eye to a window that is not in front, without taking the focus (hpc-agent-session.ts). */
  attention?: () => void
  /** The running client-config source: its snapshot says whether row F28 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: Pick<Expedition, 'call' | 'onPause' | 'onRemoved' | 'paused' | 'scrubber' | 'state'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** Tests only: the window channels' levels (default `EXPEDITION_CHANNEL_LEVELS`). */
  levels?: ExpeditionChannelLevels['levels']
  log: (line: string) => void
  timings?: Partial<ExpeditionSubmitTimings>
}

export function installAthenaExpeditionSubmits(options: InstallExpeditionSubmitsOptions): ExpeditionSubmits {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const submits = new ExpeditionSubmits({
    athenaDir: options.athenaDir,
    attention: options.attention,
    expedition: options.expedition,
    hasWindow: () => live().length > 0,
    log: options.log,
    onChange: requests => {
      for (const win of live()) {
        win.webContents.send(EXPEDITION_SUBMIT_CHANNELS.changed, requests)
      }
    },
    timings: options.timings
  })

  // "Pause Expedition access" closes the agent's dialogs (slice 16's hook): nothing is created.
  options.expedition.onPause(now => {
    if (now) {
      submits.closeDialogs()
    }
  })

  // Removing the key ends whatever was agreed with it (design C), "Do not ask again" with it.
  options.expedition.onRemoved(() => submits.drop())

  // Row F28 going off closes the dialogs, as it ends the sessions.
  onMainPoliciesChanged(() => {
    const current = options.clientConfig()?.snapshot() ?? null

    if (!current || current.variant === 'stock' || !featureStates(current.config).flag(EXPEDITION_FEATURE)) {
      submits.drop()
    }
  })

  // These channels are the only way a job is created. Row F28's, from an app window's main frame, at the level each
  // declares (`EXPEDITION_CHANNEL_LEVELS`: the answer `full`, as it creates a job; the list `read`).
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    levels: options.levels,
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  options.ipcMain.handle(
    EXPEDITION_SUBMIT_CHANNELS.pending,
    guarded(EXPEDITION_SUBMIT_CHANNELS.pending, () => submits.requests())
  )
  options.ipcMain.handle(
    EXPEDITION_SUBMIT_CHANNELS.answer,
    guarded(EXPEDITION_SUBMIT_CHANNELS.answer, payload => submits.answer(payload))
  )

  return submits
}
