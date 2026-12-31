/**
 * The tabs of a project (F39 slice 03), in the order they are shown.
 *
 * A slice that adds a tab adds one entry to `PROJECT_TABS`, and puts the tab in a file of its own. A tab that has
 * nothing to show yet has no entry. `Page` is there only while its tab is open; the project's name and the tabs above
 * it, the way into it by its address (`tab=<id>`) and its place in the memory of a restart come by themselves.
 */

import type { ComponentType } from 'react'

import type { FolderFileInfo, FolderFilesView } from '../folders/files'

import { BACKLOG_TAB, CHATS_TAB_ID, FIRST_TAB } from './address'
import { BacklogTab } from './backlog'
import { ChatCount, ChatsTab } from './chats'
import { FilesTab } from './files'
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
  Page: ComponentType<ProjectTabProps>
}

// Each part is named inside a function: the files of the tabs and this one import each other through the page.
export const PROJECT_TABS: readonly ProjectTab[] = [
  { id: FIRST_TAB, label: 'Overview', Page: props => <OverviewTab {...props} /> },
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
  { id: 'files', label: 'Files', Page: props => <FilesTab {...props} /> }
]

/** The tab of an address. One that is not there, such as a tab whose row is off now, is the first. */
export const projectTab = (id: null | string): ProjectTab => PROJECT_TABS.find(tab => tab.id === id) ?? PROJECT_TABS[0]!
