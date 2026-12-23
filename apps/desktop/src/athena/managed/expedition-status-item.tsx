/**
 * The Expedition item in the status bar (F28 slices 13 and 47): on every page it says whether Expedition is connected to the
 * workbench.
 *
 * - It is a contribution to `statusBar.right` (`installExpeditionStatusItem`, from boot.ts), with no edit to an
 *   upstream file. Its id is `athena-expedition`, so the status bar's own filter asks the entry
 *   `statusbar:athena-expedition` of feature row F28; the item also asks `$expeditionOn` itself, so a stock build
 *   shows nothing.
 * - What it shows is `$expedition` (expedition.ts), main's state: not set up (no workbench, or no key), the key saved
 *   and not checked yet, checking, connected (the user the workbench named), key refused, or unreachable (main reads
 *   again later by itself). Nothing here asks the workbench anything: main makes one read at launch with a saved key
 *   (electron/athena/expedition-status.ts).
 * - With no key, a click opens Settings › Expedition. Otherwise it opens a popover with the state in words,
 *   "Open Expedition" (the Expedition page, slice 35) and "Open settings".
 * - When one of the user's keys expires within 14 days (slice 47, `ExpeditionState.expiring`), the bar adds "key
 *   expires <date>" for the soonest, in the warning colour, and the popover names each key with its date and says how
 *   to make a new one.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'
import { requestRoute } from '@/store/recovery-requests'

import {
  EXPEDITION_NETWORK_SENTENCE,
  EXPEDITION_STATUS_ITEM_ID,
  EXPEDITION_TEST_FAILURES,
  type ExpeditionState,
  expeditionTestPassed
} from '../../../electron/athena/expedition-types'
import { EXPEDITION_PAGE_ROUTE } from '../../../electron/athena/expedition-view-types'

import { $expedition, $expeditionOn, connectExpedition } from './expedition'
import { EXPEDITION_EXPIRY, expeditionExpiryLabel, expeditionExpirySentence } from './expedition-expiry'
import { openExpeditionSettings } from './expedition-settings-page'
import { SIMPLE_MODE_ITEM } from './simple-mode-items'

export const EXPEDITION_STATUS = {
  checking: 'Checking the connection to the workbench…',
  name: 'Expedition',
  noKey: 'No key is saved. Save your workbench key in Settings › Expedition.',
  openPage: 'Open Expedition',
  notChecked: 'A key is saved. Test connection in Settings › Expedition checks it.',
  openSettings: 'Open settings',
  refused:
    'The workbench refused the saved key, so Athena does not send it again. Make a new key and save it, or test this one, in Settings › Expedition.',
  retrying: 'Athena tries again by itself.',
  unreachable: `Athena could not reach the workbench. ${EXPEDITION_NETWORK_SENTENCE}`
} as const

/** Where Expedition stands, as the item shows it. */
export type ExpeditionItemState = 'checking' | 'connected' | 'not_checked' | 'not_set_up' | 'refused' | 'unreachable'

/** The item's state from main's. */
export function expeditionItemState(
  state: Pick<ExpeditionState, 'baseUrl' | 'connection' | 'key'>
): ExpeditionItemState {
  if (state.baseUrl === null || !state.key.saved) {
    return 'not_set_up'
  }

  if (state.key.refused) {
    return 'refused'
  }

  return state.connection?.state ?? 'not_checked'
}

/** The few words after "Expedition ·" in the bar. Connected, they are the user name. */
export function expeditionStatusLabel(state: Pick<ExpeditionState, 'baseUrl' | 'connection' | 'key'>): string {
  const connection = state.connection

  switch (expeditionItemState(state)) {
    case 'checking':
      return 'checking…'

    case 'connected':
      return (connection?.state === 'connected' && connection.username) || 'connected'

    case 'not_checked':
      return 'key saved'

    case 'refused':
      return 'key refused'

    case 'unreachable':
      return 'unreachable'

    default:
      return 'not set up'
  }
}

/** The state in words: the first line of the popover. */
export function expeditionStatusSentence(state: Pick<ExpeditionState, 'baseUrl' | 'connection' | 'key'>): string {
  const connection = state.connection

  switch (expeditionItemState(state)) {
    case 'checking':
      return EXPEDITION_STATUS.checking

    case 'connected':
      return expeditionTestPassed(connection?.state === 'connected' ? connection.username : '')

    case 'not_checked':
      return EXPEDITION_STATUS.notChecked

    case 'refused':
      return EXPEDITION_STATUS.refused

    case 'unreachable':
      return connection?.state === 'unreachable' && connection.failure !== 'unreachable'
        ? `${EXPEDITION_TEST_FAILURES[connection.failure]} ${EXPEDITION_STATUS.retrying}`
        : `${EXPEDITION_STATUS.unreachable} ${EXPEDITION_STATUS.retrying}`

    default:
      return state.baseUrl === null ? EXPEDITION_TEST_FAILURES.not_configured : EXPEDITION_STATUS.noKey
  }
}

/** The colour of the dot for each state. */
export const EXPEDITION_STATUS_DOT: Readonly<Record<ExpeditionItemState, string>> = {
  checking: 'bg-(--ui-text-quaternary) animate-pulse',
  connected: 'bg-emerald-500',
  not_checked: 'bg-(--ui-text-quaternary)',
  not_set_up: 'bg-(--ui-text-quaternary)',
  refused: 'bg-destructive',
  unreachable: 'bg-amber-500'
}

const ITEM_CLASS =
  'inline-flex h-full items-center gap-1 rounded-none px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) transition-colors hover:bg-(--chrome-action-hover) hover:text-foreground'

/** The item itself. Renders nothing while row F28 is off, in a stock build, and before main answered. */
export function ExpeditionStatusItem() {
  const on = useStore($expeditionOn)
  const state = useStore($expedition)
  const [open, setOpen] = useState(false)

  if (!on || !state) {
    return null
  }

  const itemState = expeditionItemState(state)
  const expiring = itemState === 'not_set_up' ? [] : (state.expiring ?? [])
  const expiry = expeditionExpiryLabel(expiring)

  const content = (
    <>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', EXPEDITION_STATUS_DOT[itemState])} />
      <span className="truncate">
        {EXPEDITION_STATUS.name} · {expeditionStatusLabel(state)}
      </span>
      {expiry ? (
        <span className="truncate text-amber-600 dark:text-amber-400" data-testid="athena-expedition-status-expiry">
          · {expiry}
        </span>
      ) : null}
    </>
  )

  // Not set up: there is nothing to show in a popover, so the click goes straight to Settings › Expedition.
  if (itemState === 'not_set_up') {
    return (
      <button
        className={ITEM_CLASS}
        data-athena-expedition-state={itemState}
        data-testid="athena-expedition-status"
        onClick={() => openExpeditionSettings()}
        type="button"
      >
        {content}
      </button>
    )
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          className={ITEM_CLASS}
          data-athena-expedition-state={itemState}
          data-testid="athena-expedition-status"
          type="button"
        >
          {content}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3" side="top">
        <div className="grid gap-2 text-xs" data-testid="athena-expedition-status-popover">
          <p className="text-foreground" data-testid="athena-expedition-status-sentence">
            {expeditionStatusSentence(state)}
          </p>
          {expiring.length > 0 ? (
            <div className="grid gap-1" data-testid="athena-expedition-status-expiring">
              {expiring.map(key => (
                <p className="text-amber-600 dark:text-amber-400" key={`${key.expiresAt} ${key.comment}`}>
                  {expeditionExpirySentence(key)}
                </p>
              ))}
              <p className="text-(--ui-text-tertiary)">{EXPEDITION_EXPIRY.howToReplaceShort}</p>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              data-testid="athena-expedition-status-open-page"
              onClick={() => {
                setOpen(false)
                requestRoute(EXPEDITION_PAGE_ROUTE)
              }}
              size="sm"
              variant="outline"
            >
              {EXPEDITION_STATUS.openPage}
            </Button>
            <Button
              onClick={() => {
                setOpen(false)
                openExpeditionSettings()
              }}
              size="sm"
              variant="outline"
            >
              {EXPEDITION_STATUS.openSettings}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Put the item in the status bar and follow main's Expedition state for it. Called once at boot; the item shows
 * nothing until row F28 is on. Returns the removal.
 */
export function installExpeditionStatusItem(): () => void {
  const unfollow = connectExpedition()

  const remove = registry.register({
    area: 'statusBar.right',
    data: SIMPLE_MODE_ITEM,
    id: EXPEDITION_STATUS_ITEM_ID,
    order: 91,
    render: () => <ExpeditionStatusItem />,
    source: 'athena'
  })

  return () => {
    remove()
    unfollow()
  }
}
