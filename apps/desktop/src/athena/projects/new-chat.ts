/** "New chat" on a project's page (F39 slice 03): a chat in the project's folder. Without the folder the user is told. */

import { requestStartWorkSession } from '@/store/projects'

import { folderGone } from '../folders/folder-gone'

export async function newProjectChat(path: null | string | undefined): Promise<void> {
  if (path && !(await folderGone(path))) {
    requestStartWorkSession(path)
  }
}
