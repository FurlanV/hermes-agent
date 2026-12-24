/**
 * F18: what "with row F18 off the left panel and the new-chat actions are upstream's" means, as checks.
 *
 * `upstream-when-off.test.tsx` runs every check here in each build where Athena's folders are off: the Athena build
 * with row F18 off, a stock build, and no client-config snapshot at all. Each later F18 slice that changes the left
 * panel or a new-chat action adds a check here that its change is absent then (for instance, that the create dialog
 * still asks for a folder), so the test grows without being edited.
 *
 * A check runs after `resetSidebarView()` on a fresh render; it throws (an `expect`) when the Desktop is not
 * upstream's.
 */

import { fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect } from 'vitest'

import { ProjectDialog } from '@/app/chat/sidebar/project-dialog'
import { ProjectOverviewRow } from '@/app/chat/sidebar/projects/overview-row'
import { ProjectMenu } from '@/app/chat/sidebar/projects/project-menu'
import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { SidebarBlankState } from '@/app/chat/sidebar/section-states'
import { contributedRoutes } from '@/app/routes'
import { TRANSLATIONS } from '@/i18n'
import { $sidebarGrouping, cycleSidebarGrouping, setSidebarGrouping, SIDEBAR_GROUPING_ORDER } from '@/store/layout'
import { $projectDialog, openProjectCreate } from '@/store/projects'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'

import { FOLDER_TEXT } from './folder-create-dialog'
import { useFolderNewChatGuard } from './folder-gone'
import { FolderInstructions } from './folder-instructions'
import { FOLDER_MENU_TEXT, useFolderSidebarText } from './folder-menu'
import { FolderPage, folderPagePath, installFolderPages, openFolderPage } from './folder-page'
import { athenaFoldersActive } from './gate'
import { FoldersLocationSetting } from './location-setting'
import { folderErrorCopy, moveTextNow, useFolderI18n } from './move-words'
import { $managedFolders } from './store'

const en = TRANSLATIONS.en.sidebar

// A folder Athena made, as the managed-folders cache would know it: every check below must still be upstream's.
const MANAGED_ID = 'p_0a1b2c3d'
const MANAGED_PATH = '/Users/someone/Documents/Athena/Lab'

const managedNode = {
  color: null,
  icon: null,
  id: MANAGED_ID,
  isAuto: false,
  label: 'Lab',
  path: MANAGED_PATH,
  previewSessions: [],
  repos: [],
  sessionCount: 0
} as unknown as SidebarProjectTree

/** Run `check` with the folder above in the managed-folders cache. */
async function withManagedFolder(check: () => Promise<void> | void): Promise<void> {
  $managedFolders.set(
    new Map([
      [MANAGED_ID, { created_at: 1, location: '~/Documents/Athena', path: MANAGED_PATH, project_id: MANAGED_ID }]
    ])
  )

  try {
    await check()
  } finally {
    $managedFolders.set(new Map())
  }
}

export interface UpstreamCheck {
  name: string
  run: () => Promise<void> | void
}

export const UPSTREAM_WHEN_OFF_CHECKS: UpstreamCheck[] = [
  {
    name: "Athena's folders are not active",
    run: () => expect(athenaFoldersActive()).toBe(false)
  },
  {
    name: 'the left panel groups by date until the user picks another grouping, and every grouping is on offer',
    run: () => {
      expect($sidebarGrouping.get()).toBe('date')

      const seen = SIDEBAR_GROUPING_ORDER.map(() => {
        cycleSidebarGrouping()

        return $sidebarGrouping.get()
      })

      expect(new Set(seen)).toEqual(new Set(SIDEBAR_GROUPING_ORDER))
      setSidebarGrouping('project')
      expect($sidebarGrouping.get()).toBe('project')
    }
  },
  {
    name: 'the blank left panel offers "New project"',
    run: () => {
      render(<SidebarBlankState onNewProject={() => {}} />)
      expect(screen.getByRole('button', { name: en.projects.newButton })).toBeTruthy()
    }
  },
  {
    name: '"New project" opens the create dialog, which asks for a name and folders',
    run: () => {
      openProjectCreate()
      expect($projectDialog.get()).toEqual({ mode: 'create' })
      render(<ProjectDialog />)
      expect(screen.getByText(en.projects.createDesc)).toBeTruthy()
      expect(screen.getByPlaceholderText(en.projects.namePlaceholder)).toBeTruthy()
      expect(screen.getByText(en.projects.foldersLabel)).toBeTruthy()
      expect(screen.getByRole('button', { name: en.projects.addFolder })).toBeTruthy()
    }
  },
  {
    // Slice 05: Athena's name-only "New folder" dialog and its "Use an existing folder" are not offered.
    name: 'the create dialog is not the name-only folder dialog',
    run: () => {
      openProjectCreate()
      render(<ProjectDialog />)
      expect(screen.queryByText(FOLDER_TEXT.title)).toBeNull()
      expect(screen.queryByRole('button', { name: FOLDER_TEXT.existing })).toBeNull()
    }
  },
  {
    // Slice 07: Settings › Sessions has no "Where folders are kept".
    name: 'Settings has no "Where folders are kept"',
    run: () => {
      const { container } = render(<FoldersLocationSetting />)

      expect(container.innerHTML).toBe('')
    }
  },
  {
    // Slice 08: opening a project shows no folder page, and the app has no folder page route.
    name: 'opening a folder shows no folder page',
    run: () =>
      withManagedFolder(async () => {
        expect(await openFolderPage(MANAGED_ID)).toBe(false)

        const uninstall = installFolderPages()

        expect(contributedRoutes().map(route => route.path)).not.toContain(FOLDER_PAGE_ROUTE)
        uninstall()

        const { container } = render(
          <MemoryRouter initialEntries={[folderPagePath(MANAGED_ID)]}>
            <FolderPage />
          </MemoryRouter>
        )

        expect(container.innerHTML).toBe('')
      })
  },
  {
    // Slices 08 and 13: the project menu has no "Add files…", and its delete is upstream's confirm.
    name: 'the project menu has no "Add files…" and its delete asks nothing about files and chats',
    run: () =>
      withManagedFolder(async () => {
        stubResizeObserver()
        stubMenuDomApis()
        render(
          <MemoryRouter>
            <ProjectMenu isActive={false} project={managedNode} />
          </MemoryRouter>
        )

        const trigger = screen.getByRole('button', { name: en.projects.menu })

        fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
        fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
        fireEvent.click(trigger)
        fireEvent.click(await screen.findByRole('menuitem', { name: `${en.projects.menuDelete}…` }))

        const dialog = await screen.findByRole('dialog')

        expect(within(dialog).queryByRole('checkbox')).toBeNull()
        expect(dialog.textContent).toContain(en.projects.deleteConfirm)
        expect(screen.queryByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })).toBeNull()
      })
  },
  {
    // Slice 09: a project's row takes no dropped files.
    name: 'a project row takes no dropped files',
    run: () =>
      withManagedFolder(() => {
        const { container } = render(
          <MemoryRouter>
            <ProjectOverviewRow project={managedNode} />
          </MemoryRouter>
        )

        const row = container.querySelector(`[data-sessions-project="${MANAGED_ID}"]`) as HTMLElement
        const drag = { dropEffect: 'none', files: [], getData: () => '', types: ['Files'] }

        fireEvent.dragEnter(row, { dataTransfer: drag })
        fireEvent.dragOver(row, { dataTransfer: drag })
        expect(row.getAttribute('data-athena-file-drop')).toBeNull()
        expect(drag.dropEffect).toBe('none')
      })
  },
  {
    // Slice 08: the left panel's words for projects are upstream's.
    name: 'the left panel says "project"',
    run: () => expect(renderHook(() => useFolderSidebarText(en)).result.current).toBe(en)
  },
  {
    // Slice 30: a new chat in a folder starts as upstream's (no check of its disk folder first).
    name: 'new-chat actions in a folder are upstream’s',
    run: () =>
      withManagedFolder(() => {
        const start = () => {}

        const split = () => {}
        const guarded = renderHook(() => useFolderNewChatGuard(start, split)).result.current

        expect(guarded.onNewSessionInWorkspace).toBe(start)
        expect(guarded.onNewSessionSplit).toBe(split)
      })
  },
  {
    // Slice 11: no instructions field for a folder.
    name: 'a folder has no instructions field',
    run: () =>
      withManagedFolder(() => {
        const { container } = render(<FolderInstructions projectId={MANAGED_ID} />)

        expect(container.innerHTML).toBe('')
      })
  },
  {
    // Slice 32: moving a chat keeps upstream's words ("Move to project"), also on the gone-folder card.
    name: 'moving a chat says "project"',
    run: () => {
      const { t } = renderHook(() => useFolderI18n()).result.current
      const card = TRANSLATIONS.en.assistant.thread.errorCodes.workspace_unavailable

      expect(t.sidebar.projects.moveToProject).toBe(en.projects.moveToProject)
      expect(t.sidebar.projects.moveNoProjects).toBe(en.projects.moveNoProjects)
      expect(moveTextNow('moveNoFolder')).toBe(en.projects.moveNoFolder)
      expect(folderErrorCopy('workspace_unavailable', card)).toBe(card)
    }
  }
]
