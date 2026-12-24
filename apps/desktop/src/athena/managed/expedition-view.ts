/**
 * What the Expedition page asks main (F28 slice 35, `window.athenaDesktop.expeditionView`,
 * electron/athena/expedition-view.ts), and how often.
 *
 * - The overview across the user's projects, one project's jobs and runs, one run's output, and Stop. Each sends a
 *   project's id, or a run's three ids, and nothing else. Slice 36: End of a chat's session, which sends the chat's id.
 *   What comes back is for the section that asked: only the overview is kept in a store (`$expeditionOverview`, F37
 *   slice 22), and a run's output never leaves the window.
 * - They are the user's own: they work while the agent's Expedition access is paused, and open no card.
 * - `useExpeditionPageReads` reads again once a minute while the page is open and the window is visible, and when the
 *   window shows again after a read was due (as the HPC page's Jobs section does).
 * - `$expeditionLevel` is the role's level from the verified config (`read` when it names none): under `read` the page
 *   shows no Stop. Main refuses it anyway.
 */

import { atom, computed } from 'nanostores'
import { useEffect, useRef } from 'react'

import { expeditionConfig, type ExpeditionLevel } from '../../../electron/athena/expedition-config'
import type {
  AthenaExpeditionViewApi,
  ExpeditionViewEndResult,
  ExpeditionViewJobsResult,
  ExpeditionViewOutputResult,
  ExpeditionViewOverviewResult,
  ExpeditionViewRun,
  ExpeditionViewStopResult
} from '../../../electron/athena/expedition-view-types'

import { $clientConfig } from './client-config'

export type {
  ExpeditionViewEndResult,
  ExpeditionViewJobsResult,
  ExpeditionViewOutputResult,
  ExpeditionViewOverviewResult,
  ExpeditionViewRun,
  ExpeditionViewStopResult
}

/** How often the page reads again while it is open and the window is visible. */
export const EXPEDITION_PAGE_PACE_MS = 60_000

/** The role's level for Expedition (`read` when the config names none, or names a section Athena refuses). */
export const $expeditionLevel = computed($clientConfig, (snapshot): ExpeditionLevel =>
  snapshot ? (expeditionConfig(snapshot)?.level ?? 'read') : 'read'
)

const viewApi = (): AthenaExpeditionViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionView?: AthenaExpeditionViewApi } }).athenaDesktop?.expeditionView

/** Ask main; null when it did not answer (refused, or no Electron). */
async function asked<T>(call: (api: AthenaExpeditionViewApi) => Promise<T> | undefined): Promise<null | T> {
  const api = viewApi()

  if (!api) {
    return null
  }

  try {
    return (await call(api)) ?? null
  } catch {
    return null
  }
}

/** The last overview read, by the page or for the left panel's count (F37 slice 22); null before the first. */
export const $expeditionOverview = atom<Extract<ExpeditionViewOverviewResult, { status: 'overview' }> | null>(null)

/** The overview across the user's projects; `refresh` reads anew instead of what main kept for a minute. */
export async function readExpeditionOverview(refresh = false): Promise<ExpeditionViewOverviewResult | null> {
  const result = await asked(api => api.overview?.(refresh ? { refresh: true } : undefined))

  if (result?.status === 'overview') {
    $expeditionOverview.set(result)
  }

  return result
}

/** One project's jobs and their latest runs. */
export const readExpeditionJobs = (projectId: string): Promise<ExpeditionViewJobsResult | null> =>
  asked(api => api.jobs?.(projectId))

/** The last run the user asked about, as main answered: the job's card in a chat takes its state from it (F37 slice 20). */
export const $expeditionRunRead = atom<{
  result: Extract<ExpeditionViewOutputResult, { status: 'run' }>
  run: ExpeditionViewRun
} | null>(null)

/** One run: its state, why it failed, and the end of its output for a run of a job Athena created. */
export async function readExpeditionOutput(run: ExpeditionViewRun): Promise<ExpeditionViewOutputResult | null> {
  const result = await asked(api => api.output?.(run))

  if (result?.status === 'run') {
    $expeditionRunRead.set({ result, run })
  }

  return result
}

/** Bumped when what the page shows changed by the user's own act (a Stop): every section reads again at once. */
export const $expeditionPageChanged = atom(0)

/**
 * Stop one of the user's runs: the user's own act, with no card. Null when main did not answer or refused it. Once it
 * stopped, the page's sections read again (main forgot the overview it kept).
 */
export async function stopExpeditionRun(run: ExpeditionViewRun): Promise<ExpeditionViewStopResult | null> {
  const result = await asked(api => api.stop?.(run))

  if (result?.status === 'stopped') {
    $expeditionPageChanged.set($expeditionPageChanged.get() + 1)
  }

  return result
}

/** Slice 36: end a chat's session (null: the Profile's). Null when main did not answer. */
export const endExpeditionChat = (chat: null | string): Promise<ExpeditionViewEndResult | null> =>
  asked(api => api.end?.(chat))

/**
 * Call `read` now (while `enabled`), again every `EXPEDITION_PAGE_PACE_MS` while the window is visible, when it shows
 * again after a read was due, when `key` changes (another project), and when the user changed something from the page
 * (`$expeditionPageChanged`). Nothing is read while the window is hidden or `enabled` is false.
 */
export function useExpeditionPageReads(
  read: () => void,
  enabled: boolean,
  key = '',
  paceMs = EXPEDITION_PAGE_PACE_MS
): void {
  const latest = useRef(read)
  latest.current = read

  useEffect(() => {
    if (!enabled) {
      return
    }

    let last = 0
    let timer: null | ReturnType<typeof setInterval> = null

    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

    const readNow = () => {
      last = Date.now()
      latest.current()
    }

    const follow = () => {
      if (visible()) {
        if (Date.now() - last >= paceMs) {
          readNow()
        }

        timer ??= setInterval(() => {
          if (visible()) {
            readNow()
          }
        }, paceMs)
      } else if (timer) {
        clearInterval(timer)
        timer = null
      }
    }

    follow()
    document.addEventListener('visibilitychange', follow)

    const offChanged = $expeditionPageChanged.listen(() => {
      if (visible()) {
        readNow()
      }
    })

    return () => {
      offChanged()
      document.removeEventListener('visibilitychange', follow)

      if (timer) {
        clearInterval(timer)
      }
    }
  }, [enabled, key, paceMs])
}
