// F20 slice 02: Connect on the home page and in the composer.
// - An empty new chat shows "Not connected to the HPC · Connect" under the tagline while the HPC is set up and not
//   connected; the link opens the one sign-in dialog; connected, the line goes with no reload.
// - The composer of a chat on a local model says "Connect to the HPC to use <model>" with Connect while the local
//   models' connection is not up; a chat on a hosted model shows nothing.
// - With the HPC not set up, with row F20 off and in a stock build neither shows, and the home page and the
//   composer are exactly what they are with nothing of this installed.
// The empty chat's slot (`ChatEmptySlot`, with Athena's splash) and the composer (`ChatBar`) are the app's own.
// Main is a stand-in (hpc-view-fixture.ts).
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { runComposerMiddleware } from '@/app/chat/composer/contrib'
import type { ChatBarState } from '@/app/chat/composer/types'
import { ChatEmptySlot } from '@/components/assistant-ui/chat-empty-slot'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { CHAT_EMPTY_AREA } from '@/lib/chat-empty'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeSessionId, $currentModel, $currentProvider } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'
import branding from '../branding.json'
import { AthenaSplash } from '../splash'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_CONNECT_OFFER, hpcComposerOffer, hpcHomeLine, installHpcConnectOffers } from './hpc-connect-offers'
import { $hpcConnection, followHpcConnection } from './hpc-connection'
import {
  fakeHpcBridge,
  fakeHpcCluster,
  hpcFixtureBridge,
  hpcFixtureBridgeConnected,
  type HpcFixtureRows,
  hpcFixtureSnapshot
} from './hpc-view-fixture'
import { $localModelsDialog, resetLocalModels } from './local-models'
import { AthenaLocalModelsDialog } from './local-models-dialog'
import { BRIDGE_PROVIDER, managedSnapshot, QWEN, QWEN_NAME } from './managed-models-fixture'
import { $managedModels, enforcedModels, installModelPolicy } from './model-policy'
import { installNoModelGate, NO_MODEL_MESSAGE, resetModelSwitches } from './model-switch'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const GATEWAY = 'custom:athena-gateway'

interface Setup extends HpcFixtureRows {
  /** Main's bridge status at the start. */
  bridge?: HpcBridgeStatus
  /** `null`: the HPC cluster's settings are not saved. */
  cluster?: Parameters<typeof fakeHpcCluster>[0] | null
  /** The whole client config, in place of the fixture's. */
  config?: ClientConfigSnapshot
  /** False: nothing of this slice is installed (the home page and the composer "as today"). */
  installed?: boolean
}

let offs: (() => void)[] = []
let bridge: ReturnType<typeof fakeHpcBridge>
let cluster: ReturnType<typeof fakeHpcCluster>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))
/** A composer that mounts takes the caret a frame later: wait for it. */
const settle = () => act(async () => await new Promise(resolve => setTimeout(resolve, 50)))

/** The window as boot.ts wires it. Not connected unless told otherwise. */
async function boot(setup: Setup = {}) {
  const { bridge: status, cluster: clusterSetup, config, installed, ...rows } = setup

  bridge = fakeHpcBridge(status ?? hpcFixtureBridge())
  cluster = fakeHpcCluster(
    clusterSetup === null ? { saved: false, signedIn: false } : { signedIn: false, ...clusterSetup }
  )
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcBridge: bridge,
    hpcCluster: cluster.api,
    policy: { record: vi.fn() }
  }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    followHpcConnection(),
    // The splash, as src/athena/brand-plugin.tsx contributes it.
    registry.register({ area: CHAT_EMPTY_AREA, data: { render: () => <AthenaSplash /> }, id: 'splash', order: -1000 }),
    ...(installed === false ? [] : [installHpcConnectOffers()])
  ]
  setClientConfigSnapshot(config ?? hpcFixtureSnapshot(rows))
  await flush()
}

function unmount() {
  cleanup()
  offs.forEach(off => off())
  offs = []
  resetLocalModels()
  $hpcCluster.set(null)
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  unmount()
  resetModelSwitches()
  $clientConfig.set(null)
  $hpcClusterTest.set({ running: false })
  $sessionStates.set({})
  $activeSessionId.set(null)
  $currentModel.set('')
  $currentProvider.set('')
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

// ── The home page ───────────────────────────────────────────────────────────

/** The centre of an empty new chat, as the thread mounts it for a fresh draft. */
async function home(setup: Setup = {}) {
  await boot(setup)

  const shown = render(
    <>
      <ChatEmptySlot sessionId="" />
      <AthenaLocalModelsDialog />
    </>
  )

  await flush()

  return shown
}

const homeLine = () => screen.queryByTestId('athena-hpc-home-connect')
const press = (root: HTMLElement) => act(async () => void fireEvent.click(root.querySelector('button')!))

/** The client config with the Athena look off: the splash with the tagline. */
const lookOff = (rows: HpcFixtureRows = {}): ClientConfigSnapshot => {
  const base = hpcFixtureSnapshot(rows)

  return { ...base, config: { ...base.config, features: { ...(base.config.features as object), F37: 'off' } } }
}

describe('the home page: one line under the tagline', () => {
  test('with the Athena look on, the line is right under the start screen', async () => {
    const { container } = await home()

    expect(container.querySelector('[data-slot="athena_splash"]')!.nextElementSibling).toBe(homeLine())
    expect(homeLine()!.textContent).toBe('Not connected to the HPC · Connect')
  })

  test('the HPC cluster set up and not connected: the line, right under the tagline, and Connect signs in', async () => {
    const { container } = await home({ config: lookOff() })

    expect(homeLine()!.textContent).toBe('Not connected to the HPC · Connect')
    expect([...homeLine()!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Connect'])

    // Under the tagline: the next thing after the splash, which ends with it.
    const splash = container.querySelector('[data-slot="athena_splash"]')!

    expect(splash.lastElementChild!.textContent).toBe(branding.tagline)
    expect(splash.nextElementSibling).toBe(homeLine())

    // The cluster alone: Connect is main's sign-in, which asks for the password in the one dialog.
    await press(homeLine()!)
    await flush()
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
    expect($localModelsDialog.get()).toMatchObject({ open: true, purpose: 'cluster' })
  })

  test('with local models the link opens the Connect dialog; connected, the line is gone with no reload', async () => {
    await home({ cluster: null, localModels: true })

    expect(homeLine()!.textContent).toBe('Not connected to the HPC · Connect')
    await press(homeLine()!)
    expect(await screen.findByTestId('athena-local-models-dialog')).toBeTruthy()
    expect($localModelsDialog.get().open).toBe(true)

    // Main is signing in: the line says so, with no link.
    await act(async () => void bridge.push(hpcFixtureBridge({ credential: 'password', state: 'connecting' })))
    expect(homeLine()!.textContent).toBe('Connecting to the HPC…')
    expect(homeLine()!.querySelector('button')).toBeNull()

    await act(async () => void bridge.push(hpcFixtureBridgeConnected()))
    expect(homeLine()).toBeNull()

    // And it comes back when the user disconnects.
    await act(async () => void bridge.push(hpcFixtureBridge({ reason: 'disconnected', state: 'off' })))
    expect(homeLine()!.textContent).toBe('Not connected to the HPC · Connect')
  })

  test('a lost connection says so, with the reason and Connect', async () => {
    await home({
      bridge: hpcFixtureBridge({ credential: 'password', reason: 'unreachable', state: 'down' }),
      localModels: true
    })

    expect(homeLine()!.getAttribute('data-athena-hpc-state')).toBe('lost')
    expect(homeLine()!.textContent).toBe('Connection to the HPC lost: login node unreachable · Connect')
  })

  test('connected or paused: no line', async () => {
    await home({ cluster: { signedIn: true } })
    expect(homeLine()).toBeNull()

    await act(async () => void cluster.set({ paused: true }))
    expect($hpcConnection.get().state).toBe('paused')
    expect(homeLine()).toBeNull()

    await act(async () => void cluster.set({ paused: false, signedIn: false }))
    expect(homeLine()!.textContent).toBe('Not connected to the HPC · Connect')
  })

  test('the words, state by state', () => {
    const line = (state: Parameters<typeof hpcHomeLine>[0]['state'], shown = true) =>
      hpcHomeLine({ reason: null, shown, state })

    expect(line('not_connected')).toEqual({ connect: true, text: 'Not connected to the HPC' })
    expect(line('lost')).toEqual({ connect: true, text: 'Connection to the HPC lost' })
    expect(line('connecting')).toEqual({ connect: false, text: 'Connecting to the HPC…' })
    expect(line('connected')).toBeNull()
    expect(line('paused')).toBeNull()
    expect(line('not_connected', false)).toBeNull()
  })

  test('the HPC not set up, row F20 off, a stock build: no line, and the home page is exactly as without it', async () => {
    const cases: Setup[] = [
      // Row F19 on and the form never filled, and no local models: there is nothing to connect to.
      { cluster: null },
      { cluster: null, f19: 'off' },
      { f20: 'off' },
      { f20: 'off', localModels: true },
      { localModels: true, variant: 'stock' },
      { variant: 'stock' }
    ]

    for (const setup of cases) {
      const config = lookOff(setup)
      const plain = (await home({ ...setup, config, installed: false })).container.innerHTML

      expect(plain).toContain(branding.tagline)
      unmount()

      const { container } = await home({ ...setup, config })

      expect(homeLine(), JSON.stringify(setup)).toBeNull()
      expect(container.innerHTML, JSON.stringify(setup)).toBe(plain)
      expect(registry.getArea(CHAT_EMPTY_AREA).map(entry => entry.id)).toEqual(
        setup.f20 || setup.variant ? ['splash'] : ['splash', 'athena-hpc-home-connect']
      )
      unmount()
    }
  })

  test('row F20 turned off while the line shows: it goes at once', async () => {
    await home()
    expect(homeLine()).toBeTruthy()

    act(() => setClientConfigSnapshot(hpcFixtureSnapshot({ f20: 'off' })))
    expect(homeLine()).toBeNull()
  })
})

// ── The composer ────────────────────────────────────────────────────────────

const state: ChatBarState = {
  model: { canSwitch: false, model: 'gpt-6-sol', provider: 'athena' },
  tools: { enabled: false, label: '' },
  voice: { enabled: false, active: false }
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
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

interface ComposerSetup extends Setup {
  /** The model of the primary chat (`rt-1`). Default: the local model. */
  model?: string
  /** The chat the composer is for. Default: the primary chat. */
  sessionId?: null | string
}

async function composer(setup: ComposerSetup = {}) {
  const { model, sessionId, ...rest } = setup

  $activeSessionId.set('rt-1')
  $currentModel.set(model ?? QWEN_NAME)
  $currentProvider.set(model && model !== QWEN_NAME ? GATEWAY : BRIDGE_PROVIDER)
  await boot({ localModels: true, ...rest })

  const shown = render(
    <>
      <Composer sessionId={sessionId === undefined ? 'rt-1' : sessionId} />
      <AthenaLocalModelsDialog />
    </>
  )

  await settle()

  return shown
}

const composerLine = () => screen.queryByTestId('athena-hpc-composer-connect')

/** The composer's markup, without the ids React and Radix make up, and without the hint the app picks at random. */
const markup = (container: HTMLElement) =>
  container.innerHTML.replace(
    /\s(id|aria-controls|aria-labelledby|aria-describedby|for|data-placeholder)="[^"]*"/g,
    ' $1'
  )

describe('the composer: a chat on a local model while the HPC is not connected', () => {
  test('the line names the model and Connect opens the dialog; connected, it is gone with no reload', async () => {
    await composer()

    expect(composerLine()!.textContent).toBe(`Connect to the HPC to use ${QWEN.label}Connect`)
    expect(composerLine()!.firstElementChild!.textContent).toBe('Connect to the HPC to use Qwen 3.8 27B (local)')

    await press(composerLine()!)
    expect(await screen.findByTestId('athena-local-models-dialog')).toBeTruthy()

    // Main is signing in: no button.
    await act(async () => void bridge.push(hpcFixtureBridge({ credential: 'password', state: 'connecting' })))
    expect(composerLine()!.textContent).toBe('Connecting to the HPC…')
    expect(composerLine()!.querySelector('button')).toBeNull()

    await act(async () => void bridge.push(hpcFixtureBridgeConnected()))
    expect(composerLine()).toBeNull()

    await act(async () => void bridge.push(hpcFixtureBridge({ reason: 'unreachable', state: 'down' })))
    expect(composerLine()!.firstElementChild!.textContent).toBe(HPC_CONNECT_OFFER.forModel(QWEN.label))
  })

  test('a chat on a hosted model shows nothing, and the line follows the chat`s model', async () => {
    await composer({ model: 'gpt-6-sol' })
    expect(composerLine()).toBeNull()

    await act(async () => void $currentModel.set(QWEN_NAME))
    expect(composerLine()).toBeTruthy()

    await act(async () => void $currentModel.set('gpt-6-luna'))
    expect(composerLine()).toBeNull()
  })

  test('each composer answers for its own chat: a tile on a local model, beside a primary chat on a hosted one', async () => {
    $sessionStates.set({
      'rt-2': { ...createClientSessionState('chat-2'), model: QWEN_NAME, provider: BRIDGE_PROVIDER }
    })
    await composer({ model: 'gpt-6-sol', sessionId: 'rt-2' })
    expect(composerLine()!.firstElementChild!.textContent).toBe(HPC_CONNECT_OFFER.forModel(QWEN.label))
    unmount()

    $sessionStates.set({ 'rt-2': { ...createClientSessionState('chat-2'), model: 'gpt-6-luna', provider: GATEWAY } })
    await composer({ sessionId: 'rt-2' })
    expect(composerLine()).toBeNull()
  })

  test('the HPC connected and only the model`s server down: nothing, connecting would not help', async () => {
    await composer({
      bridge: hpcFixtureBridgeConnected({ servers: { default: { reason: 'target_unreachable', state: 'down' } } })
    })

    expect(composerLine()).toBeNull()
  })

  test('the offer, case by case', () => {
    setClientConfigSnapshot(hpcFixtureSnapshot({ localModels: true }))
    offs = [installModelPolicy()]

    const models = enforcedModels($managedModels.get())
    const shown = { localModels: true, shown: true }
    const down = hpcFixtureBridge()

    expect(hpcComposerOffer(QWEN_NAME, models, down, shown)).toEqual({ connecting: false, label: QWEN.label })
    expect(hpcComposerOffer(` ${QWEN_NAME} `, models, null, shown)).toEqual({ connecting: false, label: QWEN.label })
    expect(hpcComposerOffer(QWEN_NAME, models, hpcFixtureBridge({ state: 'connecting' }), shown)).toEqual({
      connecting: true,
      label: QWEN.label
    })
    expect(hpcComposerOffer(QWEN_NAME, models, hpcFixtureBridgeConnected(), shown)).toBeNull()
    expect(hpcComposerOffer('gpt-6-sol', models, down, shown)).toBeNull()
    expect(hpcComposerOffer('', models, down, shown)).toBeNull()
    expect(hpcComposerOffer(QWEN_NAME, models, down, { localModels: true, shown: false })).toBeNull()
    expect(hpcComposerOffer(QWEN_NAME, models, down, { localModels: false, shown: true })).toBeNull()
    expect(hpcComposerOffer(QWEN_NAME, null, down, shown)).toBeNull()
  })

  test('row F20 off, a stock build, no local models, a hosted model: the composer is exactly as without it', async () => {
    const cases: ComposerSetup[] = [
      { f20: 'off' },
      { variant: 'stock' },
      { model: 'gpt-6-sol' },
      // The role has no local models: only the cluster is set up.
      { localModels: false },
      { bridge: hpcFixtureBridgeConnected(), bridgeUp: true },
      // A chat not sent yet, on a hosted model.
      { model: 'gpt-6-sol', sessionId: null }
    ]

    for (const setup of cases) {
      const plain = markup((await composer({ ...setup, installed: false })).container)

      expect(plain).toContain('data-tour="model-pill"')
      unmount()

      const { container } = await composer(setup)

      expect(composerLine(), JSON.stringify(setup)).toBeNull()
      expect(markup(container), JSON.stringify(setup)).toBe(plain)
      unmount()
    }
  })
})

describe('the composer: no other model to move to (the "No model available" notice)', () => {
  /** A role whose only model is the local one: with the HPC not connected there is nothing to pick. */
  const onlyLocal = (f20?: 'off'): ClientConfigSnapshot => {
    const base = managedSnapshot([QWEN], { localModelsFeature: 'on', localModelsSwitch: true })

    return {
      ...base,
      config: { ...base.config, features: { ...(base.config.features as object), ...(f20 ? { F20: f20 } : {}) } }
    }
  }

  const toasts = () => $notifications.get().map(toast => toast.message)

  test('row F20 on: the line takes the notice`s place, and a send is cancelled with the same words and Connect', async () => {
    await composer({ config: onlyLocal() })
    offs.push(installNoModelGate())
    await flush()

    expect(composerLine()!.firstElementChild!.textContent).toBe(HPC_CONNECT_OFFER.forModel(QWEN.label))
    expect(screen.queryByTestId('athena-no-model')).toBeNull()

    expect(await runComposerMiddleware({ text: 'Hello' })).toBeNull()
    expect(toasts()).toEqual([`${HPC_CONNECT_OFFER.forModel(QWEN.label)}.`])
    expect($notifications.get()[0]!.action?.label).toBe('Connect')

    act(() => $notifications.get()[0]!.action!.onClick())
    expect($localModelsDialog.get().open).toBe(true)
  })

  test('row F20 off: the notice and its toast are as they were', async () => {
    await composer({ config: onlyLocal('off') })
    offs.push(installNoModelGate())
    await flush()

    expect(composerLine()).toBeNull()
    expect(screen.getByTestId('athena-no-model').textContent).toBe(NO_MODEL_MESSAGE)
    expect(await runComposerMiddleware({ text: 'Hello' })).toBeNull()
    expect(toasts()).toEqual([NO_MODEL_MESSAGE])
  })

  test('row F20 on and the chat on no local model: the notice stays', async () => {
    await composer({ config: onlyLocal(), model: 'gpt-6-sol' })
    offs.push(installNoModelGate())
    await flush()

    expect(composerLine()).toBeNull()
    expect(screen.getByTestId('athena-no-model').textContent).toBe(NO_MODEL_MESSAGE)
  })
})
