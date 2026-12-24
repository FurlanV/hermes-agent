// Athena Expedition (F28 slices 44 and 35, design F and G): what the window is shown of Expedition beside its settings,
// as main and the renderer both see it. Type imports only, so the renderer and the sandboxed preload can use these.
//
// - The chats that used Expedition (slice 44, expedition-chats.ts): the window asks which of its open chats are marked,
//   and is told when that may have changed, so their model pickers list only models allowed for Expedition.
// - A chat's Expedition request refused for its model: the window opens the model dialog (hpc-model-dialog.tsx).
// - The Expedition page (slice 35, `/expedition`, expedition-view.ts): the overview across the user's projects, one
//   project's jobs and runs, one run's output and its Stop. The output goes to the window, never to the model. Slice
//   36: End of a chat's session (its list is slice 22's `athena:expedition:session:sessions`); the trash section uses
//   slice 26's `athena:expedition:trash:*`.
//
// Each channel is behind `expeditionWindowChannel` (expedition.ts): row F28 on in an Athena build, from the main frame
// of an app window. None is behind the socket: they are the user's own and work while the agent is paused.

import type { ExpeditionCallFailure } from './expedition-call'
import type { ExpeditionCancelResult } from './expedition-cancel'
import type { ExpeditionJobsResult } from './expedition-jobs'
import type { ExpeditionOverviewJob, ExpeditionOverviewResult } from './expedition-overview'

/** The Expedition page's path (its feature entry is `route:/expedition`, on row F28). */
export const EXPEDITION_PAGE_ROUTE = '/expedition'

export const EXPEDITION_VIEW_CHANNELS = Object.freeze({
  /** renderer → main: which of the chats named (hermes's stored ids) used Expedition. Answers those ids. */
  chats: 'athena:expedition:view:chats',
  /**
   * renderer → main (slice 36): end a chat's session, `{ chat }` (hermes's id; null for the Profile's session). The
   * user's own act; it changes nothing on the workbench, so level `read`.
   */
  end: 'athena:expedition:view:end',
  /** main → every window: the list may have changed (no ids: the window asks again). */
  chatsChanged: 'athena:expedition:view:chats-changed',
  /** renderer → main (slice 35): one project's jobs and their latest runs, `{ project_id }`. Level `read`. */
  jobs: 'athena:expedition:view:jobs',
  /** main → every window: a chat's Expedition request was refused for its model, `{ chat }` (hermes's stored id). */
  modelRefused: 'athena:expedition:view:model-refused',
  /** renderer → main (slice 35): one run's state, failure reason and the end of its output. Level `read`. */
  output: 'athena:expedition:view:output',
  /**
   * renderer → main (slice 35): the overview across the user's projects (`{ refresh: true }` reads anew instead of the
   * answer kept for a minute). Level `read`.
   */
  overview: 'athena:expedition:view:overview',
  /** renderer → main (slice 35): stop one of the user's runs, the user's own act (no card). Level `full`. */
  stop: 'athena:expedition:view:stop'
} as const)

/** One run, as the page names it to main. */
export interface ExpeditionViewRun {
  jobId: string
  projectId: string
  runId: string
}

/** Why main did not do what the page asked: the workbench's, or a request main could not read. */
export type ExpeditionViewFailure = ExpeditionCallFailure | 'bad_request'

/** A job of the page's overview, with the chat it was submitted from (F37 slice 22). The agent is not told the chat. */
export type ExpeditionViewOverviewJob = ExpeditionOverviewJob & { chat?: null | string }

/** What the page's overview is told: `expedition_jobs`'s with no project (expedition-overview.ts), and each job's chat. */
export type ExpeditionViewOverviewResult =
  | (Omit<Extract<ExpeditionOverviewResult, { status: 'overview' }>, 'jobs'> & { jobs: ExpeditionViewOverviewJob[] })
  | Exclude<ExpeditionOverviewResult, { status: 'overview' }>

/** One project's jobs and their latest runs. */
export type ExpeditionViewJobsResult =
  Extract<ExpeditionJobsResult, { status: 'listed' }> | { status: ExpeditionViewFailure }

/** One run, with the end of its output for a run of a job Athena created (slice 46). */
export type ExpeditionViewOutputResult =
  Extract<ExpeditionJobsResult, { status: 'run' }> | { status: ExpeditionViewFailure }

/** What End answers (slice 36): ended, or the chat had no session (already ended, or the key removed). */
export type ExpeditionViewEndResult = { failure: 'bad_request' | 'no_session'; ok: false } | { ok: true }

/** What a Stop from the page answers: `expedition_cancel`'s answers (expedition-cancel.ts). */
export type ExpeditionViewStopResult = ExpeditionCancelResult | { status: 'bad_request' }

/** `window.athenaDesktop.expeditionView` (preload-bridge.ts). */
export interface AthenaExpeditionViewApi {
  chats: (chats: readonly string[]) => Promise<string[]>
  onChats: (callback: () => void) => () => void
  onModelRefused: (callback: (refusal: unknown) => void) => () => void
  /** Slice 35: the page's calls. Each rejects while row F28 is off; `stop` under level `read` too. */
  overview: (options?: { refresh?: boolean }) => Promise<ExpeditionViewOverviewResult>
  jobs: (projectId: string) => Promise<ExpeditionViewJobsResult>
  output: (run: ExpeditionViewRun) => Promise<ExpeditionViewOutputResult>
  stop: (run: ExpeditionViewRun) => Promise<ExpeditionViewStopResult>
  /** Slice 36: end a chat's session. */
  end: (chat: null | string) => Promise<ExpeditionViewEndResult>
}
