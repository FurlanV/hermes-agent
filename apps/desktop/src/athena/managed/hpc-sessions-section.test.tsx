// F20 slice 09: the "Agent sessions" section of the HPC page.
// - Each chat that holds a session is a row: its title (the renderer's own, by the stored id), the working
//   directory, the account and partition, the environment state, a waiting proposal and the running command with
//   its elapsed time. "Open chat" opens that chat.
// - "Stop" is there only while a command runs; the row follows what main sends after.
// - "End" asks once, then the row is gone.
// - With no session: "The agent has no session on the cluster." Not connected: one line, and no second Connect.
// - With a row off, or in a stock build, the page has no such section.
// Main is a stand-in (`window.athenaDesktop.hpcCluster` and `.hpcView`, hpc-view-fixture.ts).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { sessionRoute } from '@/app/routes'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { $sessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import type { SessionInfo } from '@/types/hermes'

import type { HpcViewSession } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_PAGE_SECTIONS_AREA, HpcPage, installHpcPage } from './hpc-page'
import {
  HPC_SESSION_FAILURES,
  HPC_SESSION_NO_ANSWER,
  HPC_SESSIONS,
  HPC_SESSIONS_ID,
  hpcElapsed,
  hpcSessionFailure,
  installHpcSessionsSection
} from './hpc-sessions-section'
import { HPC_STATUS, installHpcStatusItem } from './hpc-status-item'
import { $hpcSessionsView, connectHpcView } from './hpc-view'
import {
  fakeHpcCluster,
  fakeHpcSessionsView,
  type HpcFixtureRows,
  hpcFixtureSession,
  hpcFixtureSnapshot
} from './hpc-view-fixture'
import { resetLocalModels } from './local-models'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const STARTED = Date.UTC(2026, 11, 9, 12, 0, 0)
const LONG = `python align.py --sample ${'S'.repeat(300)}`

const ONE = hpcFixtureSession('chat-1')

const TWO = hpcFixtureSession('chat-2', {
  command: { startedAt: STARTED, text: LONG },
  environment: 'failed',
  values: {
    account: null,
    environmentSetup: 'module load samtools',
    partition: null,
    workingDirectory: '/hpf/projects/lab/variants',
    writeFolders: []
  }
})

const chat = (id: string, title: string): SessionInfo => ({ id, title }) as SessionInfo

interface Setup extends HpcFixtureRows {
  chats?: SessionInfo[]
  cluster?: Parameters<typeof fakeHpcCluster>[0]
  sessions?: HpcViewSession[]
}

let offs: (() => void)[] = []
let cluster: ReturnType<typeof fakeHpcCluster>
let view: ReturnType<typeof fakeHpcSessionsView>

const flush = () =>
  act(async () => {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(0)
    } else {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  })

/** The window as boot.ts wires it, connected to the HPC unless told otherwise, with the HPC page open. */
async function boot(setup: Setup = {}) {
  cluster = fakeHpcCluster(setup.cluster)
  view = fakeHpcSessionsView(setup.sessions ?? [ONE, TWO])
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: cluster.api,
    hpcView: view.api,
    policy: { record: vi.fn() }
  }
  $sessions.set(setup.chats ?? [chat('chat-1', 'Align the reads'), chat('chat-2', 'Call variants')])
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcStatusItem(),
    installHpcPage(),
    connectHpcView(),
    installHpcSessionsSection()
  ]
  setClientConfigSnapshot(hpcFixtureSnapshot(setup))
  await flush()
  render(
    <MemoryRouter>
      <HpcPage />
    </MemoryRouter>
  )
  await flush()
}

const row = (id: string) => screen.getByTestId(`athena-hpc-session-${id}`)

const rowIds = () =>
  [...(screen.queryByTestId('athena-hpc-sessions')?.querySelectorAll(':scope > li') ?? [])].map(item =>
    item.getAttribute('data-testid')!.replace('athena-hpc-session-', '')
  )

const text = (id: string, part: string) => within(row(id)).queryByTestId(`athena-hpc-session-${part}`)?.textContent

const buttons = (id: string) =>
  within(row(id))
    .queryAllByRole('button')
    .map(button => button.textContent)

const press = (id: string, name: string) =>
  act(async () => void fireEvent.click(within(row(id)).getByRole('button', { name })))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  vi.useRealTimers()
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $hpcSessionsView.set([])
  $sessions.set([])
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the "Agent sessions" section of the HPC page', () => {
  test('two chats with a session are listed with their titles and working directories', async () => {
    await boot()

    expect(screen.getByRole('heading', { level: 2, name: HPC_SESSIONS.title })).not.toBeNull()
    expect(rowIds()).toEqual(['chat-1', 'chat-2'])

    expect(text('chat-1', 'title')).toBe('Align the reads')
    expect(text('chat-1', 'directory')).toBe('/hpf/largeprojects/tcagstor/users/researcher1/run')
    expect(text('chat-1', 'details')).toBe('Account lab_acct · Partition short · Environment applied')
    expect(text('chat-1', 'waiting')).toBeUndefined()
    expect(text('chat-1', 'command')).toBeUndefined()

    expect(text('chat-2', 'title')).toBe('Call variants')
    expect(text('chat-2', 'directory')).toBe('/hpf/projects/lab/variants')
    // No account or partition set: only the environment state, in words.
    expect(text('chat-2', 'details')).toBe('Environment setup failed')
  })

  test('"Open chat" opens the right chat', async () => {
    await boot()

    await press('chat-2', HPC_SESSIONS.openChat)
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-2'))

    await press('chat-1', HPC_SESSIONS.openChat)
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))
  })

  test('the title is found by the stored id, also for a chat whose id hermes rotated', async () => {
    await boot({
      chats: [
        {
          _lineage_ids: ['chat-1', 'chat-1b'],
          _lineage_root_id: 'chat-1',
          id: 'chat-1b',
          title: 'Rotated'
        } as SessionInfo
      ]
    })

    expect(text('chat-1', 'title')).toBe('Rotated')
    // A chat this window does not know shows its working directory only.
    expect(text('chat-2', 'title')).toBeUndefined()
    expect(text('chat-2', 'directory')).toBe('/hpf/projects/lab/variants')
    expect(buttons('chat-2')).toContain(HPC_SESSIONS.openChat)
  })

  test('the Profile`s shell is named plainly and has no "Open chat"', async () => {
    await boot({ sessions: [hpcFixtureSession(null)] })

    expect(text('profile', 'title')).toBe(HPC_SESSIONS.profileShell)
    expect(buttons('profile')).toEqual([HPC_SESSIONS.end])
  })

  test('a waiting proposal and a chat with a command only', async () => {
    await boot({
      sessions: [
        hpcFixtureSession('chat-1', { dialogOpen: true, environment: null, values: null }),
        hpcFixtureSession('chat-2', {
          command: { startedAt: Date.now(), text: 'sleep 60' },
          environment: 'not_applied'
        })
      ]
    })

    expect(text('chat-1', 'waiting')).toBe(HPC_SESSIONS.waiting)
    expect(row('chat-1').textContent).toContain(HPC_SESSIONS.noSession)
    // Nothing to end where no session was accepted.
    expect(buttons('chat-1')).toEqual([HPC_SESSIONS.openChat])
    expect(text('chat-2', 'details')).toBe('Account lab_acct · Partition short · Environment not applied yet')
  })

  test('a running command shows on one line with its elapsed time, which counts each second', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(STARTED + 65_000)
    await boot()

    const command = within(row('chat-2')).getByTestId('athena-hpc-session-command').querySelector('code')!

    expect(command.textContent).toBe(LONG)
    expect(command.className).toContain('truncate')
    expect(command.className).toContain('font-mono')
    // All of it in the tooltip.
    expect(command.getAttribute('title')).toBe(LONG)
    expect(text('chat-2', 'elapsed')).toBe('1:05')

    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
    expect(text('chat-2', 'elapsed')).toBe('1:07')

    expect(hpcElapsed(0)).toBe('0:00')
    expect(hpcElapsed(3_723_000)).toBe('1:02:03')
    expect(hpcElapsed(-5)).toBe('0:00')
  })

  test('Stop is there only while a command runs; it stops that chat`s command and the row follows', async () => {
    await boot()

    expect(buttons('chat-1')).toEqual([HPC_SESSIONS.end, HPC_SESSIONS.openChat])
    expect(buttons('chat-2')).toEqual([HPC_SESSIONS.stop, HPC_SESSIONS.end, HPC_SESSIONS.openChat])

    await press('chat-2', HPC_SESSIONS.stop)
    await flush()

    expect(view.api.interrupt.mock.calls).toEqual([['chat-2']])
    expect(text('chat-2', 'command')).toBeUndefined()
    expect(buttons('chat-2')).toEqual([HPC_SESSIONS.end, HPC_SESSIONS.openChat])
    expect(rowIds()).toEqual(['chat-1', 'chat-2'])
  })

  test('a Stop main refuses is said in words', async () => {
    await boot()

    view.main.refuse = { failure: 'no_command', ok: false }
    await press('chat-2', HPC_SESSIONS.stop)
    await flush()

    expect(text('chat-2', 'failure')).toBe(HPC_SESSION_FAILURES.no_command)

    expect(hpcSessionFailure(null)).toBe(HPC_SESSION_NO_ANSWER)
    expect(hpcSessionFailure({ ok: true })).toBeNull()
    expect(Object.keys(HPC_SESSION_FAILURES).sort()).toEqual([
      'bad_request',
      'dialog_open',
      'no_command',
      'no_session',
      'no_window',
      'too_many_dialogs'
    ])
  })

  test('End asks once, then the row is gone', async () => {
    await boot()

    await press('chat-1', HPC_SESSIONS.end)

    // Asked first: nothing is ended yet.
    const dialog = screen.getByRole('dialog')

    expect(dialog.textContent).toContain(HPC_SESSIONS.endTitle)
    expect(dialog.textContent).toContain('Align the reads')
    expect(view.api.end).not.toHaveBeenCalled()

    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: HPC_SESSIONS.endConfirm })))
    await flush()

    expect(view.api.end.mock.calls).toEqual([['chat-1']])
    expect(rowIds()).toEqual(['chat-2'])
  })

  test('"Keep it" ends nothing, and an End main refuses is said in the dialog', async () => {
    await boot()

    await press('chat-1', HPC_SESSIONS.end)
    await act(
      async () =>
        void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: HPC_SESSIONS.endKeep }))
    )
    expect(view.api.end).not.toHaveBeenCalled()
    expect(rowIds()).toEqual(['chat-1', 'chat-2'])

    view.main.refuse = { failure: 'no_session', ok: false }
    await press('chat-1', HPC_SESSIONS.end)
    await act(
      async () =>
        void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: HPC_SESSIONS.endConfirm }))
    )
    await flush()

    expect(screen.getByRole('dialog').textContent).toContain(HPC_SESSION_FAILURES.no_session)
    expect(rowIds()).toEqual(['chat-1', 'chat-2'])
  })

  test('with no session the section says so; a session main sends later is listed', async () => {
    await boot({ sessions: [] })

    expect(screen.getByTestId('athena-hpc-sessions-empty').textContent).toBe('The agent has no session on the cluster.')
    expect(screen.queryByTestId('athena-hpc-sessions')).toBeNull()

    await act(async () => view.send([ONE]))
    expect(rowIds()).toEqual(['chat-1'])
    expect(screen.queryByTestId('athena-hpc-sessions-empty')).toBeNull()
  })

  test('it works while the agent is paused', async () => {
    await boot({ cluster: { paused: true } })

    expect(rowIds()).toEqual(['chat-1', 'chat-2'])
    await press('chat-2', HPC_SESSIONS.stop)
    expect(view.api.interrupt.mock.calls).toEqual([['chat-2']])
  })

  test('not connected: one line that it needs the connection, and no second Connect button', async () => {
    await boot({ cluster: { signedIn: false } })

    expect(screen.getByTestId('athena-hpc-sessions-not-connected').textContent).toBe(HPC_SESSIONS.notConnected)
    expect(screen.queryByTestId('athena-hpc-sessions')).toBeNull()
    expect(screen.getAllByRole('button', { name: HPC_STATUS.connect })).toHaveLength(1)
    expect(within(screen.getByTestId(`athena-hpc-page-section-${HPC_SESSIONS_ID}`)).queryByRole('button')).toBeNull()
  })

  test('the section is at order 20 on the page', async () => {
    await boot()

    const section = registry.getArea(HPC_PAGE_SECTIONS_AREA).find(entry => entry.id === HPC_SESSIONS_ID)

    expect(section?.order).toBe(20)
    expect(section?.source).toBe('athena')
  })

  test.each([{ f20: 'off' as const }, { f19: 'off' as const }, { variant: 'stock' as const }])(
    'with %o there is no such section',
    async setup => {
      await boot(setup)

      expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
      expect(screen.queryByTestId('athena-hpc-sessions')).toBeNull()
      expect(view.api.sessions).not.toHaveBeenCalled()
    }
  )

  test('a row going off takes the section out', async () => {
    await boot()
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA).map(entry => entry.id)).toEqual([HPC_SESSIONS_ID])

    await act(async () => setClientConfigSnapshot(hpcFixtureSnapshot({ f20: 'off' })))
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
  })
})
