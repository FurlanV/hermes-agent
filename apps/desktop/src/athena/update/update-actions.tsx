/**
 * F27 slice 07: what the update popover and the About card offer for the build on offer, by the download's phase:
 * "Download update"; the progress with "Cancel"; "ready to install"; or why it stopped with "Try again".
 * The user keeps working while it downloads: nothing here opens a dialog or takes focus.
 */

import { Button } from '@/components/ui/button'
import { Loader2 } from '@/lib/icons'

import {
  type AppUpdateState,
  cancelAthenaUpdateDownload,
  downloadAthenaUpdate,
  UPDATE_TEXT,
  type UpdateView
} from './update-store'

export function AppUpdateActions({ state, view }: { state: AppUpdateState; view: UpdateView }) {
  const { download } = state

  if (!view.offered || view.terminalOnly) {
    return null
  }

  if (download.phase === 'downloading') {
    return (
      <div className="grid gap-1.5" data-testid="athena-update-downloading">
        <div
          aria-label={UPDATE_TEXT.downloading(view.percent)}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={view.percent ?? undefined}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
        >
          <div
            className={view.percent === null ? 'h-full w-1/3 animate-pulse bg-primary' : 'h-full bg-primary'}
            style={view.percent === null ? undefined : { width: `${view.percent}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1 text-muted-foreground" data-testid="athena-update-percent">
            <Loader2 className="size-3 animate-spin" />
            {UPDATE_TEXT.downloading(view.percent)}
          </span>
          <Button
            data-testid="athena-update-cancel"
            onClick={() => void cancelAthenaUpdateDownload()}
            size="sm"
            variant="text"
          >
            {UPDATE_TEXT.cancel}
          </Button>
        </div>
      </div>
    )
  }

  if (download.phase === 'ready') {
    return (
      <p className="text-xs text-foreground" data-testid="athena-update-ready">
        {UPDATE_TEXT.ready(download.version)}
      </p>
    )
  }

  return (
    <div className="grid gap-1.5">
      {download.phase === 'failed' ? (
        <p className="text-xs text-destructive" data-testid="athena-update-download-error" role="alert">
          {UPDATE_TEXT.downloadFailed(download.message)}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button data-testid="athena-update-download" onClick={() => void downloadAthenaUpdate()} size="sm">
          {download.phase === 'failed' ? UPDATE_TEXT.tryAgain : UPDATE_TEXT.download}
        </Button>
      </div>
    </div>
  )
}
