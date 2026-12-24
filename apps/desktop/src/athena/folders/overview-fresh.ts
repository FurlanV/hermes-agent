/**
 * Keeps the overview on a project's page up to date (F37 slice 28). Athena writes in it in the background and tells
 * nobody, so the page asks: when it opens, when the window gets focus, when a turn of one of the project's chats ends,
 * when lines were taken out with a deleted chat, and every 15 seconds, or every 4 while Athena reads. Not while the page
 * cannot be seen, while the user writes in the overview, or while a call of it is under way.
 */

import { JSON_RPC_METHOD_NOT_FOUND, JsonRpcGatewayError } from '@hermes/shared'
import { type RefObject, useCallback, useEffect, useState } from 'react'

import { $workingSessionIds } from '@/store/session-states'

import { $overviewsStale, refreshOverview } from './overview'
import { projectChatsStore } from './project-chats'

export const OVERVIEW_EVERY_MS = 15_000
export const OVERVIEW_WORKING_MS = 4_000

const unknownMethod = (error: unknown): boolean =>
  error instanceof JsonRpcGatewayError && error.code === JSON_RPC_METHOD_NOT_FOUND

interface FreshOverview {
  /** Row F37d. */
  on: boolean
  projectId: string
  section: RefObject<HTMLElement | null>
  /** Athena reads the project's chats now, or will soon. */
  working: boolean
  /** The user writes in the overview. */
  writing: boolean
}

export function useFreshOverview({ on, projectId, section, working, writing }: FreshOverview): void {
  // A backend without overviews is not asked again.
  const [known, setKnown] = useState(true)
  const asks = on && known
  // "today" is another word tomorrow.
  const [, setDay] = useState(() => new Date().toDateString())

  const load = useCallback(() => {
    setDay(new Date().toDateString())
    void refreshOverview(projectId).catch((error: unknown) => setKnown(!unknownMethod(error)))
  }, [projectId])

  useEffect(() => {
    if (asks) {
      load()
    }
  }, [asks, load])

  useEffect(() => {
    if (!asks || writing) {
      return
    }

    // Behind another tab the page is still there.
    const again = () => {
      if (document.visibilityState === 'visible' && section.current?.checkVisibility?.() !== false) {
        load()
      }
    }

    const chats = projectChatsStore(projectId)
    const timer = window.setInterval(again, working ? OVERVIEW_WORKING_MS : OVERVIEW_EVERY_MS)

    const offTurns = $workingSessionIds.listen((now, before) => {
      if (before.some(chat => !now.includes(chat) && chats.get()?.has(chat))) {
        again()
      }
    })

    const offStale = $overviewsStale.listen(again)

    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)

    return () => {
      window.clearInterval(timer)
      offTurns()
      offStale()
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [asks, load, projectId, section, working, writing])
}
