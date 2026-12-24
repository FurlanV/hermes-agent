/**
 * F18, project folders: what upstream's `ChatSidebar` (`app/chat/sidebar/index.tsx`) asks, in one hook and one call,
 * so that file does not grow.
 *
 * - `useFolderSidebar(t.sidebar, …)`: `s`, the sidebar's words, with "folder" for projects while Athena's folders are
 *   on (`useFolderSidebarText`, slice 08); `newChat`, the project tree's new-chat handlers, which start no chat in a
 *   managed folder whose disk folder is gone (`useFolderNewChatGuard`, slice 30).
 * - `enterFolder(id)`: upstream's `enterProject`, then the folder page of a managed folder (`openFolderPage`, slice
 *   08). A project made from an existing disk folder, and every project while Athena's folders are off, only enter.
 */

import type { NewSessionSplitHandler } from '@/app/chat/new-session-drag'
import type { Translations } from '@/i18n/types'
import type { AgentProfileRoute } from '@/store/profile'
import { enterProject } from '@/store/projects'

import { useFolderNewChatGuard } from './folder-gone'
import { useFolderSidebarText } from './folder-menu'
import { openFolderPage } from './folder-page'

/** Upstream's project enter, then the folder's page in the main area when it is a managed folder. */
export function enterFolder(id: string): void {
  enterProject(id)
  void openFolderPage(id)
}

/** The sidebar's words and new-chat handlers, with Athena's folders. */
export function useFolderSidebar(
  sidebar: Translations['sidebar'],
  start: (path: null | string, owner?: AgentProfileRoute) => void,
  split: NewSessionSplitHandler
) {
  return { newChat: useFolderNewChatGuard(start, split), s: useFolderSidebarText(sidebar) }
}
