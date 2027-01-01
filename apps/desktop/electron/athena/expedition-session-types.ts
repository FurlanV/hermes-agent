// Athena Expedition (F28 slice 21, design D): the agent's session on the workbench, as main and the renderer both see
// it, and the rules its values must pass. Type imports only, so the renderer and the sandboxed preload can use these.
// Main is the authority: the dialog checks with the same rules only to say sooner what main would refuse.
//
// "Session" here is what the user agrees the agent works with in one chat: the project, and the largest job the agent
// may propose there (CPU, memory, GPU), with the runtime its jobs use. The workbench has no sessions of its own (F28
// decision 5): nothing here starts anything on the workbench.
//
// - The project is one the key's user can see. The user's permission in it (`ExpeditionPermission`, from the
//   workbench) says what the session allows: in a project the user may only read, the session is read-only whatever
//   Athena's level is, so the tools that write are refused before any call (`expeditionPermissionAllows`).
// - The sizes are offered from the workbench's own CPU and memory profiles, GPU profiles and runtimes, with the user's
//   quota beside them (`ExpeditionSessionOptions`). They are a ceiling for the jobs the agent proposes, not a job.

import type { ChatProjectShown } from './project-rule-types'

/** What the key's user may do in a project, from the workbench's `ProjectPermissions` (expedition-projects.ts). */
export type ExpeditionPermission = 'none' | 'operator' | 'read' | 'write'

/**
 * What a tool that works in the session's project needs the user's permission to allow: `read` (list and read),
 * `operate` (start and stop jobs that exist: the workbench's operator) or `write` (change files and jobs).
 */
export type ExpeditionSessionNeed = 'operate' | 'read' | 'write'

/** Whether a permission allows what a tool needs. `none` allows nothing: a session is never accepted in such a project. */
export function expeditionPermissionAllows(permission: ExpeditionPermission, need: ExpeditionSessionNeed): boolean {
  switch (permission) {
    case 'write':
      return true

    case 'operator':
      return need !== 'write'

    case 'read':
      return need === 'read'

    default:
      return false
  }
}

export const EXPEDITION_SESSION_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer to one open request. The only thing that can accept a session. */
  answer: 'athena:expedition:session:answer',
  /** main → every window: the open requests, after each change. */
  changed: 'athena:expedition:session:changed',
  /** renderer → main: the open requests (a window that opened, or reloaded, after one was made). */
  pending: 'athena:expedition:session:pending',
  /**
   * renderer → main (slice 22): the chats that have an accepted session, each with its project's name, for the label
   * by the chat input. Names only: nothing here acts on a session.
   */
  sessions: 'athena:expedition:session:sessions',
  /** main → every window (slice 22): the same list, after each change. */
  sessionsChanged: 'athena:expedition:session:sessions-changed'
} as const)

/** A chat that has an accepted session, as the label by the chat input names it (slice 22). */
export interface ExpeditionChatSession {
  /** Hermes's id of the chat; null for the Profile's session (a request with no chat id). */
  chat: null | string
  /** The name of the session's project. */
  projectName: string
}

export type ExpeditionSessionField = 'cpu' | 'gpu' | 'memory' | 'projectId' | 'runtime'

export const EXPEDITION_SESSION_FIELDS: readonly ExpeditionSessionField[] = [
  'projectId',
  'cpu',
  'memory',
  'gpu',
  'runtime'
]

/** What a session is made of. None of it is a secret. */
export interface ExpeditionSessionValues {
  /** The largest job's CPU, in vCPU. */
  cpu: number
  /** The largest job's GPUs (0: none). */
  gpu: number
  /** The largest job's memory, in GiB. */
  memory: number
  /** The project's id, as the workbench made it. */
  projectId: string
  /** The runtime the agent's jobs use (the workbench's image identifier); null: the agent proposes one per job. */
  runtime: null | string
}

/** One project the dialog offers: one the key's user can see. */
export interface ExpeditionSessionProject {
  id: string
  name: string
  permission: ExpeditionPermission
}

/** A CPU and memory profile of the workbench (`GET /api/v2/cpuprofiles`). */
export interface ExpeditionCpuProfile {
  cpu: number
  memory: number
}

/** A GPU profile of the workbench (`GET /api/v2/nodelabels`): its name and the most GPUs one job may take of it. */
export interface ExpeditionGpuProfile {
  label: string
  maxGpu: number
}

/** A runtime of the workbench (`GET /api/v2/runtimes`): its image identifier and a name for the eye. */
export interface ExpeditionRuntime {
  id: string
  /**
   * F28 slice 46: the runtime's kernel as the workbench names it (`Python 3.11`, `R 4.4`), when it says: what decides
   * whether Athena's wrapper can keep a job's output (expedition-submit-types.ts `expeditionOutputKept`).
   */
  kernel?: string
  label: string
}

/** The user's quota on the workbench (`GET /api/v2/usersquota`), as the workbench writes it: each value a short text. */
export interface ExpeditionQuota {
  configured: { cpu: null | string; gpu: null | string; memory: null | string }
  usage: { cpu: null | string; gpu: null | string; memory: null | string }
}

/** What the dialog offers, read from the workbench when the session was proposed. */
export interface ExpeditionSessionOptions {
  cpuProfiles: ExpeditionCpuProfile[]
  gpuProfiles: ExpeditionGpuProfile[]
  projects: ExpeditionSessionProject[]
  /** Whether the user can see more projects than are offered (the list is cut, expedition-projects.ts). */
  projectsTruncated: boolean
  /** Null when the workbench did not say. */
  quota: ExpeditionQuota | null
  runtimes: ExpeditionRuntime[]
}

/** One proposed session waiting for the user in the Athena window. */
export interface ExpeditionSessionRequest extends ChatProjectShown {
  /** Made by main for this request; an answer names it. */
  id: string
  options: ExpeditionSessionOptions
  /**
   * Whether these are the values last accepted in this project, proposed again in a chat that has no session yet: the
   * dialog then opens as one line, "Same as last time", with Use and Edit.
   */
  sameAsLast: boolean
  values: ExpeditionSessionValues
}

/** What the window sends back. On `accept`, the values as the user left them: numbers, or the dialog's text for them. */
export type ExpeditionSessionAnswer =
  | {
      action: 'accept'
      id: string
      values: { [Field in ExpeditionSessionField]?: null | number | string }
    }
  | { action: 'cancel'; id: string }

/**
 * Why a value is refused: `required` (no project), `invalid` (not a value of its kind), `not_listed` (a project or a
 * runtime the workbench did not offer), `no_access` (a project the user may not read) and `too_large` (more than the
 * most there can be: past `EXPEDITION_SESSION_LIMITS`, or more GPUs than any GPU profile gives one job).
 */
export type ExpeditionSessionProblem = 'invalid' | 'no_access' | 'not_listed' | 'required' | 'too_large'

export type ExpeditionSessionProblems = Partial<Record<ExpeditionSessionField, ExpeditionSessionProblem>>

/**
 * What main says of an answer: taken; refused with what is wrong with each field (the request stays open); or
 * `gone` (the request was answered in another window, or closed).
 */
export type ExpeditionSessionAnswerResult =
  { ok: false; problems: ExpeditionSessionProblems } | { ok: false; reason: 'gone' } | { ok: true }

/** `window.athenaDesktop.expeditionSession` (preload-bridge.ts). Every call is refused while feature row F28 is off. */
export interface AthenaExpeditionSessionApi {
  answer: (answer: ExpeditionSessionAnswer) => Promise<ExpeditionSessionAnswerResult>
  onChanged: (callback: (requests: ExpeditionSessionRequest[]) => void) => () => void
  /** Slice 22: follow the chats that have an accepted session. */
  onSessionsChanged: (callback: (sessions: ExpeditionChatSession[]) => void) => () => void
  pending: () => Promise<ExpeditionSessionRequest[]>
  /** Slice 22: the chats that have an accepted session. */
  sessions: () => Promise<ExpeditionChatSession[]>
}

// ── The rules ───────────────────────────────────────────────────────────────

/** More than any job of this workbench asks for: a value past these is a mistake, not a ceiling. */
export const EXPEDITION_SESSION_LIMITS = Object.freeze({ maxCpu: 256, maxGpu: 16, maxMemory: 4096 })

/** A project id as the workbench makes one (expedition-http.ts takes no other in a path). */
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const MAX_RUNTIME_LENGTH = 512

/** A number from the agent or the dialog (a number, or the text of one); null when it is not one. */
function numberOf(value: unknown): null | number {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN

  return Number.isFinite(number) ? number : null
}

/** The most GPUs one job may take of any GPU profile offered: 0 when none is. */
export const expeditionMaxGpu = (options: Pick<ExpeditionSessionOptions, 'gpuProfiles'>): number =>
  Math.min(EXPEDITION_SESSION_LIMITS.maxGpu, Math.max(0, ...options.gpuProfiles.map(profile => profile.maxGpu)))

/**
 * A session's values as they take effect, or what is wrong with each field. With the options the dialog offered,
 * the project must be one of them that the user may read, the runtime one of them (or none), and the GPUs no more
 * than a GPU profile gives one job. Without options only the kinds and the limits are checked.
 */
export function checkExpeditionSessionValues(
  input: unknown,
  options?: Pick<ExpeditionSessionOptions, 'gpuProfiles' | 'projects' | 'runtimes'>
): { problems: ExpeditionSessionProblems } | { values: ExpeditionSessionValues } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in ExpeditionSessionField]?: unknown }
  const problems: ExpeditionSessionProblems = {}
  const projectId = typeof given.projectId === 'string' ? given.projectId.trim() : ''

  if (projectId === '') {
    problems.projectId =
      given.projectId === undefined || given.projectId === null || given.projectId === '' ? 'required' : 'invalid'
  } else if (!PROJECT_ID.test(projectId)) {
    problems.projectId = 'invalid'
  } else if (options) {
    const project = options.projects.find(entry => entry.id === projectId)

    if (!project) {
      problems.projectId = 'not_listed'
    } else if (project.permission === 'none') {
      problems.projectId = 'no_access'
    }
  }

  const cpu = numberOf(given.cpu)
  const memory = numberOf(given.memory)
  const gpu = given.gpu === undefined || given.gpu === null || given.gpu === '' ? 0 : numberOf(given.gpu)

  if (cpu === null || cpu <= 0) {
    problems.cpu = 'invalid'
  } else if (cpu > EXPEDITION_SESSION_LIMITS.maxCpu) {
    problems.cpu = 'too_large'
  }

  if (memory === null || memory <= 0) {
    problems.memory = 'invalid'
  } else if (memory > EXPEDITION_SESSION_LIMITS.maxMemory) {
    problems.memory = 'too_large'
  }

  if (gpu === null || gpu < 0 || !Number.isInteger(gpu)) {
    problems.gpu = 'invalid'
  } else if (gpu > (options ? expeditionMaxGpu(options) : EXPEDITION_SESSION_LIMITS.maxGpu)) {
    problems.gpu = 'too_large'
  }

  const runtimeText = typeof given.runtime === 'string' ? given.runtime.trim() : ''
  let runtime: null | string = null

  if (given.runtime !== undefined && given.runtime !== null && typeof given.runtime !== 'string') {
    problems.runtime = 'invalid'
  } else if (runtimeText !== '') {
    // eslint-disable-next-line no-control-regex -- a control character is not part of an image identifier.
    if (runtimeText.length > MAX_RUNTIME_LENGTH || /[\u0000-\u001f\u007f]/.test(runtimeText)) {
      problems.runtime = 'invalid'
    } else if (options && !options.runtimes.some(entry => entry.id === runtimeText)) {
      problems.runtime = 'not_listed'
    } else {
      runtime = runtimeText
    }
  }

  if (Object.keys(problems).length > 0 || cpu === null || memory === null || gpu === null) {
    return { problems }
  }

  return { values: { cpu, gpu, memory, projectId, runtime } }
}

/** Whether two sessions are the same in every value. */
export const sameExpeditionSession = (a: ExpeditionSessionValues, b: ExpeditionSessionValues): boolean =>
  EXPEDITION_SESSION_FIELDS.every(field => a[field] === b[field])
