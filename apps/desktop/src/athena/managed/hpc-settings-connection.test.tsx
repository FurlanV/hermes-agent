// F20 slice 04: the connection to the HPC is shown once in Settings. With rows F19 and F20 on, Settings › HPC
// cluster holds Connect, Disconnect, the saved password with Forget and the remembered user name, and Settings ›
// Model › Local models keeps each model's state and one link to it. With row F19 or F20 off, or in a stock build,
// both are as they were. A user with local models and no cluster settings saved connects and disconnects from the
// strip of Settings › HPC cluster. Main is a stand-in (hpc-view-fixture.ts).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'

import type { HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { followHpcConnection } from './hpc-connection'
import { AthenaHpcSettings, HPC_SETTINGS } from './hpc-settings'
import {
  fakeHpcBridge,
  fakeHpcCluster,
  HPC_FIXTURE_USER,
  hpcFixtureBridge,
  hpcFixtureBridgeConnected,
  type HpcFixtureRows,
  hpcFixtureSnapshot
} from './hpc-view-fixture'
import { $localModelsDialog, resetLocalModels } from './local-models'
import { AthenaLocalModelsSettings, LOCAL_MODELS_SETTINGS } from './local-models-settings'
import { QWEN } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

interface Setup extends HpcFixtureRows {
  /** Main's bridge status at the start. */
  bridge?: HpcBridgeStatus
  cluster?: Parameters<typeof fakeHpcCluster>[0]
}

let offs: (() => void)[] = []
let bridge: ReturnType<typeof fakeHpcBridge>
let cluster: ReturnType<typeof fakeHpcCluster>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

/** The window as boot.ts wires it, with both Settings sections on one screen. */
async function start(setup: Setup = {}) {
  const { bridge: status, cluster: clusterSetup, ...rows } = setup

  bridge = fakeHpcBridge(status ?? hpcFixtureBridge())
  cluster = fakeHpcCluster({ signedIn: false, ...clusterSetup })

  // As main does: a disconnect of the local models is a sign-out of the HPC as a whole.
  const closeBridge = bridge.disconnect.getMockImplementation()!

  bridge.disconnect.mockImplementation(async () => {
    cluster.set({ passwordSaved: false, signedIn: false })

    return closeBridge()
  })
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcBridge: bridge,
    hpcCluster: cluster.api,
    policy: { record: vi.fn() }
  }
  offs = [installFeaturePolicy(), installModelPolicy(), followHpcConnection()]
  setClientConfigSnapshot(hpcFixtureSnapshot(rows))
  await flush()
  render(
    <>
      <AthenaLocalModelsSettings />
      <AthenaHpcSettings />
    </>
  )
  await flush()
}

const local = () => screen.queryByTestId('athena-local-models-settings')
const strip = () => screen.queryByTestId('athena-hpc-status')

const within = (root: HTMLElement | null, name: string) =>
  [...(root?.querySelectorAll('button') ?? [])].filter(button => button.textContent === name)

const press = (button: HTMLElement) => act(async () => void fireEvent.click(button))
/** What the user reads and can press in a section, to compare two renders. */
const look = (root: HTMLElement | null) => root?.innerHTML ?? null

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('Settings › Model › Local models, with rows F19 and F20 on', () => {
  test('each model`s state and one link "HPC connection" to Settings › HPC cluster; no Connect, Disconnect or Forget', async () => {
    await start({ bridge: hpcFixtureBridgeConnected(), bridgeUp: true, localModels: true })

    expect(local()!.getAttribute('data-athena-hpc-connection')).toBe('elsewhere')
    expect(screen.getByTestId(`athena-local-model-${QWEN.id}`).textContent).toBe('Connected')
    expect(local()!.textContent).toContain(QWEN.label)
    expect(screen.queryByTestId('athena-local-models-connection')).toBeNull()
    expect(screen.queryByTestId('athena-local-models-username')).toBeNull()
    expect(screen.queryByTestId('athena-local-models-hpc-settings')).toBeNull()

    const buttons = [...local()!.querySelectorAll('button')].map(button => button.textContent)

    expect(buttons).toEqual([LOCAL_MODELS_SETTINGS.hpcConnection])
    expect(LOCAL_MODELS_SETTINGS.hpcConnection).toBe('HPC connection')

    await press(screen.getByTestId('athena-local-models-hpc-connection'))
    expect($routeRequest.get()?.path).toBe('/settings?tab=hpc')
  })

  test('the models` state follows the bridge with no reload', async () => {
    await start({ bridge: hpcFixtureBridgeConnected(), bridgeUp: true, localModels: true })

    await act(async () => void bridge.push(hpcFixtureBridge({ reason: 'unreachable', state: 'down' })))
    expect(screen.getByTestId(`athena-local-model-${QWEN.id}`).textContent).toBe(
      'Not connected: login node unreachable'
    )
    expect(within(local(), 'Connect')).toEqual([])
  })

  test('Disconnect and Forget are in Settings › HPC cluster only', async () => {
    await start({
      bridge: hpcFixtureBridgeConnected(),
      bridgeUp: true,
      cluster: { signedIn: true },
      localModels: true
    })

    expect(within(local(), 'Disconnect')).toEqual([])
    expect(within(local(), 'Forget')).toEqual([])
    expect(within(strip(), HPC_SETTINGS.disconnect)).toHaveLength(1)
    expect(strip()!.textContent).toContain(HPC_SETTINGS.disconnectHint)
    expect(within(strip(), HPC_SETTINGS.signOut)).toEqual([])

    // Disconnect is of the HPC as a whole: the local models' bridge and the cluster.
    await press(within(strip(), HPC_SETTINGS.disconnect)[0]!)
    await flush()
    expect([bridge.disconnect, cluster.api.signOut].map(call => call.mock.calls.length)).toEqual([1, 1])
    expect(within(strip(), HPC_SETTINGS.disconnect)).toEqual([])
    expect(within(strip(), HPC_SETTINGS.connect)).toHaveLength(1)
  })

  test('the saved password is said there, with Forget, which removes it and disconnects', async () => {
    await start({
      bridge: hpcFixtureBridgeConnected({ passwordSaving: { canSave: true, saved: true } }),
      bridgeUp: true,
      cluster: { passwordSaved: true, signedIn: true },
      localModels: true
    })

    expect(strip()!.textContent).toContain(HPC_SETTINGS.passwordSaved)
    expect(screen.getByTestId('athena-hpc-password-saved').textContent).toBe(HPC_SETTINGS.forgetHint)
    expect(local()!.textContent).not.toContain('password')

    await press(within(strip(), HPC_SETTINGS.forget)[0]!)
    await flush()
    expect([bridge.disconnect, cluster.api.signOut].map(call => call.mock.calls.length)).toEqual([1, 1])
    expect(screen.queryByTestId('athena-hpc-password-saved')).toBeNull()
  })

  test('not connected, the strip offers Connect, which opens the one sign-in dialog', async () => {
    await start({ localModels: true })

    expect(screen.getByTestId('athena-hpc-connection').textContent).toBe('Not connected to the HPC.')
    await press(screen.getByTestId('athena-hpc-connect'))
    expect($localModelsDialog.get().open).toBe(true)

    // Connected by the dialog: Connect goes and Disconnect comes, with no reload.
    await act(async () => {
      cluster.set({ signedIn: true })
      bridge.push(hpcFixtureBridgeConnected())
    })
    expect(screen.queryByTestId('athena-hpc-connect')).toBeNull()
    expect(within(strip(), HPC_SETTINGS.disconnect)).toHaveLength(1)
  })

  test('the cluster alone (no local models): Connect is main`s sign-in, and Disconnect signs out', async () => {
    await start()

    cluster.api.test.mockImplementationOnce(async () => {
      cluster.set({ signedIn: true })

      return { ok: true, state: (await cluster.api.status()) as never }
    })
    await press(screen.getByTestId('athena-hpc-connect'))
    await flush()
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('athena-hpc-connect')).toBeNull()

    await press(within(strip(), HPC_SETTINGS.disconnect)[0]!)
    await flush()
    expect(cluster.api.signOut).toHaveBeenCalledTimes(1)
    expect(bridge.disconnect).not.toHaveBeenCalled()
  })

  test('the cluster not set up and no local models: there is nothing to connect to, and no Connect', async () => {
    await start({ cluster: { saved: false } })

    expect(strip()).toBeTruthy()
    expect(screen.queryByTestId('athena-hpc-connect')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-connection')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-sign-out')).toBeNull()
  })
})

describe('local models and no cluster settings saved (rows F19 and F20 on)', () => {
  const SETUP = { cluster: { saved: false }, localModels: true } as const

  test('the user connects from the strip of Settings › HPC cluster', async () => {
    await start({ ...SETUP, bridge: hpcFixtureBridge({ username: HPC_FIXTURE_USER }) })

    // Local models only links there, so the strip must work before the form is filled.
    expect(local()!.getAttribute('data-athena-hpc-connection')).toBe('elsewhere')
    expect(screen.getByTestId('athena-hpc-status-line').getAttribute('data-athena-hpc-status')).toBe('empty')
    expect(screen.getByTestId('athena-hpc-connection').textContent).toBe('Not connected to the HPC.')

    await press(screen.getByTestId('athena-hpc-connect'))
    expect($localModelsDialog.get()).toMatchObject({ open: true })
    expect($localModelsDialog.get().purpose).toBeUndefined()
    expect(cluster.api.test).not.toHaveBeenCalled()
  })

  test('main holds something to sign in with: Connect connects with it, with no dialog', async () => {
    await start({ ...SETUP, bridge: hpcFixtureBridge({ credential: 'key', reason: 'disconnected', state: 'off' }) })

    await press(screen.getByTestId('athena-hpc-connect'))
    await flush()
    expect(bridge.connect.mock.calls).toEqual([[]])
    expect($localModelsDialog.get().open).toBe(false)
  })

  test('connected, the strip says so and Disconnect closes the local models` connection', async () => {
    await start({ ...SETUP, bridge: hpcFixtureBridgeConnected(), bridgeUp: true })

    expect(screen.getByTestId('athena-hpc-connection').textContent).toBe(`Connected to the HPC as ${HPC_FIXTURE_USER}.`)
    expect(screen.queryByTestId('athena-hpc-connect')).toBeNull()

    await press(within(strip(), HPC_SETTINGS.disconnect)[0]!)
    await flush()
    expect(bridge.disconnect).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getByTestId('athena-hpc-connection').textContent).toBe('Not connected to the HPC.')
    )
    expect(within(strip(), HPC_SETTINGS.disconnect)).toEqual([])
    expect(screen.getByTestId('athena-hpc-connect')).toBeTruthy()
  })

  test('the remembered user name is there with "Forget user name", until the settings are saved', async () => {
    await start({ ...SETUP, bridge: hpcFixtureBridge({ username: HPC_FIXTURE_USER }) })

    expect(screen.getByTestId('athena-hpc-remembered-user').textContent).toBe(HPC_FIXTURE_USER)
    expect(strip()!.textContent).toContain(HPC_SETTINGS.forgetUserHint)

    await press(screen.getByTestId('athena-hpc-forget-user'))
    await flush()
    expect(bridge.forgetUser).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('athena-hpc-remembered-user')).toBeNull()
  })

  test('with the settings saved the user name is the form`s field, and the row is not shown', async () => {
    await start({ bridge: hpcFixtureBridge({ username: HPC_FIXTURE_USER }), localModels: true })

    expect(screen.queryByTestId('athena-hpc-remembered-user')).toBeNull()
    expect(window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-setting-username"]')!.value).toBe(
      HPC_FIXTURE_USER
    )
  })

  test('a build that cannot check the login node: Connect is there and cannot be pressed', async () => {
    await start({ ...SETUP, bridge: hpcFixtureBridge({ state: 'host_key_unknown' }) })

    expect(screen.getByTestId('athena-hpc-connect')).toHaveProperty('disabled', true)
  })
})

describe('with row F19 or F20 off, or in a stock build, Settings is as it was', () => {
  const CONNECTED = { bridge: hpcFixtureBridgeConnected(), bridgeUp: true, localModels: true } as const

  test('row F20 off: Local models keeps its own Connect or Disconnect, Forget and the link "HPC cluster settings"', async () => {
    await start({ ...CONNECTED, cluster: { signedIn: true }, f20: 'off' })

    expect(local()!.getAttribute('data-athena-hpc-connection')).toBeNull()
    expect(screen.getByTestId('athena-local-models-connection').textContent).toBe(`Connected as ${HPC_FIXTURE_USER}`)
    expect(screen.getByTestId('athena-local-models-username').textContent).toBe(HPC_FIXTURE_USER)
    expect(within(local(), 'Disconnect')).toHaveLength(1)
    expect(within(local(), 'Forget')).toHaveLength(1)
    expect(screen.getByTestId('athena-local-models-hpc-settings').textContent).toBe('HPC cluster settings')
    expect(screen.queryByTestId('athena-local-models-hpc-connection')).toBeNull()

    // And the strip of Settings › HPC cluster is F19's: "Sign out", no Connect, no line of the whole connection.
    expect(within(strip(), HPC_SETTINGS.signOut)).toHaveLength(1)
    expect(within(strip(), HPC_SETTINGS.disconnect)).toEqual([])
    expect(strip()!.textContent).toContain(HPC_SETTINGS.signOutHint)

    await press(within(local(), 'Disconnect')[0]!)
    expect(bridge.disconnect).toHaveBeenCalledTimes(1)
  })

  test('row F20 off: the strip gains nothing, connected or not, set up or not', async () => {
    for (const setup of [
      { localModels: true },
      { cluster: { saved: false }, localModels: true, bridge: hpcFixtureBridge({ username: HPC_FIXTURE_USER }) },
      { ...CONNECTED, cluster: { saved: false } }
    ] as Setup[]) {
      await start({ ...setup, f20: 'off' })

      expect(screen.queryByTestId('athena-hpc-connect')).toBeNull()
      expect(screen.queryByTestId('athena-hpc-connection')).toBeNull()
      expect(screen.queryByTestId('athena-hpc-remembered-user')).toBeNull()
      expect(screen.queryByTestId('athena-hpc-sign-out')).toBeNull()
      expect(within(local(), 'Connect').length + within(local(), 'Disconnect').length).toBe(1)

      cleanup()
      offs.forEach(off => off())
      offs = []
      resetLocalModels()
      $hpcCluster.set(null)
    }
  })

  test('row F19 off: Local models is exactly what it is with row F20 off too, and there is no HPC cluster section', async () => {
    await start({ ...CONNECTED, f19: 'off' })

    const withF20 = look(local())

    expect(strip()).toBeNull()
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
    expect(within(local(), 'Disconnect')).toHaveLength(1)
    expect(within(local(), 'Forget')).toHaveLength(1)
    expect(screen.queryByTestId('athena-local-models-hpc-settings')).toBeNull()
    expect(screen.queryByTestId('athena-local-models-hpc-connection')).toBeNull()

    cleanup()
    offs.forEach(off => off())
    resetLocalModels()
    await start({ ...CONNECTED, f19: 'off', f20: 'off' })

    expect(look(local())).toBe(withF20)
  })

  test('main has not answered for the cluster: Local models keeps its block, so Connect is never out of reach', async () => {
    await start({ localModels: true })
    act(() => $hpcCluster.set(null))

    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
    expect(local()!.getAttribute('data-athena-hpc-connection')).toBeNull()
    expect(within(local(), 'Connect')).toHaveLength(1)
  })

  test('a stock build shows neither section', async () => {
    await start({ ...CONNECTED, variant: 'stock' })

    expect(local()).toBeNull()
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })
})
