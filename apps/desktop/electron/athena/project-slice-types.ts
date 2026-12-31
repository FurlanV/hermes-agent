// Athena's Project section (F39 slice 11): the job of a slice of a plan, as main and the renderer both name it. No runtime
// imports but of other type files, so the renderer and the sandboxed preload can use these. What main does with them is
// in project-slices.ts, project-runs.ts and project-results.ts.

import type { HpcSessionProblems } from './hpc-agent-session-types'
import { hpcJobMemoryText, hpcJobTimeText, hpcJobTotals, type HpcJobValues } from './hpc-job-types'
import type {
  ProjectRecordProblem,
  ProjectRunNoExpedition,
  ProjectRunNotConnected,
  ProjectRunValues
} from './project-run-types'

/** The channels (mirrored in preload-bridge.ts), of rows F39c and F39. */
export const PROJECT_SLICE_CHANNELS = Object.freeze({
  /** renderer → main: the user approves these slices of a plan, as they are on the screen. */
  approve: 'athena:projects:slice-approve',
  /** renderer → main: one file a slice made on the HPC. */
  result: 'athena:projects:slice-result',
  /** renderer → main: what a Submit would send: the script and the values. It submits nothing. */
  script: 'athena:projects:slice-script'
} as const)

/** The most a slice may use, as its plan says. What the plan does not say is 0: any job is over that. */
export interface SliceMost {
  cpus: number
  gpus: number
  memoryMb: number
  minutes: number
}

/** What of a job is more than that. */
export type SliceOver = 'cpus' | 'gpus' | 'memory' | 'time'

/**
 * What a job asks for beyond its slice's worst case: everything it holds at once, all the tasks of an array with it, and
 * how long they take one after another.
 */
export function overMost(values: HpcJobValues, most: SliceMost): SliceOver[] {
  const totals = hpcJobTotals(values)
  const minutes = Math.ceil((Math.ceil(totals.arrayTasks / totals.atOnce) * values.timeSeconds) / 60)

  return [
    ...(minutes > most.minutes ? (['time'] as const) : []),
    ...(totals.cpus > most.cpus ? (['cpus'] as const) : []),
    ...(totals.memoryMb > most.memoryMb ? (['memory'] as const) : []),
    ...(totals.gpus > most.gpus ? (['gpus'] as const) : [])
  ]
}

/** The most a slice may use, in the words a job's values have. */
export const mostTexts = (most: SliceMost): Record<SliceOver, string> => ({
  cpus: String(most.cpus),
  gpus: String(most.gpus),
  memory: hpcJobMemoryText(most.memoryMb),
  time: hpcJobTimeText(most.minutes * 60)
})

/** The slice a chat's job is for, as its dialog shows it. */
export interface SliceShown {
  most: SliceMost
  position: number
  title: string
}

/** What the window asks of a Submit before the user presses it: names of the ticket's own things, never a path. */
export interface ProjectScriptAsk {
  item: string
  /** The id of a script Athena wrote and offers on the ticket. */
  offer?: string
  /** The token of the run it repeats. */
  previous?: string
  project: string
  /** The slice whose first job it is. */
  slice?: string
}

/** What the user approves of a slice, as the window shows it. `sha256`: of its script; null when the plan has none. */
export interface SliceApproval {
  most: SliceMost
  sha256: null | string
  slice: string
}

export interface SlicesApprove {
  item: string
  /** The id of the version. */
  plan: string
  project: string
  slices: readonly SliceApproval[]
}

/** `approved`: the slices main wrote down. One that is not as the window says is left out. */
export type SlicesApproveResult = { approved: string[]; status: 'ok' } | { status: 'bad_request' | 'not_saved' }

/**
 * How the user knows the script: `approved` with the plan, by main's own record too, or `ran` before as it is; `planned`:
 * its plan waits for the approval; `changed` since one of these; `unconfirmed`: it is the plan's, and main's record does not
 * say that the user approved it with this worst case; or `new`, written by Athena. They see the text of the last three
 * before the first Submit of it.
 */
export type ProjectScriptState = 'approved' | 'changed' | 'new' | 'planned' | 'ran' | 'unconfirmed'

export type ProjectScriptResult =
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  | {
      /** The script it takes the place of, when it is still there: the lines that differ are shown. */
      before?: string
      /** It is on this computer: a Submit copies it to this folder on the HPC first. */
      copiesTo?: string
      /** The most the slice may use; absent for a job of no slice. */
      most?: SliceMost
      /** Its full path on the HPC. */
      script: string
      sha256: string
      state: ProjectScriptState
      status: 'ok'
      text: string
      /** What the form starts with. */
      values: ProjectRunValues
    }
  | ProjectScriptRefusal
  | { problems: HpcSessionProblems; status: 'session_refused' }
  | {
      status:
        | 'bad_request'
        /** The slice has no script yet: Athena writes it in a chat. */
        | 'chat'
        | 'no_folder'
        | 'paused'
        | 'project_paused'
        | 'slice_not_open'
        | 'unknown_run'
    }
  | { message: string; record?: ProjectRecordProblem; status: 'not_recorded'; where: 'cluster' | 'computer' }

/** Why the script of a slice cannot be sent. */
export interface ProjectScriptRefusal {
  /**
   * `here`: it is on this computer and not in the project's folders on the HPC; `other`: another file has its place
   * there; `gone`: it is not where the plan says; `unread`: it cannot be read as text, is too long, or is where Athena
   * may not go.
   */
  problem: 'gone' | 'here' | 'other' | 'unread'
  /** Its name in the plan, or its path. */
  script: string
  status: 'slice_script'
}

/** A file the slice of a run said it would make, as main found it on the HPC when the job ended. */
export interface ProjectRunFile {
  /** Null for a file that is no text, or too long to count. */
  lines: null | number
  name: string
  /** It was there before the job was submitted. */
  old: boolean
  /** Null: it is not there. */
  path: null | string
  size: null | number
}

export interface ProjectResultAsk {
  name: string
  token: string
}

export type ProjectResultFile =
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  | { status: 'ok'; text: string }
  /** `picture`: a data URL. */
  | { picture: string; status: 'ok' }
  | { status: 'bad_request' | 'failed' | 'missing' | 'not_shown' | 'unknown_run' }

/** What `window.athenaDesktop.projects` has for the slices (preload-bridge.ts). Refused while row F39c is off. */
export interface ProjectSlicesApi {
  /** The user approves these slices with their plan: main keeps it beside what the plugin writes. */
  approveSlices: (ask: SlicesApprove) => Promise<SlicesApproveResult>
  /** One small file a slice made on the HPC, for its result. */
  sliceResult: (ask: ProjectResultAsk) => Promise<ProjectResultFile>
  /** The script and the values a Submit would send. */
  sliceScript: (ask: ProjectScriptAsk) => Promise<ProjectScriptResult>
}
