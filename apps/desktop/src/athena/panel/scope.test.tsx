import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { activeGateway } from '@/store/gateway'
import { $pinnedSessionIds, $sidebarWorkspaceNodeOpen, setSidebarGrouping } from '@/store/layout'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import { $projectTree, goToProject, resolveNewSessionCwd } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { $sessions } from '@/store/session'

import { folderPagePath } from '../folders/folder-page'
import { answerFolderRpcs, LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { $projectsSectionOpen } from './layout'
import { headings, MINE_PATH, preparePanel, renderPanel, section } from './panel-fixture'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null)
}))

let restore = () => {}
let request: ReturnType<typeof answerFolderRpcs>

beforeEach(() => {
  restore = preparePanel()
  request = answerFolderRpcs(vi.mocked(activeGateway))
  $routeRequest.set(null)
})

afterEach(() => {
  cleanup()
  restore()
  window.location.hash = ''
  $projectScope.set(ALL_PROJECTS)
  $sidebarWorkspaceNodeOpen.set({})
  $sessions.set([])
  $projectTree.set([])
})

const three = ['Projects', 'Chats']
const isOpen = (id: string) => $sidebarWorkspaceNodeOpen.get()[id]

describe("a click on a project's name (F24 slice 07)", () => {
  it("opens the page of Athena's own project, makes it active, and leaves the panel as it is", async () => {
    $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: false })
    const { container } = renderPanel()
    fireEvent.click(section('Projects').getByText('Lab'))

    await vi.waitFor(() => expect($routeRequest.get()).toMatchObject({ path: folderPagePath(LAB_ID) }))
    expect(headings(container)).toEqual(three)
    expect(screen.queryByText('All folders')).toBeNull()
    expect(isOpen(LAB_ID)).toBe(false)
    expect(request).toHaveBeenCalledWith('projects.set_active', expect.objectContaining({ id: LAB_ID }))
    // Where hermes starts the next new chat, once the page is open.
    window.location.hash = `#${folderPagePath(LAB_ID)}`
    expect(resolveNewSessionCwd()).toBe(LAB_PATH)
  })

  it('marks the row of the project whose page is open, and no other', () => {
    renderPanel({}, folderPagePath(LAB_ID))
    const lab = section('Projects').getByRole('button', { current: 'page' })
    expect(lab.textContent).toBe('Lab')
    expect(lab.closest('[data-sessions-project] > div')?.className).toContain('bg-(--ui-row-active-background)')
    cleanup()

    renderPanel()
    expect(section('Projects').queryByRole('button', { current: 'page' })).toBeNull()
  })

  it('opens a project from an existing disk folder in place, as it has no page', () => {
    $sidebarWorkspaceNodeOpen.set({ [MINE_ID]: false })
    const { container } = renderPanel()
    fireEvent.click(section('Projects').getByText('Mine'))

    expect(headings(container)).toEqual(three)
    expect(isOpen(MINE_ID)).toBe(true)
    expect($routeRequest.get()).toBeNull()
    // No page is open, so a new chat has no project (F37 slice 24). Without the look it starts in the active one.
    expect(resolveNewSessionCwd()).toBe('')
    restore()
    restore = applyFoldersConfig({ F37: 'off' })
    expect(resolveNewSessionCwd()).toBe(MINE_PATH)
  })

  it('shows the project alone, as Hermes does, with the layout off', () => {
    restore()
    restore = applyFoldersConfig({ F24: 'off' })
    setSidebarGrouping('project')
    const { container } = renderPanel()
    fireEvent.click(screen.getByText('Mine'))

    expect(headings(container)).toEqual(['Pinned', 'Mine'])
  })
})

describe('the project the user is in (F24 slice 07)', () => {
  it("is shown by its row when the command palette goes to it", () => {
    $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: false })
    $projectsSectionOpen.set(false)
    const { container } = renderPanel()
    act(() => goToProject(LAB_ID))

    expect(headings(container)).toEqual(three)
    expect($projectsSectionOpen.get()).toBe(true)
    expect(isOpen(LAB_ID)).toBe(true)
  })

  it('is left when a chat outside it is opened, and kept for one of its own', () => {
    const onResumeSession = vi.fn()
    $pinnedSessionIds.set(['free-2'])
    renderPanel({ onResumeSession })

    act(() => $projectScope.set(LAB_ID))
    fireEvent.click(section('Projects').getByText('Chat lab-1'))
    expect($projectScope.get()).toBe(LAB_ID)

    fireEvent.click(section('Chats').getByText('Chat free-1'))
    expect($projectScope.get()).toBe(ALL_PROJECTS)

    act(() => $projectScope.set(LAB_ID))
    fireEvent.click(section('Pinned').getByText('Chat free-2'))
    expect($projectScope.get()).toBe(ALL_PROJECTS)
    expect(onResumeSession).toHaveBeenCalledTimes(3)
  })

  it('is left by the + on Chats', () => {
    const onNewSessionInWorkspace = vi.fn()
    renderPanel({ onNewSessionInWorkspace })
    act(() => $projectScope.set(LAB_ID))
    fireEvent.click(section('Chats').getAllByRole('button', { name: 'New session' })[0]!)

    expect($projectScope.get()).toBe(ALL_PROJECTS)
    expect(onNewSessionInWorkspace).toHaveBeenCalledWith(null)
  })

  it('is left when the project is gone', () => {
    $projectScope.set('p_gone')
    renderPanel()

    expect($projectScope.get()).toBe(ALL_PROJECTS)
  })
})
