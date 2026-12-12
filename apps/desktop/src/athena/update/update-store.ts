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

import {
  APP_UPDATE_FEATURE,
  type AppUpdateState,
  type AthenaAppUpdateApi,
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
  checking: 'Checking…',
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

function setState(value: unknown): void {
  if (isState(value)) {
    $appUpdate.set(value)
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
      required: false,
      terminalOnly: state.platform === 'linux'
    }
  }

  return {
    headline: required ? UPDATE_TEXT.required(version) : UPDATE_TEXT.available(version),
    hint: required ? UPDATE_TEXT.requiredHint(state.installed ?? 'this version') : null,
    notes: state.notes.trim(),
    offered: true,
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
