/**
 * The agent's sessions on the HPC cluster, in the renderer (F20 slice 08): one list for the sessions panel of the
 * HPC page and the chat's chip.
 *
 * - `$hpcSessionsView` is the renderer's copy of main's list (`window.athenaDesktop.hpcView.sessions`,
 *   electron/athena/hpc-view-types.ts): the chats that hold a session, and what each is running. Main is the
 *   authority, and sends the list again after each change. It stays empty while row F19 or F20 is off, in a stock
 *   build and outside Electron.
 * - `interruptHpcChat`, `endHpcChat` and `editHpcChat` are the user's acts on one chat's session. Each sends the
 *   chat's id (hermes's stored session id; null for the Profile's shell) and nothing else. They work while the
 *   agent's access is paused.
 */

import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'

import type {
  AthenaHpcViewApi,
  HpcViewCommand,
  HpcViewSession,
  HpcViewSessionActionResult,
  HpcViewSessionEndResult
} from '../../../electron/athena/hpc-view-types'

import { $hpcClusterOn } from './hpc-cluster'
import { $hpcViewOn } from './hpc-connection'

export type { HpcViewCommand, HpcViewSession, HpcViewSessionActionResult, HpcViewSessionEndResult }

/** The chats that hold a session on the cluster (or a proposal that waits, or a running command), as main says. */
export const $hpcSessionsView = atom<readonly HpcViewSession[]>([])

/** Whether the list is followed: rows F19 and F20 on in the Athena build. */
const $on = computed([$hpcViewOn, $hpcClusterOn], (view, cluster) => view && cluster)

const viewApi = (): AthenaHpcViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcView?: AthenaHpcViewApi } }).athenaDesktop?.hpcView

const isSession = (value: unknown): value is HpcViewSession =>
  Boolean(value) &&
  typeof value === 'object' &&
  ((value as HpcViewSession).chat === null || typeof (value as HpcViewSession).chat === 'string') &&
  typeof (value as HpcViewSession).dialogOpen === 'boolean'

function setSessions(value: unknown): void {
  // A list that arrives after a row went off is not kept.
  $hpcSessionsView.set($on.get() && Array.isArray(value) ? value.filter(isSession) : [])
}

// ── Selectors ───────────────────────────────────────────────────────────────

/** The entry of one chat, by hermes's id of the chat; null when the chat holds nothing on the cluster. */
export function hpcSessionOfChat(
  sessions: readonly HpcViewSession[],
  chat: null | string | undefined
): HpcViewSession | null {
  return chat ? (sessions.find(session => session.chat === chat) ?? null) : null
}

/** This chat's session on the cluster, kept up to date (the chat's chip, slice 10). */
export function useHpcChatSession(chat: null | string | undefined): HpcViewSession | null {
  return hpcSessionOfChat(useStore($hpcSessionsView), chat)
}

// ── The user's acts ─────────────────────────────────────────────────────────

/** Have main do one act. Null when main did not answer (a row is off, outside Electron). */
async function act<T>(run: (api: AthenaHpcViewApi) => Promise<T>): Promise<null | T> {
  const api = viewApi()

  if (!api || !$on.get()) {
    return null
  }

  try {
    return await run(api)
  } catch {
    return null
  }
}

/** Stop the command a chat is running. The agent is told the user stopped it. */
export const interruptHpcChat = (chat: null | string): Promise<HpcViewSessionActionResult | null> =>
  act(api => api.interrupt(chat))

/** End a chat's session: its command is stopped and its shell on the cluster is reset. */
export const endHpcChat = (chat: null | string): Promise<HpcViewSessionEndResult | null> => act(api => api.end(chat))

/** Open the session dialog with the chat's session, to change it. */
export const editHpcChat = (chat: null | string): Promise<HpcViewSessionActionResult | null> =>
  act(api => api.edit(chat))

// ── Following main ──────────────────────────────────────────────────────────

/**
 * Follow main's list: read it once each time the rows come on, then take what main sends. Called once at boot.
 * Returns the unsubscribe; a no-op without the bridge (outside Electron).
 */
export function connectHpcView(): () => void {
  const api = viewApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setSessions)

  // The channels answer only while the rows are on: ask each time they come on (sessions may be there already, from
  // before this window was), forget when one goes.
  const offOn = $on.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.sessions())
        .then(setSessions, () => {})
    } else {
      $hpcSessionsView.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
