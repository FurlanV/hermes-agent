/**
 * Move open sessions off a removed model (F02 slice 21).
 *
 * When a new client config arrives (`managed.models: enforce`), every open
 * session whose model is no longer on the role's list switches to the role
 * default between turns, through the app's own model pick (`selectModel` in
 * `use-model-controls.ts`: `config.set key=model … --provider
 * <the target's provider>`, which the canonical protocol sends as the fenced
 * `session.mutate operation=model` slice 08 recorded, retried once on a fence
 * refusal). A busy session waits for its turn to end; that turn keeps the D07
 * behaviour (the gateway refuses, hermes falls back within the turn). One
 * toast per session: "GPT-6 Sol is no longer available. Switched to GPT-6 Luna."
 *
 * A session on a local model whose HPC bridge is not up (F05 slice 08) is not
 * "removed": while the bridge is on its way (connecting, or retrying with what
 * main holds) the session waits up to 30 s (`localModelGrace`). After that, or
 * when nothing is on its way (a new launch, before the user has signed in; a
 * refused password; Disconnect), it moves to the role default like any other,
 * and its toast says "Qwen (local) is not connected. Switched to GPT-6 Luna."
 * with a Connect button that connects and brings the session back to the local
 * model. A local model is never the target of a switch.
 *
 * If the switch fails, or no model is left to pick, the composer shows "No
 * model available. Contact your administrator" and cancels sends through a
 * `composer.middleware` contribution (the pattern the Athena desktop plugin's
 * first-run notice uses). Slash commands still go through: they call no model.
 *
 * With row F20 on (F20 slice 02), a chat that is stuck on a local model while
 * the HPC is not connected is told "Connect to the HPC to use <model>" above
 * its composer (hpc-connect-offers.tsx). The "No model available" notice then
 * gives way to that line, and a send that is cancelled says the same words
 * with a Connect button, so the user is told one thing.
 */

import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'
import { useEffect, useRef } from 'react'

import type { ComposerDraft, ComposerMiddleware } from '@/app/chat/composer/contrib'
import type { ModelSelection } from '@/app/shell/model-menu-panel'
import { registry } from '@/contrib/registry'
import { notify } from '@/store/notifications'
import { $activeSessionId, $currentModel, $currentProvider } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { findModelEntry, type ManagedModels } from '../../../electron/athena/model-policy'

import {
  activeMarkedEnvironment,
  clusterAllowed,
  clusterChatBlocked,
  markedChatKeyOf,
  storedChatOf
} from './hpc-cluster-chat'
import { HPC_CONNECT_OFFER, hpcOfferForChat, useHpcComposerOffer } from './hpc-connect-offers'
import { connectToHpc } from './hpc-connection'
import { openHpcModelDialog, setHpcModelDialogSelector } from './hpc-model-dialog'
import { $hpcBridge, localModelGrace, offlineLocalModel, reconnectSession, setLocalModelSelector } from './local-models'
import { $managedModels, enforcedModels } from './model-policy'

export const NO_MODEL_MESSAGE = 'No model available. Contact your administrator.'

/**
 * F26 slice 20: a send in a chat that used the HPC cluster, on a model that may not be used there. Said by a toast
 * only where the dialog is not in the build (F20's view off); else the dialog says it (slice 24, hpc-model-dialog.tsx).
 */
export const CLUSTER_CHAT_MESSAGE =
  'This chat used the HPC cluster. Switch to a model allowed for the HPC cluster to continue.'

/** F28 slice 44: the same, for a chat that used Expedition, and for one that used both. */
export const EXPEDITION_CHAT_MESSAGE =
  'This chat used Expedition. Switch to a model allowed for Expedition to continue.'

export const BOTH_CHAT_MESSAGE =
  'This chat used the HPC cluster and Expedition. Switch to a model allowed for both to continue.'

/** The key of the primary composer while it has no live session. */
const DRAFT = 'draft'

/** Sessions whose switch off a removed model failed (runtime id, or `draft`). */
const $failedSwitches = atom<ReadonlySet<string>>(new Set())

/** True while the active composer must not send: no model left to pick, or its switch failed. */
export const $noModelAvailable = computed(
  [$managedModels, $failedSwitches, $activeSessionId],
  (models, failed, active) => {
    const enforced = enforcedModels(models)

    return Boolean(enforced) && (switchTarget(enforced!) === null || failed.has(active ?? DRAFT))
  }
)

/** The model a session moves to: the role default when users may pick it, else the first listed model. */
/** The model a chat that used the HPC cluster (or Expedition) moves to: the first listed model allowed for it, or none. */
export function clusterTarget(models: ManagedModels, allowed: readonly string[]): null | string {
  return models.visible.find(entry => allowed.includes(entry.configId))?.id ?? null
}

/** The marked-chat key of an open session (`$activeClusterKey` for the active one; '' for others not marked). */
function clusterKeyOf(sessionId: null | string | undefined): string {
  return markedChatKeyOf(storedChatOf(sessionId ?? null))
}

export function switchTarget(models: ManagedModels): null | string {
  const visible = models.visible.map(entry => entry.id)

  if (visible.length === 0) {
    return null
  }

  return models.default && visible.includes(models.default) ? models.default : visible[0]
}

// Labels of every model a config ever listed: the removed one is gone from the new config.
const knownLabels = new Map<string, string>()
const labelOf = (model: string) => knownLabels.get(model) ?? model
const attempted = new Set<string>()
const toasted = new Set<string>()
const inFlight = new Set<string>()

/** Runs the pass again when the wait for the HPC bridge is over (one timer, re-armed by each pass that waits). */
let graceTimer: null | ReturnType<typeof setTimeout> = null

function clearGraceTimer(): void {
  if (graceTimer) {
    clearTimeout(graceTimer)
    graceTimer = null
  }
}

/** Forget every attempt, toast and failure (tests, and the hook's unmount). */
export function resetModelSwitches(): void {
  clearGraceTimer()
  attempted.clear()
  toasted.clear()
  inFlight.clear()
  $failedSwitches.set(new Set())
}

function setFailed(key: string, failed: boolean): void {
  const current = $failedSwitches.get()

  if (current.has(key) === failed) {
    return
  }

  const next = new Set(current)

  if (failed) {
    next.add(key)
  } else {
    next.delete(key)
  }

  $failedSwitches.set(next)
}

interface OpenSession {
  busy: boolean
  /** `draft` or the runtime id. */
  key: string
  model: string
  /** Undefined for the primary composer (its pick targets `$activeSessionId`). */
  sessionId?: string
}

function openSessions(): OpenSession[] {
  const primary = $activeSessionId.get()
  const states = $sessionStates.get()

  const sessions: OpenSession[] = [
    { busy: Boolean(primary && states[primary]?.busy), key: primary ?? DRAFT, model: $currentModel.get() }
  ]

  for (const [id, state] of Object.entries(states)) {
    if (id !== primary) {
      sessions.push({ busy: state.busy, key: id, model: state.model, sessionId: id })
    }
  }

  return sessions
}

export type SelectModel = (selection: ModelSelection) => Promise<boolean>

/**
 * One pass: switch every idle open session whose model left the role's list.
 * Safe to call on every store change; each (session, removed model, target)
 * is tried once.
 */
export function reconcileModelSessions(select: SelectModel): void {
  const models = enforcedModels()

  if (!models) {
    return
  }

  for (const entry of [...models.localModels.configured, ...models.entries]) {
    knownLabels.set(entry.id, entry.label)
  }

  clearGraceTimer()
  let wait = 0

  const roleTarget = switchTarget(models)

  for (const session of openSessions()) {
    const model = session.model.trim()
    // F26 slice 20: a chat that used the HPC cluster moves only to a model allowed for it, or not at all (F28 slice
    // 44: the same for Expedition, and a model on both lists for a chat that used both).
    const allowed = clusterAllowed(clusterKeyOf(session.sessionId))
    const target = allowed ? clusterTarget(models, allowed) : roleTarget
    // The provider that serves the target, read from its entry (never a constant: F05 slice 02).
    const targetProvider = target ? findModelEntry(models, target)?.provider : undefined

    // Only the model id is compared: hermes may report the gateway entry as `custom`.
    if (!model || findModelEntry(models, model)) {
      setFailed(session.key, false)

      continue
    }

    // F05 slice 08: a local model whose bridge is on its way is not gone; the session waits for it.
    const local = offlineLocalModel(models, { model, provider: '' })
    const grace = local ? localModelGrace(local) : 0

    if (grace > 0) {
      wait = wait === 0 ? grace : Math.min(wait, grace)

      continue
    }

    if (!target || !targetProvider) {
      continue
    }

    const attempt = `${session.key}\u0000${model}\u0000${target}`

    if (session.busy || attempted.has(attempt) || inFlight.has(session.key)) {
      continue
    }

    attempted.add(attempt)
    inFlight.add(session.key)

    const selection: ModelSelection = {
      model: target,
      provider: targetProvider,
      ...(session.sessionId ? { sessionId: session.sessionId } : {})
    }

    void select(selection)
      .catch(() => false)
      .then(applied => {
        inFlight.delete(session.key)
        setFailed(session.key, !applied)

        const toast = `${session.key}\u0000${model}`

        if (applied && !toasted.has(toast)) {
          toasted.add(toast)
          notify({
            id: `athena-model-removed-${session.key}`,
            kind: 'info',
            // A local model that is only not connected is still the role's: say so, and offer the way back.
            ...(local
              ? {
                  action: { label: 'Connect', onClick: () => reconnectSession(local, session.sessionId) },
                  message: `${labelOf(model)} is not connected. Switched to ${labelOf(target)}.`
                }
              : { message: `${labelOf(model)} is no longer available. Switched to ${labelOf(target)}.` })
          })
        }
      })
  }

  if (wait > 0) {
    graceTimer = setTimeout(() => {
      graceTimer = null
      reconcileModelSessions(select)
    }, wait + 50)
  }
}

// ── The composer gate ───────────────────────────────────────────────────────

const middleware: ComposerMiddleware = {
  handler: (draft: ComposerDraft) => {
    if (draft.text.trim().startsWith('/')) {
      return draft
    }

    // F26 slices 20 and 24: a chat that used the HPC cluster sends only on a model allowed for it. The dialog says
    // so and offers those models; the draft stays in the input for the user to send again. F28 slice 44: the same for
    // a chat that used Expedition, or both (a model on both lists).
    if (clusterChatBlocked(enforcedModels(), $currentModel.get())) {
      if (!openHpcModelDialog('clusterChat')) {
        const environment = activeMarkedEnvironment()

        const message =
          environment === 'expedition'
            ? EXPEDITION_CHAT_MESSAGE
            : environment === 'both'
              ? BOTH_CHAT_MESSAGE
              : CLUSTER_CHAT_MESSAGE

        notify({ id: 'athena-cluster-chat', kind: 'warning', message })
      }

      return null
    }

    if (!$noModelAvailable.get()) {
      return draft
    }

    // F20 slice 02: the chat is on a local model and the HPC is not connected. That is what to say, and to offer.
    const offer = hpcOfferForChat($activeSessionId.get())

    notify(
      offer
        ? {
            ...(offer.connecting
              ? {}
              : { action: { label: HPC_CONNECT_OFFER.connect, onClick: () => connectToHpc() } }),
            id: 'athena-no-model',
            kind: 'warning',
            message: offer.connecting ? HPC_CONNECT_OFFER.connecting : `${HPC_CONNECT_OFFER.forModel(offer.label)}.`
          }
        : { id: 'athena-no-model', kind: 'warning', message: NO_MODEL_MESSAGE }
    )

    return null
  }
}

function NoModelBanner() {
  const blocked = useStore($noModelAvailable)
  // F20 slice 02: this composer already says "Connect to the HPC to use <model>" (hpc-connect-offers.tsx).
  const offered = useHpcComposerOffer() !== null

  return blocked && !offered ? (
    <div
      className="mx-3 mb-1 rounded-md border border-(--ui-border-subtle) px-3 py-2 text-label text-(--ui-text-secondary)"
      data-testid="athena-no-model"
      role="alert"
    >
      {NO_MODEL_MESSAGE}
    </div>
  ) : null
}

/** Register the composer gate (middleware first in the chain, and the banner above the input). Returns the removal. */
export function installNoModelGate(): () => void {
  return registry.registerMany([
    { area: 'composer.middleware', data: middleware, id: 'athena-no-model-gate', order: -1000, source: 'athena' },
    {
      area: 'composer.top',
      id: 'athena-no-model-banner',
      order: -1000,
      render: () => <NoModelBanner />,
      source: 'athena'
    }
  ])
}

/**
 * Follow the role's list and the open sessions; switch sessions off removed
 * models with `select` (the app's own model pick). Mounted once, by the main
 * window's controller.
 */
export function useManagedModelSwitch(select: SelectModel): void {
  const selectRef = useRef(select)
  selectRef.current = select

  useEffect(() => {
    const removeGate = installNoModelGate()
    const run = () => reconcileModelSessions(selection => selectRef.current(selection))
    // F05 slice 07: a pick that waited for the HPC bridge is made with the same pick, once its model is listed.
    setLocalModelSelector(selection => selectRef.current(selection))
    // F26 slice 23: the HPC model dialog switches a chat with the same pick.
    setHpcModelDialogSelector(selection => selectRef.current(selection))

    const offs = [$managedModels, $sessionStates, $currentModel, $currentProvider, $activeSessionId, $hpcBridge].map(
      store => store.listen(run)
    )

    run()

    return () => {
      offs.forEach(off => off())
      setLocalModelSelector(null)
      setHpcModelDialogSelector(null)
      removeGate()
    }
  }, [])
}
