// Athena Expedition (F28 slice 14): the `status` operation of the Expedition socket (expedition-socket.ts), which is
// what the agent's `expedition_status` tool reports (athena `client/athena_expedition`, `tools.status`).
//
// The answer is one of five words, and the user name once connected: `{ status, username? }`. The plugin passes on
// only these words and `username`; anything else becomes its `bad_answer`.
//
// - `not_configured`: the signed client config names no workbench Athena can use (`ExpeditionState.baseUrl` null).
// - `no_key`: no key is held on this computer.
// - `key_refused`: the workbench refused the saved key (`key.refused`: a 401, or a key without the audience "API",
//   F28 decision 11). Athena keeps it and sends it no more until the user tests it or saves another.
// - `connected`: the last read or test passed, as the user the workbench named (`connection.state` `connected`).
// - `unreachable`: every other end of a read: off the VPN, a certificate, no answer, a page that is not the
//   workbench, a 403 or an error of the workbench. The settings page says which; the agent needs only that it
//   cannot work there now.
//
// Main's finer state is read in that order. Connected answers from what main knows, with no request. When nothing is
// known yet (a key saved and not read, a read under way) or the last read failed, the operation makes one status read
// now (`Expedition.readConnection`: a running read is waited for, one waiting for its backoff is made at once), then
// answers what it found. That read is the one the status bar's is (expedition-status.ts): a refusal marks the key, a
// failure is tried again on the backoff. With no usable key or no workbench nothing is sent.
//
// The answer is built here field by field: never the key, never `expiring` nor anything else of the user's key list,
// and nothing the workbench said but the user name. It never opens a dialog. Slice 21 adds the chat's accepted session
// (`session`: the project, its name, the user's permission and the largest job) and `session_dialog_open`, only when
// there is one.

import type { Expedition } from './expedition'
import { type ExpeditionAgentSessions, expeditionChatOf } from './expedition-agent-session'
import { EXPEDITION_REFUSING } from './expedition-status'
import type { ExpeditionState } from './expedition-types'
import type { HpcSocketOp } from './hpc-socket-types'

/** The five words of `expedition_status` (F28 design E), as the plugin knows them. */
export const EXPEDITION_STATUS_WORDS = ['not_configured', 'no_key', 'key_refused', 'unreachable', 'connected'] as const

export type ExpeditionStatusWord = (typeof EXPEDITION_STATUS_WORDS)[number]

/** The `result` of a `status` request. */
export type ExpeditionStatusResult =
  { status: Exclude<ExpeditionStatusWord, 'connected'> } | { status: 'connected'; username?: string }

/** The request's whole deadline: one read (30 s at most, expedition-http.ts) with room. */
export const EXPEDITION_STATUS_DEADLINE_MS = 45_000

/** The word main's state says by itself; null when only a read can tell (nothing known yet, or the last read failed). */
export function expeditionStatusOf(state: ExpeditionState): ExpeditionStatusResult | null {
  if (state.baseUrl === null) {
    return { status: 'not_configured' }
  }

  if (!state.key.saved) {
    return { status: 'no_key' }
  }

  if (state.key.refused) {
    return { status: 'key_refused' }
  }

  const connection = state.connection

  if (connection?.state === 'connected') {
    return connection.username ? { status: 'connected', username: connection.username } : { status: 'connected' }
  }

  if (connection?.state === 'unreachable' && EXPEDITION_REFUSING.has(connection.failure)) {
    return { status: 'key_refused' }
  }

  return null
}

/**
 * The `status` operation over `expedition`. Its argument `chat` names the chat whose session it reports (slice 21):
 * with `sessions`, an answer for a chat that has an accepted session also carries it (`session`), and one whose
 * session dialog waits says so (`session_dialog_open`); a chat with neither gets neither field.
 */
export function expeditionStatusOp(
  expedition: Pick<Expedition, 'readConnection' | 'state'>,
  sessions: null | Pick<ExpeditionAgentSessions, 'report'> = null
): HpcSocketOp {
  const withSession = (result: ExpeditionStatusResult, args: Record<string, unknown>): Record<string, unknown> =>
    sessions ? { ...result, ...sessions.report(expeditionChatOf(args)) } : result

  return {
    deadlineMs: EXPEDITION_STATUS_DEADLINE_MS,
    run: async args => {
      const known = expeditionStatusOf(expedition.state())

      if (known) {
        return withSession(known, args)
      }

      await expedition.readConnection()

      // A read that ended neither connected nor refused, or one another read replaced: not reachable now.
      return withSession(expeditionStatusOf(expedition.state()) ?? { status: 'unreachable' }, args)
    }
  }
}
