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

import { render, screen } from '@testing-library/react'
import { expect } from 'vitest'

import { ProjectDialog } from '@/app/chat/sidebar/project-dialog'
import { SidebarBlankState } from '@/app/chat/sidebar/section-states'
import { TRANSLATIONS } from '@/i18n'
import { $sidebarGrouping, cycleSidebarGrouping, setSidebarGrouping, SIDEBAR_GROUPING_ORDER } from '@/store/layout'
import { $projectDialog, openProjectCreate } from '@/store/projects'

import { FOLDER_TEXT } from './folder-create-dialog'
import { athenaFoldersActive } from './gate'
import { FoldersLocationSetting } from './location-setting'

const en = TRANSLATIONS.en.sidebar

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
  }
]
