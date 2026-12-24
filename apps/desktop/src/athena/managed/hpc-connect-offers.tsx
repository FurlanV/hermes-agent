/**
 * Where Connect is offered outside the status bar and Settings (F20 slice 02): one line on the home page, and one
 * above the composer of a chat whose model is a local one.
 *
 * - **The home page.** An empty new chat shows one quiet line under the tagline, only while the HPC is set up and
 *   not connected: "Not connected to the HPC · Connect". While main is signing in it says "Connecting to the HPC…"
 *   with no link. Connected, or with the agent paused, there is no line. It is a `chat.empty` contribution, ordered
 *   right after the splash (src/athena/brand-plugin.tsx), so no upstream file is edited.
 * - **The composer.** When the chat's model is one of the role's local models and the connection the local models
 *   use (the bridge) is not up, a line above the composer says "Connect to the HPC to use <model>" with a Connect
 *   button; while main is signing in, "Connecting to the HPC…" with no button. A chat on a hosted model shows
 *   nothing. It is a `composer.top` contribution and reads its own chat from `useComposerSession()`.
 * - Both ask `$hpcConnection.shown` (row F20 on, the Athena build, local models or the cluster set up), and both
 *   follow main with no reload: they read `$hpcConnection` and `$hpcBridge`, which main pushes. Connect is
 *   `connectToHpc()`, the one sign-in dialog.
 * - What was there before for a chat on a local model that is not connected (model-switch.tsx): the chat is moved
 *   to the role's default between turns, with a toast that offers Connect. That stays. The line here shows while
 *   the chat is still on the local model: while main is on its way, during a turn, and when there is no other model
 *   to move to. In that last case the composer's "No model available" notice gives way to this line
 *   (`hpcOfferForChat`, asked by model-switch.tsx), so the user is told one thing.
 *
 * With row F20 off, or in a stock build, nothing is registered.
 */

import { useStore } from '@nanostores/react'

import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import { useComposerSession } from '@/app/chat/composer/scope'
import { registry } from '@/contrib/registry'
import { CHAT_EMPTY_AREA } from '@/lib/chat-empty'
import { useStoresSelector } from '@/lib/use-session-slice'
import { $activeSessionId, $currentModel } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import type { HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'
import type { ManagedModels } from '../../../electron/athena/model-policy'

import { $hpcConnection, $hpcViewOn, connectToHpc, type HpcConnection } from './hpc-connection'
import { $hpcBridge } from './local-models'
import { bridgeStatus } from './local-models-status'
import { $managedModels, enforcedModels } from './model-policy'

export const HPC_CONNECT_OFFER = {
  connect: 'Connect',
  connecting: 'Connecting to the HPC…',
  lost: (reason: null | string) => (reason ? `Connection to the HPC lost: ${reason}` : 'Connection to the HPC lost'),
  notConnected: 'Not connected to the HPC',
  forModel: (label: string) => `Connect to the HPC to use ${label}`
} as const

/** The ids of the two contributions. */
export const HPC_HOME_LINE_ID = 'athena-hpc-home-connect'
export const HPC_COMPOSER_LINE_ID = 'athena-hpc-composer-connect'

const LINK_CLASS =
  'pointer-events-auto cursor-pointer rounded-sm border-0 bg-transparent p-0 font-medium text-(--ui-text-secondary) underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:underline'

// ── The home page ───────────────────────────────────────────────────────────

/** What the home page says; null: no line. Pure. */
export function hpcHomeLine(
  connection: Pick<HpcConnection, 'reason' | 'shown' | 'state'>
): { connect: boolean; text: string } | null {
  if (!connection.shown) {
    return null
  }

  switch (connection.state) {
    case 'connecting':
      return { connect: false, text: HPC_CONNECT_OFFER.connecting }

    case 'lost':
      return { connect: true, text: HPC_CONNECT_OFFER.lost(connection.reason) }

    case 'not_connected':
      return { connect: true, text: HPC_CONNECT_OFFER.notConnected }

    default:
      return null
  }
}

/** The line under the tagline of an empty new chat. */
export function HpcHomeLine() {
  const connection = useStore($hpcConnection)
  const line = hpcHomeLine(connection)

  if (!line) {
    return null
  }

  return (
    // The splash above ends with its own padding: the line sits in it, right under the tagline.
    <p
      className="-mt-4 mb-2 text-center text-label text-(--ui-text-tertiary)"
      data-athena-hpc-state={connection.state}
      data-testid="athena-hpc-home-connect"
      role="status"
    >
      {line.text}
      {line.connect ? (
        <>
          {' · '}
          <button className={LINK_CLASS} onClick={() => connectToHpc()} type="button">
            {HPC_CONNECT_OFFER.connect}
          </button>
        </>
      ) : null}
    </p>
  )
}

// ── The composer ────────────────────────────────────────────────────────────

/** What the composer of a chat says: the local model's label, and whether main is signing in. */
export interface HpcComposerOffer {
  connecting: boolean
  label: string
}

/**
 * The offer for a chat on `model`; null when there is none: the HPC is not shown, the model is not one of the
 * role's local models, or the local models' connection is up (a model server that is down is not a matter of
 * connecting). Only the model's id is compared, as model-switch.tsx does. Pure.
 */
export function hpcComposerOffer(
  model: string,
  models: ManagedModels | null,
  bridge: HpcBridgeStatus | null,
  connection: Pick<HpcConnection, 'localModels' | 'shown'>
): HpcComposerOffer | null {
  if (!connection.shown || !connection.localModels || !models || !models.localModels.on) {
    return null
  }

  const id = model.trim()
  const entry = id ? models.localModels.configured.find(candidate => candidate.id === id) : undefined

  if (!entry) {
    return null
  }

  const { state } = bridgeStatus(bridge)

  return state === 'connected' ? null : { connecting: state === 'connecting', label: entry.label }
}

/** The model of a chat as the app holds it: the primary composer's, or a tile's own (model-switch.tsx). */
const modelOfChat = (sessionId: null | string): string =>
  !sessionId || sessionId === $activeSessionId.get()
    ? $currentModel.get()
    : ($sessionStates.get()[sessionId]?.model ?? '')

/** The offer for a chat now (`sessionId`: its runtime id, null for the fresh draft). */
export const hpcOfferForChat = (sessionId: null | string): HpcComposerOffer | null =>
  hpcComposerOffer(modelOfChat(sessionId), enforcedModels($managedModels.get()), $hpcBridge.get(), $hpcConnection.get())

const offerKey = (offer: HpcComposerOffer | null): string => (offer ? `${offer.connecting ? 1 : 0}${offer.label}` : '')

/** The offer for the composer this is rendered in, live. */
export function useHpcComposerOffer(): HpcComposerOffer | null {
  const { sessionId } = useComposerSession()

  // A string, so a store that changes for another reason (a streaming turn) does not render the composer again.
  const key = useStoresSelector(
    [$activeSessionId, $currentModel, $sessionStates, $managedModels, $hpcBridge, $hpcConnection],
    () => offerKey(hpcOfferForChat(sessionId))
  )

  return key ? { connecting: key.startsWith('1'), label: key.slice(1) } : null
}

/** The line above the composer of a chat on a local model while the HPC is not connected. */
export function HpcComposerConnect() {
  const offer = useHpcComposerOffer()

  if (!offer) {
    return null
  }

  return (
    <div
      className="mx-3 mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-(--ui-border-subtle) px-3 py-2 text-label text-(--ui-text-secondary)"
      data-athena-hpc-state={offer.connecting ? 'connecting' : 'not_connected'}
      data-testid="athena-hpc-composer-connect"
      role="status"
    >
      <span className="min-w-0">
        {offer.connecting ? HPC_CONNECT_OFFER.connecting : HPC_CONNECT_OFFER.forModel(offer.label)}
      </span>
      {offer.connecting ? null : (
        <button className={LINK_CLASS} onClick={() => connectToHpc()} type="button">
          {HPC_CONNECT_OFFER.connect}
        </button>
      )}
    </div>
  )
}

// ── Install ─────────────────────────────────────────────────────────────────

/** Register the two lines while row F20 is on in the Athena build (boot.ts). Returns the removal. */
export function installHpcConnectOffers(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcViewOn.subscribe(on => {
    if (on && !remove) {
      remove = registry.registerMany([
        {
          area: CHAT_EMPTY_AREA,
          data: { render: () => <HpcHomeLine /> },
          id: HPC_HOME_LINE_ID,
          // Right after the splash (-1000), before any card another plugin puts on the empty chat.
          order: -999,
          source: 'athena'
        },
        {
          area: COMPOSER_AREAS.top,
          id: HPC_COMPOSER_LINE_ID,
          // After the "No model available" notice (-1000), which gives way to it.
          order: -990,
          render: () => <HpcComposerConnect />,
          source: 'athena'
        }
      ])
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
