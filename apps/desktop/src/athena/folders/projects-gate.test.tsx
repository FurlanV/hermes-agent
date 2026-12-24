// F18 slice 01: row F18p, upstream's Projects. With the row on (the build default) the left panel's project tree,
// the project dialog and the project RPCs work as upstream's. With the row off, in the Athena build, the left panel
// lists chats by date (there is no Project grouping, and a stored one falls back), nothing offers or opens the
// project dialog, the palette's Projects group and ⌘O are gone, File › Open Folder… opens the folder in a chat
// without making a project, an entered project is left, and every project JSON-RPC is refused at the renderer's
// seam like any switched-off feature. A stock build is never filtered.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { SidebarFilterMenu } from '@/app/chat/sidebar/filter-menu'
import { SidebarBlankState } from '@/app/chat/sidebar/section-states'
import { TRANSLATIONS } from '@/i18n'
import { $interfaceMode } from '@/store/interface-mode'
import { $sidebarGrouping, cycleSidebarGrouping, resetSidebarView, setSidebarGrouping } from '@/store/layout'
import { $showAllProfiles } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import {
  $projectDialog,
  $startWorkSessionRequest,
  closeProjectDialog,
  openFolderAsProject,
  openProjectCreate
} from '@/store/projects'

import { allowedPaletteGroups, isKeybindAllowed } from '../managed/entry-points'
import { $featureFilter } from '../managed/features'
import { PolicyRefusedError } from '../managed/policy-refusal'
import { assertRpcAllowed } from '../managed/rpc-seam'

import { applyFoldersConfig } from './folders-fixture'
import { $projectTreeOn, installProjectsGate, projectDialogAllowed } from './gate'

const en = TRANSLATIONS.en.sidebar
const PROJECT_RPCS = ['projects.create', 'projects.tree', 'projects.list', 'projects.update', 'projects.delete']

const paletteRows = () =>
  allowedPaletteGroups(
    [
      { items: [{ id: 'nav-new' }] },
      { items: [{ action: 'workspace.openFolder', id: 'project-open-folder' }, { id: 'project-p_0123abcd' }] }
    ],
    $featureFilter.get()
  ).flatMap(group => group.items.map(item => item.id))

const rpcRefused = (method: string) => {
  try {
    assertRpcAllowed(method, {})

    return false
  } catch (error) {
    return error instanceof PolicyRefusedError
  }
}

function groupingOptions(): string[] {
  render(<SidebarFilterMenu />)
  fireEvent.keyDown(screen.getByRole('button', { name: en.filter.filters }), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('menuitem', { name: new RegExp(en.filter.grouping) }), { key: 'ArrowRight' })

  return screen.getAllByRole('menuitemradio').map(item => item.textContent ?? '')
}

let restore: () => void = () => {}

beforeEach(() => {
  $showAllProfiles.set(false)
  $interfaceMode.set('advanced')
  resetSidebarView()
})

afterEach(() => {
  cleanup()
  closeProjectDialog()
  restore()
  resetSidebarView()
  $projectScope.set(ALL_PROJECTS)
  $startWorkSessionRequest.set(null)
})

describe.each([
  // The three-section panel (F24) has no grouping to choose: panel/panel-section.test.tsx.
  ["the Athena build with Hermes's own sections", { F24: 'off' }, 'athena'],
  ['a stock build whose config turns F18p off', { F18p: 'off' }, 'stock']
] as const)('Projects in %s', (_name, features, variant) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, { variant })
  })

  test('the left panel groups by project when asked, and the grouping menu offers Project', () => {
    expect($projectTreeOn.get()).toBe(true)
    setSidebarGrouping('project')
    expect($sidebarGrouping.get()).toBe('project')
    expect(groupingOptions()).toContain(en.filter.project)
  })

  test('"New project" opens the project dialog, and the blank state offers it', () => {
    expect(projectDialogAllowed()).toBe(true)
    openProjectCreate()
    expect($projectDialog.get()).toEqual({ mode: 'create' })
    render(<SidebarBlankState onNewProject={() => {}} />)
    expect(screen.getByRole('button', { name: en.projects.newButton })).toBeTruthy()
  })

  test('the project RPCs, the palette rows and ⌘O are allowed', () => {
    expect(PROJECT_RPCS.filter(rpcRefused)).toEqual([])
    expect(paletteRows()).toEqual(['nav-new', 'project-open-folder', 'project-p_0123abcd'])
    expect(isKeybindAllowed('workspace.openFolder', $featureFilter.get())).toBe(true)
  })
})

describe('Projects off (row F18p) in the Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({ F18p: 'off' })
  })

  test('the left panel lists chats by date: no Project grouping, and a stored one falls back', () => {
    expect($projectTreeOn.get()).toBe(false)
    setSidebarGrouping('project')
    expect($sidebarGrouping.get()).toBe('date')
    const options = groupingOptions()
    expect(options).not.toContain(en.filter.project)
    expect(options).toContain(en.filter.updated)
  })

  test('cycling the grouping never lands on Project', () => {
    const seen = new Set<string>()

    for (let i = 0; i < 8; i += 1) {
      cycleSidebarGrouping()
      seen.add($sidebarGrouping.get())
    }

    expect(seen.has('project')).toBe(false)
    expect(seen.has('status')).toBe(true)
  })

  test('nothing opens or offers the project dialog', () => {
    expect(projectDialogAllowed()).toBe(false)
    openProjectCreate()
    expect($projectDialog.get()).toBeNull()
    render(<SidebarBlankState onNewProject={() => {}} />)
    expect(screen.queryByRole('button', { name: en.projects.newButton })).toBeNull()
    expect(screen.getByText(en.noSessions)).toBeTruthy()
  })

  test('every project JSON-RPC is refused at the seam; other session calls are not', () => {
    expect(PROJECT_RPCS.filter(rpcRefused)).toEqual(PROJECT_RPCS)
    expect(rpcRefused('session.workspace.move')).toBe(false)
  })

  test("the palette's Projects group and ⌘O are gone", () => {
    expect(paletteRows()).toEqual(['nav-new'])
    expect(isKeybindAllowed('workspace.openFolder', $featureFilter.get())).toBe(false)
  })

  test('File › Open Folder… opens the folder in a chat and makes no project', async () => {
    await openFolderAsProject('/Users/test/paper')
    expect($startWorkSessionRequest.get()).toMatchObject({ openTab: true, path: '/Users/test/paper' })
  })

  test('an entered project is left, so a new chat starts outside it', () => {
    restore()
    restore = applyFoldersConfig({})
    $projectScope.set('p_0123abcd')
    const off = installProjectsGate()

    try {
      expect($projectScope.get()).toBe('p_0123abcd')
      restore()
      restore = applyFoldersConfig({ F18p: 'off' })
      expect($projectScope.get()).toBe(ALL_PROJECTS)
    } finally {
      off()
    }
  })
})
