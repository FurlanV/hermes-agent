/**
 * F18, project folders: what upstream's `ChatSidebar` (`app/chat/sidebar/index.tsx`) asks, in one hook and one call,
 * so that file does not grow.
 *
 * - `useFolderSidebar(t.sidebar)`: `s`, the sidebar's words, with "folder" for projects while Athena's folders are on
 *   (`useFolderSidebarText`, slice 08).
 * - `enterFolder(id)`: upstream's `enterProject`, then the folder page of a managed folder (`openFolderPage`, slice
 *   08). A project made from an existing disk folder, and every project while Athena's folders are off, only enter.
 */

import type { Translations } from '@/i18n/types'
import { enterProject } from '@/store/projects'

import { useFolderSidebarText } from './folder-menu'
import { openFolderPage } from './folder-page'

/** Upstream's project enter, then the folder's page in the main area when it is a managed folder. */
export function enterFolder(id: string): void {
  enterProject(id)
  void openFolderPage(id)
}

/** The sidebar's words, with Athena's folders. */
export function useFolderSidebar(sidebar: Translations['sidebar']) {
  return { s: useFolderSidebarText(sidebar) }
}
