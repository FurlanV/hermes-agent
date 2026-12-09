/**
 * Test fixture for F18's left-panel tests (slices 08, 09, 13, 30): a managed folder "Lab" and a project made from an
 * existing disk folder "Mine", a fake gateway that answers the folder RPCs, and helpers to open a project's menu,
 * render a project row and drag system files. Each test file mocks `@/store/gateway` itself (mocks are hoisted per
 * file) and hands its `activeGateway` mock to `answerFolderRpcs`.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { type Mock, vi } from 'vitest'

import { ProjectOverviewRow } from '@/app/chat/sidebar/projects/overview-row'
import { ProjectMenu } from '@/app/chat/sidebar/projects/project-menu'
import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { TRANSLATIONS } from '@/i18n'
import { clearNotifications } from '@/store/notifications'
import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projects, $projectTree } from '@/store/projects'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { $folderFiles } from './files'
import { $managedFolders } from './store'

export const en = TRANSLATIONS.en.sidebar

export const LAB_ID = 'p_0a1b2c3d'
export const LAB_PATH = '/Users/someone/Documents/Athena/Lab'
export const MINE_ID = 'p_99999999'
export const LAB_FOLDER = { created_at: 1, location: '~/Documents/Athena', path: LAB_PATH, project_id: LAB_ID }

function treeNode(id: string, label: string, path: string): SidebarProjectTree {
  return {
    color: null,
    icon: null,
    id,
    isAuto: false,
    label,
    path,
    previewSessions: [],
    repos: [],
    sessionCount: 0
  } as unknown as SidebarProjectTree
}

export const lab = treeNode(LAB_ID, 'Lab', LAB_PATH)
export const mine = treeNode(MINE_ID, 'Mine', '/Users/someone/code/mine')

export const projectInfo = (node: SidebarProjectTree) => ({
  archived: false,
  board_slug: null,
  color: null,
  created_at: 1,
  description: null,
  folders: [{ added_at: 1, is_primary: true, label: null, path: node.path }],
  icon: null,
  id: node.id,
  name: node.label,
  primary_path: node.path,
  slug: node.label.toLowerCase()
})

/** What the fake backend says about Lab's disk folder. */
export const folderDisk: { status: 'missing' | 'ok' } = { status: 'ok' }

type Request = Mock<(method: string, params?: Record<string, unknown>) => Promise<unknown>>

/** Answer the folder RPCs (and the project ones the stores ask) on the active gateway; returns the request mock. */
export function answerFolderRpcs(activeGateway: Mock): Request {
  const request: Request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'folders.list') {
      return { folders: [LAB_FOLDER] }
    }

    if (method === 'folders.files.list') {
      return { files: [], folder: LAB_FOLDER, status: folderDisk.status }
    }

    if (method === 'folders.files.add') {
      const files = ((params?.paths as string[]) ?? []).map(p => ({ modified: 1, name: p, path: p, size: 1 }))

      return { added: files, failed: [], files, folder: LAB_FOLDER, status: 'ok' }
    }

    if (method === 'projects.project_sessions') {
      const sessions = [
        { id: 'chat-1', title: 'a' },
        { id: 'chat-2', title: 'b' }
      ]

      return { project: { ...lab, repos: [{ groups: [{ id: 'g', sessions }], id: LAB_PATH, path: LAB_PATH }] } }
    }

    if (method === 'projects.delete' || method === 'folders.delete') {
      return {
        active_id: null,
        deleted: LAB_ID,
        deleted_sessions: [],
        projects: [projectInfo(mine)],
        removed_path: null
      }
    }

    return { active_id: null, projects: [lab, mine], scoped_session_ids: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request })

  return request
}

/** The stores as the left panel has them: Lab (managed) and Mine (an existing disk folder). */
export function resetFolderTree(): void {
  stubResizeObserver()
  stubMenuDomApis()
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([projectInfo(lab), projectInfo(mine)] as never)
  $projectTree.set([lab, mine])
  $managedFolders.set(new Map([[LAB_ID, LAB_FOLDER]]))
  $folderFiles.set({})
  folderDisk.status = 'ok'
  clearNotifications()
}

/** Render upstream's project menu (kebab) for `project` and open it. */
export function openProjectMenu(project: SidebarProjectTree): void {
  render(
    <MemoryRouter>
      <ProjectMenu isActive={false} project={project} />
    </MemoryRouter>
  )

  const trigger = screen.getByRole('button', { name: en.projects.menu })

  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.click(trigger)
}

/** Render upstream's overview row for `project`; returns its wrapper (the drop target). */
export function renderProjectRow(project: SidebarProjectTree): HTMLElement {
  const { container } = render(
    <MemoryRouter>
      <ProjectOverviewRow project={project} />
    </MemoryRouter>
  )

  return container.querySelector(`[data-sessions-project="${project.id}"]`) as HTMLElement
}

/** Let the preload's `getPathForFile` answer the paths `fileDrag` gives its files, as Electron's `webUtils` does. */
export function installPathForFile(): void {
  ;(window as { hermesDesktop?: unknown }).hermesDesktop = {
    ...(window as { hermesDesktop?: object }).hermesDesktop,
    getPathForFile: (file: File & { testPath?: string }) => file.testPath ?? ''
  }
}

/** A drag of system files (or directories) at `paths`. */
export function fileDrag(paths: string[]) {
  const files = paths.map(path => Object.assign(new File(['x'], path.split('/').pop()!), { testPath: path }))

  return {
    dropEffect: 'none',
    files: Object.assign(files, { item: (i: number) => files[i] }),
    getData: () => '',
    types: ['Files']
  }
}
