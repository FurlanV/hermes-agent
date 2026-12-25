// F37 slice 23: a project's page in the Athena look. A message box starts a chat in the project and keeps what was not
// sent; at the right are the jobs of its chats, its files and its instructions, and each says so when it has none. With
// row F37 off the page is F18's (folder-page.test.tsx).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom, type WritableAtom } from 'nanostores'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { TitlebarTool } from '@/app/shell/titlebar-controls'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { en } from '@/i18n/en'
import { clearSessionDraft, requestComposerDraftSync, takeSessionDraft } from '@/store/composer'
import { $composerPopout, $composerPopoutGesturesEnabled } from '@/store/composer-popout'
import { $activeGatewayProfile, $profiles, setShowAllProfiles } from '@/store/profile'
import { $projects, $projectTree, $startWorkSessionRequest } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import {
  $gatewayState,
  $sessions,
  setCurrentModel,
  setCurrentModelSource,
  setCurrentModelTransient,
  setCurrentProvider
} from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'
import { FOLDERS_FILES_ADD_RPC, FOLDERS_FILES_REMOVE_RPC } from '../../../electron/athena/project-folders-types'
import { $expeditionOverview } from '../managed/expedition-view'
import { $hpcCluster } from '../managed/hpc-cluster'
import { $hpcConnection, type HpcConnection } from '../managed/hpc-connection'
import { $hpcJobsView } from '../managed/hpc-jobs-view'

import { $folderFiles } from './files'
import { INSTRUCTIONS_TEXT } from './folder-instructions'
import { FOLDER_PAGE_TEXT, FolderPage, folderPagePath } from './folder-page'
import { applyFoldersConfig } from './folders-fixture'
import { $folderInstructions } from './instructions'
import { PROJECT_BAR_MENU_ID } from './project-bar-menu'
import { PROJECT_CHAT_PLACEHOLDER } from './project-chat-box'
import { useProjectChatStart } from './project-chat-start'
import { projectDraftScope } from './project-draft'
import { FILES_SHOWN, PROJECT_PAGE } from './project-layout'
import { OVERVIEW_TEXT } from './project-overview'
import { PROJECT_RUNNING } from './project-running'
import { $managedFolders } from './store'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isDesktopFsRemoteMode: vi.fn(() => false),
  revealDesktopPath: vi.fn(async () => undefined),
  selectDesktopPaths: vi.fn(async () => [])
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const gw = await import('@/store/gateway')
const fs = await import('@/lib/desktop-fs')

const ID = 'p_0a1b2c3d'
const OTHER = 'p_other'
const PATH = '/Users/someone/Documents/Athena/Grant 2027'
const HOUR = 3600
const LAST_CHAT = 1_800_000_000

const project = (id: string, name: string, path: string) => ({
  archived: false,
  board_slug: null,
  color: null,
  created_at: 1,
  description: null,
  folders: [{ added_at: 1, is_primary: true, label: null, path }],
  icon: null,
  id,
  name,
  primary_path: path,
  slug: id
})

const file = (path: string, modified: number) => ({ modified, name: path.split('/').pop()!, path, size: 2048 })

const folderOf = (id: string) => ({
  created_at: 1,
  location: '~/Documents/Athena',
  path: id === ID ? PATH : '/x',
  project_id: id
})

let disk: { files: ReturnType<typeof file>[]; instructions: string; status: 'missing' | 'ok' }

function gateway() {
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    const id = String(params?.id ?? ID)
    const view = () => ({ files: disk.files, folder: folderOf(id), status: disk.status })

    switch (method) {
      case 'folders.files.add': {
        const added = (params?.paths as string[]).map(path => file(path.split('/').pop()!, LAST_CHAT + HOUR))
        disk.files = [...disk.files, ...added]

        return { ...view(), added, failed: [] }
      }

      case 'folders.files.list':
        return view()

      case 'folders.files.remove':
        disk.files = disk.files.filter(({ path }) => path !== params?.path)

        return view()

      case 'folders.instructions.get':
        return { folder: folderOf(id), instructions: disk.instructions, refused: [] }

      case 'folders.instructions.set':
        disk.instructions = String(params?.instructions)

        return { folder: folderOf(id), instructions: disk.instructions, refused: [] }

      case 'folders.list':
        return { folders: [folderOf(ID)] }

      default:
        return {}
    }
  })

  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

// The app's wiring, as far as the page needs it: opens a new chat, and sends.
const submitText = vi.fn(async (_text: string, _options?: { attachments?: unknown[] }) => true)
const opened = vi.fn()

function Wiring() {
  const navigate = useNavigate()

  useProjectChatStart({
    startSessionInWorkspace: path => {
      opened(path)
      navigate('/')
    },
    submitText
  })

  return null
}

function renderPage(id = ID) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[folderPagePath(id)]}>
        <I18nProvider configClient={null} initialLocale="en">
          <Wiring />
          <FolderPage />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const settle = () => act(async () => await new Promise(resolve => setTimeout(resolve, 60)))
const box = () => screen.findByRole('textbox', { name: 'Message' })
const headings = () => screen.queryAllByRole('heading', { level: 2 }).map(heading => heading.textContent)

function type(editor: HTMLElement, text: string) {
  act(() => {
    editor.focus()
    editor.textContent = text
    fireEvent.input(editor)
  })
}

function chats(count: number) {
  const ids = Array.from({ length: count }, (_, i) => `chat-${i}`)

  $projectTree.set([
    {
      id: ID,
      label: 'Grant 2027',
      lastActive: count ? LAST_CHAT : 0,
      path: PATH,
      repos: [],
      sessionCount: count,
      sessionIds: ids
    },
    { id: OTHER, label: 'Other', path: '/x', repos: [], sessionCount: 1, sessionIds: ['elsewhere'] }
  ])
}

const job = (over: Partial<HpcViewJob>): HpcViewJob => ({
  account: '',
  array: false,
  athena: true,
  chat: 'chat-0',
  elapsed: '12:04',
  ended: '',
  id: '100',
  name: 'annotate',
  nodes: '1',
  partition: '',
  phase: 'running',
  reason: '',
  state: 'RUNNING',
  timeLimit: '2:00:00',
  ...over
})

function hpcJobs(...jobs: HpcViewJob[]) {
  $hpcCluster.set({
    host: 'h',
    saved: true,
    settings: { account: null, partition: null, projectFolder: '/x', username: 'u' },
    signedIn: true
  })
  connection.set({ ...$hpcConnection.get(), cluster: true, state: 'connected' })
  $hpcJobsView.set({ accountingRead: true, at: Date.now(), failure: null, jobs, loading: false, queueRead: true })
}

let restore: () => void = () => {}
const connection = $hpcConnection as WritableAtom<HpcConnection>
const hpcConnection = $hpcConnection.get()

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  $activeGatewayProfile.set('default')
  $profiles.set([])
  setShowAllProfiles(false)
  $projects.set([project(ID, 'Grant 2027', PATH), project(OTHER, 'Other', '/x')])
  $managedFolders.set(new Map([ID, OTHER].map(id => [id, folderOf(id)])))
  $folderFiles.set({})
  $folderInstructions.set({})
  $sessions.set([])
  $routeRequest.set(null)
  $startWorkSessionRequest.set(null)
  $gatewayState.set('open')
  setCurrentModel('model-a')
  setCurrentProvider('athena')
  setCurrentModelSource('')
  chats(3)
  disk = {
    files: [file('notes.docx', LAST_CHAT - HOUR), file('2026/table.csv', LAST_CHAT + HOUR)],
    instructions: 'Answer in French.',
    status: 'ok'
  }
  submitText.mockResolvedValue(true)
  restore = applyFoldersConfig({ F19: 'on', F20: 'on' })
})

afterEach(() => {
  cleanup()
  restore()
  clearSessionDraft(projectDraftScope(ID))
  clearSessionDraft(projectDraftScope(OTHER))
  clearSessionDraft(null)
  connection.set(hpcConnection)
  $hpcCluster.set(null)
  $hpcJobsView.set({ accountingRead: true, at: null, failure: null, jobs: [], loading: false, queueRead: true })
  $expeditionOverview.set(null)
  $composerPopout.set({ ...$composerPopout.get(), poppedOut: false })
  vi.clearAllMocks()
})

describe('the message box', () => {
  test('a message sent from the page starts a chat in the project with that text', async () => {
    gateway()
    renderPage()
    const editor = await box()

    expect(editor.dataset.placeholder).toBe(PROJECT_CHAT_PLACEHOLDER)
    type(editor, 'Compare the cohorts')
    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => expect(submitText).toHaveBeenCalledTimes(1))
    expect(opened).toHaveBeenCalledExactlyOnceWith(PATH)
    expect(submitText.mock.calls[0]![0]).toBe('Compare the cohorts')
    expect(opened.mock.invocationCallOrder[0]).toBeLessThan(submitText.mock.invocationCallOrder[0]!)
    await settle()
    expect(takeSessionDraft(projectDraftScope(ID)).text).toBe('')
  })

  test('text that was not sent is there again after leaving the page, and only in its project', async () => {
    gateway()
    const first = renderPage()

    type(await box(), 'Half a thought')
    first.unmount()

    const other = renderPage(OTHER)

    expect((await box()).textContent).toBe('')
    other.unmount()

    renderPage()
    expect((await box()).textContent).toBe('Half a thought')
    expect(submitText).not.toHaveBeenCalled()
  })

  test('a message that cannot be sent is in the message box of the chat it opened', async () => {
    gateway()
    submitText.mockResolvedValue(false)
    renderPage()
    const editor = await box()

    type(editor, 'Compare the cohorts')
    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => expect(takeSessionDraft(null).text).toBe('Compare the cohorts'))
    await settle()
    expect(takeSessionDraft(projectDraftScope(ID)).text).toBe('')
  })

  test('with the disk folder gone since, nothing starts and the words stay on the page', async () => {
    gateway()
    renderPage()
    const editor = await box()

    type(editor, 'Compare the cohorts')
    disk.status = 'missing'
    fireEvent.keyDown(editor, { key: 'Enter' })

    expect(await screen.findByTestId('athena-folder-missing')).toBeTruthy()
    await settle()
    expect(opened).not.toHaveBeenCalled()
    expect(submitText).not.toHaveBeenCalled()
    expect(takeSessionDraft(projectDraftScope(ID)).text).toBe('Compare the cohorts')
  })

  test('it stays in the page when the message boxes of the chats float', async () => {
    gateway()
    $composerPopoutGesturesEnabled.set(true)
    $composerPopout.set({ ...$composerPopout.get(), poppedOut: true })
    const { container } = renderPage()

    await box()
    expect(container.querySelector('[data-slot="composer-dock"]')!.hasAttribute('data-popped-out')).toBe(false)
    expect(container.querySelector('[data-slot="composer-drag-region"]')).toBeNull()
  })

  test('with no model stored for new chats it names the default one, not the one of the open chat', async () => {
    gateway()
    setCurrentModel('')
    setCurrentProvider('')
    setCurrentModelTransient('model-of-the-chat')
    renderPage()

    expect(await screen.findByRole('button', { name: /: model-default$/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /model-of-the-chat/ })).toBeNull()

    act(() => {
      setCurrentModel('model-picked')
      setCurrentProvider('athena')
      setCurrentModelSource('manual')
    })
    expect(await screen.findByRole('button', { name: /: model-picked/ })).toBeTruthy()
  })

  test("what is written for a chat's box does not land here", async () => {
    gateway()
    renderPage()
    type(await box(), 'Mine')
    act(() => requestComposerDraftSync('reload', 'main'))
    expect((await box()).textContent).toBe('Mine')
  })
})

describe('the parts of the page', () => {
  const parts = [OVERVIEW_TEXT.title, PROJECT_RUNNING.title, PROJECT_PAGE.files, INSTRUCTIONS_TEXT.label]

  test('the name, the counts, what runs, the files and the instructions; no chats', async () => {
    gateway()
    renderPage()

    expect(await screen.findByText('3 chats · 2 files')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Grant 2027')
    await screen.findByText('Answer in French.')
    expect(headings()).toEqual(parts)
    expect(screen.getByRole('button', { name: INSTRUCTIONS_TEXT.editLabel })).toBeTruthy()
  })

  test('an empty project has the same parts, and each says what comes there', async () => {
    gateway()
    disk = { files: [], instructions: '', status: 'ok' }
    chats(0)
    hpcJobs()
    renderPage()

    expect(await box()).toBeTruthy()
    expect(screen.getByText(PROJECT_PAGE.empty)).toBeTruthy()
    expect(headings()).toEqual(parts)
    expect(screen.getByText(PROJECT_RUNNING.none)).toBeTruthy()
    expect(screen.getByRole('button', { name: PROJECT_PAGE.browse })).toBeTruthy()
    expect(screen.getByRole('button', { name: PROJECT_PAGE.openFolder })).toBeTruthy()
    expect(await screen.findByText(INSTRUCTIONS_TEXT.none)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: INSTRUCTIONS_TEXT.addLabel }))
    expect(await screen.findByLabelText(INSTRUCTIONS_TEXT.label)).toBeTruthy()
  })

  test('a chat that is not in the list the projects were read with counts too', async () => {
    gateway()
    $sessions.set([{ cwd: PATH, id: 'just-now', last_active: LAST_CHAT + 2 * HOUR } as never])
    renderPage()

    expect(await screen.findByText('4 chats · 2 files')).toBeTruthy()
    // It was used after the last file was added.
    expect(screen.queryByText(PROJECT_PAGE.isNew)).toBeNull()
  })

  test('a missing disk folder: the notice with its two ways out, and nothing that needs the folder', async () => {
    gateway()
    disk.status = 'missing'
    renderPage()
    const notice = await screen.findByTestId('athena-folder-missing')

    expect(notice.textContent).toContain(PATH)
    expect(within(notice).getByRole('button', { name: FOLDER_PAGE_TEXT.removeFolder })).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByTestId('athena-project-files')).toBeNull()

    disk.status = 'ok'
    fireEvent.click(within(notice).getByRole('button', { name: FOLDER_PAGE_TEXT.checkAgain }))
    expect(await box()).toBeTruthy()
  })

  test('with row F37 off the page is the one F18 has', async () => {
    restore()
    restore = applyFoldersConfig({ F37: 'off' })
    gateway()
    const { container } = renderPage()

    expect(await screen.findByRole('button', { name: FOLDER_PAGE_TEXT.newChat })).toBeTruthy()
    expect(screen.queryByTestId('athena-project-files')).toBeNull()
    expect(container.querySelector('[data-slot="athena-project-chat"]')).toBeNull()
  })
})

describe('files', () => {
  test('new is a file put there after the last chat, and it is first', async () => {
    gateway()
    renderPage()
    const rows = await screen.findAllByTestId('athena-folder-file')

    expect(
      rows.map(row => [row.textContent!.includes('table.csv'), within(row).queryByText(PROJECT_PAGE.isNew) !== null])
    ).toEqual([
      [true, true],
      [false, false]
    ])
    // What the old page says of a file is still said.
    expect(rows[0]!.textContent).toContain('2026/table.csv')
    expect(rows[0]!.textContent).toContain('2.0 KB')
  })

  test('nothing is called new before the chats are known', async () => {
    gateway()
    $projectTree.set([])
    renderPage()
    await screen.findAllByTestId('athena-folder-file')
    expect(screen.queryByText(PROJECT_PAGE.isNew)).toBeNull()
    expect(screen.getByText('2 files')).toBeTruthy()
  })

  test('dropped files, and files browsed for, are copied in', async () => {
    const request = gateway()

    ;(window as { hermesDesktop?: unknown }).hermesDesktop = { getPathForFile: () => '/tmp/dropped.pdf' }
    renderPage()
    const section = await screen.findByTestId('athena-project-files')
    const data = { files: [new File([''], 'dropped.pdf')], getData: () => '', types: ['Files'] }

    fireEvent.dragEnter(section, { dataTransfer: data })
    expect(section.dataset.athenaFileDrop).toBe('true')

    const drop = createEvent.drop(section, { dataTransfer: data })

    fireEvent(section, drop)
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(FOLDERS_FILES_ADD_RPC, {
        id: ID,
        paths: ['/tmp/dropped.pdf'],
        profile: 'default'
      })
    )

    vi.mocked(fs.selectDesktopPaths).mockResolvedValue(['/tmp/browsed.pdf'])
    fireEvent.click(screen.getByRole('button', { name: PROJECT_PAGE.browse }))
    await screen.findByText('browsed.pdf')
    delete (window as { hermesDesktop?: unknown }).hermesDesktop
  })

  test('Remove asks first; Open folder shows it on the disk', async () => {
    const request = gateway()

    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: PROJECT_PAGE.remove('notes.docx') }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: FOLDER_PAGE_TEXT.remove }))
    await waitFor(() => expect(screen.getAllByTestId('athena-folder-file')).toHaveLength(1))
    expect(request).toHaveBeenCalledWith(FOLDERS_FILES_REMOVE_RPC, { id: ID, path: 'notes.docx', profile: 'default' })

    fireEvent.click(await screen.findByRole('button', { name: PROJECT_PAGE.openFolder }))
    await waitFor(() => expect(fs.revealDesktopPath).toHaveBeenCalledWith(PATH))
  })

  test('a long list is cut until it is asked for', async () => {
    gateway()
    disk.files = Array.from({ length: 30 }, (_, i) => file(`table-${i}.csv`, 1))
    renderPage()

    expect(await screen.findAllByTestId('athena-folder-file')).toHaveLength(FILES_SHOWN)
    fireEvent.click(screen.getByRole('button', { name: PROJECT_PAGE.showAll(30) }))
    expect(screen.getAllByTestId('athena-folder-file')).toHaveLength(30)
  })
})

test('the bar has the project’s menu while the page is there', async () => {
  gateway()
  const page = renderPage()
  await box()
  const tools = () => registry.getArea('titleBar.tools.right').map(item => item.data as TitlebarTool)
  const [tool] = tools().filter(item => item.id === PROJECT_BAR_MENU_ID)

  render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        {tool!.render!()}
      </I18nProvider>
    </MemoryRouter>
  )
  const button = screen.getByRole('button', { name: en.sidebar.projects.menu })

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false })
  fireEvent.click(button)
  expect(await screen.findByRole('menuitem', { name: en.sidebar.projects.menuRename })).toBeTruthy()

  page.unmount()
  expect(tools().some(item => item.id === PROJECT_BAR_MENU_ID)).toBe(false)
})

test('Edit opens the instructions, and Save shows what was stored', async () => {
  gateway()
  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: INSTRUCTIONS_TEXT.editLabel }))
  fireEvent.change(await screen.findByLabelText(INSTRUCTIONS_TEXT.label), { target: { value: 'Use GRCh38.' } })
  fireEvent.click(screen.getByRole('button', { name: INSTRUCTIONS_TEXT.save }))

  await screen.findByText(INSTRUCTIONS_TEXT.saved)
  expect(screen.getByText('Use GRCh38.')).toBeTruthy()
  expect(screen.queryByLabelText(INSTRUCTIONS_TEXT.label)).toBeNull()
})

describe('running now', () => {
  test("only jobs of the project's chats that run or wait; a click opens the chat", async () => {
    gateway()
    hpcJobs(
      job({}),
      job({ id: '101', name: 'queued', phase: 'waiting', state: 'PENDING' }),
      job({ id: '102', name: 'over', phase: 'ended', state: 'COMPLETED' }),
      job({ chat: 'elsewhere', id: '103', name: 'of-another-project' }),
      job({ chat: null, id: '104', name: 'by-hand' })
    )
    $expeditionOverview.set({
      jobs: [
        {
          athena: true,
          chat: 'chat-1',
          id: 'j',
          name: 'fit-model',
          project_id: 'x',
          runs: [
            {
              ended_at: null,
              id: 'r',
              started_at: new Date(Date.now() - 3 * HOUR * 1000).toISOString(),
              state: 'running'
            }
          ]
        }
      ],
      read_at: new Date().toISOString(),
      status: 'overview'
    } as never)
    renderPage()

    const list = await screen.findByTestId('athena-project-running')

    expect(
      within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual([
      'annotateHPC · 12 min so far',
      'queuedHPC · waiting to start',
      expect.stringMatching(/^fit-modelExpedition · (3 h|2 h 59 min) so far$/)
    ])

    fireEvent.click(within(list).getByRole('button', { name: /^annotate/ }))
    expect($routeRequest.get()?.path).toBe('/chat-0')
  })

  const running = () => screen.getByTestId('athena-project-running')

  test('without a job it says so; with a place that cannot be read it does not say that nothing runs', async () => {
    gateway()
    hpcJobs(job({}))
    renderPage()
    await screen.findByRole('button', { name: /^annotate/ })

    act(() => hpcJobs(job({ phase: 'ended', state: 'COMPLETED' })))
    expect(running().textContent).toContain(PROJECT_RUNNING.none)
    expect(within(running()).queryAllByRole('button')).toEqual([])

    act(() => connection.set({ ...$hpcConnection.get(), state: 'lost' }))
    expect(running().textContent).toContain(PROJECT_RUNNING.unseen)
    expect(running().textContent).toContain(PROJECT_RUNNING.unseenHint(['hpc']))
    expect(running().textContent).not.toContain(PROJECT_RUNNING.none)
  })

  test('an HPC that is not set up is no list that is missing', async () => {
    gateway()
    renderPage()
    await box()
    expect(running().textContent).toContain(PROJECT_RUNNING.none)
  })

  test('there is no such part for a role with neither place', async () => {
    restore()
    restore = applyFoldersConfig({ F19: 'off', F20: 'off' })
    gateway()
    renderPage()
    await box()
    expect(headings()).toEqual([OVERVIEW_TEXT.title, PROJECT_PAGE.files, INSTRUCTIONS_TEXT.label])
  })
})
