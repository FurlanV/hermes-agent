// F39 slice 03: a project in the left panel is one row. It has the project's name and one line, a click opens the
// project's page, and its chats are on the Chats tab. With row F39, the look or the three sections off, and for a
// project without a page, the row opens in place as before.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { cleanStores } from 'nanostores'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { startSessionDrag } from '@/app/chat/session-drag'
import { $workspaceIsPage } from '@/app/routes'
import { NotificationStack } from '@/components/notifications'
import { activeGateway } from '@/store/gateway'
import { $sidebarWorkspaceNodeOpen } from '@/store/layout'
import { clearNotifications } from '@/store/notifications'
import { $projects, $projectTree } from '@/store/projects'
import { $gatewayState, $selectedStoredSessionId, $sessions } from '@/store/session'

import { answerFolderRpcs, en, LAB_FOLDER, LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { $managedFolders, $managedFoldersKnown } from '../folders/store'
import { ChatsTab } from '../projects/chats'
import { $rowLines } from '../projects/row-line'
import { $workSummary } from '../projects/summary'

import { chat, CHATS, chatsIn, HOME_PATH, preparePanel, renderPanel, treeFor } from './panel-fixture'
import { MOVED_TEXT } from './text'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(async () => null)
}))

const DAY = 60 * 24

let restore = () => {}
let request: ReturnType<typeof answerFolderRpcs>
let chats = CHATS
let tree = () => treeFor(chats)
/** What the plugin says of the project. */
let needsYou = 0

const prepare = (features: Record<string, 'off' | 'on'> = {}, own = CHATS) => {
  restore()
  chats = own
  restore = preparePanel(own, { F19: 'on', F20: 'on', F39: 'on', ...features })
}

beforeEach(() => {
  prepare()
  needsYou = 0
  tree = () => treeFor(chats)
  $gatewayState.set('open')
  $managedFoldersKnown.set(true)
  $workSummary.set(null)
  request = answerFolderRpcs(vi.mocked(activeGateway))
  const answer = request.getMockImplementation()!
  request.mockImplementation(async (method, params) => {
    switch (method) {
      case 'folders.list':
        return { folders: $managedFolders.get().size > 0 ? [...$managedFolders.get().values()] : [LAB_FOLDER] }

      case 'plugin.athena_projects.work.summary':
        return {
          now: 1,
          projects: needsYou
            ? [{ active_at: null, needs_you: needsYou, project_id: LAB_ID, queued: {}, running: {} }]
            : []
        }

      case 'projects.tree':
        return { active_id: null, projects: tree(), scoped_session_ids: [] }
      case 'session.workspace.move': {
        const cwd = params?.cwd === '~' ? HOME_PATH : String(params?.cwd)
        chats = chats.map(row => (row.id === params?.session_key ? { ...row, cwd } : row))

        return { branch: null, cwd, git_repo_root: null }
      }

      case 'projects.list':
        return { active_id: null, projects: $projects.get() }

      default:
        return answer(method, params)
    }
  })
})

afterEach(() => {
  cleanup()
  restore()

  restore = () => {}
  clearNotifications()
  $gatewayState.set('idle')
  $managedFoldersKnown.set(false)
  $selectedStoredSessionId.set(null)
  $sidebarWorkspaceNodeOpen.set({})
  $workspaceIsPage.set(false)
  $workSummary.set(null)
  // Else they stay in use for a second more, and the next test's panel does not ask.
  cleanStores($rowLines, $workSummary)
  $sessions.set([])
  $projectTree.set([])
  vi.mocked(activeGateway).mockReturnValue(null)
})

const row = (id = LAB_ID) => globalThis.document.querySelector(`[data-sessions-project="${id}"]`) as HTMLElement
const line = (id = LAB_ID) => row(id).querySelector('[data-slot="athena-project-line"]')?.textContent ?? null
const link = (name: RegExp | string) => within(row()).getByRole('button', { name })

describe('the row of a project with a page', () => {
  test('is one row: no caret, no chats, no count, with its “+” and its menu', async () => {
    $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: true, [MINE_ID]: true })
    renderPanel()

    expect(row().querySelector('[aria-expanded]:not([aria-haspopup])')).toBeNull()
    expect(within(row()).queryByText(/Chat lab/)).toBeNull()
    expect(within(row()).queryByText(/\d+ chats?$/)).toBeNull()
    expect(within(row()).getByRole('button', { name: en.projects.menu })).toBeTruthy()
    expect(within(row()).getByRole('button', { name: en.newSessionIn('Lab') })).toBeTruthy()

    // A project made from a folder of the user's has no page, so its chats stay under it.
    expect(chatsIn('Projects')).toEqual(['Chat mine-1'])
    await waitFor(() => expect(line()).toBe('Nothing waiting'))
    expect(line(MINE_ID)).toBeNull()
  })

  test('says what waits for the user, also to a screen reader', async () => {
    needsYou = 1
    renderPanel()
    await waitFor(() => expect(line()).toBe('1 needs you'))
    expect(link('Open Lab, 1 needs you')).toBeTruthy()
  })

  test('says how long the project was not used', async () => {
    prepare({}, [chat('lab-1', LAB_PATH, 6 * DAY + 5)])
    renderPanel()
    await waitFor(() => expect(line()).toBe('Quiet for 6 days'))
  })

  test('is the name alone while the gateway starts, before its folders are known too', async () => {
    $gatewayState.set('connecting')
    $managedFoldersKnown.set(false)
    $managedFolders.set(new Map())
    renderPanel()

    expect(row().textContent).toContain('Lab')
    expect(line()).toBeNull()
    expect(link('Open Lab')).toBeTruthy()
    expect(within(row()).queryByText(/Chat lab/)).toBeNull()

    act(() => {
      $managedFolders.set(new Map([[LAB_ID, LAB_FOLDER]]))
      $managedFoldersKnown.set(true)
      $gatewayState.set('open')
    })
    await waitFor(() => expect(line()).toBe('Nothing waiting'))
  })

  test('is marked while its page or one of its chats is open', () => {
    $selectedStoredSessionId.set('lab-2')
    renderPanel()
    expect(link(/^Open Lab/).getAttribute('aria-current')).toBe('true')

    act(() => $selectedStoredSessionId.set('free-1'))
    expect(link(/^Open Lab/).getAttribute('aria-current')).toBeNull()
    cleanup()

    $workspaceIsPage.set(true)
    renderPanel({}, `/folder?id=${LAB_ID}`)
    expect(link(/^Open Lab/).getAttribute('aria-current')).toBe('page')
  })
})

test('200 projects are 200 rows, from one question to the plugin', async () => {
  const ids = Array.from({ length: 200 }, (_, at) => `p_${at}`)
  const [info] = $projects.get()
  const node = treeFor([])[1]!
  const path = (id: string) => `/work/${id}`

  $managedFolders.set(new Map(ids.map(id => [id, { ...LAB_FOLDER, path: path(id), project_id: id }])))
  $projects.set(ids.map(id => ({ ...info!, folders: [{ ...info!.folders[0]!, path: path(id) }], id, primary_path: path(id) })))
  tree = () => ids.map(id => ({ ...node, id, label: id, path: path(id) }))
  $projectTree.set(tree())
  const { container } = renderPanel()

  await waitFor(() => expect(container.querySelectorAll('[data-slot="athena-project-line"]')).toHaveLength(200))
  expect(container.querySelectorAll('[data-athena-project-row]')).toHaveLength(200)
  expect(request.mock.calls.filter(([method]) => method === 'plugin.athena_projects.work.summary')).toHaveLength(1)
}, 20_000)

describe('a chat dropped on the row', () => {
  const box = (el: Element, top: number, bottom: number) => {
    el.getBoundingClientRect = () =>
      ({ bottom, height: bottom - top, left: 0, right: 200, top, width: 200, x: 0, y: top }) as DOMRect
  }

  test('is on that project’s Chats tab, and Undo puts it back', async () => {
    renderPanel()
    render(
      <MemoryRouter>
        <NotificationStack />
        <section aria-label="tab">
          <ChatsTab onRemoveFile={() => {}} projectId={LAB_ID} view={null} />
        </section>
      </MemoryRouter>
    )
    const onTab = () => within(screen.getByRole('region', { name: 'tab' })).queryAllByText(/^Chat /).map(title => title.textContent)
    expect(onTab()).toEqual(['Chat lab-1', 'Chat lab-2'])

    box(row(), 100, 150)
    startSessionDrag({ id: 'free-1', profile: 'default', title: 'Chat free-1' }, {
      button: 0,
      clientX: 0,
      clientY: 0,
      currentTarget: screen.getByText('Chat free-1'),
      pointerId: 1
    } as unknown as ReactPointerEvent<HTMLElement>)
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 125 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 125 }))
    })

    await waitFor(() => expect(onTab()).toEqual(['Chat lab-1', 'Chat free-1', 'Chat lab-2']))
    expect(chatsIn('Chats')).toEqual(['Chat free-2'])
    expect(await screen.findByText(MOVED_TEXT.into('Lab'))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: MOVED_TEXT.undo }))
    await waitFor(() => expect(onTab()).toEqual(['Chat lab-1', 'Chat lab-2']))
    expect(chatsIn('Chats')).toEqual(['Chat free-1', 'Chat free-2'])
  })
})

/** The panel without the ids React makes, which count up. */
const drawn = (container: HTMLElement) => container.innerHTML.replace(/«r[^»]*»|_r_\w+_|radix-[^"\s]+|Dnd\w+-\d+/g, 'id')

describe('the row is as before', () => {
  test.each([
    ['row F39 off', { F39: 'off' }],
    ['the look off', { F37: 'off' }],
    ['the three sections off', { F24: 'off' }]
  ] as const)('with %s: it opens in place, and the plugin is not asked for its line', async (_name, off) => {
    needsYou = 1
    prepare(off)
    $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: true })
    const { container } = renderPanel()
    await act(async () => await new Promise(resolve => setTimeout(resolve, 20)))

    expect(container.querySelector('[data-athena-project-row]')).toBeNull()
    expect(container.querySelector('[data-slot="athena-project-line"]')).toBeNull()
    expect(within(row()).getByText('Chat lab-1')).toBeTruthy()
    expect(within(row()).getByRole('button', { name: 'Open Lab' })).toBeTruthy()

    if (!('F24' in off)) {
      expect(request.mock.calls.filter(([method]) => method.includes('work.summary'))).toEqual([])
    }
  })

  test('with the look off, the panel is the same with row F39 on and off', () => {
    const panel = (features: Record<string, 'off' | 'on'>) => {
      prepare(features)
      const { container, unmount } = renderPanel()
      const html = drawn(container)
      unmount()

      return html
    }

    expect(panel({ F37: 'off', F39: 'on' })).toBe(panel({ F37: 'off', F39: 'off' }))
  })
})
