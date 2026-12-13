// Athena Expedition (F28 slice 15, design B and G): what a role's level lets the agent and the window do on the
// workbench, checked in main.
//
// - The level is the signed client config's `expedition.level` for the user's role (expedition-config.ts), `read`
//   or `full`, read from the verified snapshot for every request and every call, so a config sync that changes it
//   takes effect with no restart. A section Athena refuses (Expedition not configured) reads as `read`, the narrower.
// - `read`: status, projects, listing and reading files, jobs, runs and their output. `full`: also writing and
//   deleting files, transfer, submitting and changing jobs, and stopping runs.
// - Each socket operation declares the level it needs (`ExpeditionSocketOp.level`, expedition-socket.ts): the
//   socket's `admit` refuses one the role's level does not allow, after the row, the pause and the operation's name.
//   Each window channel declares its level in `EXPEDITION_CHANNEL_LEVELS`: `expeditionWindowChannel`
//   (expedition.ts) refuses a call the level does not allow, after its own checks. A channel or an operation that
//   declares none needs `full`.
// - A refusal answers a fixed text that says an administrator sets the level (`EXPEDITION_LEVEL_REFUSED_TEXT`), and
//   is written to `policy-decisions.jsonl` with surface `expedition` (`expeditionRefusalRecorder`), once per ten
//   minutes for the same decision:
//
//     {"ts": …, "source": "desktop", "kind": "tool", "id": "<the agent's tool, or the window's channel>",
//      "action": "refused", "mode": "enforce", "surface": "expedition", "target": "level_not_allowed:<op or ipc>"}
//
//   Never the key, an argument or a path.
// - The plugin also leaves out of what the model is offered the tools a `read` user cannot use (athena
//   `athena_expedition`). That is cosmetic: this is the check.

import type { ClientConfigSnapshot } from './client-config-types'
import { EXPEDITION_DEFAULT_LEVEL, expeditionConfig, type ExpeditionLevel } from './expedition-config'
import { EXPEDITION_SESSION_CHANNELS } from './expedition-session-types'
import { EXPEDITION_SUBMIT_CHANNELS } from './expedition-submit-types'
import { EXPEDITION_TRASH_CHANNELS } from './expedition-trash-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { EXPEDITION_VIEW_CHANNELS } from './expedition-view-types'
import { hpcRefusalRecorder, type HpcRefusalRecorder, type HpcRefusalRecorderOptions } from './hpc-refusal-record'

export type { ExpeditionLevel }

/** What a refused operation or call is told. Fixed text: nothing of the request in it. */
export const EXPEDITION_LEVEL_REFUSED_TEXT =
  'Your role in Athena does not allow this on the workbench, so nothing was done. An administrator sets what each role may do there. Tell the user, and do not try to do it another way.'

/**
 * The level each window channel needs. A later slice that adds a channel declares it here: `full` for what writes,
 * submits, stops, restores or empties on the workbench, `read` for what only reads. The user's own key, Test
 * connection and the pause are `read`: they change nothing on the workbench.
 */
export const EXPEDITION_CHANNEL_LEVELS: Readonly<Record<string, ExpeditionLevel>> = Object.freeze({
  [EXPEDITION_CHANNELS.pause]: 'read',
  [EXPEDITION_CHANNELS.remove]: 'read',
  [EXPEDITION_CHANNELS.save]: 'read',
  [EXPEDITION_CHANNELS.status]: 'read',
  [EXPEDITION_CHANNELS.test]: 'read',
  // Slice 21: the session dialog. Accepting a session changes nothing on the workbench: the level stays the upper
  // limit of what the agent then does, checked for each of its requests.
  [EXPEDITION_SESSION_CHANNELS.answer]: 'read',
  [EXPEDITION_SESSION_CHANNELS.pending]: 'read',
  // Slice 22: the chats that have a session, for the label by the chat input.
  [EXPEDITION_SESSION_CHANNELS.sessions]: 'read',
  // Slice 26: the Trash row of Settings › Expedition. Listing only reads; Restore and "Empty trash" change the
  // workbench, so they need `full`.
  [EXPEDITION_TRASH_CHANNELS.empty]: 'full',
  [EXPEDITION_TRASH_CHANNELS.list]: 'read',
  [EXPEDITION_TRASH_CHANNELS.restore]: 'full',
  // Slice 30: the job dialog. Its Submit creates a job and starts a run on the workbench, so it needs `full`; the
  // list of open requests only reads.
  [EXPEDITION_SUBMIT_CHANNELS.answer]: 'full',
  [EXPEDITION_SUBMIT_CHANNELS.pending]: 'read',
  // Slice 44: which of the window's chats used Expedition, for their model pickers. Names only.
  [EXPEDITION_VIEW_CHANNELS.chats]: 'read',
  // Slice 35: the Expedition page. The overview, a project's jobs and a run's output only read; Stop stops a run on
  // the workbench, so it needs `full`, and the page shows no Stop under `read`.
  [EXPEDITION_VIEW_CHANNELS.jobs]: 'read',
  [EXPEDITION_VIEW_CHANNELS.output]: 'read',
  [EXPEDITION_VIEW_CHANNELS.overview]: 'read',
  [EXPEDITION_VIEW_CHANNELS.stop]: 'full',
  // Slice 36: End of a chat's session changes nothing on the workbench.
  [EXPEDITION_VIEW_CHANNELS.end]: 'read'
})

/** Whether a role at `level` may do what needs `needs`: `full` may do all, `read` only what needs `read`. */
export const expeditionLevelAllows = (level: ExpeditionLevel, needs: ExpeditionLevel | undefined): boolean =>
  needs === 'read' || level === 'full'

/** The role's level under a snapshot (`read` when the config's section is one Athena refuses). */
export function expeditionLevelOf(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): ExpeditionLevel {
  return expeditionConfig(snapshot)?.level ?? EXPEDITION_DEFAULT_LEVEL
}

/** What a refusal is recorded under: the agent's tool (`expedition_*`) or the window's channel. */
export type ExpeditionRefusedId = `athena:expedition:${string}` | `expedition_${string}`

export type ExpeditionRefusalRecorder = HpcRefusalRecorder<ExpeditionRefusedId>

/** The HPC's recorder (hpc-refusal-record.ts), with surface `expedition`. */
export const expeditionRefusalRecorder = (
  options: Omit<HpcRefusalRecorderOptions, 'surface'>
): ExpeditionRefusalRecorder => hpcRefusalRecorder<ExpeditionRefusedId>({ ...options, surface: 'expedition' })

/** Thrown to the window for a call its role's level does not allow: the message is the fixed text. */
export class ExpeditionLevelRefused extends Error {
  readonly code = 'level_not_allowed'

  constructor() {
    super(EXPEDITION_LEVEL_REFUSED_TEXT)
  }
}
