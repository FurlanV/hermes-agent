/**
 * The tabs of a project (F39 slice 03), in the order they are shown.
 *
 * A slice that adds a tab adds one entry to `PROJECT_TABS`, and puts the tab in a file of its own. A tab that has
 * nothing to show yet has no entry; the board is there while its row is on. `Page` is there only while its tab is open; the project's name and the tabs above
 * it, the way into it by its address (`tab=<id>`) and its place in the memory of a restart come by themselves.
 */

import { useStore } from '@nanostores/react'
import type { ComponentType } from 'react'

import type { FolderFileInfo, FolderFilesView } from '../folders/files'

import { BACKLOG_TAB, BOARD_TAB, CHATS_TAB_ID, FIRST_TAB } from './address'
import { BacklogTab } from './backlog'
import { BoardTab } from './board'
import { ChatCount, ChatsTab } from './chats'
import { COMPUTE_TAB, ComputeTab } from './compute'
import { FilesTab } from './files'
import { $projectBoardOn } from './gate'
import { OverviewTab } from './overview'
import { SuggestionCount } from './suggestions'

export interface ProjectTabProps {
  /** Ask, then delete a file of the project. */
  onRemoveFile: (file: FolderFileInfo) => void
  projectId: string
  /** The project's folder and its files. Null while they are read, and while the folder is missing: the page says so
   *  above the tab. */
  view: FolderFilesView | null
}

export interface ProjectTab {
  /** Quiet words after the name, such as "4". */
  Count?: ComponentType<{ projectId: string }>
  id: string
  label: string
  /** It is there while row F39f is on. */
  ofBoard?: true
  Page: ComponentType<ProjectTabProps>
}

// Each part is named inside a function: the files of the tabs and this one import each other through the page.
export const PROJECT_TABS: readonly ProjectTab[] = [
  { id: FIRST_TAB, label: 'Overview', Page: props => <OverviewTab {...props} /> },
  { id: BOARD_TAB, label: 'Board', ofBoard: true, Page: props => <BoardTab {...props} /> },
  {
    Count: props => <SuggestionCount {...props} />,
    id: BACKLOG_TAB,
    label: 'Backlog',
    Page: props => <BacklogTab {...props} />
  },
  {
    Count: props => <ChatCount {...props} />,
    id: CHATS_TAB_ID,
    label: 'Chats',
    Page: props => <ChatsTab {...props} />
  },
  { id: COMPUTE_TAB, label: 'Compute', Page: props => <ComputeTab {...props} /> },
  { id: 'files', label: 'Files', Page: props => <FilesTab {...props} /> }
]

/** The tabs whose row is on. */
export function useProjectTabs(): readonly ProjectTab[] {
  const board = useStore($projectBoardOn)

  return PROJECT_TABS.filter(({ ofBoard }) => board || !ofBoard)
}

/** The tab of an address. One that is not there, such as a tab whose row is off now, is the first. */
export function useProjectTab(id: null | string): ProjectTab {
  const tabs = useProjectTabs()

  return tabs.find(tab => tab.id === id) ?? tabs[0]!
}
