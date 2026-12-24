/**
 * F27 slice 06: when a newer Athena is served, a quiet item on the right of the status bar says so. Its popover has
 * the version and the notes.
 *
 * - It is a contribution to `statusBar.right` (`installAppUpdateStatusItem`, from boot.ts), with no edit to an
 *   upstream file. Its id is `athena-update`, so the status bar's own filter asks the entry `statusbar:athena-update`
 *   of feature row F27; the item also asks the row itself, so a stock build shows nothing.
 * - It is hidden while Athena is up to date, before the first answer, and after a failed check with no earlier one.
 * - It never takes focus and opens nothing by itself: only a click opens the popover.
 * - A required build reads "Update required", in the warning colour, and says this version will not open again
 *   without it. On Linux the popover points to `athena --update`: the Desktop does not install there.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'

import { APP_UPDATE_STATUS_ITEM_ID } from '../../../electron/athena/app-update-types'
import { $panelFootShown } from '../look/panel-foot-shown'
import { SIMPLE_MODE_ITEM } from '../managed/simple-mode-items'

import { AppUpdateActions } from './update-actions'
import { $appUpdate, $appUpdateOn, type AppUpdateState, UPDATE_TEXT, type UpdateView, updateView } from './update-store'

const ITEM_CLASS =
  'inline-flex h-full items-center gap-1 rounded-none px-1.5 text-small-print transition-colors hover:bg-(--chrome-action-hover) hover:text-foreground'

/** The few words in the bar. */
export function updateItemLabel(view: UpdateView): string {
  if (view.phase === 'downloading') {
    return UPDATE_TEXT.itemDownloading(view.percent)
  }

  if (view.phase === 'ready') {
    return UPDATE_TEXT.itemReady
  }

  return view.required ? UPDATE_TEXT.itemRequired : UPDATE_TEXT.itemAvailable
}

export function AppUpdatePopover({ state, view }: { state: AppUpdateState; view: UpdateView }) {
  return (
    <div className="grid gap-2 text-label" data-testid="athena-update-popover">
      <p className="font-medium text-foreground" data-testid="athena-update-popover-headline">
        {view.headline}
      </p>
      {view.hint ? <p className="text-destructive">{view.hint}</p> : null}
      {view.notes ? (
        <div className="grid gap-1">
          <p className="text-(--ui-text-tertiary)">{UPDATE_TEXT.notes}</p>
          <p
            className="max-h-40 overflow-y-auto whitespace-pre-wrap text-foreground"
            data-testid="athena-update-popover-notes"
          >
            {view.notes}
          </p>
        </div>
      ) : null}
      {view.terminalOnly ? (
        <p className="text-(--ui-text-tertiary)" data-testid="athena-update-popover-terminal">
          {UPDATE_TEXT.linuxHint}
        </p>
      ) : (
        <AppUpdateActions state={state} view={view} />
      )}
      {state.installed ? <p className="text-(--ui-text-quaternary)">{UPDATE_TEXT.running(state.installed)}</p> : null}
    </div>
  )
}

/** The item, in the look of the place that draws it. Nothing unless row F27 is on and a newer build is offered. */
function AppUpdateItem({ align, className }: { align: 'end' | 'start'; className: string }) {
  const on = useStore($appUpdateOn)
  const state = useStore($appUpdate)
  const [open, setOpen] = useState(false)

  if (!on || !state) {
    return null
  }

  const view = updateView(state)

  if (!view.offered) {
    return null
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            className,
            view.required ? 'font-medium text-destructive' : 'text-primary hover:text-primary'
          )}
          data-athena-update-state={view.phase === 'idle' ? (view.required ? 'required' : 'available') : view.phase}
          data-testid="athena-update-status"
          type="button"
        >
          <span
            aria-hidden
            className={cn('size-1.5 shrink-0 rounded-full', view.required ? 'bg-destructive' : 'bg-primary')}
          />
          <span className="truncate">{updateItemLabel(view)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80 p-3" side="top">
        <AppUpdatePopover state={state} view={view} />
      </PopoverContent>
    </Popover>
  )
}

/** In the status bar, unless the left panel has the line: one place says it (F37 slice 15). */
export function AppUpdateStatusItem() {
  const foot = useStore($panelFootShown)

  return foot ? null : <AppUpdateItem align="end" className={ITEM_CLASS} />
}

/** The line at the foot of the left panel (look/panel-foot.tsx). */
export const AppUpdatePanelLine = ({ className }: { className: string }) => (
  <AppUpdateItem align="start" className={className} />
)

/** Put the item in the status bar. Called once at boot; returns the removal. */
export function installAppUpdateStatusItem(): () => void {
  return registry.register({
    area: 'statusBar.right',
    data: SIMPLE_MODE_ITEM,
    id: APP_UPDATE_STATUS_ITEM_ID,
    order: 95,
    render: () => <AppUpdateStatusItem />,
    source: 'athena'
  })
}
