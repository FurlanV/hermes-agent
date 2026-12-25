/**
 * F27 slice 05: Settings › About shows the Athena build that runs, "Check for updates" with the time of the last
 * check, and, when a newer build is served, its number and its notes.
 *
 * - `AthenaUpdateCardOr` is the one hook in the About page: while row F27 is on (entry
 *   `settings-control:athena-update-card`) in the Athena build, it shows the Athena card; otherwise upstream's card,
 *   as before.
 * - The version is the Athena build's (`<root>/VERSION`, read by main), not the hermes engine's the hero shows.
 * - The notes are plain text, as `release.json` holds them and the launcher's dialog shows them.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { APP_UPDATE_CARD_ENTRY } from '../../../electron/athena/app-update-types'
import { useFeatureEntry } from '../managed/features'

import { AppUpdateActions } from './update-actions'
import {
  $appUpdate,
  $appUpdateOn,
  type AppUpdateState,
  checkedAgo,
  checkForAthenaUpdate,
  UPDATE_TEXT,
  updateView
} from './update-store'

export function AthenaUpdateCard({ state }: { state: AppUpdateState | null }) {
  const [asked, setAsked] = useState(false)

  if (!state) {
    return null
  }

  const view = updateView(state)
  const ago = checkedAgo(state.checkedAt)
  const failed = asked && !state.checking && state.checkError

  async function check() {
    setAsked(true)
    await checkForAthenaUpdate()
  }

  return (
    <div
      className={cn(
        'rounded-xl border px-4 py-3 text-body was-14px',
        view.required
          ? 'border-destructive/35 bg-destructive/5'
          : view.offered
            ? 'border-primary/30 bg-primary/5'
            : 'border-border/70 bg-muted/20'
      )}
      data-athena-update-card=""
      data-testid="athena-update-card"
    >
      <div className="flex items-start gap-2">
        {view.required ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
        ) : view.offered ? (
          <Codicon className="mt-0.5 size-4 shrink-0 text-primary" name="cloud-download" size="1rem" />
        ) : state.status === 'up_to_date' ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-(--status-success)" />
        ) : null}
        <div className="min-w-0 grid gap-1">
          <p className="text-label text-muted-foreground" data-testid="athena-update-running">
            {state.installed ? UPDATE_TEXT.running(state.installed) : UPDATE_TEXT.versionUnknown}
          </p>
          <p className="font-medium" data-testid="athena-update-headline">
            {view.headline}
          </p>
          {view.hint ? <p className="text-label text-destructive">{view.hint}</p> : null}
          {view.offered && view.terminalOnly ? (
            <p className="text-label text-muted-foreground">{UPDATE_TEXT.linuxHint}</p>
          ) : null}
          {failed ? (
            <p className="text-label text-destructive" data-testid="athena-update-check-error" role="alert">
              {UPDATE_TEXT.checkFailed(state.checkError as string)}
            </p>
          ) : null}
          {state.supported ? (
            <p className="text-label text-muted-foreground" data-testid="athena-update-checked">
              {ago ? UPDATE_TEXT.lastChecked(ago) : UPDATE_TEXT.neverChecked}
            </p>
          ) : null}
        </div>
      </div>

      {view.notes ? (
        <div className="mt-3 grid gap-1">
          <p className="text-label font-medium text-muted-foreground">{UPDATE_TEXT.notes}</p>
          <p
            className="max-h-48 overflow-y-auto whitespace-pre-wrap text-label text-foreground"
            data-testid="athena-update-notes"
          >
            {view.notes}
          </p>
        </div>
      ) : null}

      {view.offered && !view.terminalOnly && state.supported ? (
        <div className="mt-3">
          <AppUpdateActions state={state} view={view} />
        </div>
      ) : null}

      {state.supported ? (
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Button
            data-testid="athena-update-check"
            disabled={state.checking}
            onClick={() => void check()}
            size="sm"
            variant="textStrong"
          >
            {state.checking ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            {state.checking ? UPDATE_TEXT.checking : UPDATE_TEXT.checkNow}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The About page's Updates card: Athena's while row F27 is on in the Athena build, else `children` (upstream's
 * card), as before F27.
 */
export function AthenaUpdateCardOr({ children }: { children: ReactNode }) {
  const on = useStore($appUpdateOn)
  const allowed = useFeatureEntry(APP_UPDATE_CARD_ENTRY)
  const state = useStore($appUpdate)

  if (!on || !allowed) {
    return <>{children}</>
  }

  return <AthenaUpdateCard state={state} />
}
