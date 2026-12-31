/**
 * The address of a project's page (F39 slice 03): `/folder?id=<project>&tab=<tab>`. Without `tab` it is the Overview.
 * `&item=<ticket>` is a ticket's page (slice 01); `tab` is then the tab it was opened from.
 *
 * The app remembers which page was open without what is after the "?", so the page itself keeps the project and the
 * tab, and a start on `/folder` opens them again.
 */

import { useEffect } from 'react'
import { useSearchParams } from 'react-router'

import { persistentAtom } from '@/lib/persisted'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'

/** The tab that has no name in the address. */
export const FIRST_TAB = 'overview'
export const BACKLOG_TAB = 'backlog'
export const CHATS_TAB_ID = 'chats'

export const projectPagePath = (projectId: string, tab: string = FIRST_TAB): string =>
  `${FOLDER_PAGE_ROUTE}?${new URLSearchParams(pageParams(projectId, tab))}`

export const pageParams = (id: string, tab: string): Record<string, string> => (tab === FIRST_TAB ? { id } : { id, tab })

interface OpenPage {
  id: string
  tab: string
}

export const LAST_PAGE_KEY = 'athena.desktop.projects.page'

export const $lastPage = persistentAtom<null | OpenPage>(LAST_PAGE_KEY, null, {
  decode: raw => {
    const page = JSON.parse(raw) as null | Partial<OpenPage>

    return typeof page?.id === 'string' && typeof page.tab === 'string' ? { id: page.id, tab: page.tab } : null
  },
  encode: value => JSON.stringify(value)
})

/** Keep the open page while `on`, and go to the kept one when the address names no project. */
export function useLastPage(on: boolean): void {
  const [params, setParams] = useSearchParams()
  const id = params.get('id')
  const tab = params.get('tab') ?? FIRST_TAB

  useEffect(() => {
    if (!on) {
      return
    }

    const last = $lastPage.get()

    if (id) {
      if (last?.id !== id || last.tab !== tab) {
        $lastPage.set({ id, tab })
      }
    } else if (last) {
      setParams(pageParams(last.id, last.tab), { replace: true })
    }
  }, [id, on, setParams, tab])
}
