import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $treeDragging, SESSION_TILE_DRAG } from '@/components/pane-shell/tree/store'
import {
  $pinnedSessionIds,
  $sidebarProjectFilter,
  $sidebarProjectOrderIds,
  $sidebarSessionOrderIds,
  $sidebarSessionOrderManual,
  $sidebarShowArchived,
  $sidebarStatusFilter,
  SESSION_SEARCH_FOCUS_EVENT,
  setSidebarAgentsGrouped
} from '@/store/layout'
import { $activeProjectId, $projectDialog, $projectTree } from '@/store/projects'
import { $sessionProfilesTruncated, $sessions, $sessionsLoading } from '@/store/session'

import { LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { orderAfterDrag } from './chats'
import { chat, CHATS, chatsIn, headings, HOME_PATH, MINE_PATH, preparePanel, renderPanel, section, treeFor } from './panel-fixture'

let restore = () => {}

beforeEach(() => {
  restore = preparePanel()
})

afterEach(() => {
  cleanup()
  restore()
  $treeDragging.set(null)
  $sidebarProjectFilter.set([])
  $sidebarStatusFilter.set([])
  $sidebarShowArchived.set(false)
  $sessionProfilesTruncated.set({})
  $sessions.set([])
  $projectTree.set([])
})

describe('the three sections (F24 slice 04)', () => {
  it('are Pinned, Projects and Chats, and a chat is in one of them only', () => {
    $pinnedSessionIds.set(['lab-2'])
    const { container } = renderPanel()

    expect(headings(container)).toEqual(['Pinned', 'Projects', 'Chats'])
    expect(chatsIn('Pinned')).toEqual(['Chat lab-2'])
    expect(chatsIn('Projects')).toEqual(['Chat lab-1', 'Chat mine-1'])
    expect(chatsIn('Chats')).toEqual(['Chat free-1', 'Chat free-2'])
    expect(screen.queryByText('Home')).toBeNull()
  })

  it.each([true, false])('are the same whatever grouping is stored (by project: %s)', grouped => {
    setSidebarAgentsGrouped(grouped)
    const { container } = renderPanel()

    expect(headings(container)).toEqual(['Projects', 'Chats'])
  })

  it('leave no chat out: one that no project has, by any rule, is under Chats', () => {
    const chats = [...CHATS, chat('lost', '/somewhere/else', 6), chat('bare', null, 7)]
    $sessions.set(chats)
    renderPanel()

    expect(chatsIn('Chats')).toEqual(['Chat free-1', 'Chat free-2', 'Chat lost', 'Chat bare'])
  })

  it('list the chats with no project that the tree knows and the page does not have yet', () => {
    $projectTree.set(treeFor([...CHATS, chat('older', HOME_PATH, 60)]))
    renderPanel()

    expect(chatsIn('Chats')).toContain('Chat older')
  })

  it('keep the projects in place when one of them is made active', () => {
    renderPanel()
    const order = () => [...document.querySelectorAll('[data-sessions-project]')].map(el => el.getAttribute('data-sessions-project'))

    expect(order()).toEqual([LAB_ID, MINE_ID])
    act(() => $activeProjectId.set(MINE_ID))
    expect(order()).toEqual([LAB_ID, MINE_ID])
    act(() => $sidebarProjectOrderIds.set([MINE_ID, LAB_ID]))
    expect(order()).toEqual([MINE_ID, LAB_ID])
  })

  it('open the create dialog from the + on Projects, and a new chat from the + on Chats', () => {
    const onNewSessionInWorkspace = vi.fn()
    renderPanel({ onNewSessionInWorkspace })

    fireEvent.click(section('Chats').getAllByRole('button', { name: 'New session' })[0]!)
    expect(onNewSessionInWorkspace).toHaveBeenCalledWith(null)

    fireEvent.click(section('Projects').getByRole('button', { name: 'New project' }))
    expect($projectDialog.get()).toMatchObject({ mode: 'create' })
    act(() => $projectDialog.set(null))
  })

  it('each say so when they are empty', () => {
    $sessions.set([])
    $projectTree.set([])
    renderPanel()

    expect(section('Projects').getByText('No projects yet')).toBeTruthy()
    expect(section('Chats').getByText('No sessions yet')).toBeTruthy()
  })

  it('say when the chats are all in projects, and when a filter hides them', () => {
    const chats = CHATS.filter(session => session.cwd === LAB_PATH)
    $sessions.set(chats)
    $projectTree.set(treeFor(chats))
    renderPanel()
    expect(section('Chats').getByText('No other chats')).toBeTruthy()

    act(() => $sidebarStatusFilter.set(['working']))
    expect(section('Chats').getByText('No sessions match these filters')).toBeTruthy()

    act(() => {
      $sidebarStatusFilter.set([])
      $sidebarProjectFilter.set(['__no_project__'])
    })
    expect(section('Projects').getByText('No projects match these filters')).toBeTruthy()
  })

  it('wait for the chats without calling them missing', () => {
    $sessions.set([])
    $projectTree.set([])
    $sessionsLoading.set(true)
    renderPanel()

    expect(section('Chats').queryByText('No sessions yet')).toBeNull()
  })

  it('load more chats at the end of Chats, also for a long list that scrolls by itself', () => {
    const many = Array.from({ length: 40 }, (_, i) => chat(`n${i}`, HOME_PATH, i + 1))
    const onLoadMoreSessions = vi.fn()
    $sessions.set(many)
    $projectTree.set(treeFor(many))
    $sessionProfilesTruncated.set({ default: true })
    const { container } = renderPanel({ onLoadMoreSessions })

    // The virtual list: a box as high as all its rows, which draws the ones in view.
    expect(container.querySelector('.scrollbar-fade > .relative[style*="height"]')).toBeTruthy()
    fireEvent.click(section('Chats').getByRole('button', { name: /Load more/i }))
    expect(onLoadMoreSessions).toHaveBeenCalled()
  })
})

describe('the dates of Chats (F37)', () => {
  const dates = () =>
    [...document.querySelectorAll('[data-slot="sidebar-date-divider"]')].map(divider => divider.textContent)

  const chats = (count: number) => Array.from({ length: count }, (_, i) => chat(`n${i}`, HOME_PATH, 1 + i * 60 * 24))

  it.each([
    [9, 'on', false],
    [10, 'on', true],
    [9, 'off', true]
  ] as const)('with %i chats and the look %s: %s', (count, look, labels) => {
    restore()
    restore = preparePanel(chats(count), { F37: look })
    renderPanel()

    expect(dates().length > 0).toBe(labels)
  })
})

describe('pins (F24 slice 04)', () => {
  const zone = () => screen.getByText('Drop here to pin')

  it('have no section when there is none, and a place to drop a chat while one is dragged', () => {
    const { container } = renderPanel()

    expect(headings(container)).toEqual(['Projects', 'Chats'])
    expect(screen.queryByText('Shift-click a chat to pin')).toBeNull()
    expect(zone().hasAttribute('data-session-pin-drop')).toBe(true)
    expect(zone().className).toContain('invisible')

    act(() => $treeDragging.set(SESSION_TILE_DRAG))
    expect(zone().className).not.toContain('invisible')
  })

  it('show a pin on each row, and pin and unpin with a shift-click', () => {
    renderPanel()
    fireEvent.click(section('Chats').getByText('Chat free-1'), { shiftKey: true })

    expect($pinnedSessionIds.get()).toEqual(['free-1'])
    expect(chatsIn('Pinned')).toEqual(['Chat free-1'])
    expect(chatsIn('Chats')).toEqual(['Chat free-2'])
    const row = section('Pinned').getByText('Chat free-1').closest('.row-hover')!

    expect(row.querySelector('.tabler-icon-pin')).toBeTruthy()
    expect(row.querySelector('[data-slot="session-status-dot"]')).toBeNull()

    fireEvent.click(section('Pinned').getByText('Chat free-1'), { shiftKey: true })
    expect($pinnedSessionIds.get()).toEqual([])
  })

  it('tell the shortcut beside Pin in the menu', () => {
    renderPanel()
    fireEvent.contextMenu(section('Chats').getByText('Chat free-1'))

    expect(screen.getByRole('menuitem', { name: /^Pin/ }).textContent).toContain('⇧ Click')
  })
})

describe('what the layout leaves alone (F24 slice 04)', () => {
  it('keeps the stored order, pins and project order', () => {
    const order = ['free-2', 'lab-2', 'free-1', 'mine-1', 'lab-1']
    $sidebarSessionOrderManual.set(true)
    $sidebarSessionOrderIds.set(order)
    renderPanel()

    expect($sidebarSessionOrderIds.get()).toEqual(order)
    expect($pinnedSessionIds.get()).toEqual([])
    expect($sidebarProjectOrderIds.get()).toEqual([])
  })

  it('ranks only the chats it lists after a drag', () => {
    expect(orderAfterDrag(['a', 'lab', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'lab', 'a', 'b'])
    expect(orderAfterDrag(['a', 'lab'], ['new', 'a'])).toEqual(['new', 'lab', 'a'])
    expect(orderAfterDrag([], ['b', 'a'])).toEqual(['b', 'a'])
  })

  it('offers no grouping in the filter menu, and has it with the row off', () => {
    renderPanel()

    const openMenu = () => {
      const button = screen.getByRole('button', { name: 'Filters' })

      fireEvent.pointerDown(button, { button: 0, pointerType: 'mouse' })
    }

    openMenu()
    expect(screen.getByText('Ordering')).toBeTruthy()
    expect(screen.queryByText('Grouping')).toBeNull()

    cleanup()
    restore()
    restore = applyFoldersConfig({ F24: 'off' })
    renderPanel()
    openMenu()
    expect(screen.getByText('Grouping')).toBeTruthy()
  })

  it.each([
    ['its row off', { F24: 'off' }],
    ['folders off', { F18: 'off' }]
  ] as const)("has upstream's sections with %s", (_name, features) => {
    restore()
    restore = applyFoldersConfig(features)
    setSidebarAgentsGrouped(true)
    const { container } = renderPanel()

    expect(headings(container)[0]).toBe('Pinned')
    expect(headings(container)).toHaveLength(2)
    expect(screen.getByText('Shift-click a chat to pin')).toBeTruthy()
    expect(screen.getByText('Home')).toBeTruthy()
    expect(screen.queryByText('Drop here to pin')).toBeNull()
  })

  it("has upstream's sections in Archived, and its results in a search", () => {
    const { container } = renderPanel()

    act(() => void window.dispatchEvent(new CustomEvent(SESSION_SEARCH_FOCUS_EVENT)))
    fireEvent.change(screen.getByPlaceholderText('Search sessions…'), { target: { value: 'free' } })
    expect(headings(container)).toEqual(['Results'])
    fireEvent.change(screen.getByPlaceholderText('Search sessions…'), { target: { value: '' } })
    act(() => $sidebarShowArchived.set(true))
    expect(headings(container)).toEqual(['Pinned', 'Sessions'])
  })
})

it('has a project chat in one place when two rules disagree', () => {
  // The tree knows the chat is Mine's; its folder says Lab.
  const chats = [chat('both', LAB_PATH, 1)]
  $sessions.set(chats)
  $projectTree.set(treeFor([chat('both', MINE_PATH, 1)]))
  renderPanel()

  expect(chatsIn('Projects')).toEqual(['Chat both'])
  expect(section('Chats').queryByText('Chat both')).toBeNull()
})
