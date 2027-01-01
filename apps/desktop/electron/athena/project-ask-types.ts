// Athena's Project section (F39 slice 05): the question main asks the user before the agent cancels a job or writes to
// Expedition in a chat of a project, as main and the renderer both name it. No runtime imports, so the renderer and the
// sandboxed preload can use these. Main's half is project-asks.ts.

import type { ChatShown } from './project-rule-types'

/** What the agent wants to do. The first two are stops, the others writes to Expedition. */
export type ProjectAskKind = 'cancel_job' | 'delete' | 'restore' | 'stop_run' | 'upload' | 'write'

export const PROJECT_ASK_KINDS: readonly ProjectAskKind[] = Object.freeze([
  'cancel_job',
  'delete',
  'restore',
  'stop_run',
  'upload',
  'write'
])

/** What a question is about, as main found it. The texts come from the agent; main shows them as shown-text.ts makes them. */
export interface ProjectQuestion {
  /** A write: the beginning of the text. Absent for one that is no text. */
  begins?: string
  /** An upload: the file on this computer. A job or a run: its script, when Athena knows it. */
  from?: string
  kind: ProjectAskKind
  /** What it is called: of a write the project on Expedition, of a run its job. */
  name?: string
  /** A write or an upload: how many bytes it is. */
  size?: number
  /** The job or the run by its id, or the path in the project on Expedition; for `restore` the path in the trash. */
  subject: string
  /** What is at the path now; `unknown`: the workbench did not say. Absent: nothing, or it does not matter. */
  there?: 'file' | 'folder' | 'unknown'
}

/** A question that waits for the user. */
export interface ProjectAsk extends ChatShown, ProjectQuestion {
  id: string
}

export interface ProjectAskAnswer {
  id: string
  yes: boolean
}

/** `gone`: another window answered it, or main stopped waiting. */
export type ProjectAskAnswerResult = { ok: false; reason: 'gone' } | { ok: true }

/** The channels (mirrored in preload-bridge.ts). Row F39's wildcard (`athena:projects:*`) registers them. */
export const PROJECT_ASK_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer. The only way a question is answered with yes. */
  answer: 'athena:projects:ask-answer',
  /** main → every window: the questions that wait now, the oldest first. */
  changed: 'athena:projects:asks-changed',
  /** renderer → main: the questions that wait now. */
  pending: 'athena:projects:asks'
} as const)

/** What `window.athenaDesktop.projects` has for the questions (preload-bridge.ts). Refused while row F39 is off. */
export interface ProjectAsksApi {
  answerAsk: (answer: ProjectAskAnswer) => Promise<ProjectAskAnswerResult>
  asks: () => Promise<ProjectAsk[]>
  /** Returns the unsubscribe. */
  onAsksChanged: (callback: (asks: ProjectAsk[]) => void) => () => void
}
