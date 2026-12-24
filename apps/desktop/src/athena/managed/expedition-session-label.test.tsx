// F28 slice 22: the Expedition label by the chat input (decision 12).
// - It appears in a chat whose Expedition session main lists as accepted, naming "Expedition" and the project, and goes
//   when main says the session ended. Another chat does not show it. With row F28 off there is no label.
// - It only names: no popover, no button, no action, and no native `title=`.
// - A chat with an HPC session and an Expedition session shows both, the HPC chip and this label.
// The composer is the app's own (`ChatBar`). Main is a stand-in (`window.athenaDesktop.expeditionSession`, and the HPC's
// hpc-view-fixture.ts).
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import type { ChatBarState } from '@/app/chat/composer/types'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { $sessionStates } from '@/store/session-states'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { ExpeditionChatSession } from '../../../electron/athena/expedition-session-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $expeditionChatSessions } from './expedition-session'
import {
  EXPEDITION_LABEL,
  EXPEDITION_SESSION_LABEL_ID,
  installExpeditionSessionLabel
} from './expedition-session-label'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster } from './hpc-cluster'
import { installHpcPage } from './hpc-page'
import { installHpcSessionChip } from './hpc-session-chip'
import { installHpcStatusItem } from './hpc-status-item'
import { $hpcSessionsView, connectHpcView } from './hpc-view'
import { fakeHpcCluster, fakeHpcSessionsView, hpcFixtureSession, hpcFixtureSnapshot } from './hpc-view-fixture'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const state: ChatBarState = {
  model: { canSwitch: false, model: 'gpt-6-sol', provider: 'athena' },
  tools: { enabled: false, label: '' },
  voice: { enabled: false, active: false }
}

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
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

/** Main's list of the chats that have an Expedition session, stood in: it tells the window as main does. */
function fakeSessions(initial: ExpeditionChatSession[] = []) {
  let listener: (sessions: ExpeditionChatSession[]) => void = () => {}
  let current = initial

  return {
    api: {
      answer: vi.fn(),
      onChanged: vi.fn(() => () => {}),
      onSessionsChanged: vi.fn((callback: (sessions: ExpeditionChatSession[]) => void) => {
        listener = callback

        return () => {
          listener = () => {}
        }
      }),
      pending: vi.fn(async () => []),
      sessions: vi.fn(async () => current)
    },
    push: (next: ExpeditionChatSession[]) => {
      current = next
      listener(next)
    }
  }
}

const snapshot = (f28: 'off' | 'on' = 'on'): ClientConfigSnapshot => {
  // The label is there while row F37c is off; on, the chat's menu names the project (chat-line.test.tsx).
  const base = hpcFixtureSnapshot({ f37c: 'off' })

  return { ...base, config: { ...base.config, features: { ...(base.config.features as object), F28: f28 } } }
}

const flush = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

let offs: (() => void)[] = []

async function boot(
  options: { f28?: 'off' | 'on'; hpc?: boolean; sessionId?: null | string; sessions?: ExpeditionChatSession[] } = {}
) {
  const main = fakeSessions(options.sessions ?? [{ chat: 'chat-1', projectName: 'Pipelines' }])
  const cluster = fakeHpcCluster()

  const view = fakeHpcSessionsView(options.hpc ? [hpcFixtureSession('chat-1')] : [])

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    expeditionSession: main.api,
    hpcCluster: cluster.api,
    hpcView: view.api,
    policy: { record: vi.fn() }
  }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcStatusItem(),
    installHpcPage(),
    connectHpcView(),
    installHpcSessionChip(),
    installExpeditionSessionLabel()
  ]
  setClientConfigSnapshot(snapshot(options.f28))
  await flush()
  render(<Composer sessionId={options.sessionId === undefined ? 'chat-1' : options.sessionId} />)
  await flush()

  return main
}

const label = () => screen.queryByTestId('athena-expedition-label')

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcSessionsView.set([])
  $expeditionChatSessions.set([])
  $sessionStates.set({})
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the Expedition label by the chat input', () => {
  test('a chat with an accepted session shows "Expedition" and its project, and nothing to press', async () => {
    await boot()

    const shown = label()!

    expect(shown.textContent).toBe(`${EXPEDITION_LABEL.name}Pipelines`)
    expect(shown.getAttribute('aria-label')).toBe('Expedition: Pipelines')
    // It only names: no button, no popover trigger, and no native title.
    expect(within(shown).queryAllByRole('button')).toEqual([])
    expect(shown.closest('button')).toBeNull()
    expect(shown.hasAttribute('title')).toBe(false)
    expect(shown.getAttribute('aria-haspopup')).toBeNull()
  })

  test('it appears when the session is accepted and goes when it ends', async () => {
    const main = await boot({ sessions: [] })

    expect(label()).toBeNull()
    act(() => main.push([{ chat: 'chat-1', projectName: 'Shared results' }]))
    expect(label()?.textContent).toContain('Shared results')
    act(() => main.push([]))
    expect(label()).toBeNull()
  })

  test('another chat does not show it, nor a chat not stored yet', async () => {
    await boot({ sessionId: 'chat-2' })
    expect(label()).toBeNull()
    cleanup()
    render(<Composer sessionId={null} />)
    await flush()
    expect(label()).toBeNull()
  })

  test('with row F28 off there is no label, and none is put in the composer', async () => {
    const main = await boot({ f28: 'off' })

    expect(label()).toBeNull()
    expect(main.api.sessions).not.toHaveBeenCalled()
    expect(registry.getArea(COMPOSER_AREAS.actions).some(entry => entry.id === EXPEDITION_SESSION_LABEL_ID)).toBe(false)
  })

  test('a chat with an HPC session and an Expedition session shows both', async () => {
    await boot({ hpc: true })

    expect(screen.queryByTestId('athena-hpc-chip')).not.toBeNull()
    expect(label()?.textContent).toContain('Pipelines')
  })
})
