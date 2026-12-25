// F20 slice 10: the session chip in the chat's composer.
// - The chip shows only in a chat main lists: one with a session, a waiting proposal or a running command. In every
//   other chat, with row F19 or F20 off and in a stock build, the composer is exactly as it is without the chip.
// - It says: the working directory's last folder and the account; a spinner and the elapsed time while a command
//   runs; setup failed; waiting for your answer; not connected; agent paused.
// - The popover has the session's values, the running command with Stop, this chat's jobs that run or wait, and
//   "Edit session", "End session" (asks once), "Pause agent" / "Resume agent" and "Open HPC".
// The composer is the app's own (`ChatBar`). Main is a stand-in (hpc-view-fixture.ts).
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import type { ChatBarState } from '@/app/chat/composer/types'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { createClientSessionState } from '@/lib/chat-runtime'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { $sessionStates } from '@/store/session-states'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { HpcViewJob, HpcViewSession } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { installHpcJobsView } from './hpc-jobs-section'
import { resetHpcJobsView } from './hpc-jobs-view'
import { HPC_PAGE, HPC_PAGE_ROUTE, installHpcPage } from './hpc-page'
import {
  HPC_CHIP,
  HPC_SESSION_CHIP_ID,
  hpcChipLabel,
  hpcChipState,
  hpcLastFolder,
  installHpcSessionChip
} from './hpc-session-chip'
import { HPC_SESSION_FAILURES, HPC_SESSIONS } from './hpc-sessions-section'
import { HPC_STATUS, installHpcStatusItem } from './hpc-status-item'
import { $hpcSessionsView, connectHpcView } from './hpc-view'
import {
  fakeHpcCluster,
  fakeHpcSessionsView,
  hpcFixtureJob,
  type HpcFixtureRows,
  hpcFixtureSession,
  hpcFixtureSnapshot
} from './hpc-view-fixture'
import { resetLocalModels } from './local-models'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const STARTED = Date.UTC(2026, 11, 9, 12, 0, 0)
const ONE = hpcFixtureSession('chat-1')
const OTHER = hpcFixtureSession('chat-2', { command: { startedAt: STARTED, text: 'sleep 600' } })

const state: ChatBarState = {
  model: { canSwitch: false, model: 'gpt-6-sol', provider: 'athena' },
  tools: { enabled: false, label: '' },
  voice: { enabled: false, active: false }
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

/** The app's composer, for the chat with this runtime id (null: a chat not sent yet). */
function Composer({ sessionId }: { sessionId: null | string }) {
  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: [] as ThreadMessageLike[],
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <ChatBar
            busy={false}
            disabled={false}
            gateway={null}
            onCancel={vi.fn()}
            onSubmit={vi.fn(async () => true)}
            sessionId={sessionId}
            state={state}
          />
          <Where />
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

/** The chip is there while row F37c is off; on, the line and the chat's menu take its place (chat-line.test.tsx). */
const chipSnapshot = (setup: HpcFixtureRows = {}) => hpcFixtureSnapshot({ ...setup, f37c: 'off' })

interface Setup extends HpcFixtureRows {
  cluster?: Parameters<typeof fakeHpcCluster>[0]
  /** False: the composer is rendered with nothing of the chip installed (the composer "as today"). */
  installed?: boolean
  jobs?: HpcViewJob[]
  sessionId?: null | string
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

/**
 * A composer that mounts takes the caret, now and once more a frame later. A popover open by then would close as the
 * focus leaves it, so the tests wait for that first.
 */
const settle = () =>
  act(async () => {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(50)
    } else {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  })

/** The window as boot.ts wires it, connected to the HPC unless told otherwise, with one chat's composer shown. */
async function boot(setup: Setup = {}) {
  cluster = fakeHpcCluster(setup.cluster)
  view = fakeHpcSessionsView(setup.sessions ?? [ONE, OTHER], setup.jobs)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: cluster.api,
    hpcView: view.api,
    policy: { record: vi.fn() }
  }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcStatusItem(),
    installHpcPage(),
    installHpcJobsView(),
    connectHpcView(),
    ...(setup.installed === false ? [] : [installHpcSessionChip()])
  ]
  setClientConfigSnapshot(chipSnapshot(setup))
  await flush()

  const shown = render(<Composer sessionId={setup.sessionId === undefined ? 'chat-1' : setup.sessionId} />)

  await settle()

  return shown
}

const chip = () => screen.queryByTestId('athena-hpc-chip')
const chipState = () => chip()?.getAttribute('data-athena-hpc-chip')
const open = () => act(async () => void fireEvent.click(chip()!))
const popover = () => screen.getByTestId('athena-hpc-chip-popover')
const press = (name: string) => act(async () => void fireEvent.click(within(popover()).getByRole('button', { name })))

const actions = () =>
  within(popover())
    .getAllByRole('button')
    .map(button => button.textContent)

/** The composer's markup, without the ids React and Radix make up, and without the hint the app picks at random. */
const markup = (container: HTMLElement) =>
  container.innerHTML.replace(
    /\s(id|aria-controls|aria-labelledby|aria-describedby|for|data-placeholder)="[^"]*"/g,
    ' $1'
  )

function unmount() {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $sessionStates.set({})
}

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
  $sessionStates.set({})
  $routeRequest.set(null)
  resetHpcJobsView()
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('where the chip shows', () => {
  test('in a chat with a session, before the model pill, and no wider than it may be', async () => {
    const { container } = await boot()

    expect(chipState()).toBe('connected')
    expect(chip()!.textContent).toBe('run · lab_acct')
    expect(chip()!.getAttribute('title')).toBe('/hpf/largeprojects/tcagstor/users/researcher1/run')

    // Before the model pill, in the same row.
    const pill = container.querySelector<HTMLElement>('[data-tour="model-pill"]')!

    expect(pill).not.toBeNull()
    expect(chip()!.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(chip()!.parentElement).toBe(pill.closest('[class*="grid-area:controls"]'))

    // It gives width back before the model pill is pushed out: it may shrink, is capped, and its words truncate.
    expect(chip()!.className).toMatch(/\bshrink\b/)
    expect(chip()!.className).toContain('min-w-0')
    expect(chip()!.className).toContain('max-w-44')
    expect(chip()!.querySelector('.truncate')?.textContent).toBe('run · lab_acct')

    const contribution = registry.getArea(COMPOSER_AREAS.actions).find(entry => entry.id === HPC_SESSION_CHIP_ID)

    expect(contribution?.source).toBe('athena')
  })

  test('in a chat with only a waiting proposal, and in one with only a running command', async () => {
    await boot({ sessions: [hpcFixtureSession('chat-1', { dialogOpen: true, environment: null, values: null })] })
    expect(chipState()).toBe('waiting')
    expect(chip()!.textContent).toBe(HPC_CHIP.waiting)

    cleanup()
    await act(async () =>
      view.send([
        hpcFixtureSession('chat-1', {
          command: { startedAt: Date.now(), text: 'sleep 5' },
          environment: null,
          values: null
        })
      ])
    )
    render(<Composer sessionId="chat-1" />)
    await settle()
    expect(chipState()).toBe('running')
  })

  test('the chat is found by its stored id, from the composer`s runtime id', async () => {
    $sessionStates.set({ 'runtime-9': { ...createClientSessionState(null), storedSessionId: 'chat-2' } })
    await boot({ sessionId: 'runtime-9' })

    // Chat 2 runs a command; chat 1 does not.
    expect(chipState()).toBe('running')
  })

  test('the composer is as it is today in a chat with no session, in a chat not sent yet, and with a row off', async () => {
    const cases: Setup[] = [
      // Rows on, and this chat holds nothing on the cluster (another chat does).
      { sessions: [OTHER] },
      { sessions: [] },
      // A chat not sent yet has no id.
      { sessionId: null },
      // The Profile's shell is no chat's.
      { sessions: [hpcFixtureSession(null)] },
      { f20: 'off' },
      { f19: 'off' },
      { variant: 'stock' }
    ]

    for (const setup of cases) {
      // The same composer with nothing of the chip installed.
      const plain = markup((await boot({ ...setup, installed: false })).container)

      expect(plain).toContain('data-tour="model-pill"')
      unmount()

      const { container } = await boot(setup)

      expect(chip(), JSON.stringify(setup)).toBeNull()
      expect(markup(container), JSON.stringify(setup)).toBe(plain)
      unmount()
    }
  })

  test.each([{ f20: 'off' as const }, { f19: 'off' as const }, { variant: 'stock' as const }])(
    'with %o nothing is contributed to the composer',
    async setup => {
      await boot(setup)

      expect(registry.getArea(COMPOSER_AREAS.actions)).toEqual([])
      expect(view.api.sessions).not.toHaveBeenCalled()
    }
  )

  test('a row going off takes the chip out; a session that ends takes it out too', async () => {
    await boot()
    expect(chip()).not.toBeNull()

    await act(async () => view.send([OTHER]))
    expect(chip()).toBeNull()

    await act(async () => view.send([ONE]))
    expect(chip()).not.toBeNull()

    await act(async () => setClientConfigSnapshot(chipSnapshot({ f20: 'off' })))
    expect(chip()).toBeNull()
    expect(registry.getArea(COMPOSER_AREAS.actions)).toEqual([])
  })
})

describe('what the chip says', () => {
  test('a command running: a spinner and the elapsed time, counted each second', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(STARTED + 125_000)
    await boot({ sessionId: 'chat-2' })

    expect(chipState()).toBe('running')
    expect(screen.getByTestId('athena-hpc-chip-elapsed').textContent).toBe('2:05')
    expect(chip()!.querySelector('[role="status"], [aria-label="Running"]')).not.toBeNull()

    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)))
    expect(screen.getByTestId('athena-hpc-chip-elapsed').textContent).toBe('2:08')
  })

  test('setup failed, not connected, agent paused', async () => {
    await boot({ sessions: [hpcFixtureSession('chat-1', { environment: 'failed' })] })
    expect(chipState()).toBe('setup_failed')
    expect(chip()!.textContent).toBe(HPC_CHIP.setupFailed)

    // The agent paused.
    await act(async () => cluster.set({ paused: true }))
    expect(chipState()).toBe('paused')
    expect(chip()!.textContent).toBe(HPC_CHIP.paused)

    // The connection went: that is said first.
    await act(async () => cluster.set({ signedIn: false }))
    expect(chipState()).toBe('not_connected')
    expect(chip()!.textContent).toBe(HPC_CHIP.notConnected)
  })

  test('the state, from main`s entry and the connection', () => {
    const connected = { paused: false, state: 'connected' as const }
    const entry = { command: null, dialogOpen: false, environment: 'applied' as const }
    const running = { ...entry, command: { startedAt: 1, text: 'ls' } }

    expect(hpcChipState(entry, connected)).toBe('connected')
    expect(hpcChipState({ ...entry, environment: 'not_applied' }, connected)).toBe('connected')
    expect(hpcChipState({ ...entry, environment: 'failed' }, connected)).toBe('setup_failed')
    expect(hpcChipState(running, connected)).toBe('running')
    expect(hpcChipState({ ...running, dialogOpen: true }, connected)).toBe('waiting')
    expect(hpcChipState(entry, { paused: true, state: 'paused' })).toBe('paused')
    expect(hpcChipState({ ...entry, dialogOpen: true }, { paused: true, state: 'paused' })).toBe('waiting')

    for (const down of ['not_connected', 'lost', 'connecting'] as const) {
      expect(hpcChipState(running, { paused: false, state: down })).toBe('not_connected')
    }

    expect(hpcChipLabel('not_connected', ONE, { state: 'connecting' })).toBe(HPC_CHIP.connecting)
    expect(hpcChipLabel('not_connected', ONE, { state: 'lost' })).toBe(HPC_CHIP.notConnected)
    // No account set: the folder alone. No session yet: the name.
    expect(hpcChipLabel('connected', { values: { ...ONE.values!, account: null } }, connected)).toBe('run')
    expect(hpcChipLabel('connected', { values: null }, connected)).toBe(HPC_CHIP.name)

    expect(hpcLastFolder('/hpf/projects/lab/run/')).toBe('run')
    expect(hpcLastFolder('/')).toBe('/')
  })
})

describe('the popover', () => {
  test('the session`s values and the actions', async () => {
    await boot()
    await open()

    const values = [...screen.getByTestId('athena-hpc-chip-values').children].map(child => child.textContent)

    expect(values).toEqual([
      HPC_CHIP.workingDirectory,
      '/hpf/largeprojects/tcagstor/users/researcher1/run',
      HPC_CHIP.account,
      'lab_acct',
      HPC_CHIP.partition,
      'short',
      HPC_CHIP.environment,
      HPC_CHIP.environmentStates.applied
    ])
    // No command runs: no Stop. No job of this chat: no list.
    expect(actions()).toEqual([HPC_CHIP.edit, HPC_CHIP.end, HPC_STATUS.pause, HPC_PAGE.open])
    expect(screen.queryByTestId('athena-hpc-chip-jobs')).toBeNull()
    expect(within(popover()).queryByTestId('athena-hpc-session-command')).toBeNull()
  })

  test('the running command with Stop, which stops this chat`s command', async () => {
    await boot({ sessionId: 'chat-2' })
    await open()

    expect(within(popover()).getByTestId('athena-hpc-session-command').textContent).toContain('sleep 600')
    expect(actions()[0]).toBe(HPC_SESSIONS.stop)

    await press(HPC_SESSIONS.stop)
    await flush()

    expect(view.api.interrupt.mock.calls).toEqual([['chat-2']])
    expect(chipState()).toBe('connected')
    expect(within(popover()).queryByTestId('athena-hpc-session-command')).toBeNull()
    expect(actions()).not.toContain(HPC_SESSIONS.stop)
  })

  test('"Edit session" asks main for the session dialog of this chat, and makes way for it', async () => {
    await boot()
    await open()
    await press(HPC_CHIP.edit)
    await flush()

    expect(view.api.edit.mock.calls).toEqual([['chat-1']])
    expect(screen.queryByTestId('athena-hpc-chip-popover')).toBeNull()

    // A refusal is said in words, in the popover.
    view.main.refuse = { failure: 'dialog_open', ok: false }
    await open()
    await press(HPC_CHIP.edit)
    await flush()

    expect(screen.getByTestId('athena-hpc-chip-failure').textContent).toBe(HPC_SESSION_FAILURES.dialog_open)
  })

  test('"End session" asks once, then the session is ended and the chip is gone', async () => {
    await boot()
    await open()
    await press(HPC_CHIP.end)

    const dialog = screen.getByRole('dialog')

    expect(dialog.textContent).toContain(HPC_SESSIONS.endTitle)
    expect(view.api.end).not.toHaveBeenCalled()

    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: HPC_SESSIONS.endConfirm })))
    await flush()

    expect(view.api.end.mock.calls).toEqual([['chat-1']])
    expect(chip()).toBeNull()
  })

  test('"Pause agent" and "Resume agent"', async () => {
    await boot()
    await open()
    await press(HPC_STATUS.pause)
    await flush()

    expect(cluster.api.pause.mock.calls).toEqual([[true]])
    expect(chipState()).toBe('paused')

    await press(HPC_STATUS.resume)
    await flush()

    expect(cluster.api.pause.mock.calls).toEqual([[true], [false]])
    expect(chipState()).toBe('connected')
  })

  test('this chat`s jobs that run or wait are listed; another chat`s and the ended ones are not', async () => {
    await boot({
      jobs: [
        hpcFixtureJob('1001', { chat: 'chat-1', name: 'align' }),
        hpcFixtureJob('1002', {
          chat: 'chat-1',
          elapsed: '0:00',
          phase: 'waiting',
          reason: 'Priority',
          state: 'PENDING'
        }),
        hpcFixtureJob('1003', { chat: 'chat-2', name: 'other chat' }),
        hpcFixtureJob('1004', { chat: null, name: 'no chat' }),
        hpcFixtureJob('990', { chat: 'chat-1', ended: '2026-12-08T10:10:00', phase: 'ended', state: 'COMPLETED' })
      ]
    })
    await open()
    await flush()

    const jobs = screen.getByTestId('athena-hpc-chip-jobs')

    expect([...jobs.querySelectorAll('[data-testid^="athena-hpc-chip-job-"]')].map(row => row.textContent)).toEqual([
      '1001 alignRUNNING · 5:00',
      '1002 job 1002PENDING · Priority'
    ])
    expect(jobs.textContent).not.toContain('other chat')
  })

  test('"Open HPC" opens the page and closes the popover', async () => {
    await boot()
    expect(screen.getByTestId('where').textContent).toBe('/')

    await open()
    await press(HPC_PAGE.open)

    expect(screen.getByTestId('where').textContent).toBe(HPC_PAGE_ROUTE)
    expect(screen.queryByTestId('athena-hpc-chip-popover')).toBeNull()
  })

  test('not connected, the popover says so and still ends the session', async () => {
    await boot({ cluster: { signedIn: false } })
    await open()

    expect(popover().textContent).toContain(HPC_CHIP.notConnectedHint)
    expect(actions()).toEqual([HPC_CHIP.edit, HPC_CHIP.end, HPC_STATUS.pause, HPC_PAGE.open])
  })
})
