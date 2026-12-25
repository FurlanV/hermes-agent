// For tests of the F20 screens that show the agent's sessions (slices 09 and 10), the trash (slice 11) and the
// connection (slices 02 and 04): main's side of `window.athenaDesktop.hpcCluster`, `.hpcView` and `.hpcBridge`, and
// the client config with rows F19 and F20 on or off, with or without local models.
import { vi } from 'vitest'

import type { HpcBridgeSignIn, HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'
import type {
  AthenaHpcClusterApi,
  HpcClusterState,
  HpcTestResult,
  HpcTrashListItem,
  HpcTrashListResult,
  HpcTrashRestoreFailure,
  HpcTrashRestoreResult,
  HpcTrashResult
} from '../../../electron/athena/hpc-cluster-types'
import type {
  AthenaHpcViewApi,
  HpcViewJob,
  HpcViewJobsResult,
  HpcViewSession,
  HpcViewSessionActionResult,
  HpcViewSessionEndResult
} from '../../../electron/athena/hpc-view-types'

import type { ClientConfigSnapshot } from './client-config'
import { LUNA, managedSnapshot, QWEN, SOL } from './managed-models-fixture'

export const HPC_FIXTURE_USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${HPC_FIXTURE_USER}`

export interface HpcFixtureRows {
  /** With `localModels`: main found a live bridge record, so the local model can be called. */
  bridgeUp?: boolean
  f19?: 'off'
  f20?: 'off'
  /** The new look (F37) off; it is on by default. */
  f37?: 'off'
  /** Row F37c: off, the chip and the label are in the composer. */
  f37c?: 'off'
  /** The role has a local model (`QWEN`): the switch and row F05 on. */
  localModels?: boolean
  variant?: 'stock'
}

/** The verified client config of a managed build, with a row off or as a stock build when asked. */
export function hpcFixtureSnapshot(setup: HpcFixtureRows = {}): ClientConfigSnapshot {
  const base = setup.localModels
    ? managedSnapshot([SOL, LUNA, QWEN], {
        bridge: setup.bridgeUp ?? false,
        default: 'gpt-6-sol',
        localModelsFeature: 'on',
        localModelsSwitch: true
      })
    : managedSnapshot([SOL, LUNA], { default: 'gpt-6-sol' })

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(setup.f19 ? { F19: setup.f19 } : {}),
        ...(setup.f20 ? { F20: setup.f20 } : {}),
        ...(setup.f37 ? { F37: setup.f37 } : {}),
        ...(setup.f37c ? { F37c: setup.f37c } : {})
      }
    },
    ...(setup.variant ? { variant: setup.variant } : {})
  }
}

export const hpcFixtureSession = (chat: null | string, patch: Partial<HpcViewSession> = {}): HpcViewSession => ({
  chat,
  command: null,
  dialogOpen: false,
  environment: 'applied',
  node: 'login1',
  values: {
    account: 'lab_acct',
    environmentSetup: '',
    partition: 'short',
    workingDirectory: `${FOLDER}/run`,
    writeFolders: []
  },
  ...patch
})

export const hpcFixtureJob = (id: string, patch: Partial<HpcViewJob> = {}): HpcViewJob => ({
  account: 'lab_acct',
  array: false,
  athena: true,
  chat: null,
  elapsed: '5:00',
  ended: '',
  id,
  name: `job ${id}`,
  nodes: '1',
  partition: 'short',
  phase: 'running',
  reason: '',
  state: 'RUNNING',
  timeLimit: '2:00:00',
  ...patch
})

/** An item of the trash as main lists it: `name` deleted from the project folder, `minutesAgo` minutes ago. */
export const hpcFixtureTrashItem = (
  name: string,
  minutesAgo: number,
  patch: Partial<HpcTrashListItem> = {}
): HpcTrashListItem => ({
  deletedAt: Date.now() - minutesAgo * 60_000,
  item: `${FOLDER}/.athena/trash/20261205T211503Z-${name.length.toString(16).padStart(6, '0')}/${name}`,
  kilobytes: 4,
  kind: 'file',
  originalPath: `${FOLDER}/${name}`,
  ...patch
})

/** A bridge status as main sends it (`window.athenaDesktop.hpcBridge`): nothing to sign in with, unless patched. */
export const hpcFixtureBridge = (patch: Partial<HpcBridgeStatus> = {}): HpcBridgeStatus => ({
  credential: 'none',
  since: '2026-12-08T00:00:00Z',
  state: 'no_key',
  ...patch
})

/** The bridge connected with a password, its one model server up. */
export const hpcFixtureBridgeConnected = (patch: Partial<HpcBridgeStatus> = {}): HpcBridgeStatus =>
  hpcFixtureBridge({
    credential: 'password',
    port: 49731,
    servers: { default: { port: 49731, state: 'up' } },
    state: 'connected',
    username: HPC_FIXTURE_USER,
    ...patch
  })

/**
 * Main's side of `window.athenaDesktop.hpcBridge` (local models): it keeps the status, and `push` sends a new one.
 * Disconnect closes the bridge and keeps the user name; forgetting the user name drops it too.
 */
export function fakeHpcBridge(initial: HpcBridgeStatus = hpcFixtureBridge()) {
  const listeners = new Set<(next: HpcBridgeStatus) => void>()

  const push = (next: HpcBridgeStatus) => {
    bridge.current = next
    listeners.forEach(listener => listener(next))

    return next
  }

  const bridge = {
    connect: vi.fn(async (_signIn?: HpcBridgeSignIn): Promise<HpcBridgeStatus> => bridge.current),
    current: initial,
    disconnect: vi.fn(async (): Promise<HpcBridgeStatus> =>
      push(
        hpcFixtureBridge({
          reason: 'disconnected',
          state: 'off',
          ...(bridge.current.username ? { username: bridge.current.username } : {})
        })
      )
    ),
    forgetUser: vi.fn(async (): Promise<HpcBridgeStatus> => push(hpcFixtureBridge())),
    onChanged: (callback: (next: HpcBridgeStatus) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    push,
    status: vi.fn(async () => bridge.current)
  }

  return bridge
}

/**
 * Main's side of `window.athenaDesktop.hpcCluster`: the saved settings (or none, `saved: false`), the sign-in, a
 * password saved on this computer, the pause, and the trash on the cluster (the items as given, newest first; a
 * restore takes the item out, an empty takes them all). Signing out also removes the saved password.
 */
export function fakeHpcCluster(
  options: {
    passwordSaved?: boolean
    paused?: boolean
    saved?: boolean
    signedIn?: boolean
    trash?: HpcTrashListItem[]
  } = {}
) {
  const listeners = new Set<(next: HpcClusterState) => void>()

  const main = {
    passwordSaved: options.passwordSaved ?? false,
    paused: options.paused ?? false,
    /** What main answers a restore instead of doing it; null: it does it. */
    refuseRestore: null as HpcTrashRestoreFailure | null,
    saved: options.saved ?? true,
    signedIn: options.signedIn ?? true,
    trash: options.trash ?? [],
    /** Whether main says the trash holds more items than it listed. */
    trashMore: false
  }

  const trashSize = () => main.trash.reduce((sum, item) => sum + (item.kilobytes ?? 0), 0)

  const state = (): HpcClusterState => ({
    host: 'slogin.ccm.sickkids.ca',
    ...(main.paused ? { paused: true as const } : {}),
    ...(main.passwordSaved ? { passwordSaving: { canSave: true, saved: true } } : {}),
    saved: main.saved,
    settings: main.saved
      ? { account: null, partition: null, projectFolder: FOLDER, username: HPC_FIXTURE_USER }
      : { account: null, partition: null, projectFolder: null, username: null },
    signedIn: main.signedIn
  })

  const set = (patch: Partial<typeof main>) => {
    Object.assign(main, patch)
    listeners.forEach(listener => listener(state()))
  }

  const api = {
    delete: vi.fn(async () => state()),
    jobs: vi.fn(async () => ({ cancelled: 0, count: 0, ok: true as const })),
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
      set({ passwordSaved: false, signedIn: false })

      return state()
    }),
    status: vi.fn(async () => state()),
    test: vi.fn(async (): Promise<HpcTestResult> => ({ failure: 'sign_in_needed', ok: false, state: state() })),
    trash: vi.fn(async (action: 'empty' | 'size'): Promise<HpcTrashResult> => {
      if (!main.signedIn) {
        return { failure: 'not_signed_in', ok: false }
      }

      if (action === 'empty') {
        main.trash = []
      }

      return { emptied: action === 'empty', folders: main.trash.length > 0 ? 1 : 0, kilobytes: trashSize(), ok: true }
    }),
    trashList: vi.fn(async (): Promise<HpcTrashListResult> =>
      main.signedIn
        ? { items: [...main.trash], kilobytes: trashSize(), more: main.trashMore, ok: true }
        : { failure: 'not_signed_in', ok: false }
    ),
    trashRestore: vi.fn(async (item: string): Promise<HpcTrashRestoreResult> => {
      const found = main.trash.find(other => other.item === item)

      if (main.refuseRestore || !found?.originalPath) {
        return { failure: main.refuseRestore ?? 'not_in_trash', ok: false }
      }

      main.trash = main.trash.filter(other => other !== found)

      return { ok: true, path: found.originalPath }
    })
  } satisfies AthenaHpcClusterApi

  return { api, main, set }
}

/**
 * Main's side of `window.athenaDesktop.hpcView` for the sessions: it keeps the list, does each act on it as main
 * does (a stopped command is gone, an ended session is gone) and sends the list after.
 */
export function fakeHpcSessionsView(sessions: HpcViewSession[], jobs: HpcViewJob[] = []) {
  const listeners = new Set<(next: unknown) => void>()

  const main = {
    /** What main answers each act instead of doing it; null: it does it. */
    refuse: null as Extract<HpcViewSessionActionResult, { ok: false }> | null,
    sessions
  }

  const send = (next: HpcViewSession[] = main.sessions) => {
    main.sessions = next
    listeners.forEach(listener => listener(next))
  }

  const api = {
    edit: vi.fn(async (_chat: null | string): Promise<HpcViewSessionActionResult> => main.refuse ?? { ok: true }),
    end: vi.fn(async (chat: null | string): Promise<HpcViewSessionEndResult> => {
      if (main.refuse) {
        return main.refuse
      }

      send(main.sessions.filter(session => session.chat !== chat))

      return { ok: true, shellReset: true }
    }),
    interrupt: vi.fn(async (chat: null | string): Promise<HpcViewSessionActionResult> => {
      if (main.refuse) {
        return main.refuse
      }

      send(main.sessions.map(session => (session.chat === chat ? { ...session, command: null } : session)))

      return { ok: true }
    }),
    jobs: vi.fn(async (_options?: { refresh?: boolean }): Promise<HpcViewJobsResult> => ({
      accountingRead: true,
      at: Date.now(),
      jobs,
      ok: true,
      queueRead: true
    })),
    onChanged: (callback: (next: unknown) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    sessions: vi.fn(async () => main.sessions)
  } satisfies Pick<AthenaHpcViewApi, 'edit' | 'end' | 'interrupt' | 'jobs' | 'onChanged' | 'sessions'>

  return { api, main, send }
}
