/**
 * The HPC item in the status bar (F20 slice 01): on every page it says whether the user is connected to the HPC.
 *
 * - It is a contribution to `statusBar.right` (`installHpcStatusItem`, from boot.ts), with no edit to an upstream
 *   file. Its id is `athena-hpc`, so the status bar's own filter asks the entry `statusbar:athena-hpc` of feature
 *   row F20; the item also asks the row's flag itself, so a stock build shows nothing.
 * - What it shows is `$hpcConnection` (hpc-connection.ts): not connected, connecting, the user name, agent paused,
 *   connection lost. Nothing here asks the cluster anything.
 * - Not connected, a click opens the Connect dialog (`connectToHpc`). Otherwise it opens a popover: the state in
 *   words and the user name, the role's local models with their state, "Pause agent" or "Resume agent" (only when
 *   the HPC cluster is set up), and "Disconnect", which signs out of the HPC as a whole.
 * - Later slices add to it through three areas, with no edit here (`HPC_STATUS_AREAS`): a detail after the label
 *   (the job count), sections in the popover (the jobs), and links among the popover's actions ("Open HPC").
 *   Something contributed to the popover closes it with `useCloseHpcStatusPopover`.
 */

import { useStore } from '@nanostores/react'
import { createContext, useContext, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Slot } from '@/contrib/react/slot'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'

import { HPC_STATUS_ITEM_ID } from '../../../electron/athena/hpc-view-types'

import {
  $hpcConnection,
  connectToHpc,
  disconnectFromHpc,
  followHpcConnection,
  type HpcConnection,
  type HpcConnectionState,
  pauseHpcAgent
} from './hpc-connection'
import { statusLine } from './local-models-status'
import { SIMPLE_MODE_ITEM } from './simple-mode-items'

export const HPC_STATUS = {
  connect: 'Connect',
  disconnect: 'Disconnect',
  disconnectHint: 'Disconnecting forgets your password and disconnects local models too.',
  localModels: 'Local models',
  name: 'HPC',
  pause: 'Pause agent',
  pauseFailed: 'Athena could not change the pause. Try again.',
  pausedHint: 'The agent cannot use the cluster until you resume it. Jobs already on the cluster keep running.',
  resume: 'Resume agent'
} as const

/** The few words after "HPC ·" in the bar. Connected, they are the user name. */
export function hpcStatusLabel(connection: Pick<HpcConnection, 'state' | 'username'>): string {
  switch (connection.state) {
    case 'connected':
      return connection.username ?? 'connected'

    case 'connecting':
      return 'connecting…'

    case 'lost':
      return 'connection lost'

    case 'paused':
      return 'agent paused'

    default:
      return 'not connected'
  }
}

/** The state in words, with the user name: the first line of the popover. */
export function hpcStatusSentence(connection: Pick<HpcConnection, 'reason' | 'state' | 'username'>): string {
  const as = connection.username ? ` as ${connection.username}` : ''

  switch (connection.state) {
    case 'connected':
      return `Connected to the HPC${as}.`

    case 'connecting':
      return `Connecting to the HPC${as}…`

    case 'lost':
      return connection.reason ? `Connection lost: ${connection.reason}.` : 'Connection lost.'

    case 'paused':
      return `Agent paused. Connected to the HPC${as}.`

    default:
      return 'Not connected to the HPC.'
  }
}

/** The colour of the dot for each state: the item's, and the HPC page's. */
export const HPC_STATUS_DOT: Readonly<Record<HpcConnectionState, string>> = {
  connected: 'bg-(--status-success)',
  connecting: 'bg-(--ui-text-quaternary) animate-pulse',
  lost: 'bg-destructive',
  not_connected: 'bg-(--ui-text-quaternary)',
  paused: 'bg-(--status-warning)'
}

/**
 * Where later slices add to the item (contributions with `render`, source `athena`):
 * - `detail`: after the label in the bar ("· 2 jobs");
 * - `sections`: in the popover, between the local models and the actions (the user's jobs);
 * - `actions`: the first of the popover's actions ("Open HPC").
 */
export const HPC_STATUS_AREAS = {
  actions: 'athena.hpcStatus.actions',
  detail: 'athena.hpcStatus.detail',
  sections: 'athena.hpcStatus.sections'
} as const

const PopoverClose = createContext<() => void>(() => {})

/** Close the item's popover, from something contributed into it (a link that opens a page). */
export const useCloseHpcStatusPopover = (): (() => void) => useContext(PopoverClose)

const ITEM_CLASS =
  'inline-flex h-full items-center gap-1 rounded-none px-1.5 text-small-print text-(--ui-text-tertiary) transition-colors hover:bg-(--chrome-action-hover) hover:text-foreground'

function HpcStatusPopover({ close, connection }: { close: () => void; connection: HpcConnection }) {
  const [busy, setBusy] = useState(false)
  const [pauseFailed, setPauseFailed] = useState(false)
  const { paused } = connection

  async function run(action: () => Promise<unknown>) {
    setBusy(true)

    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-2 text-label" data-testid="athena-hpc-status-popover">
      <p className="text-foreground" data-athena-hpc-state={connection.state} data-testid="athena-hpc-status-sentence">
        {hpcStatusSentence(connection)}
      </p>
      {paused ? <p className="text-(--ui-text-tertiary)">{HPC_STATUS.pausedHint}</p> : null}
      {connection.models.length > 0 ? (
        <div className="grid gap-1" data-testid="athena-hpc-status-models">
          <p className="text-(--ui-text-tertiary)">{HPC_STATUS.localModels}</p>
          {connection.models.map(model => (
            <div className="flex items-baseline justify-between gap-3" key={model.id}>
              <span className="truncate text-foreground">{model.label}</span>
              <span className="shrink-0 text-(--ui-text-tertiary)" data-testid={`athena-hpc-status-model-${model.id}`}>
                {statusLine(model.status)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <Slot area={HPC_STATUS_AREAS.sections} />
      {pauseFailed ? (
        <p className="text-destructive" role="alert">
          {HPC_STATUS.pauseFailed}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Slot area={HPC_STATUS_AREAS.actions} />
        {connection.state === 'lost' ? (
          <Button
            disabled={busy}
            onClick={() => {
              close()
              connectToHpc()
            }}
            size="sm"
            variant="outline"
          >
            {HPC_STATUS.connect}
          </Button>
        ) : null}
        {connection.cluster ? (
          <Button
            data-testid="athena-hpc-status-pause"
            disabled={busy}
            onClick={() => void run(async () => setPauseFailed(!(await pauseHpcAgent(!paused))))}
            size="sm"
            variant="outline"
          >
            {paused ? HPC_STATUS.resume : HPC_STATUS.pause}
          </Button>
        ) : null}
        <Button
          data-testid="athena-hpc-status-disconnect"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await disconnectFromHpc()
              close()
            })
          }
          size="sm"
          title={HPC_STATUS.disconnectHint}
          variant="outline"
        >
          {HPC_STATUS.disconnect}
        </Button>
      </div>
    </div>
  )
}

/** The item itself. Renders nothing while `$hpcConnection` says no F20 surface may show. */
export function HpcStatusItem() {
  const connection = useStore($hpcConnection)
  const [open, setOpen] = useState(false)
  const popover = connection.shown && connection.state !== 'not_connected'

  // The popover went with the connection (a disconnect, here or in Settings): it does not come back by itself.
  useEffect(() => {
    if (!popover) {
      setOpen(false)
    }
  }, [popover])

  if (!connection.shown) {
    return null
  }

  const content = (
    <>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', HPC_STATUS_DOT[connection.state])} />
      <span className="truncate">
        {HPC_STATUS.name} · {hpcStatusLabel(connection)}
      </span>
      <Slot area={HPC_STATUS_AREAS.detail} />
    </>
  )

  // Not connected: there is nothing to show in a popover yet, so the click goes straight to the Connect dialog.
  if (connection.state === 'not_connected') {
    return (
      <button
        className={ITEM_CLASS}
        data-athena-hpc-state={connection.state}
        data-testid="athena-hpc-status"
        onClick={() => connectToHpc()}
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
          data-athena-hpc-state={connection.state}
          data-testid="athena-hpc-status"
          type="button"
        >
          {content}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3" side="top">
        <PopoverClose.Provider value={() => setOpen(false)}>
          <HpcStatusPopover close={() => setOpen(false)} connection={connection} />
        </PopoverClose.Provider>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Put the item in the status bar and follow main's cluster state for it. Called once at boot; the item shows
 * nothing until row F20 is on and local models or the HPC cluster are set up. Returns the removal.
 */
export function installHpcStatusItem(): () => void {
  const unfollow = followHpcConnection()

  const remove = registry.register({
    area: 'statusBar.right',
    data: SIMPLE_MODE_ITEM,
    id: HPC_STATUS_ITEM_ID,
    order: 90,
    render: () => <HpcStatusItem />,
    source: 'athena'
  })

  return () => {
    remove()
    unfollow()
  }
}
