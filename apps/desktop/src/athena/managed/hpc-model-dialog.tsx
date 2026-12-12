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

import { hpcAllowedModelIds } from '../../../electron/athena/hpc-allowed-models'
import type { AthenaHpcViewApi } from '../../../electron/athena/hpc-view-types'
import type { ManagedModelEntry, ManagedModels } from '../../../electron/athena/model-policy'

import { $clientConfig } from './client-config'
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

export type HpcModelDialogReason = 'clusterChat' | 'refused'

export interface HpcModelDialogState {
  reason: HpcModelDialogReason
  /** The runtime id of the chat's session, for the pick; null for the primary composer without one. */
  sessionId: null | string
}

/** The dialog's state; null while it is closed. */
export const $hpcModelDialog = atom<HpcModelDialogState | null>(null)

/** The chats (hermes's stored ids) whose HPC call main refused for their model, until their dialog was shown. */
export const $hpcRefusedChats = atom<ReadonlySet<string>>(new Set())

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

/** Open the dialog for the open chat (the composer's gate, model-switch.tsx). False: the dialog is not in this build. */
export function openHpcModelDialog(reason: HpcModelDialogReason): boolean {
  if (!$hpcViewOn.get()) {
    return false
  }

  if (!$hpcModelDialog.get()) {
    $hpcModelDialog.set({ reason, sessionId: $activeSessionId.get() })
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
  const refused = $hpcRefusedChats.get()

  if (!chat || !refused.has(chat) || !$hpcViewOn.get()) {
    return
  }

  const rest = new Set(refused)
  rest.delete(chat)
  $hpcRefusedChats.set(rest)

  const allowed = hpcAllowedModelIds($clientConfig.get())

  // The user already moved the chat to an allowed model: there is nothing left to say.
  if (onAllowedModel(enforcedModels($managedModels.get()), allowed, $currentModel.get())) {
    return
  }

  if (active && states[active]?.busy) {
    shownThisTurn.add(chat)
  }

  if (!$hpcModelDialog.get()) {
    $hpcModelDialog.set({ reason: 'refused', sessionId: active })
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

const viewApi = (): AthenaHpcViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcView?: AthenaHpcViewApi } }).athenaDesktop?.hpcView

/** Take main's notices of refused chats, and show the open chat's. Called once at boot; a no-op outside Electron. */
export function connectHpcModelRefusals(): () => void {
  const api = viewApi()

  if (!api?.onModelRefused) {
    return () => {}
  }

  const offs = [
    api.onModelRefused(refusal => {
      const chat = refusal && typeof refusal === 'object' ? (refusal as { chat?: unknown }).chat : null

      if (typeof chat !== 'string' || !chat || shownThisTurn.has(chat) || $hpcRefusedChats.get().has(chat)) {
        return
      }

      $hpcRefusedChats.set(new Set([...$hpcRefusedChats.get(), chat]))
    }),
    $hpcRefusedChats.listen(showRefusalOfOpenChat),
    $activeSessionId.listen(showRefusalOfOpenChat),
    $sessionStates.listen(showRefusalOfOpenChat),
    $hpcViewOn.listen(showRefusalOfOpenChat)
  ]

  return () => offs.forEach(off => off())
}

/** Forget every refusal and close the dialog (tests). */
export function resetHpcModelDialog(): void {
  shownThisTurn.clear()
  $hpcRefusedChats.set(new Set())
  $hpcModelDialog.set(null)
}

// ── The dialog ──────────────────────────────────────────────────────────────

function ModelChoice({ state }: { state: HpcModelDialogState }) {
  const snapshot = useStore($clientConfig)
  const managed = useStore($managedModels)
  const states = useStore($sessionStates)
  const options = hpcModelOptions(enforcedModels(managed), hpcAllowedModelIds(snapshot))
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
        <DialogTitle>{HPC_MODEL_DIALOG.title}</DialogTitle>
        <DialogDescription data-testid="athena-hpc-model-dialog-text">
          {state.reason === 'clusterChat' ? HPC_MODEL_DIALOG.clusterChat : HPC_MODEL_DIALOG.refused}
        </DialogDescription>
      </DialogHeader>
      {options.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-(--ui-text-secondary)">{HPC_MODEL_DIALOG.model}</span>
          <SearchableSelect
            emptyMessage={HPC_MODEL_DIALOG.noResults}
            onChange={setPicked}
            options={options.map(o => o.entry.label)}
            placeholder={HPC_MODEL_DIALOG.search}
            value={option?.entry.label ?? ''}
          />
          {option?.offline ? (
            <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-model-dialog-connect">
              {HPC_MODEL_DIALOG.connectFirst}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-(--ui-text-secondary)" data-testid="athena-hpc-model-dialog-none">
          {HPC_MODEL_DIALOG.noModel}
        </p>
      )}
      {busy && options.length ? (
        <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-model-dialog-busy">
          {HPC_MODEL_DIALOG.busy}
        </p>
      ) : null}
      {failed ? (
        <p className="text-xs text-destructive" role="alert">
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
  const on = useStore($hpcViewOn)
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
