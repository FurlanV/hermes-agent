/**
 * F37 slice 28: the overview in the menu of a project's page: pause or resume Athena's updates, and have it read the
 * chats from before once. Only that menu has them (`OverviewMenu` is around it): the row in the left panel shows no
 * overview that they could be about.
 */

import { useStore } from '@nanostores/react'
import { createContext, useContext } from 'react'

import type { ActionItemSpec } from '@/components/ui/actions-menu'
import { confirm } from '@/store/confirm'
import { notifyError } from '@/store/notifications'

import { $overviewOn, $projectOverviews, pauseOverview, readEarlierChats } from './overview'
import { OVERVIEW_TEXT } from './overview-text'

export const OverviewMenu = createContext(false)

/** The menu is as wide as its longest item where it has these (`look/project.css`). */
const words = (text: string) => <span data-slot="athena-overview-menu-item">{text}</span>

const failed = (error: unknown) => void notifyError(error, OVERVIEW_TEXT.notDone)

async function askToReadEarlier(projectId: string, chats: number): Promise<void> {
  const yes = await confirm({
    confirmLabel: OVERVIEW_TEXT.buildYes,
    description: OVERVIEW_TEXT.buildAsk(chats),
    title: OVERVIEW_TEXT.buildTitle
  })

  if (yes) {
    await readEarlierChats(projectId).catch(failed)
  }
}

export function useOverviewMenu(projectId: string): ActionItemSpec[] {
  const inPageMenu = useContext(OverviewMenu)
  const on = useStore($overviewOn)
  const writer = useStore($projectOverviews)[projectId]?.writer

  if (!inPageMenu || !on || !writer || writer.state === 'off') {
    return []
  }

  const paused = writer.state === 'paused'

  const items: ActionItemSpec[] = [
    {
      icon: paused ? 'play' : 'debug-pause',
      key: 'athena-overview-pause',
      label: words(paused ? OVERVIEW_TEXT.menuResume : OVERVIEW_TEXT.menuPause),
      onSelect: () => void pauseOverview(projectId, !paused).catch(failed)
    }
  ]

  if (writer.state === 'on' && writer.earlier_chats > 0) {
    items.push({
      disabled: writer.working,
      icon: 'history',
      key: 'athena-overview-earlier',
      label: words(OVERVIEW_TEXT.menuBuild),
      onSelect: () => void askToReadEarlier(projectId, writer.earlier_chats)
    })
  }

  return items
}
