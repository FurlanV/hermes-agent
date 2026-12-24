/**
 * The dialog of a chat whose model may not use the HPC tools (F26 slices 23 to 25).
 *
 * - **The rule.** The agent's HPC tools answer only a model the administrator allows for the HPC cluster
 *   (`hpc.allowed_models` in the signed client config; left out, the local models). The plugin refuses any other
 *   model's call, and main refuses it again (electron/athena/hpc-model-route.ts).
 * - **When it opens.**
 *   - Main told the window that an HPC call of a chat was refused for its model (`hpcView.onModelRefused`, `{ chat }`:
 *     hermes's stored id). `$hpcRefusedChats` keeps the chat until it is the open one; the dialog then opens, once.
 *     More refusals of the same turn do not open it again. A chat that is on an allowed model by then opens nothing.
 *   - The user sent in a chat that used the cluster, on a model not allowed there (model-switch.tsx): the send is
 *     refused, the draft stays in the input, and the dialog opens with its own sentence.
 * - **What it offers.** A combobox of the allowed models, by their labels: the ones the pickers list now, and the
 *   local ones that need the HPC connection first. "Switch model" makes the pick the chat input's model menu makes
 *   (the app's `selectModel`, given by model-switch.tsx), so that menu shows the new model. A local model that is not
 *   connected is connected first: `selectModel` itself offers the connection and makes the pick when it is up.
 *   "Not now", Escape and the X close the dialog; nothing is sent again, the user tries again.
 *
 * Mounted once per window (src/app/contrib/wiring.tsx). It renders nothing unless F20's view is on in the Athena
 * build. This is for the user: the block is the plugin's and main's.
 *
 * **Expedition** (F28 slice 44) reuses it, with its own sentences (`EXPEDITION_MODEL_DIALOG`): main's notice that an
 * Expedition call of a chat was refused for its model (`expeditionView.onModelRefused`, kept in
 * `$expeditionRefusedChats`), and a send in a chat that used Expedition on a model not allowed there. A chat that used
 * both the cluster and the workbench is offered only the models on both lists (`BOTH_MODEL_DIALOG`). For Expedition
 * the dialog is there while row F28 is on; for a chat that used both, while either view is.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect, useState } from 'react'

import { SearchableSelect } from '@/app/settings/searchable-select'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { $activeSessionId, $currentModel } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import type { AthenaExpeditionViewApi } from '../../../electron/athena/expedition-view-types'
import type { AthenaHpcViewApi } from '../../../electron/athena/hpc-view-types'
import type { ManagedModelEntry, ManagedModels } from '../../../electron/athena/model-policy'

import { $clientConfig } from './client-config'
import { $expeditionOn } from './expedition'
import {
  $activeClusterKey,
  activeMarkedEnvironment,
  clusterAllowed,
  environmentAllowedIds,
  markedChatKeyOf,
  type MarkedEnvironment
} from './hpc-cluster-chat'
import { $hpcViewOn } from './hpc-connection'
import { $managedModels, enforcedModels } from './model-policy'

export const HPC_MODEL_DIALOG = {
  busy: 'This chat is still answering. The switch applies to your next message.',
  clusterChat: 'This chat used the HPC cluster, so it continues only on a model allowed for HPC.',
  connectFirst: 'Connect to the HPC to use it.',
  failed: 'Athena could not switch the model. Try again.',
  model: 'Model',
  noModel: 'No model allowed for HPC is available. Connect to the HPC, or ask your administrator.',
  noResults: 'No model found.',
  notNow: 'Not now',
  refused:
    'This model is not permitted to use the HPC tools, and nothing was sent to the cluster. Please switch this chat to a model allowed to use HPC, then try again.',
  search: 'Search models…',
  switchModel: 'Switch model',
  title: 'HPC tools not available with this model'
} as const

/** F28 slice 44: the dialog's words for Expedition. The buttons, the combobox and the busy line are the HPC's. */
export const EXPEDITION_MODEL_DIALOG = {
  clusterChat: 'This chat used Expedition, so it continues only on a model allowed for Expedition.',
  noModel:
    'No model allowed for Expedition is available, so this chat can be read but not continued. Ask your administrator.',
  refused:
    'This model is not permitted to use the Expedition tools, and nothing was sent to the workbench. Please switch this chat to a model allowed to use Expedition, then try again.',
  title: 'Expedition tools not available with this model'
} as const

/** F28 slice 44: the dialog's words for a chat that used both the HPC cluster and Expedition. */
export const BOTH_MODEL_DIALOG = {
  clusterChat: 'This chat used the HPC cluster and Expedition, so it continues only on a model allowed for both.',
  noModel:
    'No model allowed for both the HPC cluster and Expedition is available, so this chat can be read but not continued. Ask your administrator.',
  refused:
    'This model is not permitted to use the HPC or Expedition tools, and nothing was sent. Please switch this chat to a model allowed for both, then try again.',
  title: 'HPC and Expedition tools not available with this model'
} as const

/** The words of the dialog for an environment (the HPC's own for `hpc`). */
const dialogWords = (environment: MarkedEnvironment) =>
  environment === 'expedition' ? EXPEDITION_MODEL_DIALOG : environment === 'both' ? BOTH_MODEL_DIALOG : HPC_MODEL_DIALOG

export type HpcModelDialogReason = 'clusterChat' | 'refused'

export interface HpcModelDialogState {
  /** F28 slice 44: whose rule it is about (default `hpc`): the HPC cluster's, Expedition's, or both for a chat that used both. */
  environment?: MarkedEnvironment
  reason: HpcModelDialogReason
  /** The runtime id of the chat's session, for the pick; null for the primary composer without one. */
  sessionId: null | string
}

/** The dialog's state; null while it is closed. */
export const $hpcModelDialog = atom<HpcModelDialogState | null>(null)

/** The chats (hermes's stored ids) whose HPC call main refused for their model, until their dialog was shown. */
export const $hpcRefusedChats = atom<ReadonlySet<string>>(new Set())

/** F28 slice 44: the chats whose Expedition call main refused for their model, until their dialog was shown. */
export const $expeditionRefusedChats = atom<ReadonlySet<string>>(new Set())

/** Whether the dialog is in this build for an environment: the HPC's with F20's view, Expedition's with row F28. */
const dialogOn = (environment: MarkedEnvironment): boolean =>
  environment === 'hpc'
    ? $hpcViewOn.get()
    : environment === 'expedition'
      ? $expeditionOn.get()
      : $hpcViewOn.get() || $expeditionOn.get()

/**
 * The config ids the dialog offers: for a refusal, the environment's list; for a send in a marked chat, the chat's own
 * (`$activeClusterKey`). A refusal in a chat marked for the other environment too keeps only the ids on both lists.
 */
export function dialogAllowedIds(state: HpcModelDialogState, sessionStored: null | string): string[] {
  if (state.reason === 'clusterChat') {
    return [...(clusterAllowed($activeClusterKey.get()) ?? environmentAllowedIds(state.environment ?? 'hpc'))]
  }

  const own = environmentAllowedIds(state.environment ?? 'hpc')
  const marked = clusterAllowed(markedChatKeyOf(sessionStored))

  return marked ? own.filter(id => marked.includes(id)) : own
}

/** Chats whose dialog was shown for the turn that is still running: its further refusals open nothing. */
const shownThisTurn = new Set<string>()

/** A model the dialog offers. `offline`: a local model that needs the HPC connection first. */
export interface HpcModelOption {
  entry: ManagedModelEntry
  offline: boolean
}

/** The models allowed for the HPC cluster that the dialog offers: the listed ones, then the local ones not connected. */
export function hpcModelOptions(models: ManagedModels | null, allowedIds: readonly string[]): HpcModelOption[] {
  if (!models) {
    return []
  }

  const listed = models.visible.filter(entry => allowedIds.includes(entry.configId))
  const seen = new Set(listed.map(entry => entry.id))

  const offline = models.localModels.on
    ? models.localModels.configured.filter(entry => allowedIds.includes(entry.configId) && !seen.has(entry.id))
    : []

  return [...listed.map(entry => ({ entry, offline: false })), ...offline.map(entry => ({ entry, offline: true }))]
}

/** Whether a chat's model is one allowed for the HPC cluster. */
function onAllowedModel(models: ManagedModels | null, allowedIds: readonly string[], model: string): boolean {
  const id = model.trim()

  const entry = id && models ? [...models.entries, ...models.localModels.configured].find(e => e.id === id) : undefined

  return Boolean(entry && allowedIds.includes(entry.configId))
}

const storedOf = (sessionId: null | string): null | string =>
  sessionId ? ($sessionStates.get()[sessionId]?.storedSessionId ?? sessionId) : null

/**
 * Open the dialog for the open chat (the composer's gate, model-switch.tsx). False: the dialog is not in this build.
 * F28 slice 44: for a chat that used Expedition, or both, with their words.
 */
export function openHpcModelDialog(reason: HpcModelDialogReason): boolean {
  const environment = (reason === 'clusterChat' ? activeMarkedEnvironment() : null) ?? 'hpc'

  if (!dialogOn(environment)) {
    return false
  }

  if (!$hpcModelDialog.get()) {
    $hpcModelDialog.set(
      environment === 'hpc'
        ? { reason, sessionId: $activeSessionId.get() }
        : { environment, reason, sessionId: $activeSessionId.get() }
    )
  }

  return true
}

export function closeHpcModelDialog(): void {
  $hpcModelDialog.set(null)
}

/** Show the dialog of the open chat when main refused one of its calls. Safe to call on every store change. */
function showRefusalOfOpenChat(): void {
  const active = $activeSessionId.get()
  const states = $sessionStates.get()

  // A turn that ended: its chat may be told again by a later one.
  for (const chat of [...shownThisTurn]) {
    const running = Object.entries(states).some(
      ([runtime, state]) => (state?.storedSessionId ?? runtime) === chat && state?.busy
    )

    if (!running) {
      shownThisTurn.delete(chat)
    }
  }

  const chat = storedOf(active)
  // F28 slice 44: an HPC refusal is told where F20's view is on, an Expedition one where row F28 is.
  const hpc = Boolean(chat && $hpcRefusedChats.get().has(chat) && $hpcViewOn.get())
  const expedition = Boolean(chat && $expeditionRefusedChats.get().has(chat) && $expeditionOn.get())

  if (!chat || (!hpc && !expedition)) {
    return
  }

  for (const [told, store] of [
    [hpc, $hpcRefusedChats],
    [expedition, $expeditionRefusedChats]
  ] as const) {
    if (told) {
      const rest = new Set(store.get())
      rest.delete(chat)
      store.set(rest)
    }
  }

  const environment: MarkedEnvironment = hpc && expedition ? 'both' : hpc ? 'hpc' : 'expedition'

  const state: HpcModelDialogState =
    environment === 'hpc'
      ? { reason: 'refused', sessionId: active }
      : { environment, reason: 'refused', sessionId: active }

  const allowed = dialogAllowedIds(state, chat)

  // The user already moved the chat to an allowed model: there is nothing left to say.
  if (onAllowedModel(enforcedModels($managedModels.get()), allowed, $currentModel.get())) {
    return
  }

  if (active && states[active]?.busy) {
    shownThisTurn.add(chat)
  }

  if (!$hpcModelDialog.get()) {
    $hpcModelDialog.set(state)
  }
}

// ── The model pick ──────────────────────────────────────────────────────────

type Select = (selection: { model: string; provider: string; sessionId?: string }) => Promise<boolean>

let selector: null | Select = null

/** The app's own model pick (`selectModel`), given by the main window's controller (model-switch.tsx). */
export function setHpcModelDialogSelector(select: null | Select): void {
  selector = select
}

// ── Following main ──────────────────────────────────────────────────────────

const desktop = (): undefined | { expeditionView?: AthenaExpeditionViewApi; hpcView?: AthenaHpcViewApi } =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionView?: AthenaExpeditionViewApi; hpcView?: AthenaHpcViewApi } })
        .athenaDesktop

/** Keep each chat main says was refused in `store`, until its dialog was shown. */
const keepRefusal = (store: typeof $hpcRefusedChats) => (refusal: unknown) => {
  const chat = refusal && typeof refusal === 'object' ? (refusal as { chat?: unknown }).chat : null

  if (typeof chat !== 'string' || !chat || shownThisTurn.has(chat) || store.get().has(chat)) {
    return
  }

  store.set(new Set([...store.get(), chat]))
}

/**
 * Take main's notices of refused chats, and show the open chat's. Called once at boot; a no-op outside Electron.
 * F28 slice 44: Expedition's notices too.
 */
export function connectHpcModelRefusals(): () => void {
  const hpc = desktop()?.hpcView
  const expedition = desktop()?.expeditionView

  if (!hpc?.onModelRefused && !expedition?.onModelRefused) {
    return () => {}
  }

  const offs = [
    hpc?.onModelRefused ? hpc.onModelRefused(keepRefusal($hpcRefusedChats)) : () => {},
    expedition?.onModelRefused ? expedition.onModelRefused(keepRefusal($expeditionRefusedChats)) : () => {},
    $hpcRefusedChats.listen(showRefusalOfOpenChat),
    $expeditionRefusedChats.listen(showRefusalOfOpenChat),
    $activeSessionId.listen(showRefusalOfOpenChat),
    $sessionStates.listen(showRefusalOfOpenChat),
    $hpcViewOn.listen(showRefusalOfOpenChat),
    $expeditionOn.listen(showRefusalOfOpenChat)
  ]

  return () => offs.forEach(off => off())
}

/** Forget every refusal and close the dialog (tests). */
export function resetHpcModelDialog(): void {
  shownThisTurn.clear()
  $hpcRefusedChats.set(new Set())
  $expeditionRefusedChats.set(new Set())
  $hpcModelDialog.set(null)
}

// ── The dialog ──────────────────────────────────────────────────────────────

function ModelChoice({ state }: { state: HpcModelDialogState }) {
  // The config and the marks: the allowed ids are read from them (`dialogAllowedIds`).
  useStore($clientConfig)
  useStore($activeClusterKey)
  const managed = useStore($managedModels)
  const states = useStore($sessionStates)
  const options = hpcModelOptions(enforcedModels(managed), dialogAllowedIds(state, storedOf(state.sessionId)))
  const words = dialogWords(state.environment ?? 'hpc')
  const [picked, setPicked] = useState('')
  const [switching, setSwitching] = useState(false)
  const [failed, setFailed] = useState(false)

  // The first is picked; a model that left the list (the connection went down) gives way to the first again.
  const option = options.find(o => o.entry.label === picked) ?? options[0]
  const busy = Boolean(state.sessionId && states[state.sessionId]?.busy)

  const switchModel = async () => {
    if (!option || !selector || switching) {
      return
    }

    setSwitching(true)
    setFailed(false)

    let applied = false

    try {
      applied = await selector({
        model: option.entry.id,
        provider: option.entry.provider,
        ...(state.sessionId ? { sessionId: state.sessionId } : {})
      })
    } catch {
      applied = false
    }

    setSwitching(false)

    // A local model that is not connected: `selectModel` offered the connection and makes the pick when it is up.
    if (applied || option.offline) {
      closeHpcModelDialog()
    } else {
      setFailed(true)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription data-testid="athena-hpc-model-dialog-text">
          {state.reason === 'clusterChat' ? words.clusterChat : words.refused}
        </DialogDescription>
      </DialogHeader>
      {options.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-label font-medium text-(--ui-text-secondary)">{HPC_MODEL_DIALOG.model}</span>
          <SearchableSelect
            emptyMessage={HPC_MODEL_DIALOG.noResults}
            onChange={setPicked}
            options={options.map(o => o.entry.label)}
            placeholder={HPC_MODEL_DIALOG.search}
            value={option?.entry.label ?? ''}
          />
          {option?.offline ? (
            <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-model-dialog-connect">
              {HPC_MODEL_DIALOG.connectFirst}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-model-dialog-none">
          {words.noModel}
        </p>
      )}
      {busy && options.length ? (
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-model-dialog-busy">
          {HPC_MODEL_DIALOG.busy}
        </p>
      ) : null}
      {failed ? (
        <p className="text-label text-destructive" role="alert">
          {HPC_MODEL_DIALOG.failed}
        </p>
      ) : null}
      <DialogFooter>
        <Button onClick={closeHpcModelDialog} type="button" variant="outline">
          {HPC_MODEL_DIALOG.notNow}
        </Button>
        <Button disabled={!option || switching} onClick={() => void switchModel()} type="button">
          {HPC_MODEL_DIALOG.switchModel}
        </Button>
      </DialogFooter>
    </>
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until a chat has something to say. */
export function AthenaHpcModelDialog() {
  // F28 slice 44: Expedition's refusals and chats use it too, while row F28 is on.
  const hpcOn = useStore($hpcViewOn)
  const expeditionOn = useStore($expeditionOn)
  const on = hpcOn || expeditionOn
  const state = useStore($hpcModelDialog)

  // A refusal that arrived before the window had a chat open is looked at once the dialog is there to show it.
  useEffect(() => {
    if (on) {
      showRefusalOfOpenChat()
    }
  }, [on])

  if (!on) {
    return null
  }

  return (
    <Dialog
      onOpenChange={next => {
        if (!next) {
          closeHpcModelDialog()
        }
      }}
      open={Boolean(state)}
    >
      {state ? (
        <DialogContent className="max-w-md" data-testid="athena-hpc-model-dialog">
          <ModelChoice state={state} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
