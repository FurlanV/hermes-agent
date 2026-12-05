// F19 slice 13: the "HPC cluster" section of Settings › Model. A user enters, changes and deletes their cluster
// settings; the project folder is proposed from the user name; a folder main would refuse is named before Save; the
// user name follows the local-models sign-in; and nothing shows with row F19 off or in a stock build.
// Main is a stand-in (`window.athenaDesktop.hpcCluster`); electron/athena/hpc-cluster.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaHpcClusterApi,
  checkHpcSettings,
  type HpcClusterState
} from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster } from './hpc-cluster'
import { AthenaHpcSettings, HPC_SETTINGS, HPC_SETTINGS_PROBLEMS } from './hpc-settings'
import { $hpcBridge } from './local-models'
import { LUNA, managedSnapshot } from './managed-models-fixture'

const USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`
const EMPTY = { account: null, partition: null, projectFolder: null, username: null }

interface FakeMain {
  api: { [Call in keyof AthenaHpcClusterApi]: ReturnType<typeof vi.fn<AthenaHpcClusterApi[Call]>> }
  settings: HpcClusterState['settings']
  state: () => HpcClusterState
}

/** Main, stood in: it keeps the settings, checks them with main's own rules and tells the window of each change. */
function fakeMain(settings: HpcClusterState['settings'] = EMPTY): FakeMain {
  let listener: (state: HpcClusterState) => void = () => {}

  const main: FakeMain = {
    api: {
      delete: vi.fn(async () => {
        main.settings = EMPTY
        listener(main.state())

        return main.state()
      }),
      onChanged: vi.fn((callback: (state: HpcClusterState) => void) => {
        listener = callback

        return () => {
          listener = () => {}
        }
      }),
      save: vi.fn(async (sent: Parameters<AthenaHpcClusterApi['save']>[0]) => {
        const checked = checkHpcSettings(sent)

        if ('problems' in checked) {
          return { ok: false as const, problems: checked.problems }
        }

        main.settings = checked.settings
        listener(main.state())

        return { ok: true as const, state: main.state() }
      }),
      status: vi.fn(async () => main.state())
    },
    settings,
    state: () => ({
      host: 'slogin.ccm.sickkids.ca',
      saved: main.settings.projectFolder !== null,
      settings: main.settings
    })
  }

  return main
}

const snapshot = (options: { feature?: 'off' | 'on'; variant?: 'stock' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), ...(options.feature ? { F19: options.feature } : {}) },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    },
    ...(options.variant ? { variant: options.variant } : {})
  }
}

let offPolicy: () => void

function open(main: FakeMain, config: ClientConfigSnapshot = snapshot()) {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcCluster: main.api }
  setClientConfigSnapshot(config)

  return render(<AthenaHpcSettings />)
}

const field = (name: string) => window.document.querySelector<HTMLInputElement>(`input[name="athena-hpc-${name}"]`)!
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const save = () => fireEvent.submit(screen.getByTestId('athena-hpc-form'))
const shown = () => screen.findByTestId('athena-hpc-settings')

beforeEach(() => {
  offPolicy = installFeaturePolicy()
})

afterEach(() => {
  cleanup()
  offPolicy()
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcBridge.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('Settings › Model, "HPC cluster"', () => {
  test('the section shows the four fields, the login host, and what Athena enforces and what it does not', async () => {
    open(fakeMain())
    const section = await shown()

    expect(section.textContent).toContain(HPC_SETTINGS.title)
    expect(section.textContent).toContain('slogin.ccm.sickkids.ca')
    expect(['username', 'projectFolder', 'account', 'partition'].map(name => field(name).value)).toEqual([
      '',
      '',
      '',
      ''
    ])

    const limits = screen.getByTestId('athena-hpc-limits').textContent ?? ''

    expect(limits).toContain('password never reaches the model')
    expect(limits).toContain('never do more than your own account')
    expect(limits).toContain('not a sandbox')
    expect(window.document.querySelector('input[type="password"]')).toBeNull()
    expect(screen.queryByText(HPC_SETTINGS.delete)).toBeNull()
  })

  test('the project folder follows the user name until the user edits it', async () => {
    open(fakeMain())
    await shown()

    type('username', USER)
    expect(field('projectFolder').value).toBe(FOLDER)
    type('username', 'someone2')
    expect(field('projectFolder').value).toBe('/hpf/largeprojects/tcagstor/users/someone2')
    type('username', 'not a name')
    expect(field('projectFolder').value).toBe('')

    type('projectFolder', '/scratch/mine')
    type('username', USER)
    expect(field('projectFolder').value).toBe('/scratch/mine')
  })

  test('Save sends the four fields to main, and they are shown again when the section is opened later', async () => {
    const main = fakeMain()
    const first = open(main)
    await shown()

    type('username', USER)
    type('account', 'tcag')
    type('partition', 'gpu')
    save()

    await waitFor(() => expect(screen.getByTestId('athena-hpc-note').textContent).toBe(HPC_SETTINGS.saved))
    expect(main.api.save).toHaveBeenCalledWith({
      account: 'tcag',
      partition: 'gpu',
      projectFolder: FOLDER,
      username: USER
    })
    expect(screen.getByText(HPC_SETTINGS.delete)).toBeTruthy()

    first.unmount()
    $hpcCluster.set(null)
    render(<AthenaHpcSettings />)
    await shown()

    expect(['username', 'projectFolder', 'account', 'partition'].map(name => field(name).value)).toEqual([
      USER,
      FOLDER,
      'tcag',
      'gpu'
    ])
  })

  test.each([
    ['work/here', HPC_SETTINGS_PROBLEMS.projectFolder.not_absolute],
    ['/', HPC_SETTINGS_PROBLEMS.projectFolder.root],
    ['/hpf/largeprojects/tcagstor/users', HPC_SETTINGS_PROBLEMS.projectFolder.shared_parent],
    ['/scratch', HPC_SETTINGS_PROBLEMS.projectFolder.shared_parent]
  ])('the project folder %s is refused with the reason, and main is not asked', async (folder, reason) => {
    const main = fakeMain()
    open(main)
    await shown()

    type('username', USER)
    type('projectFolder', folder)
    save()

    expect((await screen.findByTestId('athena-hpc-problem-projectFolder')).textContent).toBe(reason)
    expect(main.api.save).not.toHaveBeenCalled()

    // Typing in the field takes the message away.
    type('projectFolder', FOLDER)
    expect(screen.queryByTestId('athena-hpc-problem-projectFolder')).toBeNull()
  })

  test('main is the authority: what it refuses is shown on the field, and nothing says Saved', async () => {
    const main = fakeMain()
    main.api.save.mockResolvedValueOnce({ ok: false, problems: { account: 'invalid' } })
    open(main)
    await shown()

    type('username', USER)
    type('account', 'tcag')
    save()

    expect((await screen.findByTestId('athena-hpc-problem-account')).textContent).toBe(
      HPC_SETTINGS_PROBLEMS.account.invalid
    )
    expect(screen.queryByTestId('athena-hpc-note')).toBeNull()
  })

  test('an empty form names both needed fields; a save main could not make says so', async () => {
    const main = fakeMain()
    open(main)
    await shown()
    save()

    expect((await screen.findByTestId('athena-hpc-problem-username')).textContent).toBe(
      HPC_SETTINGS_PROBLEMS.username.required
    )
    expect(screen.getByTestId('athena-hpc-problem-projectFolder').textContent).toBe(
      HPC_SETTINGS_PROBLEMS.projectFolder.required
    )

    main.api.save.mockRejectedValueOnce(new Error('disk full'))
    type('username', USER)
    save()

    await waitFor(() => expect(screen.getByTestId('athena-hpc-note').textContent).toBe(HPC_SETTINGS.failed))
  })

  test('saved settings can be changed, and deleted', async () => {
    const main = fakeMain({ account: 'tcag', partition: null, projectFolder: FOLDER, username: USER })
    open(main)
    await shown()

    type('projectFolder', '/scratch/researcher1/run')
    type('account', '')
    save()
    await waitFor(() =>
      expect(main.settings).toMatchObject({ account: null, projectFolder: '/scratch/researcher1/run' })
    )

    fireEvent.click(screen.getByText(HPC_SETTINGS.delete))
    await waitFor(() => expect(field('username').value).toBe(''))

    expect(main.api.delete).toHaveBeenCalledTimes(1)
    expect(field('projectFolder').value).toBe('')
    expect(screen.queryByText(HPC_SETTINGS.delete)).toBeNull()
  })

  test('the user name is the local-models sign-in`s: a name remembered there is shown here, and a change follows', async () => {
    const main = fakeMain({ ...EMPTY, username: 'signedin1' })
    open(main)
    await shown()

    expect(field('username').value).toBe('signedin1')
    expect(field('projectFolder').value).toBe('/hpf/largeprojects/tcagstor/users/signedin1')

    // The sign-in dialog was used with another name: main's bridge status says so, and the settings are read again.
    main.settings = { ...EMPTY, username: 'other2' }
    act(() => $hpcBridge.set({ credential: 'password', since: '', state: 'connected', username: 'other2' }))

    await waitFor(() => expect(field('username').value).toBe('other2'))
  })

  test('with row F19 off nothing shows and main is not asked; turned on, the section appears', async () => {
    const main = fakeMain()
    open(main, snapshot({ feature: 'off' }))
    await act(async () => {})

    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
    expect(main.api.status).not.toHaveBeenCalled()

    act(() => setClientConfigSnapshot(snapshot({ feature: 'on' })))
    await shown()

    act(() => setClientConfigSnapshot(snapshot({ feature: 'off' })))
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })

  test('in a stock build nothing shows', async () => {
    const main = fakeMain()
    open(main, snapshot({ variant: 'stock' }))
    await act(async () => {})

    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
    expect(main.api.status).not.toHaveBeenCalled()
  })

  test('outside Electron (no bridge to main) nothing shows', async () => {
    setClientConfigSnapshot(snapshot())
    render(<AthenaHpcSettings />)
    await act(async () => {})

    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })
})
