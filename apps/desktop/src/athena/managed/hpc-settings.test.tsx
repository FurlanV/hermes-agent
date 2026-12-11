// F19 slices 13 and 14: the settings of Settings › HPC cluster. A user enters, changes and deletes their
// cluster settings; the project folder is proposed from the user name; a folder main would refuse is named before
// Save; the user name follows the local-models sign-in; and nothing shows with row F19 off or in a stock build.
// "Test connection" says in words how main's test ended, asks for the password in the sign-in dialog when main has
// nothing to sign in with, and hands it to main once.
// Slice 15: where main offers it, the sign-in dialog has a "Save on this computer" checkbox, not ticked, and says
// what saving is worth; where main cannot save, the box is disabled with the reason; a saved password shows in the
// form with "Forget". Where main offers nothing, the dialog is as it was.
// Slice 30: "Cancel all Athena jobs" shows how many of Athena's jobs main counts, asks once more, and has main cancel
// them; not signed in it says so and does nothing. F20 slice 07 moved it to the HPC page: with row F20 on the row
// here is one line that leads to the page, and with row F20 off it is as slice 30 built it.
// Slice 36: the "Pause cluster access" switch asks main, shows what main says, and says what the pause leaves alone.
// Slice 46: how the form reads. Each field has its label above it, an example while it is empty, "Optional" as a
// tag, its problem directly under it; the fields are in the groups Account and Folders, the pause and the trash in
// Access; the strip at the top says the state of the connection and holds "Test connection"; the note under the read
// folders stands out from the hints.
// Main is a stand-in (`window.athenaDesktop.hpcCluster`); electron/athena/hpc-cluster.test.ts and
// hpc-cluster-connection.test.ts cover main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $routeRequest } from '@/store/recovery-requests'

import type { HpcPasswordSaving } from '../../../electron/athena/hpc-bridge-types'
import {
  type AthenaHpcClusterApi,
  checkHpcSettings,
  HPC_TEST_FAILURES,
  HPC_TEST_PASSED,
  type HpcAthenaJobsResult,
  type HpcClusterState,
  type HpcTestFailure,
  type HpcTrashResult
} from '../../../electron/athena/hpc-cluster-types'
import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_FIELD } from './hpc-field'
import { HPC_MODEL_LINE } from './hpc-model-line'
import {
  AthenaHpcSettings,
  HPC_SETTINGS,
  HPC_SETTINGS_EXAMPLES,
  HPC_SETTINGS_PROBLEMS,
  hpcTrashSize
} from './hpc-settings'
import { $hpcBridge, $localModelsDialog, openLocalModelsDialog, resetLocalModels } from './local-models'
import {
  AthenaLocalModelsDialog,
  HPC_CLUSTER_DIALOG,
  LOCAL_MODELS_DIALOG,
  SAVE_PASSWORD,
  SIGN_IN_ERRORS
} from './local-models-dialog'
import { AthenaLocalModelsSettings, LOCAL_MODELS_SETTINGS } from './local-models-settings'
import { LUNA, managedSnapshot, QWEN } from './managed-models-fixture'

const USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`
const EMPTY = { account: null, partition: null, projectFolder: null, username: null }

interface FakeMain {
  api: { [Call in keyof AthenaHpcClusterApi]: ReturnType<typeof vi.fn<AthenaHpcClusterApi[Call]>> }
  /** What main's next connection tests answer, in order (then: passed). `sign_in_needed` is said while no password came. */
  outcomes: (HpcTestFailure | 'passed')[]
  /** What main says of saving the password on this computer (slice 15); absent: it offers nothing. */
  passwordSaving?: HpcPasswordSaving
  /** Every password the window handed over with a test. */
  passwords: string[]
  /** Whether the agent's cluster access is paused (slice 36). */
  paused: boolean
  settings: HpcClusterState['settings']
  signedIn: boolean
  state: () => HpcClusterState
  /** The size of the trash on the cluster, in kilobytes (slice 23); null: main cannot look at it. */
  trash: null | number
  /** The jobs Athena submitted in the user's queue (slice 30); null: main cannot read the queue. */
  athenaJobs: null | number
  /** The user's other jobs in the queue: never touched. */
  otherJobs: number
}

/** The outcomes of a test that end before, or at, the sign-in: main is not signed in after them. */
const NOT_SIGNED_IN: readonly string[] = [
  'host_key_mismatch',
  'host_key_unknown',
  'not_configured',
  'second_factor',
  'sign_in_needed',
  'unreachable',
  'wrong_password'
]

/** Main, stood in: it keeps the settings, checks them with main's own rules and tells the window of each change. */
function fakeMain(settings: HpcClusterState['settings'] = EMPTY): FakeMain {
  let listener: (state: HpcClusterState) => void = () => {}

  const main: FakeMain = {
    api: {
      delete: vi.fn(async () => {
        main.settings = EMPTY
        main.signedIn = false
        listener(main.state())

        return main.state()
      }),
      onChanged: vi.fn((callback: (state: HpcClusterState) => void) => {
        listener = callback

        return () => {
          listener = () => {}
        }
      }),
      pause: vi.fn(async (paused: boolean) => {
        main.paused = paused
        listener(main.state())

        return main.state()
      }),
      save: vi.fn(async (sent: Parameters<AthenaHpcClusterApi['save']>[0]) => {
        const checked = checkHpcSettings(sent)

        if ('problems' in checked) {
          return { ok: false as const, problems: checked.problems }
        }

        const { writeFolders, ...rest } = checked.settings

        // As main keeps them: the list as text, one folder per line, left out when empty.
        main.settings = {
          ...rest,
          ...(writeFolders.length > 0 ? { writeFolders: writeFolders.join('\n') } : {})
        }
        listener(main.state())

        return { ok: true as const, state: main.state() }
      }),
      signOut: vi.fn(async () => {
        main.signedIn = false

        if (main.passwordSaving) {
          main.passwordSaving = { ...main.passwordSaving, saved: false }
        }

        return main.state()
      }),
      status: vi.fn(async () => main.state()),
      test: vi.fn(async (signIn?: { password: string; save?: boolean }) => {
        if (signIn) {
          main.passwords.push(signIn.password)
        }

        const outcome = main.outcomes.shift() ?? 'passed'
        main.signedIn = !NOT_SIGNED_IN.includes(outcome)

        return outcome === 'passed'
          ? { ok: true, state: main.state() }
          : { failure: outcome, ok: false, state: main.state() }
      }),
      trash: vi.fn(async (action: 'empty' | 'size'): Promise<HpcTrashResult> => {
        if (main.trash === null) {
          return { failure: 'failed', ok: false }
        }

        if (action === 'empty') {
          main.trash = 0
        }

        return { emptied: action === 'empty', folders: main.trash > 0 ? 1 : 0, kilobytes: main.trash, ok: true }
      }),
      // The items and the restore are the HPC page's (F20 slice 11): this section never asks for them.
      trashList: vi.fn(async () => ({ failure: 'failed' as const, ok: false as const })),
      trashRestore: vi.fn(async () => ({ failure: 'failed' as const, ok: false as const })),
      jobs: vi.fn(async (action: 'cancel' | 'count'): Promise<HpcAthenaJobsResult> => {
        if (!main.signedIn) {
          return { failure: 'not_signed_in', ok: false }
        }

        if (main.athenaJobs === null) {
          return { failure: 'failed', ok: false }
        }

        const cancelled = action === 'cancel' ? main.athenaJobs : 0

        main.athenaJobs -= cancelled

        return { cancelled, count: main.athenaJobs, ok: true }
      })
    },
    outcomes: [],
    passwords: [],
    paused: false,
    settings,
    signedIn: false,
    state: () => ({
      host: 'slogin.ccm.sickkids.ca',
      ...(main.paused ? { paused: true as const } : {}),
      ...(main.passwordSaving ? { passwordSaving: main.passwordSaving } : {}),
      saved: main.settings.projectFolder !== null,
      settings: main.settings,
      signedIn: main.signedIn
    }),
    trash: 0,
    athenaJobs: 0,
    otherJobs: 0
  }

  return main
}

const snapshot = (options: { f20?: 'off'; feature?: 'off' | 'on'; variant?: 'stock' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(options.feature ? { F19: options.feature } : {}),
        ...(options.f20 ? { F20: options.f20 } : {})
      },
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

const field = (name: string) =>
  window.document.querySelector<HTMLInputElement>(`input[name="athena-hpc-setting-${name}"]`)!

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
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('Settings › HPC cluster', () => {
  test('the section shows the fields, the login host, and what Athena enforces and what it does not', async () => {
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

  test('Save sends the fields to main, and they are shown again when the section is opened later', async () => {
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
      username: USER,
      writeFolders: ''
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

  test('a folder the administrator keeps Athena out of is refused by main, and the form says why (slice 25)', async () => {
    const main = fakeMain()
    main.api.save.mockResolvedValueOnce({
      ok: false,
      problems: { projectFolder: 'denied_path', writeFolders: 'denied_path' }
    })
    open(main)
    await shown()

    type('username', USER)
    save()

    expect((await screen.findByTestId('athena-hpc-problem-projectFolder')).textContent).toBe(
      HPC_SETTINGS_PROBLEMS.projectFolder.denied_path
    )
    expect(screen.getByTestId('athena-hpc-problem-writeFolders').textContent).toBe(
      HPC_SETTINGS_PROBLEMS.writeFolders.denied_path
    )
    expect(HPC_SETTINGS_PROBLEMS.writeFolders.denied_path).toMatch(/administrator does not allow Athena/)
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

describe('Settings › HPC cluster: Test connection', () => {
  const SAVED = { account: 'tcag', partition: 'gpu', projectFolder: FOLDER, username: USER }
  const testButton = () => screen.getByText(HPC_SETTINGS.test).closest('button')!
  const result = () => screen.findByTestId('athena-hpc-test-result')
  const password = () => window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-password"]')!
  const dialog = () => screen.findByTestId('athena-local-models-dialog')

  function openWithDialog(main: FakeMain) {
    ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcCluster: main.api }
    setClientConfigSnapshot(snapshot())

    return render(
      <>
        <AthenaHpcSettings />
        <AthenaLocalModelsDialog />
      </>
    )
  }

  test('there is nothing to test until the settings are saved, or while the form says something else', async () => {
    const main = fakeMain()
    open(main)
    await shown()

    expect(testButton().disabled).toBe(true)

    type('username', USER)
    save()
    await waitFor(() => expect(testButton().disabled).toBe(false))

    type('partition', 'gpu')
    expect(testButton().disabled).toBe(true)
    expect(main.api.test).not.toHaveBeenCalled()
  })

  test('a test that passes says so, and the section shows the cluster is signed in', async () => {
    const main = fakeMain(SAVED)
    open(main)
    await shown()
    fireEvent.click(testButton())

    expect((await result()).textContent).toBe(HPC_TEST_PASSED)
    expect((await result()).getAttribute('role')).toBe('status')
    expect(main.api.test).toHaveBeenCalledWith()
    expect(screen.getByTestId('athena-hpc-signed-in').textContent).toBe(HPC_SETTINGS.signedIn)
  })

  test.each<HpcTestFailure>([
    'host_key_unknown',
    'host_key_mismatch',
    'unreachable',
    'folder_missing',
    'folder_not_writable',
    'slurm_unavailable',
    'accounts_unavailable',
    'unknown_account',
    'unknown_partition',
    'no_answer'
  ])('a test that ends with %s says it in words', async failure => {
    const main = fakeMain(SAVED)
    main.outcomes = [failure]
    open(main)
    await shown()
    fireEvent.click(testButton())

    const line = await result()

    expect(line.textContent).toBe(HPC_TEST_FAILURES[failure])
    expect(line.getAttribute('role')).toBe('alert')
    expect(Boolean(screen.queryByTestId('athena-hpc-signed-in'))).toBe(!NOT_SIGNED_IN.includes(failure))
  })

  test('a test main could not run says so', async () => {
    const main = fakeMain(SAVED)
    main.api.test.mockRejectedValueOnce(new Error('refused_by_policy: ipc athena:hpc:test'))
    open(main)
    await shown()
    fireEvent.click(testButton())

    expect((await result()).textContent).toBe(HPC_SETTINGS.testFailed)
  })

  test('with nothing to sign in with the dialog asks for the password of the saved user, and hands it to main once', async () => {
    const SECRET = 'correct horse battery staple'
    const main = fakeMain(SAVED)
    main.outcomes = ['sign_in_needed', 'wrong_password', 'folder_missing']
    openWithDialog(main)
    await shown()
    fireEvent.click(testButton())

    const box = await dialog()

    expect(box.textContent).toContain(HPC_CLUSTER_DIALOG.title)
    expect(box.textContent).toContain(HPC_CLUSTER_DIALOG.intro)
    expect(box.textContent).toContain(LOCAL_MODELS_DIALOG.passwordKept)
    // Asking is not a failure: the section says nothing yet.
    expect(screen.queryByTestId('athena-hpc-test-result')).toBeNull()

    const name = window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-username"]')!

    expect([name.value, name.disabled]).toEqual([USER, true])

    // A wrong password: the dialog says so and asks again; the field is empty.
    fireEvent.change(password(), { target: { value: 'not it' } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))
    expect((await screen.findByTestId('athena-local-models-error')).textContent).toBe(HPC_TEST_FAILURES.wrong_password)
    expect(password().value).toBe('')

    // The right one: signed in, so the dialog closes and the section says how the rest of the test went.
    fireEvent.change(password(), { target: { value: SECRET } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))
    await waitFor(() => expect(screen.queryByTestId('athena-local-models-dialog')).toBeNull())

    expect((await result()).textContent).toBe(HPC_TEST_FAILURES.folder_missing)
    expect(main.passwords).toEqual(['not it', SECRET])
    expect(main.api.test.mock.calls).toEqual([[], [{ password: 'not it' }], [{ password: SECRET }]])

    // Nothing the window keeps holds the password.
    const kept = JSON.stringify([$hpcCluster.get(), $hpcClusterTest.get(), $localModelsDialog.get(), $hpcBridge.get()])

    expect(kept).not.toContain(SECRET)
    expect(window.document.body.innerHTML).not.toContain(SECRET)
  })

  test('a second factor is said to be not supported yet, not a wrong password', async () => {
    const main = fakeMain(SAVED)
    main.outcomes = ['sign_in_needed', 'second_factor']
    openWithDialog(main)
    await shown()
    fireEvent.click(testButton())
    await dialog()
    fireEvent.change(password(), { target: { value: 'a password' } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))

    const error = await screen.findByTestId('athena-local-models-error')

    expect(error.textContent).toContain('does not support that yet')
    expect(error.textContent).not.toBe(HPC_TEST_FAILURES.wrong_password)
  })

  // With row F20 on the button is "Disconnect" (F20 slice 04, hpc-settings-connection.test.tsx); it asks the same.
  test.each([
    ['Sign out', 'off', HPC_SETTINGS.signOut, HPC_SETTINGS.signOutHint],
    ['Disconnect', undefined, HPC_SETTINGS.disconnect, HPC_SETTINGS.disconnectHint]
  ] as const)('%s asks main, and the signed-in row goes (row F20 %s)', async (_name, f20, label, hint) => {
    const main = fakeMain(SAVED)
    main.signedIn = true
    open(main, snapshot({ f20 }))
    const section = await shown()

    expect(section.textContent).toContain(hint)
    fireEvent.click(screen.getByText(label))
    await waitFor(() => expect(screen.queryByTestId('athena-hpc-signed-in')).toBeNull())

    expect(main.api.signOut).toHaveBeenCalledTimes(1)
  })

  test('the local-models section says its Disconnect signs out of the cluster too, while the cluster is on', () => {
    const local = (feature: 'off' | 'on') => {
      const base = managedSnapshot([LUNA, QWEN], { localModelsFeature: 'on', localModelsSwitch: true })

      return { ...base, config: { ...base.config, features: { ...(base.config.features as object), F19: feature } } }
    }

    setClientConfigSnapshot(local('on'))
    render(<AthenaLocalModelsSettings />)

    const text = () => screen.getByTestId('athena-local-models-settings').textContent ?? ''

    expect(text()).toContain(`${LOCAL_MODELS_SETTINGS.intro} ${LOCAL_MODELS_SETTINGS.introCluster}`)

    act(() => setClientConfigSnapshot(local('off')))
    expect(text()).toContain(LOCAL_MODELS_SETTINGS.intro)
    expect(text()).not.toContain(LOCAL_MODELS_SETTINGS.introCluster)
  })
})

describe('Settings › HPC cluster: saving the password on this computer', () => {
  const SAVED = { account: 'tcag', partition: 'gpu', projectFolder: FOLDER, username: USER }
  const SECRET = 'correct horse battery staple'
  const testButton = () => screen.getByText(HPC_SETTINGS.test).closest('button')!
  const password = () => window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-password"]')!
  const dialog = () => screen.findByTestId('athena-local-models-dialog')
  const box = () => screen.getByTestId('athena-hpc-save-password') as HTMLButtonElement

  async function askedBy(main: FakeMain) {
    main.outcomes = ['sign_in_needed']
    ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcCluster: main.api }
    setClientConfigSnapshot(snapshot())
    render(
      <>
        <AthenaHpcSettings />
        <AthenaLocalModelsDialog />
      </>
    )
    await shown()
    fireEvent.click(testButton())

    return dialog()
  }

  const signIn = async () => {
    fireEvent.change(password(), { target: { value: SECRET } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))
    await waitFor(() => expect(screen.queryByTestId('athena-local-models-dialog')).toBeNull())
  }

  test('the checkbox is there, not ticked, with what saving is worth; not ticked, main is not asked to save', async () => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: true, saved: false }
    const shownDialog = await askedBy(main)

    expect(shownDialog.textContent).toContain(SAVE_PASSWORD.save)
    expect(shownDialog.textContent).toContain(SAVE_PASSWORD.kept)
    expect(shownDialog.textContent).toContain(SAVE_PASSWORD.worth)
    // The password can be saved here, so the dialog does not say it never is.
    expect(shownDialog.textContent).not.toContain(LOCAL_MODELS_DIALOG.passwordKept)
    expect([box().getAttribute('aria-checked'), box().disabled]).toEqual(['false', false])
    expect(screen.queryByTestId('athena-hpc-save-blocked')).toBeNull()

    await signIn()
    expect(main.api.test.mock.calls).toEqual([[], [{ password: SECRET }]])
  })

  test('ticked, the choice goes to main with the password, once', async () => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: true, saved: false }
    await askedBy(main)

    fireEvent.click(box())
    expect(box().getAttribute('aria-checked')).toBe('true')
    await signIn()

    expect(main.api.test.mock.calls).toEqual([[], [{ password: SECRET, save: true }]])
    expect(window.document.body.innerHTML).not.toContain(SECRET)
  })

  test.each([
    ['no_secret_store', SAVE_PASSWORD.blocked.no_secret_store],
    ['unavailable', SAVE_PASSWORD.blocked.unavailable]
  ] as const)('where main cannot save (%s) the checkbox is disabled, with the reason', async (reason, words) => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: false, reason, saved: false }
    await askedBy(main)

    expect([box().getAttribute('aria-checked'), box().disabled]).toEqual(['false', true])
    expect(screen.getByTestId('athena-hpc-save-blocked').textContent).toBe(words)

    fireEvent.click(box())
    await signIn()
    expect(main.api.test.mock.calls).toEqual([[], [{ password: SECRET }]])
  })

  test('where main offers nothing the dialog is as it was: no checkbox, and the password is never saved', async () => {
    const shownDialog = await askedBy(fakeMain(SAVED))

    expect(screen.queryByTestId('athena-hpc-save-password')).toBeNull()
    expect(shownDialog.textContent).toContain(LOCAL_MODELS_DIALOG.passwordKept)
    expect(shownDialog.textContent).not.toContain(SAVE_PASSWORD.save)
  })

  test('a saved password shows in the form before any sign-in, and Forget removes it', async () => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: true, saved: true }
    open(main)
    const section = await shown()

    expect(section.textContent).toContain(HPC_SETTINGS.passwordSaved)
    expect(screen.getByTestId('athena-hpc-password-saved').textContent).toBe(HPC_SETTINGS.forgetHint)
    expect(screen.queryByTestId('athena-hpc-signed-in')).toBeNull()
    expect(screen.queryByText(HPC_SETTINGS.signOut)).toBeNull()

    fireEvent.click(screen.getByText(HPC_SETTINGS.forget))
    await waitFor(() => expect(screen.queryByTestId('athena-hpc-password-saved')).toBeNull())

    expect(main.api.signOut).toHaveBeenCalledTimes(1)
    expect(section.textContent).not.toContain(HPC_SETTINGS.passwordSaved)
  })

  test('signed in with a saved password: the row says both, and its button is Forget', async () => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: true, saved: true }
    main.signedIn = true
    open(main)
    await shown()

    expect(screen.getByTestId('athena-hpc-signed-in').textContent).toBe(HPC_SETTINGS.signedIn)
    expect(screen.getByTestId('athena-hpc-password-saved').textContent).toBe(HPC_SETTINGS.forgetHint)
    expect(screen.queryByText(HPC_SETTINGS.signOut)).toBeNull()

    fireEvent.click(screen.getByText(HPC_SETTINGS.forget))
    await waitFor(() => expect(screen.queryByTestId('athena-hpc-signed-in')).toBeNull())
  })

  test('a password the local-models sign-in saved, or removed, is this form`s too', async () => {
    const main = fakeMain(SAVED)
    main.passwordSaving = { canSave: true, saved: false }
    open(main)
    await shown()
    expect(screen.queryByTestId('athena-hpc-password-saved')).toBeNull()

    main.passwordSaving = { canSave: true, saved: true }
    act(() =>
      $hpcBridge.set({
        passwordSaving: main.passwordSaving,
        since: '2026-12-05T00:00:00Z',
        state: 'connected',
        username: USER
      })
    )

    expect(await screen.findByTestId('athena-hpc-password-saved')).toBeTruthy()
  })

  test('the local-models dialog has the same checkbox, and hands the choice to main with the sign-in', async () => {
    const connect = vi.fn(async (_signIn?: unknown) => ({
      credential: 'password' as const,
      passwordSaving: { canSave: true, saved: true },
      since: '2026-12-05T00:00:00Z',
      state: 'connected' as const
    }))

    ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcBridge: { connect } }
    $hpcBridge.set({ passwordSaving: { canSave: true, saved: false }, since: '2026-12-05T00:00:00Z', state: 'no_key' })
    render(<AthenaLocalModelsDialog />)
    act(() => openLocalModelsDialog())

    const shownDialog = await dialog()

    expect(shownDialog.textContent).toContain(SAVE_PASSWORD.kept)
    expect(shownDialog.textContent).toContain(SAVE_PASSWORD.worth)
    expect(shownDialog.textContent).not.toContain(LOCAL_MODELS_DIALOG.passwordKept)

    const name = window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-username"]')!

    fireEvent.change(name, { target: { value: USER } })
    fireEvent.click(box())
    await signIn()

    expect(connect.mock.calls).toEqual([[{ password: SECRET, save: true, username: USER }]])
  })

  test('the local-models section says Disconnect removes a saved password, where one can be saved', () => {
    setClientConfigSnapshot(managedSnapshot([LUNA, QWEN], { localModelsFeature: 'on', localModelsSwitch: true }))
    $hpcBridge.set({
      passwordSaving: { canSave: true, saved: true },
      since: '2026-12-05T00:00:00Z',
      state: 'connected'
    })
    render(<AthenaLocalModelsSettings />)

    const text = () => screen.getByTestId('athena-local-models-settings').textContent ?? ''

    expect(text()).toContain(LOCAL_MODELS_SETTINGS.introSaving)
    expect(text()).not.toContain('never saves it')

    act(() => $hpcBridge.set({ since: '2026-12-05T00:00:00Z', state: 'connected' }))
    expect(text()).toContain(LOCAL_MODELS_SETTINGS.intro)
  })
})

// F23 slice 12: the connection messages name the usual causes. Off the network: the hospital network and its VPN.
// A refused password: the yearly expiry and the Research Help Desk. A saved password the cluster refused: main
// removed it, and the dialog that asks again says why.
describe('Settings › HPC cluster: why a connection failed (F23 slice 12)', () => {
  const SAVED = { account: 'tcag', partition: 'gpu', projectFolder: FOLDER, username: USER }
  const NETWORK = 'The cluster is reached only from the hospital network or its VPN (GlobalProtect).'

  const EXPIRY =
    'If the password is right, it may have expired (the cluster asks for a new one every year). The Research Help Desk resets it.'

  const testButton = () => screen.getByText(HPC_SETTINGS.test).closest('button')!
  const password = () => window.document.querySelector<HTMLInputElement>('input[name="athena-hpc-password"]')!
  const dialog = () => screen.findByTestId('athena-local-models-dialog')
  const refusedLine = () => screen.queryByTestId('athena-hpc-saved-refused')

  function openWithDialog(main: FakeMain) {
    ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcCluster: main.api }
    setClientConfigSnapshot(snapshot())
    render(
      <>
        <AthenaHpcSettings />
        <AthenaLocalModelsDialog />
      </>
    )
  }

  test('Test connection off the network names the hospital network and the VPN', async () => {
    const main = fakeMain(SAVED)
    main.outcomes = ['unreachable']
    open(main)
    await shown()
    fireEvent.click(testButton())

    const line = await screen.findByTestId('athena-hpc-test-result')

    expect(line.textContent).toContain(NETWORK)
    expect(line.textContent).toBe(HPC_TEST_FAILURES.unreachable)
  })

  test('a refused password names the yearly expiry and the Research Help Desk; no text asks for a password', async () => {
    expect(HPC_TEST_FAILURES.wrong_password).toContain(EXPIRY)
    expect(SIGN_IN_ERRORS.auth_failed).toContain(EXPIRY)
    expect(SAVE_PASSWORD.refused).toContain(EXPIRY)

    for (const reason of ['unreachable', 'timeout', 'connection_lost']) {
      expect(SIGN_IN_ERRORS[reason]).toContain(NETWORK)
    }

    const main = fakeMain(SAVED)
    main.outcomes = ['sign_in_needed', 'wrong_password']
    openWithDialog(main)
    await shown()
    fireEvent.click(testButton())
    await dialog()
    // Nothing was refused yet: the dialog does not say a saved password was.
    expect(refusedLine()).toBeNull()

    fireEvent.change(password(), { target: { value: 'not it' } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))

    expect((await screen.findByTestId('athena-local-models-error')).textContent).toBe(HPC_TEST_FAILURES.wrong_password)
    expect(refusedLine()).toBeNull()
  })

  test('after a saved password was refused, the dialog that asks again says it was refused and removed', async () => {
    const main = fakeMain(SAVED)
    // As main says it once the cluster refused the saved password: removed, and nothing entered since.
    main.passwordSaving = { canSave: true, refused: true, saved: false }
    main.outcomes = ['sign_in_needed', 'wrong_password']
    openWithDialog(main)
    await shown()
    fireEvent.click(testButton())

    const box = await dialog()
    const line = refusedLine()!

    expect(line.textContent).toBe(SAVE_PASSWORD.refused)
    expect(line.textContent).toContain('password saved on this computer')
    expect(line.textContent).toContain('removed it')
    expect(line.textContent).toContain(EXPIRY)
    expect(line.getAttribute('role')).toBe('status')
    expect(box.textContent).toContain(SAVE_PASSWORD.save)

    // A password typed now that is refused too: main no longer says the saved one was (it is the typed one), and
    // the dialog says only that this one was not accepted.
    main.passwordSaving = { canSave: true, saved: false }
    fireEvent.change(password(), { target: { value: 'not it either' } })
    fireEvent.submit(screen.getByTestId('athena-local-models-form'))

    expect((await screen.findByTestId('athena-local-models-error')).textContent).toBe(HPC_TEST_FAILURES.wrong_password)
    expect(refusedLine()).toBeNull()
  })

  test('the local-models dialog says the same when main says the saved password was refused', async () => {
    ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcBridge: { connect: vi.fn() } }
    $hpcBridge.set({
      credential: 'none',
      passwordSaving: { canSave: true, refused: true, saved: false },
      reason: 'auth_failed',
      since: '2026-12-05T00:00:00Z',
      state: 'down',
      username: USER
    })
    render(<AthenaLocalModelsDialog />)
    act(() => openLocalModelsDialog())
    await dialog()

    expect(refusedLine()?.textContent).toBe(SAVE_PASSWORD.refused)

    act(() =>
      $hpcBridge.set({
        credential: 'none',
        passwordSaving: { canSave: true, saved: false },
        since: '2026-12-05T00:00:00Z',
        state: 'no_key',
        username: USER
      })
    )
    expect(refusedLine()).toBeNull()
  })
})

describe('Settings › HPC cluster: more write folders, and no read folders (slice 48)', () => {
  const lines = (name: string) =>
    window.document.querySelector<HTMLTextAreaElement>(`textarea[name="athena-hpc-setting-${name}"]`)!

  const typeLines = (name: string, value: string) => fireEvent.change(lines(name), { target: { value } })

  test('the write folders are a field with one folder per line; there is no field of read folders', async () => {
    // A state from an older main that still says read folders.
    const older = { account: null, partition: null, projectFolder: FOLDER, readFolders: '/hpf/tools', username: USER }

    open(fakeMain(older as HpcClusterState['settings']))

    const section = await shown()

    expect(lines('writeFolders').value).toBe('')
    expect(section.textContent).toContain(HPC_SETTINGS.writeFoldersHint)
    // Read folders main still had from an older Desktop are not shown: nothing limits what the agent reads.
    expect(window.document.querySelector('[name="athena-hpc-setting-readFolders"]')).toBeNull()
    expect(section.textContent).not.toMatch(/read folders/i)
    // What the folders hold, and do not hold, is in the list of what Athena enforces.
    expect(screen.getByTestId('athena-hpc-limits').textContent).toContain(
      'The file tool reads anywhere your own account can. It writes and deletes only inside the folders of the session you accept'
    )
    expect(screen.getByTestId('athena-hpc-limits').textContent).toContain(
      'Commands the agent runs in the shell are not held to those folders'
    )
  })

  test('Save sends them to main, and they are shown again as main keeps them', async () => {
    const main = fakeMain()
    const first = open(main)

    await shown()
    type('username', USER)
    typeLines('writeFolders', '/hpf/projects/lab/results/\n\n/hpf/projects/lab/figures')
    save()

    await waitFor(() => expect(screen.getByTestId('athena-hpc-note').textContent).toBe(HPC_SETTINGS.saved))
    expect(main.settings).toMatchObject({
      writeFolders: '/hpf/projects/lab/results\n/hpf/projects/lab/figures'
    })
    expect(main.api.save.mock.calls[0]![0]).not.toHaveProperty('readFolders')

    first.unmount()
    $hpcCluster.set(null)
    render(<AthenaHpcSettings />)
    await shown()
    expect(lines('writeFolders').value).toBe('/hpf/projects/lab/results\n/hpf/projects/lab/figures')
  })

  test.each([
    ['writeFolders', '/hpf/projects/lab/results\nfigures', HPC_SETTINGS_PROBLEMS.writeFolders.not_absolute],
    ['writeFolders', '/', HPC_SETTINGS_PROBLEMS.writeFolders.root],
    ['writeFolders', '/hpf', HPC_SETTINGS_PROBLEMS.writeFolders.shared_parent],
    ['writeFolders', '/hpf/projects/lab/../other', HPC_SETTINGS_PROBLEMS.writeFolders.invalid],
    [
      'writeFolders',
      Array.from({ length: 17 }, (_, n) => `/hpf/projects/lab/d${n}`).join('\n'),
      HPC_SETTINGS_PROBLEMS.writeFolders.too_many
    ]
  ] as const)('%s %j is refused with the reason, and main is not asked', async (name, value, reason) => {
    const main = fakeMain()

    open(main)
    await shown()
    type('username', USER)
    typeLines(name, value)
    save()

    expect((await screen.findByTestId(`athena-hpc-problem-${name}`)).textContent).toBe(reason)
    expect(main.api.save).not.toHaveBeenCalled()
  })
})

// With row F20 off there is no HPC page: the row is in Settings, exactly as slice 30 built it.
describe('Settings › HPC cluster: Cancel all Athena jobs (slice 30), with row F20 off', () => {
  const NO_PAGE = snapshot({ f20: 'off' })

  const SAVED = { account: null, partition: null, projectFolder: FOLDER, username: USER }
  const said = () => screen.findByTestId('athena-hpc-jobs-count')
  const cancel = () => screen.getByTestId<HTMLButtonElement>('athena-hpc-jobs-cancel')

  test('saved and not signed in, the row says so and the button does nothing; with nothing saved there is no row', async () => {
    const main = fakeMain()

    open(main, NO_PAGE)
    await shown()
    expect(screen.queryByText(HPC_SETTINGS.jobs)).toBeNull()
    cleanup()

    const saved = fakeMain(SAVED)

    open(saved, NO_PAGE)

    const section = await shown()

    expect(section.textContent).toContain(HPC_SETTINGS.jobsHint)
    expect((await said()).textContent).toBe(HPC_SETTINGS.jobsSignIn)
    expect(cancel().disabled).toBe(true)
    fireEvent.click(cancel())
    expect(screen.queryByTestId('athena-hpc-jobs-confirm')).toBeNull()
    expect(saved.api.jobs).not.toHaveBeenCalled()
    // It says what it does not cover.
    expect(HPC_SETTINGS.jobsHint).toContain('none of your other jobs')
    expect(HPC_SETTINGS.jobsHint).toContain('Snakemake or Nextflow run submitted itself are not covered')
  })

  test('signed in, the count is shown; the button asks once more, then main cancels Athena`s jobs only', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.athenaJobs = 3
    main.otherJobs = 2
    open(main, NO_PAGE)
    await shown()

    await waitFor(async () => expect((await said()).textContent).toBe('3 jobs Athena submitted are in your queue.'))
    expect(main.api.jobs.mock.calls).toEqual([['count']])

    // The first press only asks; "Keep them" changes nothing.
    fireEvent.click(cancel())
    expect(screen.getByTestId('athena-hpc-jobs-confirm').textContent).toBe('Cancel 3 jobs')
    fireEvent.click(screen.getByText(HPC_SETTINGS.cancelJobsKeep))
    expect(screen.queryByTestId('athena-hpc-jobs-confirm')).toBeNull()
    expect(main.api.jobs.mock.calls).toEqual([['count']])

    fireEvent.click(cancel())
    fireEvent.click(screen.getByTestId('athena-hpc-jobs-confirm'))
    await waitFor(async () => expect((await said()).textContent).toBe('Cancelled 3 jobs.'))
    expect(main.api.jobs.mock.calls).toEqual([['count'], ['cancel']])
    expect([main.athenaJobs, main.otherJobs]).toEqual([0, 2])
    expect(cancel().disabled).toBe(true)
  })

  test('the words for one job, none, jobs left, and a queue main cannot read', async () => {
    expect(HPC_SETTINGS.jobsCount(0)).toBe('No job Athena submitted is in your queue.')
    expect(HPC_SETTINGS.jobsCount(1)).toBe('1 job Athena submitted is in your queue.')
    expect(HPC_SETTINGS.cancelJobsConfirm(1)).toBe('Cancel the job')
    expect(HPC_SETTINGS.jobsCancelled(2, 1)).toBe('Cancelled 2 jobs. 1 job is still in the queue.')

    const main = fakeMain(SAVED)

    main.signedIn = true
    main.athenaJobs = null
    open(main, NO_PAGE)
    await shown()

    const row = await said()

    await waitFor(() => expect(row.textContent).toBe(HPC_SETTINGS.jobsFailed))
    expect(row.getAttribute('role')).toBe('alert')
  })

  test('the row is in Access, under the trash', async () => {
    open(fakeMain(SAVED), NO_PAGE)
    await shown()
    expect(screen.getByTestId('athena-hpc-group-access').contains(cancel())).toBe(true)
  })
})

describe('Settings › HPC cluster: Athena jobs with the HPC page (F20 slice 07)', () => {
  const SAVED = { account: null, partition: null, projectFolder: FOLDER, username: USER }

  test('row F20 on: one line that leads to the HPC page, in place of the count and the button', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.athenaJobs = 3
    open(main)
    await shown()

    const access = screen.getByTestId('athena-hpc-group-access')

    expect(access.textContent).toContain(HPC_SETTINGS.jobs)
    expect(access.textContent).toContain(HPC_SETTINGS.jobsOnPage)
    expect(access.textContent).not.toContain(HPC_SETTINGS.jobsHint)
    expect(screen.queryByTestId('athena-hpc-jobs-cancel')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-jobs-count')).toBeNull()
    // Main is not asked for the count from here.
    expect(main.api.jobs).not.toHaveBeenCalled()
    // The trash row stays.
    expect(access.textContent).toContain(HPC_SETTINGS.trash)

    fireEvent.click(screen.getByTestId('athena-hpc-jobs-open-page'))
    expect($routeRequest.get()?.path).toBe(HPC_PAGE_ROUTE)
  })

  test('with nothing saved there is no line either', async () => {
    open(fakeMain())
    await shown()
    expect(screen.queryByTestId('athena-hpc-jobs-open-page')).toBeNull()
  })
})

describe('Settings › HPC cluster: the trash', () => {
  const SAVED = { account: null, partition: null, projectFolder: FOLDER, username: USER }
  const size = () => screen.findByTestId('athena-hpc-trash-size')
  const empty = () => screen.getByTestId<HTMLButtonElement>('athena-hpc-trash-empty')

  test('with nothing saved there is no trash row; saved and not signed in, it says to test the connection', async () => {
    const main = fakeMain()

    open(main)
    await shown()
    expect(screen.queryByText(HPC_SETTINGS.trash)).toBeNull()
    cleanup()

    open(fakeMain(SAVED))

    const section = await shown()

    expect(section.textContent).toContain(HPC_SETTINGS.trashHint)
    expect((await size()).textContent).toBe(HPC_SETTINGS.trashSignIn)
    expect(empty().disabled).toBe(true)
    // Main is not asked for something it cannot look at.
    expect(main.api.trash).not.toHaveBeenCalled()
    expect(HPC_SETTINGS.trashHint).toContain('can be restored')
    expect(HPC_SETTINGS.trashHint).toContain('count against your quota')
  })

  test('signed in, the size of the trash is shown; "Empty trash" asks once more, and then main empties it', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.trash = 12_800
    open(main)
    await shown()

    await waitFor(async () => expect((await size()).textContent).toBe('The trash holds 13 MB.'))
    expect(main.api.trash.mock.calls).toEqual([['size']])

    // The first press only asks; Keep changes nothing.
    fireEvent.click(empty())
    expect(screen.getByTestId('athena-hpc-trash-confirm').textContent).toBe(HPC_SETTINGS.emptyTrashConfirm)
    expect(main.api.trash.mock.calls).toEqual([['size']])
    fireEvent.click(screen.getByText(HPC_SETTINGS.emptyTrashCancel))
    expect(screen.queryByTestId('athena-hpc-trash-confirm')).toBeNull()
    expect(main.trash).toBe(12_800)

    fireEvent.click(empty())
    fireEvent.click(screen.getByTestId('athena-hpc-trash-confirm'))
    await waitFor(async () => expect((await size()).textContent).toBe(HPC_SETTINGS.trashEmpty))
    expect(main.api.trash.mock.calls).toEqual([['size'], ['empty']])
    expect(main.trash).toBe(0)
    // Nothing is left to empty.
    expect(empty().disabled).toBe(true)
  })

  test('when main cannot look at the trash the row says so', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.trash = null
    open(main)
    await shown()

    const said = await size()

    await waitFor(() => expect(said.textContent).toBe(HPC_SETTINGS.trashFailed))
    expect(said.getAttribute('role')).toBe('alert')
  })

  test('row F20 on: the row keeps the size and "Empty trash", and gains "Open HPC" to the page', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.trash = 12_800
    open(main)
    await shown()

    await waitFor(async () => expect((await size()).textContent).toBe('The trash holds 13 MB.'))
    expect(screen.getByTestId('athena-hpc-group-access').textContent).toContain(HPC_SETTINGS.trashOnPage)
    expect(empty().disabled).toBe(false)

    fireEvent.click(screen.getByTestId('athena-hpc-trash-open-page'))
    expect($routeRequest.get()?.path).toBe(HPC_PAGE_ROUTE)
    // The items are the page's: this row asks for the size only.
    expect(main.api.trash.mock.calls).toEqual([['size']])
    expect(main.api.trashList).not.toHaveBeenCalled()

    // "Empty trash" still works from here.
    fireEvent.click(empty())
    fireEvent.click(screen.getByTestId('athena-hpc-trash-confirm'))
    await waitFor(async () => expect((await size()).textContent).toBe(HPC_SETTINGS.trashEmpty))
    expect(main.trash).toBe(0)
  })

  test('row F20 off: the row is as slice 23 built it, with no way to a page that is not there', async () => {
    const main = fakeMain(SAVED)

    main.signedIn = true
    main.trash = 12_800
    open(main, snapshot({ f20: 'off' }))
    await shown()

    await waitFor(async () => expect((await size()).textContent).toBe('The trash holds 13 MB.'))
    expect(screen.queryByTestId('athena-hpc-trash-open-page')).toBeNull()
    expect(screen.getByTestId('athena-hpc-group-access').textContent).not.toContain(HPC_SETTINGS.trashOnPage)
    expect(screen.getByTestId('athena-hpc-group-access').textContent).toContain(HPC_SETTINGS.trashHint)
    expect(empty().disabled).toBe(false)

    fireEvent.click(empty())
    fireEvent.click(screen.getByTestId('athena-hpc-trash-confirm'))
    await waitFor(async () => expect((await size()).textContent).toBe(HPC_SETTINGS.trashEmpty))
    expect(main.api.trash.mock.calls).toEqual([['size'], ['empty']])
    expect(main.api.trashList).not.toHaveBeenCalled()
  })

  test('a size is said in plain units', () => {
    expect([0, 512, 1024, 12_800, 1_048_576, 5_500_000].map(hpcTrashSize)).toEqual([
      '0 KB',
      '512 KB',
      '1 MB',
      '13 MB',
      '1.0 GB',
      '5.2 GB'
    ])
  })
})

describe('Settings › HPC cluster: Pause cluster access', () => {
  const toggle = () => screen.getByTestId('athena-hpc-pause')
  const hint = () => screen.getByTestId('athena-hpc-pause-hint')

  test('the switch is off, and says what a pause does and what it leaves alone', async () => {
    open(fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER }))
    await shown()

    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(toggle().getAttribute('aria-label')).toBe('Pause cluster access')
    expect(hint().dataset.athenaHpcPaused).toBe('no')
    expect(hint().textContent).toBe(HPC_SETTINGS.pauseHint)

    for (const said of [
      'at once',
      'Jobs already on the cluster keep running',
      'stay signed in',
      'local models keep working'
    ]) {
      expect(HPC_SETTINGS.pauseHint).toContain(said)
      expect(HPC_SETTINGS.pausedHint).toContain(said === 'at once' ? 'paused' : said)
    }

    expect(`${HPC_SETTINGS.pauseHint} ${HPC_SETTINGS.pausedHint}`).not.toMatch(/hermes/i)
  })

  test('turned on, main is asked to pause, and the section shows what main says; turned back, the same', async () => {
    const main = fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER })

    open(main)
    await shown()

    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(main.api.pause.mock.calls).toEqual([[true]])
    expect(hint().dataset.athenaHpcPaused).toBe('yes')
    expect(hint().textContent).toBe(HPC_SETTINGS.pausedHint)
    expect($hpcCluster.get()?.paused).toBe(true)

    // The rest of the section is as it was: the form, and Test connection.
    expect(field('username').value).toBe(USER)
    expect((screen.getByText(HPC_SETTINGS.test) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(main.api.pause.mock.calls).toEqual([[true], [false]])
    expect($hpcCluster.get()?.paused).toBeUndefined()
  })

  test('a pause main holds from before shows when the section opens, also with no settings saved', async () => {
    const main = fakeMain()

    main.paused = true
    open(main)
    await shown()

    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(hint().textContent).toBe(HPC_SETTINGS.pausedHint)
  })

  test('a pause made elsewhere (another window) shows here', async () => {
    const main = fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER })

    open(main)
    await shown()

    const told = main.api.onChanged.mock.calls[0]![0]

    act(() => told({ ...main.state(), paused: true }))
    expect(toggle().getAttribute('aria-checked')).toBe('true')
  })

  test('when main does not answer, the switch stays as it was and the section says so', async () => {
    const main = fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER })

    main.api.pause.mockRejectedValueOnce(new Error('refused'))
    open(main)
    await shown()

    fireEvent.click(toggle())
    expect((await screen.findByTestId('athena-hpc-pause-failed')).textContent).toBe(HPC_SETTINGS.pauseFailed)
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  test('with row F19 off, or in a stock build, there is no switch and main is not asked', async () => {
    for (const config of [snapshot({ feature: 'off' }), snapshot({ variant: 'stock' })]) {
      const main = fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER })

      open(main, config)
      await act(async () => {})
      expect(screen.queryByTestId('athena-hpc-pause')).toBeNull()
      expect(screen.queryByText(HPC_SETTINGS.pause)).toBeNull()
      expect(main.api.pause).not.toHaveBeenCalled()
      cleanup()
    }
  })
})

describe('Settings › HPC cluster: how the form reads', () => {
  const control = (name: string) =>
    window.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="athena-hpc-setting-${name}"]`)!

  const described = (name: string) =>
    (control(name).getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map(id => window.document.getElementById(id)?.textContent ?? null)

  const group = (name: string) => screen.getByTestId(`athena-hpc-group-${name}`)

  test('each field has its label, an example while it is empty, and its hint as its description', async () => {
    open(fakeMain())
    await shown()

    const labels: [string, string, string][] = [
      ['username', HPC_SETTINGS.username, HPC_SETTINGS.usernameHint],
      ['account', HPC_SETTINGS.account, HPC_SETTINGS.accountHint],
      ['partition', HPC_SETTINGS.partition, HPC_SETTINGS.partitionHint],
      ['projectFolder', HPC_SETTINGS.projectFolder, HPC_SETTINGS.projectFolderHint],
      ['writeFolders', HPC_SETTINGS.writeFolders, HPC_SETTINGS.writeFoldersHint]
    ]

    for (const [name, label, hint] of labels) {
      // A real <label> for the field: a click on it, and a screen reader, find the field.
      expect(screen.getByLabelText(label), name).toBe(control(name))
      // The partition has no example (F23): a made-up name would read as one to type.
      expect(control(name).getAttribute('placeholder'), name)[name === 'partition' ? 'toBeNull' : 'toBeTruthy']()
      expect(described(name), name).toContain(hint)
      expect(control(name).getAttribute('aria-invalid'), name).toBeNull()
    }

    expect(control('username').getAttribute('placeholder')).toBe('jdoe')
    expect(control('projectFolder').getAttribute('placeholder')).toBe('/hpf/largeprojects/tcagstor/users/jdoe')
    expect(control('writeFolders').getAttribute('placeholder')).toBe(HPC_SETTINGS.folderList)
    // A placeholder is not a value: nothing is filled in.
    expect(labels.map(([name]) => control(name).value)).toEqual(['', '', '', '', ''])
  })

  test('the examples are values the form itself takes', () => {
    expect(checkHpcSettings({ ...HPC_SETTINGS_EXAMPLES, writeFolders: '' })).toEqual({
      settings: { ...HPC_SETTINGS_EXAMPLES, partition: null, writeFolders: [] }
    })
  })

  test('"Optional" is a tag beside the label, and the two fields that are needed are marked', async () => {
    open(fakeMain())
    await shown()

    const tagged = (name: string) =>
      control(name).closest('[data-athena-hpc-field]')!.textContent!.includes(HPC_FIELD.optional)

    expect(['username', 'projectFolder', 'account', 'partition', 'writeFolders'].map(tagged)).toEqual([
      false,
      false,
      true,
      true,
      true
    ])
    expect(['username', 'projectFolder', 'account'].map(name => control(name).getAttribute('aria-required'))).toEqual([
      'true',
      'true',
      null
    ])

    for (const hint of [HPC_SETTINGS.accountHint, HPC_SETTINGS.partitionHint, HPC_SETTINGS.writeFoldersHint]) {
      expect(hint).not.toMatch(/^Optional/)
    }
  })

  test('the fields are in the groups Account and Folders, and the pause and the trash in Access', async () => {
    open(fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER }))
    await shown()

    expect(group('account').querySelector('h3')!.textContent).toBe('Account')
    expect(group('folders').querySelector('h3')!.textContent).toBe('Folders')
    expect(group('access').querySelector('h3')!.textContent).toBe('Access')

    expect(['username', 'account', 'partition'].every(name => group('account').contains(control(name)))).toBe(true)
    expect(['projectFolder', 'writeFolders'].every(name => group('folders').contains(control(name)))).toBe(true)
    expect(group('access').contains(screen.getByTestId('athena-hpc-pause'))).toBe(true)
    expect(group('access').contains(screen.getByTestId('athena-hpc-trash-empty'))).toBe(true)

    // Save and "Delete settings" are in the form, under the fields; the pause and the trash are not in it.
    const form = screen.getByTestId('athena-hpc-form')

    expect(form.contains(screen.getByText(HPC_SETTINGS.save))).toBe(true)
    expect(form.contains(screen.getByText(HPC_SETTINGS.delete))).toBe(true)
    expect(HPC_SETTINGS.delete).toBe('Delete settings')
    expect(form.contains(group('access'))).toBe(false)
  })

  test('a name is a short field; a path and a list of folders take the width of the panel, in the monospace font', async () => {
    open(fakeMain())
    await shown()

    const short = (name: string) => control(name).className.includes('max-w-[18rem]')
    const mono = (name: string) => control(name).className.includes('font-mono')

    expect(['username', 'account', 'partition'].map(short)).toEqual([true, true, true])
    expect(['projectFolder', 'writeFolders'].map(short)).toEqual([false, false])
    expect(['projectFolder', 'writeFolders'].map(mono)).toEqual([true, true])
    expect(control('writeFolders').getAttribute('rows')).toBe('3')
  })

  test('a problem is said directly under its field, and is the field`s description', async () => {
    open(fakeMain())
    await shown()
    save()

    const problem = await screen.findByTestId('athena-hpc-problem-username')

    expect(problem.previousElementSibling).toBe(control('username'))
    expect(problem.getAttribute('role')).toBe('alert')
    expect(control('username').getAttribute('aria-invalid')).toBe('true')
    expect(described('username')).toEqual([HPC_SETTINGS_PROBLEMS.username.required, HPC_SETTINGS.usernameHint])
    // The other fields are as they were.
    expect(control('account').getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-problem-account')).toBeNull()

    // Typing in the field takes its problem away.
    type('username', USER)
    expect(screen.queryByTestId('athena-hpc-problem-username')).toBeNull()
    expect(control('username').getAttribute('aria-invalid')).toBeNull()
  })

  test('the note that what the agent reads goes to the model is at the top of the page, and stands out (slice 48)', async () => {
    open(fakeMain())

    const section = await shown()
    const note = screen.getByTestId('athena-hpc-read-warning')

    expect(note.getAttribute('role')).toBe('note')
    // F26 slice 14: the models it goes to, from the config; this role has no local model and no list, so none.
    expect(note.textContent).toBe(HPC_MODEL_LINE.noModel)
    // At the top: under the title and the sentence that says what the page is, before the strip and the fields.
    expect(section.contains(note)).toBe(true)
    expect(section.children[1]).toBe(note)
    expect(
      note.compareDocumentPosition(screen.getByTestId('athena-hpc-status')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(group('folders').contains(note)).toBe(false)
    // No field describes itself with it, and it is the page's only note.
    expect(described('writeFolders')).toEqual([HPC_SETTINGS.writeFoldersHint])
    expect(screen.getAllByRole('note')).toEqual([note])
  })

  test('the strip at the top says the state of the connection, names the login host and holds Test connection', async () => {
    const main = fakeMain()
    open(main)
    const section = await shown()
    const strip = () => screen.getByTestId('athena-hpc-status')
    const line = () => screen.getByTestId('athena-hpc-status-line')

    expect(section.firstElementChild!.textContent).not.toContain('slogin.ccm.sickkids.ca')
    expect(strip().textContent).toContain(HPC_SETTINGS.host('slogin.ccm.sickkids.ca'))
    expect(strip().contains(screen.getByText(HPC_SETTINGS.test))).toBe(true)
    expect(line().getAttribute('data-athena-hpc-status')).toBe('empty')
    expect(line().textContent).toBe(`${HPC_SETTINGS.statusNotSaved}${HPC_SETTINGS.statusNotSavedHint}`)

    type('username', USER)
    save()
    await waitFor(() => expect(line().getAttribute('data-athena-hpc-status')).toBe('saved'))
    expect(line().textContent).toBe(`${HPC_SETTINGS.statusNotSignedIn}${HPC_SETTINGS.statusNotSignedInHint}`)

    // What the form says is not what is saved: the test waits for a save, and the strip says so.
    expect(strip().textContent).not.toContain(HPC_SETTINGS.testUnsaved)
    type('partition', 'gpu')
    expect(strip().textContent).toContain(HPC_SETTINGS.testUnsaved)
    type('partition', '')
    expect(strip().textContent).not.toContain(HPC_SETTINGS.testUnsaved)

    fireEvent.click(screen.getByText(HPC_SETTINGS.test))
    await waitFor(() => expect(line().getAttribute('data-athena-hpc-status')).toBe('connected'))
    expect(line().textContent).toBe(`${HPC_SETTINGS.statusConnected}${HPC_SETTINGS.signedIn} as ${USER}.`)
    expect(strip().contains(screen.getByTestId('athena-hpc-test-result'))).toBe(true)
    // Row F20 is on here: the sign-out is "Disconnect" (F20 slice 04).
    expect(strip().contains(screen.getByText(HPC_SETTINGS.disconnect))).toBe(true)

    fireEvent.click(screen.getByTestId('athena-hpc-pause'))
    await waitFor(() => expect(line().getAttribute('data-athena-hpc-status')).toBe('paused'))
    expect(line().textContent).toBe(
      `${HPC_SETTINGS.statusPaused}${HPC_SETTINGS.statusPausedHint} ${HPC_SETTINGS.signedIn} as ${USER}.`
    )
  })
})

describe('Settings › HPC cluster: what the form says of the cluster (F23)', () => {
  test('it names no scratch folder of the user`s own: the cluster has none, scratch is local to a job', async () => {
    open(fakeMain({ account: null, partition: null, projectFolder: FOLDER, username: USER }))

    const section = await shown()

    expect(section.textContent).toContain(HPC_SETTINGS.writeFoldersHint)
    expect(section.textContent).not.toMatch(/scratch/i)
  })

  test('"Default partition" says when to leave it empty, shows no example, and an empty one is saved as none', async () => {
    const main = fakeMain()

    open(main)

    const section = await shown()

    expect(screen.getByLabelText('Default partition')).toBe(field('partition'))
    expect(section.textContent).toContain(
      'Leave empty unless the HPC team gave you one. The cluster chooses from what a job asks for.'
    )
    expect(section.textContent).not.toContain('The Slurm partition your jobs go to.')
    expect(field('partition').getAttribute('placeholder')).toBeNull()
    expect(section.innerHTML).not.toMatch(/\bgpu\b/i)

    type('username', USER)
    save()
    await waitFor(() => expect(screen.getByTestId('athena-hpc-note').textContent).toBe(HPC_SETTINGS.saved))
    expect(main.api.save).toHaveBeenCalledWith(expect.objectContaining({ partition: '' }))
    expect(main.settings).toMatchObject({ partition: null, username: USER })
  })
})
