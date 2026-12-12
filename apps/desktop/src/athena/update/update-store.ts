/**
 * F27: the renderer's copy of main's update state (`electron/athena/app-update.ts`), and the words every update
 * surface uses: the item in the status bar and the card in Settings › About.
 *
 * - `$appUpdate` is main's state, followed over `window.athenaDesktop.update`. Null before the first answer, while
 *   row F27 is off, and in a stock build.
 * - The words are English constants here, as the rest of Athena's own surfaces have them.
 */

import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'

import { notify } from '@/store/notifications'
import { $sessions } from '@/store/session'
import { $workingSessionIds } from '@/store/session-states'

import {
  APP_UPDATE_FEATURE,
  type AppUpdateState,
  type AthenaAppUpdateApi,
  downloadPercent,
  offeredVersion
} from '../../../electron/athena/app-update-types'
import { featureStates } from '../../../electron/athena/feature-registry'
import { $clientConfig } from '../managed/client-config'

export type { AppUpdateState }

export const $appUpdate = atom<AppUpdateState | null>(null)

/** Whether the current config turns F27 on (row F27, in the Athena build). */
export const $appUpdateOn = computed($clientConfig, snapshot =>
  Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(APP_UPDATE_FEATURE))
)

export const UPDATE_TEXT = {
  available: (version: string) => `Athena ${version} is available.`,
  checkFailed: (reason: string) => `Could not check for updates: ${reason}.`,
  checkNow: 'Check for updates',
  cancel: 'Cancel',
  checking: 'Checking…',
  download: 'Download update',
  downloadFailed: (reason: string) => `The download stopped: ${reason}.`,
  downloading: (percent: null | number) => (percent === null ? 'Downloading…' : `Downloading ${percent}%`),
  itemDownloading: (percent: null | number) => (percent === null ? 'Downloading update' : `Downloading ${percent}%`),
  itemReady: 'Update ready',
  ready: (version: string) => `Athena ${version} is downloaded and ready to install.`,
  readyToast: (version: string) => `Athena ${version} is downloaded. Restart Athena to update when you are ready.`,
  readyToastTitle: 'Update ready',
  restart: 'Restart to update',
  restarting: 'Restarting…',
  stopAndRestart: (count: number) => (count === 1 ? 'Stop 1 chat and update' : `Stop ${count} chats and update`),
  stopsChats: (count: number) =>
    count === 1
      ? 'This chat is still working. Updating stops it; what it has not finished is lost:'
      : `These ${count} chats are still working. Updating stops them; what they have not finished is lost:`,
  moreChats: (count: number) => (count === 1 ? 'and 1 more' : `and ${count} more`),
  untitledChat: 'Untitled chat',
  tryAgain: 'Try again',
  itemAvailable: 'Update available',
  itemRequired: 'Update required',
  lastChecked: (when: string) => `Last checked ${when}.`,
  linuxHint: 'To install it, run `athena --update` in a terminal.',
  neverChecked: 'Not checked yet.',
  notes: "What's new",
  required: (version: string) => `Athena ${version} is required.`,
  requiredHint: (installed: string) =>
    `Athena ${installed} will not open again until it is updated. Your chats are kept.`,
  running: (installed: string) => `Athena ${installed}`,
  upToDate: 'Athena is up to date.',
  versionUnknown: 'Athena (version unknown)'
} as const

const api = (): AthenaAppUpdateApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { update?: AthenaAppUpdateApi } }).athenaDesktop?.update

const isState = (value: unknown): value is AppUpdateState =>
  Boolean(value) && typeof value === 'object' && typeof (value as AppUpdateState).supported === 'boolean'

export const UPDATE_READY_TOAST_ID = 'athena-update-ready'

function setState(value: unknown): void {
  if (!isState(value)) {
    return
  }

  const before = $appUpdate.get()?.download

  $appUpdate.set(value)

  // One quiet toast when a download completes: bottom right, no button, gone by itself.
  if (before?.phase === 'downloading' && value.download.phase === 'ready') {
    notify({
      id: UPDATE_READY_TOAST_ID,
      kind: 'success',
      message: UPDATE_TEXT.readyToast(value.download.version),
      placement: 'bottom-right',
      title: UPDATE_TEXT.readyToastTitle
    })
  }
}

/** Follow main's state while row F27 is on. Called once at boot; returns the undo. */
export function connectAppUpdate(bridge: AthenaAppUpdateApi | undefined = api()): () => void {
  if (!bridge) {
    return () => {}
  }

  const offChanged = bridge.onChanged(setState)

  // The channels exist only while the row is on: ask each time it comes on, forget when it goes.
  const offOn = $appUpdateOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => bridge.status())
        .then(setState, () => $appUpdate.set(null))
    } else {
      $appUpdate.set(null)
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}

/** The user's "Check for updates". Main sends the result to every window too. */
export async function checkForAthenaUpdate(bridge: AthenaAppUpdateApi | undefined = api()): Promise<void> {
  try {
    setState(await bridge?.check())
  } catch {
    // Refused (the row went off) or main did not answer: the state stays as main last sent it.
  }
}

/** "Download update". Main answers at once; the progress comes as changes. */
export async function downloadAthenaUpdate(bridge: AthenaAppUpdateApi | undefined = api()): Promise<void> {
  try {
    setState(await bridge?.download())
  } catch {
    // Refused (the row went off) or main did not answer.
  }
}

/** Cancel the download; the partial file is removed. */
export async function cancelAthenaUpdateDownload(bridge: AthenaAppUpdateApi | undefined = api()): Promise<void> {
  try {
    setState(await bridge?.cancel())
  } catch {
    // Refused (the row went off) or main did not answer.
  }
}

/** "Restart to update": main checks once more, starts the launcher's update mode, and quits. */
export async function restartAthenaToUpdate(bridge: AthenaAppUpdateApi | undefined = api()): Promise<void> {
  try {
    setState(await bridge?.apply())
  } catch {
    // Refused (the row went off) or main did not answer: the app stays as it was.
  }
}

/** The chats that are running a turn (what the quit dialog would list): an update stops them. */
export interface RunningChats {
  count: number
  titles: string[]
}

export const $runningChats = computed([$workingSessionIds, $sessions], (ids, sessions): RunningChats => {
  const titleById = new Map(sessions.map(session => [session.id, session.title?.trim() ?? '']))

  return { count: ids.length, titles: ids.map(id => titleById.get(id) || UPDATE_TEXT.untitledChat) }
})

/** What the update surfaces say about the state. */
export interface UpdateView {
  /** Whether there is a build to install: the status bar item shows only then. */
  offered: boolean
  required: boolean
  /** The line that says where things stand. */
  headline: string
  /** A second, quieter line (the required warning). */
  hint: null | string
  /** The offered build's notes, as written; empty when none. */
  notes: string
  /** Linux: the Desktop only says so; the terminal installs it. */
  terminalOnly: boolean
  /** The download's phase, and its percent while it runs (null while the size is not known). */
  phase: AppUpdateState['download']['phase']
  percent: null | number
}

export function updateView(state: AppUpdateState): UpdateView {
  const version = offeredVersion(state)
  const required = state.status === 'required' && version !== null

  if (!version) {
    return {
      headline: state.status === 'up_to_date' ? UPDATE_TEXT.upToDate : UPDATE_TEXT.neverChecked,
      hint: null,
      notes: '',
      offered: false,
      percent: null,
      phase: 'idle',
      required: false,
      terminalOnly: state.platform === 'linux'
    }
  }

  return {
    headline: required ? UPDATE_TEXT.required(version) : UPDATE_TEXT.available(version),
    hint: required ? UPDATE_TEXT.requiredHint(state.installed ?? 'this version') : null,
    notes: state.notes.trim(),
    offered: true,
    percent: downloadPercent(state.download),
    phase: state.download.phase,
    required,
    terminalOnly: state.platform === 'linux'
  }
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function checkedAgo(at: null | number, now: number = Date.now()): null | string {
  if (at === null) {
    return null
  }

  const minutes = Math.max(0, Math.round((now - at) / 60_000))

  if (minutes < 1) {
    return 'just now'
  }

  if (minutes < 60) {
    return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`
  }

  const hours = Math.round(minutes / 60)

  if (hours < 24) {
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  }

  const days = Math.round(hours / 24)

  return days === 1 ? '1 day ago' : `${days} days ago`
}

export function useAppUpdate(): AppUpdateState | null {
  return useStore($appUpdate)
}
