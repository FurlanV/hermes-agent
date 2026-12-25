// F37 slice 24: the project of a new chat. The button says where the chat goes, and the session is made exactly there.
// The button, the app's own "new chat" and its own send run here over the real stores; only the gateway is a stand-in.

import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PRIMARY_SESSION_VIEW, type SessionView, SessionViewProvider } from '@/app/chat/session-view'
import { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $newChatConnectionId, $newChatProfile, $newChatRoute } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import {
  $activeProjectId,
  $projectDialog,
  $projects,
  $projectTree,
  deleteProject,
  refreshProjectTree
} from '@/store/projects'
import {
  $activeSessionId,
  $currentCwd,
  $newChatWorkspaceTarget,
  $selectedStoredSessionId,
  applyConfiguredDefaultProjectDir,
  setCurrentCwd,
  setCurrentCwdExplicit,
  setNewChatWorkspaceTarget,
  setSessions
} from '@/store/session'

import {
  answerFolderRpcs,
  folderDisk,
  lab,
  LAB_ID,
  LAB_PATH,
  mine,
  projectInfo,
  resetFolderTree
} from './folder-tree-fixture'
import { applyFoldersConfig } from './folders-fixture'
import { installNewChatProject } from './new-chat-project'
import { NewChatProjectButton } from './new-chat-project-button'
import { $projectTreeOwner } from './new-chat-scope'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async original => ({
  ...(await original<Record<string, unknown>>()),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const gw = await import('@/store/gateway')

const NONE = 'Project: No project'
const MINE_PATH = mine.path!

const disposers: (() => void)[] = []
let request: ReturnType<typeof answerFolderRpcs>

const start = (features: Record<string, 'off' | 'on'> = {}) => {
  disposers.push(applyFoldersConfig(features), installNewChatProject())
}

/** The app's own actions for the main chat, on the page at `window.location.hash`. */
function mountActions() {
  const ref = <T,>(current: T) => ({ current })

  const send = vi.fn(async () => ({
    info: {},
    session_id: 'runtime-1',
    stored_session_id: 'stored-1'
  })) as ReturnType<typeof vi.fn>

  const state = createClientSessionState()

  const { result } = renderHook(() =>
    useSessionActions({
      activeSessionId: null,
      activeSessionIdRef: ref<null | string>(null),
      busyRef: ref(false),
      creatingSessionRef: ref(false),
      ensureSessionState: () => state,
      getRoutedStoredSessionId: () => null,
      getRouteToken: () => 'route',
      navigate: (to: string) => void (window.location.hash = `#${to}`),
      requestGateway: send as never,
      resetViewSync: vi.fn(),
      routedSessionId: null,
      runtimeIdByStoredSessionIdRef: ref(new Map()),
      selectedStoredSessionId: null,
      selectedStoredSessionIdRef: ref<null | string>(null),
      sessionStateByRuntimeIdRef: ref(new Map()),
      syncSessionStateToView: vi.fn(),
      updateSessionState: () => state
    } as never)
  )

  return {
    /** ⌘N and "New chat". */
    newChat: (options?: Parameters<typeof result.current.startFreshSessionDraft>[0]) =>
      act(async () => result.current.startFreshSessionDraft(options)),
    /** Sends the first message: what `session.create` is asked for. */
    sentTo: async () => {
      await act(async () => void (await result.current.createBackendSessionForSend('Hi')))

      return send.mock.calls.find(([method]) => method === 'session.create')![1] as { cwd?: string }
    }
  }
}

const show = (view?: SessionView) =>
  render(
    <MemoryRouter>
      {view ? (
        <SessionViewProvider value={view}>
          <NewChatProjectButton compact={false} disabled={false} />
        </SessionViewProvider>
      ) : (
        <NewChatProjectButton compact={false} disabled={false} />
      )}
    </MemoryRouter>
  )

const button = () => screen.queryByRole('button', { name: /^Project: / })
const says = () => button()?.getAttribute('aria-label')

const openMenu = async () => {
  const trigger = button()!

  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.click(trigger)

  return within(await screen.findByRole('menu'))
}

const choose = async (name: string) => {
  const menu = await openMenu()
  await act(async () => void fireEvent.click(menu.getByRole('menuitemradio', { name })))
}

const openPage = (id: string) => void (window.location.hash = `#/folder?id=${id}`)

beforeEach(() => {
  window.localStorage.clear()
  window.location.hash = '#/'
  resetFolderTree()
  request = answerFolderRpcs(vi.mocked(gw.activeGateway))
  $projectTreeOwner.set({ connectionId: null, profile: 'default' })
  $newChatProfile.set(null)
  $newChatRoute.set(null)
  $newChatConnectionId.set(null)
  $projectScope.set(ALL_PROJECTS)
  $activeSessionId.set(null)
  $selectedStoredSessionId.set(null)
  setNewChatWorkspaceTarget(undefined)
  setCurrentCwd('')
  setCurrentCwdExplicit(false)
  applyConfiguredDefaultProjectDir('')
  setSessions([])
  $projectDialog.set(null)
})

afterEach(() => {
  cleanup()
  disposers.splice(0).forEach(dispose => dispose())
  window.location.hash = ''
  $projectTreeOwner.set(null)
  $newChatProfile.set(null)
  applyConfiguredDefaultProjectDir('')
  $activeSessionId.set(null)
  $selectedStoredSessionId.set(null)
  vi.clearAllMocks()
})

describe('what the button says is where the session is made', () => {
  it('a new chat: "No project", and no folder', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat()

    expect(says()).toBe(NONE)
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('a chosen project', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat()
    await choose('Lab')

    expect(says()).toBe('Project: Lab')
    expect(await app.sentTo()).toMatchObject({ cwd: LAB_PATH, cwd_explicit: true })
  })

  it('a chosen project, then "No project" again', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat()
    await choose('Mine')
    expect(says()).toBe('Project: Mine')
    await choose('No project')

    expect(says()).toBe(NONE)
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('from a project’s page: that project, and the next new chat has none', async () => {
    start()
    const app = mountActions()
    show()
    openPage(LAB_ID)
    await app.newChat()

    expect(says()).toBe('Project: Lab')
    await app.newChat()
    expect(says()).toBe(NONE)
    openPage(LAB_ID)
    await app.newChat()
    expect(await app.sentTo()).toMatchObject({ cwd: LAB_PATH, cwd_explicit: true })
  })

  it('⌘N from inside a project’s chat, with that project entered in the left panel: none', async () => {
    start()
    const app = mountActions()
    show()
    $projectScope.set(LAB_ID)
    setCurrentCwd(LAB_PATH)
    $activeSessionId.set('runtime-0')
    $selectedStoredSessionId.set('chat-1')
    await app.newChat()

    expect(says()).toBe(NONE)
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('the first chat after a start does not go to the folder of the last run', async () => {
    setCurrentCwd(LAB_PATH)
    start()
    const app = mountActions()
    show()
    await act(async () => void $currentCwd.set(`${LAB_PATH}/`))

    expect(says()).toBe(NONE)
    expect($currentCwd.get()).toBe('')
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('the project is deleted before sending: none', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat()
    await choose('Lab')
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (method, params) =>
      method === 'projects.tree' ? { active_id: null, projects: [mine], scoped_session_ids: [] } : answer(method, params)
    )
    await act(async () => void (await deleteProject(LAB_ID)))

    expect($projectTree.get().map(node => node.id)).not.toContain(LAB_ID)
    expect(says()).toBe(NONE)
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('the project’s folder is gone from the disk: the user is told, and it is not chosen', async () => {
    start()
    folderDisk.status = 'missing'
    const app = mountActions()
    show()
    await app.newChat()
    await choose('Lab')

    expect(says()).toBe(NONE)
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('a new chat for another profile: a project of this one is not its, on the page and in the menu', async () => {
    start()
    const app = mountActions()
    show()
    openPage(LAB_ID)
    $newChatProfile.set('other')
    await app.newChat()

    expect(says()).toBe(NONE)
    const menu = await openMenu()
    expect(menu.queryByRole('menuitemradio', { name: 'Lab' })).toBeNull()
    expect(menu.getByText('Projects are listed for one profile at a time')).toBeTruthy()
    expect((await app.sentTo()).cwd).toBeUndefined()
  })

  it('a chat that keeps its unsent text keeps its project', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat()
    await choose('Lab')
    await app.newChat({ rotateFreshDraftKey: false })

    expect(says()).toBe('Project: Lab')
    expect((await app.sentTo()).cwd).toBe(LAB_PATH)
  })

  it('a chat started in a folder ("New chat" of a project in the left panel)', async () => {
    start()
    const app = mountActions()
    show()
    await app.newChat({ workspaceTarget: MINE_PATH })

    expect(says()).toBe('Project: Mine')
    expect((await app.sentTo()).cwd).toBe(MINE_PATH)
  })

  it('the default directory of Settings, by its name when no project has it', async () => {
    start()
    applyConfiguredDefaultProjectDir('/Users/someone/scratch')
    const app = mountActions()
    show()
    await app.newChat()

    expect(says()).toBe('Project: scratch')
    expect((await app.sentTo()).cwd).toBe('/Users/someone/scratch')
  })
})

describe('the menu', () => {
  it('lists the projects, "No project" and "New project…", with the chosen one marked', async () => {
    start()
    show()
    const menu = await openMenu()

    expect(menu.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Lab', 'Mine', 'No project'])
    expect(menu.getByRole('menuitemradio', { checked: true }).textContent).toBe('No project')
    expect(menu.getByRole('menuitem', { name: 'New project…' })).toBeTruthy()
  })

  it('opens from the keyboard', async () => {
    start()
    show()
    act(() => button()!.focus())
    fireEvent.keyDown(button()!, { key: 'Enter' })

    expect(await screen.findByRole('menu')).toBeTruthy()
  })

  it('"New project…" opens the dialog, and the chat goes in the project it makes', async () => {
    start()
    const app = mountActions()
    show()
    const menu = await openMenu()
    await act(async () => void fireEvent.click(menu.getByRole('menuitem', { name: 'New project…' })))
    expect($projectDialog.get()?.mode).toBe('create')

    const made = { ...lab, id: 'p_new', label: 'Clinic audit', path: '/Users/someone/Documents/Athena/Clinic audit' }
    await act(async () => {
      $projects.set([...$projects.get(), projectInfo(made)] as never)
      $projectTree.set([...$projectTree.get(), made])
      $activeProjectId.set(made.id)
      $projectDialog.set(null)
    })

    expect(says()).toBe('Project: Clinic audit')
    expect((await app.sentTo()).cwd).toBe(made.path)
  })

  it('the dialog is closed without a project: the chat stays as it was', async () => {
    start()
    show()
    await choose('Lab')
    const menu = await openMenu()
    await act(async () => void fireEvent.click(menu.getByRole('menuitem', { name: 'New project…' })))
    $activeProjectId.set('p_99999999')
    await act(async () => void $projectDialog.set(null))

    expect(says()).toBe('Project: Lab')
  })
})

describe('when it is there', () => {
  const viewOf = (over: Partial<SessionView>): SessionView => ({
    ...PRIMARY_SESSION_VIEW,
    $cwd: atom(''),
    $messagesEmpty: atom(true),
    $runtimeId: atom('runtime-2'),
    $storedId: atom('stored-2'),
    kind: 'tile',
    ...over
  })

  it('not after the first message, nor while an old chat’s messages are on the way', () => {
    start()
    show(viewOf({ $messagesEmpty: atom(false) }))
    expect(button()).toBeNull()
    cleanup()

    setSessions([{ id: 'stored-2', message_count: 4 } as never])
    show(viewOf({}))
    expect(button()).toBeNull()
  })

  it('not in the message box of another place, which decides where its chat goes', () => {
    start()
    show({ ...PRIMARY_SESSION_VIEW, $runtimeId: atom(null), $storedId: atom(null) })
    expect(button()).toBeNull()
  })

  it('a chat in a tab already has its session: the button says its folder, and choosing moves it', async () => {
    start()
    show(viewOf({ $cwd: atom(MINE_PATH) }))
    expect(says()).toBe('Project: Mine')

    const answer = request.getMockImplementation()!
    request.mockImplementation(async (method, params) =>
      method === 'session.cwd.set' ? { cwd: LAB_PATH } : answer(method, params)
    )
    await choose('Lab')

    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'session.cwd.set',
        expect.objectContaining({ cwd: LAB_PATH, session_id: 'runtime-2' })
      )
    )
    expect($newChatWorkspaceTarget.get()).toBeUndefined()
  })

  it.each([
    ['the look', { F37: 'off' }],
    ['folders', { F18: 'off' }],
    ['projects', { F18p: 'off' }]
  ] as const)('%s off: no button, and a new chat starts as it did before', async (_name, features) => {
    start(features)
    const app = mountActions()
    show()
    expect(button()).toBeNull()

    // Upstream's: the live folder, whatever it is.
    await app.newChat()
    await act(async () => void setCurrentCwd('/Users/someone/scratch'))
    expect($currentCwd.get()).toBe('/Users/someone/scratch')
    expect((await app.sentTo()).cwd).toBe('/Users/someone/scratch')
  })
})

it('the project list says whose it is', async () => {
  start()
  $projectTreeOwner.set(null)
  await act(async () => void (await refreshProjectTree()))

  expect($projectTreeOwner.get()).toEqual({ connectionId: null, profile: 'default' })
})

