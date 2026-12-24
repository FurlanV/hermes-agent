// F37 slice 21: the line above a chat's message box, and the chat's sessions in its menu (row F37c).
// - One line, in this order: a proposal that waits, the HPC not connected, a command that runs, the agent paused, the
//   environment setup that failed, then jobs that run or wait and whose cards are not on screen. Else no line.
// - It is above the box, not in it, so it moves no text.
// - With the row on there is no chip and no label; all their acts are in the menu's two dialogs. Off, they are back.
// The composer is the app's own (`ChatBar`) and the menu is the app's own. Main is a stand-in (hpc-view-fixture.ts).
import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { SessionActionsMenu } from '@/app/chat/sidebar/session-actions-menu'
import { TIMELINE_REVEAL_EVENT } from '@/components/assistant-ui/thread/timeline-data'
import { I18nProvider } from '@/i18n'
import type { ChatMessage } from '@/lib/chat-messages'
import { $routeRequest } from '@/store/recovery-requests'
import { $messages } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { HpcViewJob, HpcViewSession } from '../../../electron/athena/hpc-view-types'

import { $jobCardsInView, cardPlace } from './chat-jobs'
import { chatLineKind, installChatLine } from './chat-line'
import { AthenaChatSessionDialog } from './chat-session-dialog'
import { $chatSessionDialog } from './chat-session-items'
import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { EXPEDITION_PAGE_ROUTE } from './expedition-page'
import { $expeditionChatSessions } from './expedition-session'
import { installExpeditionSessionLabel } from './expedition-session-label'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { installHpcJobsView } from './hpc-jobs-section'
import { resetHpcJobsView } from './hpc-jobs-view'
import { HPC_PAGE_ROUTE, installHpcPage } from './hpc-page'
import { $hpcSessionRequests } from './hpc-session'
import { installHpcSessionChip } from './hpc-session-chip'
import { installHpcStatusItem } from './hpc-status-item'
import { $hpcSessionsView, connectHpcView } from './hpc-view'
import {
  fakeHpcCluster,
  fakeHpcSessionsView,
  hpcFixtureJob,
  hpcFixtureSession,
  hpcFixtureSnapshot
} from './hpc-view-fixture'
import { jobCallOf } from './job-calls'
import { JobCard } from './job-card'
import { hpcCallFixture } from './job-card-fixture'
import { $jobRecords, installJobRecords } from './job-records'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

/** What the browser says of the cards: whether each is on screen. */
const observers = new Set<{ callback: IntersectionObserverCallback; node: Element | null }>()

class FakeIntersectionObserver {
  private readonly entry: { callback: IntersectionObserverCallback; node: Element | null }

  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback, node: null }
    observers.add(this.entry)
  }

  observe(node: Element) {
    this.entry.node = node
  }

  disconnect() {
    observers.delete(this.entry)
  }
}

const seen = (id: string, isIntersecting: boolean) =>
  act(async () => {
    for (const { callback, node } of observers) {
      if (node?.getAttribute('data-athena-job-card') === `hpc:${id}`) {
        callback([{ isIntersecting } as IntersectionObserverEntry], null as never)
      }
    }
  })

function Pane({ cards }: { cards: string[] }) {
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
          <SessionActionsMenu sessionId="chat-1" title="My chat">
            <button type="button">Chat menu</button>
          </SessionActionsMenu>
          <AthenaChatSessionDialog />
          <div data-composer-target="main">
            <div data-slot="aui_thread-viewport">
              {cards.map(id => (
                <JobCard call={jobCallOf(hpcCallFixture(id))!} key={id} />
              ))}
            </div>
            <ChatBar
              busy={false}
              disabled={false}
              gateway={null}
              onCancel={vi.fn()}
              onSubmit={vi.fn(async () => true)}
              sessionId="chat-1"
              state={{
                model: { canSwitch: false, model: 'gpt-6-sol', provider: 'athena' },
                tools: { enabled: false, label: '' },
                voice: { active: false, enabled: false }
              }}
            />
          </div>
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

const job = (id: string, name: string, patch: Partial<HpcViewJob> = {}) =>
  hpcFixtureJob(id, { chat: 'chat-1', elapsed: '12:00', name, ...patch })

const said = (id: string): ChatMessage[] => [
  { id: `user-${id}`, parts: [{ text: 'run it', type: 'text' }], role: 'user' },
  {
    id: `answer-${id}`,
    parts: [{ ...hpcCallFixture(id), toolCallId: `call-${id}`, type: 'tool-call' } as never],
    role: 'assistant'
  }
]

let offs: (() => void)[] = []
let cluster: ReturnType<typeof fakeHpcCluster>
let view: ReturnType<typeof fakeHpcSessionsView>

const pending = vi.fn()
const endExpedition = vi.fn(async () => ({ ok: true }))
const wait = (ms = 0) => act(async () => void (await new Promise(resolve => setTimeout(resolve, ms))))

async function boot(
  setup: {
    calls?: string[]
    cards?: string[]
    cluster?: Parameters<typeof fakeHpcCluster>[0]
    expedition?: boolean
    f37c?: 'off'
    jobs?: HpcViewJob[]
    sessions?: HpcViewSession[]
  } = {}
) {
  cluster = fakeHpcCluster(setup.cluster)
  view = fakeHpcSessionsView(setup.sessions ?? [], setup.jobs)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    expeditionSession: {
      answer: vi.fn(),
      onChanged: () => () => {},
      onSessionsChanged: () => () => {},
      pending: async () => [],
      sessions: async () => (setup.expedition ? [{ chat: 'chat-1', projectName: 'Pipelines' }] : [])
    },
    expeditionView: { end: endExpedition },
    hpcCluster: cluster.api,
    hpcSession: { answer: vi.fn(), onChanged: () => () => {}, pending },
    hpcView: view.api,
    policy: { record: vi.fn() }
  }

  const base = hpcFixtureSnapshot({ f37c: setup.f37c })

  $messages.set((setup.calls ?? setup.cards ?? []).flatMap(said))
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcStatusItem(),
    installHpcPage(),
    installHpcJobsView(),
    connectHpcView(),
    installHpcSessionChip(),
    installExpeditionSessionLabel(),
    installJobRecords(),
    installChatLine()
  ]
  setClientConfigSnapshot({
    ...base,
    config: { ...base.config, features: { ...(base.config.features as object), F28: 'on' } }
  })
  await wait()

  const shown = render(<Pane cards={setup.cards ?? []} />)

  await wait(50)

  return shown
}

const line = () => document.querySelector<HTMLElement>('[data-slot="athena-chat-line"]')
const press = (name: string) => act(async () => void fireEvent.click(within(line()!).getByRole('button', { name })))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  observers.clear()
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $hpcSessionsView.set([])
  $hpcSessionRequests.set([])
  $expeditionChatSessions.set([])
  $chatSessionDialog.set(null)
  $jobCardsInView.set({})
  $jobRecords.set({})
  $messages.set([])
  $routeRequest.set(null)
  resetHpcJobsView()
  vi.clearAllMocks()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('jobs of the chat', () => {
  test('no line while nothing runs or the card is on screen; a line once it is not', async () => {
    await boot({ cards: ['4103'], jobs: [job('4103', 'annotate-cohorts')] })
    expect(line()).toBeNull()

    await seen('4103', false)
    expect(line()!.textContent).toBe('Running from this chat: annotate-cohorts on HPC, 12 minShow')

    await seen('4103', true)
    expect(line()).toBeNull()
  })

  test('says "Also" while the card of another job of the chat is on screen', async () => {
    await boot({ cards: ['4103', '4104'], jobs: [job('4103', 'annotate-cohorts'), job('4104', 'qc')] })
    await seen('4103', false)
    expect(line()!.textContent).toBe('Also running from this chat: annotate-cohorts on HPC, 12 minShow')

    await seen('4104', false)
    expect(line()!.textContent).toBe('Running from this chat: 2 jobsShow')
  })

  test('is worded as before with the look off', async () => {
    await boot({ calls: ['4103'], jobs: [job('4103', 'annotate-cohorts')] })
    act(() => {
      const { config, ...rest } = $clientConfig.get()!

      setClientConfigSnapshot({ ...rest, config: { ...config, features: { ...(config.features as object), F37: 'off' } } })
    })
    expect(line()!.textContent).toBe('annotate-cohorts is running on HPC, 12 minShow')
  })

  test('no line for a job that ended, and none for another chat`s', async () => {
    await boot({
      calls: ['4103'],
      jobs: [
        job('4103', 'annotate-cohorts', { phase: 'ended', state: 'COMPLETED' }),
        job('4104', 'other', { chat: 'chat-2' })
      ]
    })
    expect(line()).toBeNull()
  })

  test('several jobs are one line, and "Show" scrolls to the newest', async () => {
    await boot({
      cards: ['4103', '4104', '4105'],
      jobs: [job('4103', 'a'), job('4104', 'b'), job('4105', 'c', { phase: 'waiting', state: 'PENDING' })]
    })

    for (const id of ['4103', '4104', '4105']) {
      await seen(id, false)
    }

    expect(line()!.textContent).toBe('Running or waiting from this chat: 3 jobsShow')

    const revealed: string[] = []

    document.querySelector('[data-slot="aui_thread-viewport"]')!.addEventListener(TIMELINE_REVEAL_EVENT, event => {
      const { complete, id } = (event as CustomEvent).detail

      revealed.push(id)
      complete(id)
    })
    await press('Show')
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1))
    expect(revealed).toEqual(['user-4105'])

    const card = vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0] as HTMLElement

    expect(card.dataset.athenaJobCard).toBe('hpc:4105')
    // The line goes when the card is seen: the focus is not lost with it.
    expect(document.activeElement).toBe(card)
  })

  test('a job whose call is not loaded is told too, and "Show" opens the HPC page', async () => {
    await boot({ jobs: [job('4001', 'old-one')] })
    expect(line()!.textContent).toContain('Running from this chat: old-one on HPC')
    await press('Show')
    expect(JSON.stringify($routeRequest.get())).toContain(HPC_PAGE_ROUTE)
  })

  test('the line is above the box and outside it, and says nothing to a screen reader as time passes', async () => {
    await boot({ calls: ['4103'], jobs: [job('4103', 'annotate-cohorts')] })

    const box = document.querySelector('[data-slot="composer-root"]')!

    expect(box.contains(line())).toBe(false)
    expect(line()!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(line()!.closest('[data-slot="composer-dock"]')).not.toBeNull()
    expect(line()!.previousElementSibling!.textContent).toBe('')
    expect(line()!.querySelector('[role=status]')).toBeNull()
  })
})

describe('what needs the user', () => {
  test('comes before the jobs, in this order', () => {
    const command = { startedAt: 1, text: 'sleep' }
    const all = { command, dialogOpen: true, environment: 'failed' as const }
    const up = { paused: true, state: 'paused' as const }
    const jobs = { hpcJobs: true, jobs: 2 }

    expect(chatLineKind(all, { paused: true, state: 'not_connected' }, jobs)).toBe('waiting')
    expect(chatLineKind({ ...all, dialogOpen: false }, { paused: true, state: 'lost' }, jobs)).toBe('connect')
    expect(chatLineKind({ ...all, dialogOpen: false }, up, jobs)).toBe('command')
    expect(chatLineKind({ ...all, command: null, dialogOpen: false }, up, jobs)).toBe('paused')
    expect(
      chatLineKind({ ...all, command: null, dialogOpen: false }, { paused: false, state: 'connected' }, jobs)
    ).toBe('setup_failed')
    expect(chatLineKind(null, { paused: true, state: 'paused' }, jobs)).toBe('jobs')
    expect(chatLineKind(null, { paused: false, state: 'not_connected' }, { hpcJobs: false, jobs: 0 })).toBeNull()
  })

  test('a proposal that waits is seen without opening a menu, and "Review" brings its dialog', async () => {
    await boot({ sessions: [hpcFixtureSession('chat-1', { dialogOpen: true, environment: null, values: null })] })
    expect(line()!.textContent).toBe('Athena is waiting for your answer about HPCReview')
    expect(line()!.previousElementSibling!.textContent).toBe('Athena is waiting for your answer about HPC')
    pending.mockResolvedValue([{ id: 'r1', values: { workingDirectory: '/a', writeFolders: [] } }])
    await press('Review')
    expect($hpcSessionRequests.get()).toHaveLength(1)
  })

  test('the HPC not connected: Connect signs in', async () => {
    await boot({ cluster: { signedIn: false }, sessions: [hpcFixtureSession('chat-1')] })
    expect(line()!.textContent).toBe('HPC not connectedConnect')
    await press('Connect')
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
  })

  test('a command that runs: Stop stops it', async () => {
    await boot({
      sessions: [hpcFixtureSession('chat-1', { command: { startedAt: Date.now() - 125_000, text: 'sleep 600' } })]
    })
    expect(line()!.textContent).toMatch(/^A command is running on HPC, 2:0\dStop$/)
    await press('Stop')
    expect(view.api.interrupt.mock.calls).toEqual([['chat-1']])
    expect(line()).toBeNull()
  })

  test('the agent paused: Resume; a refusal is said in the line', async () => {
    await boot({ cluster: { paused: true }, sessions: [hpcFixtureSession('chat-1')] })
    expect(line()!.textContent).toBe('The agent is paused on HPCResume agent')
    cluster.api.pause.mockRejectedValueOnce(new Error('no'))
    await press('Resume agent')
    expect(within(line()!).getByRole('alert').textContent).toBe('Athena could not change the pause. Try again.')
    await press('Resume agent')
    expect(line()).toBeNull()
  })
})

describe('the chat`s menu', () => {
  const openMenu = async (item: string) => {
    await act(async () => void fireEvent.keyDown(screen.getByRole('button', { name: 'Chat menu' }), { key: 'Enter' }))
    await act(async () => void fireEvent.click(await screen.findByRole('menuitem', { name: item })))
    await wait(20)
  }

  test('has every act the chip`s popover has', async () => {
    await boot({
      jobs: [job('4103', 'annotate-cohorts')],
      sessions: [hpcFixtureSession('chat-1', { command: { startedAt: Date.now(), text: 'sleep 600' } })]
    })
    expect(screen.queryByTestId('athena-hpc-chip')).toBeNull()
    await openMenu('HPC session…')

    const dialog = await screen.findByTestId('athena-chat-hpc-session')

    expect(dialog.textContent).toContain('/hpf/largeprojects/tcagstor/users/researcher1/run')
    expect(dialog.textContent).toContain('lab_acct')
    expect(dialog.textContent).toContain('annotate-cohorts')

    const button = (name: string) => within(dialog).getByRole('button', { name })

    for (const name of ['Stop', 'Edit session', 'End session', 'Pause agent', 'Open HPC']) {
      button(name)
    }

    await act(async () => void fireEvent.click(button('Edit session')))
    expect(view.api.edit.mock.calls).toEqual([['chat-1']])
    // The session dialog takes its place.
    expect(screen.queryByTestId('athena-chat-hpc-session')).toBeNull()
  })

  test('"End session" asks once, then ends it', async () => {
    await boot({ sessions: [hpcFixtureSession('chat-1')] })
    await openMenu('HPC session…')
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'End session' })))
    screen.getByText('End this session?')
    expect(view.api.end).not.toHaveBeenCalled()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'End session' })))
    expect(view.api.end.mock.calls).toEqual([['chat-1']])
  })

  test('names the Expedition project, with End session and Open Expedition', async () => {
    await boot({ expedition: true })
    expect(screen.queryByTestId('athena-expedition-label')).toBeNull()
    await openMenu('Expedition session…')

    const dialog = await screen.findByTestId('athena-chat-expedition-session')

    expect(dialog.textContent).toContain('Pipelines')
    within(dialog).getByRole('button', { name: 'End session' })
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Open Expedition' })))
    expect(JSON.stringify($routeRequest.get())).toContain(EXPEDITION_PAGE_ROUTE)
    expect($chatSessionDialog.get()).toBeNull()
  })

  test('has neither item in a chat with no session', async () => {
    await boot()
    await act(async () => void fireEvent.keyDown(screen.getByRole('button', { name: 'Chat menu' }), { key: 'Enter' }))
    await screen.findAllByRole('menuitem')
    expect(screen.queryByRole('menuitem', { name: /session…/ })).toBeNull()
  })
})

test('with row F37c off: the chip and the label as before, no line, and no items in the menu', async () => {
  await boot({
    calls: ['4103'],
    expedition: true,
    f37c: 'off',
    jobs: [job('4103', 'annotate-cohorts')],
    sessions: [hpcFixtureSession('chat-1', { dialogOpen: true })]
  })
  screen.getByTestId('athena-hpc-chip')
  screen.getByTestId('athena-expedition-label')
  expect(line()).toBeNull()
  await act(async () => void fireEvent.keyDown(screen.getByRole('button', { name: 'Chat menu' }), { key: 'Enter' }))
  await screen.findAllByRole('menuitem')
  expect(screen.queryByRole('menuitem', { name: /session…/ })).toBeNull()
})

test('a card is known by its pane and its job', () => {
  expect(cardPlace('main', 'hpc:1')).not.toBe(cardPlace('tile:a', 'hpc:1'))
})
