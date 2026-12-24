// F37 slice 28: the question before a chat is deleted can also remove what Athena wrote from it. In each place that asks:
// a chat's menu (left panel, tab, header), the command center and the archived chats in Settings.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SessionActionsMenu } from '@/app/chat/sidebar/session-actions-menu'
import { CommandCenterView } from '@/app/command-center'
import { SessionsSettings } from '@/app/settings/sessions-settings'
import { ConfirmHost } from '@/components/confirm-host'
import { deleteSession } from '@/hermes'
import { I18nProvider } from '@/i18n'
import { settleConfirm } from '@/store/confirm'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeGatewayProfile } from '@/store/profile'
import { setSessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import type { SessionInfo } from '@/types/hermes'

import { applyFoldersConfig } from './folders-fixture'
import { $overviewsStale, OVERVIEW_FORGET_CHAT_RPC } from './overview'
import { OVERVIEW_TEXT as TEXT } from './overview-text'

const chat = {
  ended_at: null,
  id: 'chat-1',
  input_tokens: 0,
  is_active: false,
  last_active: 1,
  message_count: 3,
  model: null,
  output_tokens: 0,
  profile: 'lab',
  started_at: 1,
  title: 'Annotate both cohorts'
} as unknown as SessionInfo

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  deleteSession: vi.fn(async () => ({ ok: true })),
  getActionStatus: vi.fn(async () => ({ running: false })),
  getHermesConfigRecord: vi.fn(async () => ({ config: {} })),
  getLogs: vi.fn(async () => ({ lines: [] })),
  getStatus: vi.fn(async () => ({})),
  getUsageAnalytics: vi.fn(async () => ({}))
}))

vi.mock('@/app/command-center/maintenance', () => ({ MaintenancePanel: () => null }))

vi.mock('@/store/sidebar-archive', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  listEveryArchivedSession: vi.fn(async () => [chat])
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  ensureActiveGatewayOpen: vi.fn()
}))

const gw = await import('@/store/gateway')

let restore = () => {}

const request = vi.fn(async (_method: string, _params?: Record<string, unknown>): Promise<unknown> => ({ lines: 3 }))
const onDelete = vi.fn(async () => undefined)

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  request.mockReset().mockResolvedValue({ lines: 3 })
  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request } as never)
  $activeGatewayProfile.set('default')
  setSessions([chat])
  restore = applyFoldersConfig()
})

afterEach(() => {
  settleConfirm(false)
  cleanup()
  clearNotifications()
  restore()
  vi.clearAllMocks()
})

const show = (ui: ReactElement) =>
  render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        {ui}
        <ConfirmHost />
      </I18nProvider>
    </MemoryRouter>
  )

const button = (name: RegExp | string) => screen.findByRole('button', { name })
const box = () => screen.queryByRole('checkbox', { name: TEXT.forget(3) })

const forgets = () =>
  request.mock.calls.filter(([method]) => method === OVERVIEW_FORGET_CHAT_RPC).map(([, params]) => params)

async function askInMenu() {
  fireEvent.pointerDown(await button('chat menu'), { button: 0, ctrlKey: false })
  fireEvent.click(await screen.findByRole('menuitem', { name: /^Delete/ }))
}

const places = {
  'a chat’s menu': {
    ask: async () => {
      show(
        <SessionActionsMenu onDelete={onDelete} profile="lab" sessionId="chat-1" title="Annotate both cohorts">
          <button type="button">chat menu</button>
        </SessionActionsMenu>
      )
      await askInMenu()
    },
    deleted: () => onDelete,
    failed: () => screen.findByText(TEXT.notForgotten),
    yes: 'Delete'
  },
  'the archived chats': {
    ask: async () => {
      show(<SessionsSettings />)
      fireEvent.click(await button('Delete permanently'))
    },
    deleted: () => vi.mocked(deleteSession),
    failed: () => waitFor(() => expect(JSON.stringify($notifications.get())).toContain(TEXT.notForgotten)),
    yes: 'Delete permanently'
  },
  'the command center': {
    ask: async () => {
      show(
        <CommandCenterView
          initialSection="sessions"
          onClose={() => {}}
          onDeleteSession={onDelete}
          onOpenSession={() => {}}
        />
      )
      fireEvent.click(await button('Delete session'))
    },
    deleted: () => onDelete,
    failed: () => screen.findByText(TEXT.notForgotten),
    yes: 'Delete'
  }
}

/** The yes of the question itself: in the archived chats the button of the row has the same name. */
const confirmIt = async (name: string) => {
  const dialog = await screen.findByRole('dialog', { name: /delete/i })

  await act(
    async () =>
      void fireEvent.click([...dialog.querySelectorAll('button')].find(item => item.textContent!.trim() === name)!)
  )
}

describe.each(Object.entries(places))('%s', (_name, { ask, deleted, failed, yes }) => {
  test('the box is there unticked, and left alone the chat goes and the lines stay', async () => {
    await ask()
    await waitFor(() => expect(box()?.getAttribute('aria-checked')).toBe('false'))
    await confirmIt(yes)
    await waitFor(() => expect(deleted()).toHaveBeenCalledTimes(1))
    expect(forgets()).toEqual([{ profile: 'lab', remove: false, session_id: 'chat-1' }])
  })

  test('ticked, the lines go first, then the chat', async () => {
    const stale = $overviewsStale.get()

    await ask()
    await waitFor(() => expect(box()).not.toBeNull())
    fireEvent.click(box()!)

    let removed = (_answer: unknown) => {}

    request.mockImplementationOnce(() => new Promise(resolve => (removed = resolve)))
    await confirmIt(yes)
    expect(forgets().at(-1)).toEqual({ profile: 'lab', remove: true, session_id: 'chat-1' })
    expect(deleted()).not.toHaveBeenCalled()
    await act(async () => removed({ lines: 3 }))
    await waitFor(() => expect(deleted()).toHaveBeenCalledTimes(1))
    expect($overviewsStale.get()).toBe(stale + 1)
  })

  test('ticked, and the lines cannot be removed: the chat stays, and the user is told', async () => {
    await ask()
    await waitFor(() => expect(box()).not.toBeNull())
    fireEvent.click(box()!)
    request.mockRejectedValueOnce(new Error('Not connected'))
    await confirmIt(yes)
    await failed()
    expect(deleted()).not.toHaveBeenCalled()
  })

  test.each([
    ['there is nothing of it', () => request.mockResolvedValue({ lines: 0 })],
    ['the call fails', () => request.mockRejectedValue(new Error('Method not found'))],
    ['the call does not answer', () => request.mockReturnValue(new Promise(() => {}))],
    [
      'row F37d is off',
      () => {
        restore()
        restore = applyFoldersConfig({ F37d: 'off' })
      }
    ]
  ])('no box when %s, and the chat goes as before', async (why, arrange) => {
    arrange()
    await ask()
    await screen.findByRole('dialog', { name: /delete/i })
    await act(async () => {})
    expect(screen.queryByRole('checkbox')).toBeNull()
    await confirmIt(yes)
    await waitFor(() => expect(deleted()).toHaveBeenCalledTimes(1))
    expect(forgets()).toHaveLength(why.startsWith('row') ? 0 : 1)
  })
})

test('asked again after Cancel, the box is not ticked and nothing is remembered', async () => {
  await places['a chat’s menu'].ask()
  await waitFor(() => expect(box()).not.toBeNull())
  fireEvent.click(box()!)
  expect(box()!.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(await button('Cancel'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  await askInMenu()
  await waitFor(() => expect(box()?.getAttribute('aria-checked')).toBe('false'))
  await confirmIt('Delete')
  expect(onDelete).toHaveBeenCalledTimes(1)
  expect(forgets().map(params => params!.remove)).toEqual([false, false])
})

test('Space on the box is for the box: it does not answer the question', async () => {
  await places['a chat’s menu'].ask()
  await waitFor(() => expect(box()).not.toBeNull())
  fireEvent.keyDown(box()!, { key: ' ' })
  await act(async () => {})
  expect(onDelete).not.toHaveBeenCalled()
  fireEvent.keyDown(box()!, { key: 'Enter' })
  await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1))
})
