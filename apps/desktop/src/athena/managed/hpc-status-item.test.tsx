// F20 slice 01: the HPC item in the status bar. It is a contribution to `statusBar.right`, so it is on every page;
// it says "not connected", "connecting", the user name, "agent paused" and "connection lost" as main's state
// changes. Not connected, a click opens the Connect dialog, and a right password makes it say connected with no
// reload. Its popover has the state in words, the local models, "Pause agent" (the switch of Settings › HPC
// cluster) and "Disconnect" (a sign-out of the HPC as a whole). With only local models set up there is no "Pause
// agent". With row F20 off, in a stock build, or with nothing set up, there is no item.
// Main is a stand-in (`window.athenaDesktop.hpcBridge` and `.hpcCluster`). The bar is the app's own: the
// contributions of `statusBar.right`, through the feature filter, in `StatusbarControls`.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { ARTIFACTS_ROUTE, CAPABILITIES_ROUTE } from '@/app/routes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { AthenaHpcBridgeApi, HpcBridgeSignIn, HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'
import type { AthenaHpcClusterApi, HpcClusterState, HpcTestResult } from '../../../electron/athena/hpc-cluster-types'
import { HPC_STATUS_ITEM_ENTRY, HPC_STATUS_ITEM_ID } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { allowedStatusbarItems } from './entry-points'
import { installFeaturePolicy } from './feature-policy'
import { useFeatureFilter } from './features'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { $hpcConnection, $hpcViewOn, connectToHpc, hpcConnectionState } from './hpc-connection'
import {
  HPC_STATUS,
  HPC_STATUS_AREAS,
  hpcStatusLabel,
  hpcStatusSentence,
  installHpcStatusItem,
  useCloseHpcStatusPopover
} from './hpc-status-item'
import { $hpcBridge, $localModelsDialog, resetLocalModels } from './local-models'
import {
  AthenaLocalModelsDialog,
  HPC_CLUSTER_DIALOG,
  HPC_CONNECT_TITLE,
  LOCAL_MODELS_DIALOG
} from './local-models-dialog'
import { LUNA, managedSnapshot, QWEN, SOL } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

const USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`
const MARKER = 'M4rk3r-p@ss w0rd 7f3a9c'

const status = (patch: Partial<HpcBridgeStatus> = {}): HpcBridgeStatus => ({
  credential: 'none',
  since: '2026-12-08T20:00:00.000Z',
  state: 'no_key',
  ...patch
})

const CONNECTED = status({
  credential: 'password',
  port: 49731,
  servers: { default: { port: 49731, state: 'up' } },
  state: 'connected',
  username: USER
})

const DISCONNECTED = status({ reason: 'disconnected', state: 'off', username: USER })

/** Main's side of `window.athenaDesktop.hpcBridge`: a sign-in with a password connects. */
function fakeBridge(initial: HpcBridgeStatus) {
  const listeners = new Set<(next: HpcBridgeStatus) => void>()
  /** `accepts`: whether the HPC takes the password. */
  const main = { accepts: true, current: initial, passwords: [] as string[] }

  const push = (next: HpcBridgeStatus) => {
    main.current = next
    listeners.forEach(listener => listener(next))
  }

  const api = {
    connect: vi.fn(async (signIn?: HpcBridgeSignIn) => {
      if (signIn) {
        main.passwords.push(signIn.password)
        push(
          main.accepts ? { ...CONNECTED, username: signIn.username } : status({ reason: 'auth_failed', state: 'down' })
        )
      }

      return main.current
    }),
    disconnect: vi.fn(async () => {
      push(DISCONNECTED)

      return main.current
    }),
    forgetUser: vi.fn(async () => main.current),
    onChanged: (callback: (next: HpcBridgeStatus) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    status: vi.fn(async () => main.current)
  } satisfies AthenaHpcBridgeApi

  return { api, main, push }
}

/** Main's side of `window.athenaDesktop.hpcCluster`: the saved settings, the sign-in, the pause. */
function fakeCluster(options: { paused?: boolean; saved?: boolean; signedIn?: boolean } = {}) {
  const listeners = new Set<(next: HpcClusterState) => void>()

  const main = {
    passwords: [] as string[],
    paused: options.paused ?? false,
    saved: options.saved ?? true,
    signedIn: options.signedIn ?? false
  }

  const state = (): HpcClusterState => ({
    host: 'slogin.ccm.sickkids.ca',
    ...(main.paused ? { paused: true as const } : {}),
    saved: main.saved,
    settings: main.saved
      ? { account: null, partition: null, projectFolder: FOLDER, username: USER }
      : { account: null, partition: null, projectFolder: null, username: null },
    signedIn: main.signedIn
  })

  /** Change what main holds, and tell every window. */
  const set = (patch: Partial<typeof main>) => {
    Object.assign(main, patch)
    listeners.forEach(listener => listener(state()))
  }

  const api = {
    delete: vi.fn(async () => state()),
    jobs: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    onChanged: (callback: (next: HpcClusterState) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    pause: vi.fn(async (paused: boolean) => {
      set({ paused })

      return state()
    }),
    save: vi.fn(async () => ({ ok: true as const, state: state() })),
    signOut: vi.fn(async () => {
      set({ signedIn: false })

      return state()
    }),
    status: vi.fn(async () => state()),
    // Main signs in with a password; with none it holds nothing, so the dialog must ask.
    test: vi.fn(async (signIn?: { password: string; save?: boolean }): Promise<HpcTestResult> => {
      if (!signIn) {
        return { failure: 'sign_in_needed', ok: false, state: state() }
      }

      main.passwords.push(signIn.password)
      set({ signedIn: true })

      return { ok: true, state: state() }
    }),
    trash: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashList: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashRestore: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const }))
  } satisfies AthenaHpcClusterApi

  return { api, main, set }
}

interface Setup {
  /** Main's bridge status at the start; `null`: the role has no local models (the switch and row F05 are off). */
  bridge?: HpcBridgeStatus | null
  /** Main's cluster at the start; `null`: row F19 is off. */
  cluster?: Parameters<typeof fakeCluster>[0] | null
  f20?: 'off' | 'on'
  path?: string
  variant?: 'stock'
}

function snapshot(setup: Setup): ClientConfigSnapshot {
  const base = managedSnapshot(
    [SOL, LUNA, QWEN],
    setup.bridge === null
      ? { default: 'gpt-6-sol' }
      : { default: 'gpt-6-sol', localModelsFeature: 'on', localModelsSwitch: true }
  )

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(setup.cluster === null ? { F19: 'off' } : {}),
        ...(setup.f20 ? { F20: setup.f20 } : {})
      }
    },
    ...(setup.variant ? { variant: setup.variant } : {})
  }
}

/** The app's status bar: what is contributed to the right side, through the feature filter. */
function Bar() {
  const items = allowedStatusbarItems(useStatusbarContributions('right'), useFeatureFilter())

  return <StatusbarControls items={items} />
}

let offs: (() => void)[] = []
let bridge: ReturnType<typeof fakeBridge>
let cluster: ReturnType<typeof fakeCluster>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

/** The window as boot.ts and the shell wire it: the policies, the item, the bar and the sign-in dialog. */
async function start(setup: Setup = {}) {
  bridge = fakeBridge(setup.bridge ?? status())
  cluster = fakeCluster(setup.cluster ?? {})
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcBridge: bridge.api,
    hpcCluster: cluster.api,
    policy: { record: vi.fn() }
  }
  offs = [installFeaturePolicy(), installModelPolicy(), installHpcStatusItem()]
  setClientConfigSnapshot(snapshot(setup))
  render(
    <MemoryRouter initialEntries={[setup.path ?? '/']}>
      <Bar />
      <AthenaLocalModelsDialog />
    </MemoryRouter>
  )
  await flush()
}

const item = () => screen.queryByTestId('athena-hpc-status')
const label = () => item()?.textContent ?? null
const click = () => act(async () => void fireEvent.click(item()!))
const popover = () => screen.queryByTestId('athena-hpc-status-popover')
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })))

const field = (name: 'password' | 'username') =>
  window.document.querySelector<HTMLInputElement>(`input[name="athena-hpc-${name}"]`)!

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
  $hpcClusterTest.set({ running: false })
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the state of the connection, from what main sends', () => {
  const clusterState = (patch: Partial<HpcClusterState> = {}): HpcClusterState => ({
    host: 'login.test',
    saved: true,
    settings: { account: null, partition: null, projectFolder: FOLDER, username: USER },
    signedIn: false,
    ...patch
  })

  test('connected for local models or for the cluster is connected; the pause shows only while connected', () => {
    expect(hpcConnectionState({ bridge: CONNECTED, cluster: null })).toMatchObject({
      state: 'connected',
      username: USER
    })
    expect(hpcConnectionState({ bridge: null, cluster: clusterState({ signedIn: true }) })).toMatchObject({
      state: 'connected',
      username: USER
    })
    expect(hpcConnectionState({ bridge: status(), cluster: clusterState({ signedIn: true }) }).state).toBe('connected')
    expect(hpcConnectionState({ bridge: CONNECTED, cluster: clusterState({ paused: true }) }).state).toBe('paused')
    expect(hpcConnectionState({ bridge: status(), cluster: clusterState({ paused: true }) })).toMatchObject({
      paused: true,
      state: 'not_connected'
    })
  })

  test('nothing to sign in with, a disconnect and a refused password are "not connected"; other failures are "lost"', () => {
    const state = (patch: Partial<HpcBridgeStatus>) => hpcConnectionState({ bridge: status(patch), cluster: null })

    expect(hpcConnectionState({ bridge: null, cluster: null })).toEqual({
      paused: false,
      reason: null,
      state: 'not_connected',
      username: null
    })
    expect(state({}).state).toBe('not_connected')
    expect(state({ reason: 'disconnected', state: 'off' }).state).toBe('not_connected')
    expect(state({ reason: 'auth_failed', state: 'down' }).state).toBe('not_connected')
    expect(state({ reason: 'auth_unsupported', state: 'down' }).state).toBe('not_connected')
    expect(state({ state: 'connecting' }).state).toBe('connecting')
    expect(hpcConnectionState({ bridge: null, cluster: clusterState(), testing: true }).state).toBe('connecting')
    expect(state({ credential: 'password', reason: 'connection_lost', state: 'down' })).toMatchObject({
      reason: 'login node unreachable',
      state: 'lost'
    })
    expect(state({ reason: 'host_key_mismatch', state: 'down' })).toMatchObject({
      reason: 'host key mismatch',
      state: 'lost'
    })
    expect(state({ state: 'host_key_unknown' }).state).toBe('lost')
  })

  test('the words in the bar and in the popover', () => {
    expect(
      (['not_connected', 'connecting', 'connected', 'paused', 'lost'] as const).map(state =>
        hpcStatusLabel({ state, username: USER })
      )
    ).toEqual(['not connected', 'connecting…', USER, 'agent paused', 'connection lost'])
    // Connected on a key, with no user name remembered.
    expect(hpcStatusLabel({ state: 'connected', username: null })).toBe('connected')
    expect(hpcStatusSentence({ reason: null, state: 'connected', username: USER })).toBe(
      `Connected to the HPC as ${USER}.`
    )
    expect(hpcStatusSentence({ reason: 'login node unreachable', state: 'lost', username: USER })).toBe(
      'Connection lost: login node unreachable.'
    )
  })
})

describe('the HPC item in the status bar', () => {
  test.each([
    ['the chat', '/'],
    ['Capabilities', CAPABILITIES_ROUTE],
    ['Artifacts', ARTIFACTS_ROUTE]
  ])('shows on %s', async (_page, path) => {
    await start({ path })

    expect(label()).toBe('HPC · not connected')
    // It is a contribution of Athena's to the bar's right side, under row F20's entry.
    expect(registry.getArea('statusBar.right').find(entry => entry.id === HPC_STATUS_ITEM_ID)).toMatchObject({
      source: 'athena'
    })
    expect(HPC_STATUS_ITEM_ENTRY).toBe('statusbar:athena-hpc')
  })

  test('says each state as main`s state changes, with no reload', async () => {
    await start()
    expect([label(), item()?.dataset.athenaHpcState]).toEqual(['HPC · not connected', 'not_connected'])

    await act(async () => bridge.push(status({ credential: 'password', state: 'connecting', username: USER })))
    expect([label(), item()?.dataset.athenaHpcState]).toEqual(['HPC · connecting…', 'connecting'])

    await act(async () => bridge.push(CONNECTED))
    expect([label(), item()?.dataset.athenaHpcState]).toEqual([`HPC · ${USER}`, 'connected'])

    await act(async () => cluster.set({ paused: true }))
    expect([label(), item()?.dataset.athenaHpcState]).toEqual(['HPC · agent paused', 'paused'])

    await act(async () => cluster.set({ paused: false }))
    expect(label()).toBe(`HPC · ${USER}`)

    await act(async () =>
      bridge.push(status({ credential: 'password', reason: 'connection_lost', state: 'down', username: USER }))
    )
    expect([label(), item()?.dataset.athenaHpcState]).toEqual(['HPC · connection lost', 'lost'])

    // The reason is in the popover.
    await click()
    expect(screen.getByTestId('athena-hpc-status-sentence').textContent).toBe(
      'Connection lost: login node unreachable.'
    )
  })

  test('the cluster signed in is connected too, when the role has no local models', async () => {
    await start({ bridge: null, cluster: { signedIn: true } })

    expect(label()).toBe(`HPC · ${USER}`)
    await act(async () => cluster.set({ signedIn: false }))
    expect(label()).toBe('HPC · not connected')
  })
})

describe('connecting from the item', () => {
  test('not connected, a click opens the Connect dialog; a right password makes the item say connected', async () => {
    await start()
    await click()

    // No popover: the click went straight to the dialog.
    expect(popover()).toBeNull()

    const dialog = await screen.findByTestId('athena-local-models-dialog')

    expect(dialog.textContent).toContain('Connect to the HPC')
    expect(HPC_CONNECT_TITLE).toBe('Connect to the HPC')
    expect([LOCAL_MODELS_DIALOG.title, HPC_CLUSTER_DIALOG.title]).toEqual([HPC_CONNECT_TITLE, HPC_CONNECT_TITLE])

    fireEvent.change(field('username'), { target: { value: USER } })
    fireEvent.change(field('password'), { target: { value: MARKER } })
    await press('Connect')

    // Handed to main once; the dialog closes and the item says who is connected.
    expect(bridge.api.connect.mock.calls).toEqual([[{ password: MARKER, username: USER }]])
    await waitFor(() => expect(screen.queryByTestId('athena-local-models-dialog')).toBeNull())
    expect(label()).toBe(`HPC · ${USER}`)
    // The password is in no store the item reads.
    expect(JSON.stringify([$hpcConnection.get(), $hpcBridge.get(), $hpcCluster.get()])).not.toContain(MARKER)
  })

  test('a wrong password leaves the dialog open and the item not connected', async () => {
    await start()
    bridge.main.accepts = false
    await click()
    await screen.findByTestId('athena-local-models-dialog')
    fireEvent.change(field('username'), { target: { value: USER } })
    fireEvent.change(field('password'), { target: { value: 'wrong' } })
    await press('Connect')

    expect((await screen.findByTestId('athena-local-models-error')).textContent).toContain('did not accept')
    expect(label()).toBe('HPC · not connected')
  })

  test('main holds a key or a password: the click connects with it, and no dialog asks', async () => {
    await start({ bridge: status({ credential: 'password', reason: 'unreachable', state: 'down', username: USER }) })

    // Down for another reason than the sign-in: the popover says why, and offers Connect.
    await click()
    await press(HPC_STATUS.connect)

    expect(bridge.api.connect.mock.calls).toEqual([[]])
    expect($localModelsDialog.get().open).toBe(false)
  })

  test('with the HPC cluster alone, main is asked to sign in; it holds nothing, so the same dialog asks', async () => {
    await start({ bridge: null })
    expect(label()).toBe('HPC · not connected')
    await click()

    const dialog = await screen.findByTestId('athena-local-models-dialog')

    expect(cluster.api.test.mock.calls).toEqual([[]])
    expect(dialog.textContent).toContain('Connect to the HPC')
    // The user name is the saved one.
    expect(field('username').value).toBe(USER)

    fireEvent.change(field('password'), { target: { value: MARKER } })
    await press(HPC_CLUSTER_DIALOG.connect)

    await waitFor(() => expect(screen.queryByTestId('athena-local-models-dialog')).toBeNull())
    expect(cluster.main.passwords).toEqual([MARKER])
    expect(label()).toBe(`HPC · ${USER}`)
  })

  test('`connectToHpc` is the same way in for any other surface', async () => {
    await start()
    act(() => connectToHpc())

    expect($localModelsDialog.get()).toEqual({ open: true })
  })
})

describe('the popover', () => {
  test('says the state and the user name, and lists the local models with their state', async () => {
    await start({ bridge: CONNECTED })
    await click()

    expect(screen.getByTestId('athena-hpc-status-sentence').textContent).toBe(`Connected to the HPC as ${USER}.`)
    expect(screen.getByTestId('athena-hpc-status-models').textContent).toContain(QWEN.label)
    expect(screen.getByTestId(`athena-hpc-status-model-${QWEN.id}`).textContent).toBe('Connected')

    // The model's own server stops answering: the connection stays, the model says so.
    await act(async () =>
      bridge.push({ ...CONNECTED, servers: { default: { reason: 'target_unreachable', state: 'down' } } })
    )
    expect(screen.getByTestId(`athena-hpc-status-model-${QWEN.id}`).textContent).toBe(
      'Not connected: model server not answering'
    )
    expect(label()).toBe(`HPC · ${USER}`)
  })

  test('"Pause agent" does what the switch in Settings does, and "Resume agent" turns it back', async () => {
    await start({ bridge: CONNECTED, cluster: { signedIn: true } })
    await click()
    await press(HPC_STATUS.pause)

    // The same call as the switch (`pauseHpcCluster`, channel athena:hpc:pause), and main's answer is what shows.
    expect(cluster.api.pause.mock.calls).toEqual([[true]])
    expect($hpcCluster.get()?.paused).toBe(true)
    expect(label()).toBe('HPC · agent paused')
    expect(screen.getByTestId('athena-hpc-status-sentence').textContent).toBe(
      `Agent paused. Connected to the HPC as ${USER}.`
    )
    // Paused, the connection is as it was: nothing was signed out.
    expect([bridge.api.disconnect, cluster.api.signOut].map(call => call.mock.calls.length)).toEqual([0, 0])

    await press(HPC_STATUS.resume)
    expect(cluster.api.pause.mock.calls).toEqual([[true], [false]])
    expect(label()).toBe(`HPC · ${USER}`)
  })

  test('"Disconnect" signs out of the HPC as a whole, local models included', async () => {
    await start({ bridge: CONNECTED, cluster: { signedIn: true } })
    await click()
    await press(HPC_STATUS.disconnect)

    expect(bridge.api.disconnect).toHaveBeenCalledTimes(1)
    expect(cluster.api.signOut).toHaveBeenCalledTimes(1)
    expect($hpcBridge.get()).toMatchObject({ reason: 'disconnected', state: 'off' })
    expect($hpcCluster.get()?.signedIn).toBe(false)
    await waitFor(() => expect(popover()).toBeNull())
    expect(label()).toBe('HPC · not connected')

    // The next click asks for the password again.
    await click()
    expect(await screen.findByTestId('athena-local-models-dialog')).toBeTruthy()
  })

  test('with the HPC cluster alone, "Disconnect" is the cluster`s sign-out', async () => {
    await start({ bridge: null, cluster: { signedIn: true } })
    await click()

    expect(screen.queryByTestId('athena-hpc-status-models')).toBeNull()
    await press(HPC_STATUS.disconnect)

    expect(cluster.api.signOut).toHaveBeenCalledTimes(1)
    expect(bridge.api.disconnect).not.toHaveBeenCalled()
    expect(label()).toBe('HPC · not connected')
  })

  test('later slices add a detail, sections and links through the item`s areas, and a link can close the popover', async () => {
    function Link() {
      const close = useCloseHpcStatusPopover()

      return (
        <button onClick={close} type="button">
          Open HPC
        </button>
      )
    }

    await start({ bridge: CONNECTED })
    await act(async () => {
      offs.push(
        registry.registerMany([
          { area: HPC_STATUS_AREAS.detail, id: 'jobs-count', render: () => <span>· 2 jobs</span>, source: 'athena' },
          { area: HPC_STATUS_AREAS.sections, id: 'jobs', render: () => <p>jobs go here</p>, source: 'athena' },
          { area: HPC_STATUS_AREAS.actions, id: 'open', render: () => <Link />, source: 'athena' }
        ])
      )
    })

    expect(label()).toBe(`HPC · ${USER}· 2 jobs`)
    await click()
    expect(popover()?.textContent).toContain('jobs go here')
    await press('Open HPC')
    await waitFor(() => expect(popover()).toBeNull())
  })
})

describe('with only local models set up', () => {
  test.each([
    ['row F19 is off', { cluster: null }],
    ['the cluster settings are not saved', { cluster: { saved: false } }]
  ] as const)('the item shows with no "Pause agent" (%s)', async (_why, setup) => {
    await start({ bridge: CONNECTED, ...setup })

    expect($hpcConnection.get()).toMatchObject({ cluster: false, localModels: true, shown: true })
    expect(label()).toBe(`HPC · ${USER}`)
    await click()

    expect(popover()).not.toBeNull()
    expect(screen.queryByTestId('athena-hpc-status-pause')).toBeNull()
    expect(screen.queryByRole('button', { name: HPC_STATUS.pause })).toBeNull()

    // "Disconnect" is there, and is the bridge's.
    await press(HPC_STATUS.disconnect)
    expect(bridge.api.disconnect).toHaveBeenCalledTimes(1)
    expect(label()).toBe('HPC · not connected')
  })
})

describe('where the item does not show', () => {
  test('row F20 off: no item, and main`s cluster state is not followed for it', async () => {
    await start({ bridge: CONNECTED, cluster: { signedIn: true }, f20: 'off' })

    expect($hpcViewOn.get()).toBe(false)
    expect(item()).toBeNull()
    expect($hpcConnection.get().shown).toBe(false)
    // As F19 left it: only an open Settings page asks main for the cluster's state.
    expect(cluster.api.status).not.toHaveBeenCalled()
    expect($hpcCluster.get()).toBeNull()
  })

  test('the row comes on, or goes off, with a new config: the item follows with no reload', async () => {
    await start({ bridge: CONNECTED, f20: 'off' })
    expect(item()).toBeNull()

    await act(async () => setClientConfigSnapshot(snapshot({ bridge: CONNECTED })))
    await flush()
    expect(label()).toBe(`HPC · ${USER}`)

    await act(async () => setClientConfigSnapshot(snapshot({ bridge: CONNECTED, f20: 'off' })))
    expect(item()).toBeNull()
  })

  test('a stock build: no item', async () => {
    await start({ bridge: CONNECTED, cluster: { signedIn: true }, variant: 'stock' })

    expect($hpcViewOn.get()).toBe(false)
    expect(item()).toBeNull()
    expect(cluster.api.status).not.toHaveBeenCalled()
  })

  test('neither local models nor the HPC cluster set up: no item', async () => {
    await start({ bridge: null, cluster: { saved: false } })

    expect($hpcViewOn.get()).toBe(true)
    expect($hpcConnection.get()).toMatchObject({ cluster: false, localModels: false, shown: false })
    expect(item()).toBeNull()

    // The user saves the cluster settings: the item is there.
    await act(async () => cluster.set({ saved: true }))
    expect(label()).toBe('HPC · not connected')
  })

  test('outside Electron (no config from main): no item', async () => {
    offs = [installFeaturePolicy(), installModelPolicy(), installHpcStatusItem()]
    render(
      <MemoryRouter>
        <Bar />
      </MemoryRouter>
    )
    await flush()

    expect(item()).toBeNull()
  })
})
