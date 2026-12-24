/**
 * F27 slices 07 and 08: what the update popover and the About card offer for the build on offer, by the download's
 * phase: "Download update"; the progress with "Cancel"; "Restart to update"; or why it stopped with "Try again".
 * The user keeps working while it downloads: nothing here opens a dialog or takes focus.
 */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Loader2 } from '@/lib/icons'

import {
  $runningChats,
  type AppUpdateState,
  cancelAthenaUpdateDownload,
  downloadAthenaUpdate,
  restartAthenaToUpdate,
  type RunningChats,
  UPDATE_TEXT,
  type UpdateView
} from './update-store'

const LISTED_CHATS = 4

/**
 * Slice 08: the download is ready. "Restart to update" quits, installs and opens the new build. With chats running a
 * turn, the button names how many it stops and the chats are listed above it: that is the only confirmation.
 */
function RestartToUpdate({ running, state }: { running: RunningChats; state: AppUpdateState }) {
  const { download } = state

  if (download.phase !== 'ready') {
    return null
  }

  const listed = running.titles.slice(0, LISTED_CHATS)
  const more = running.count - listed.length

  return (
    <div className="grid gap-1.5" data-testid="athena-update-ready">
      <p className="text-label text-foreground" data-testid="athena-update-ready-text">
        {UPDATE_TEXT.ready(download.version)}
      </p>
      {running.count > 0 ? (
        <div className="grid gap-0.5 text-label" data-testid="athena-update-running-chats">
          <p className="text-destructive">{UPDATE_TEXT.stopsChats(running.count)}</p>
          <ul className="list-disc pl-4 text-foreground">
            {listed.map((title, index) => (
              <li className="truncate" key={`${index}-${title}`}>
                {title}
              </li>
            ))}
            {more > 0 ? <li className="text-muted-foreground">{UPDATE_TEXT.moreChats(more)}</li> : null}
          </ul>
        </div>
      ) : null}
      {state.restartError ? (
        <p className="text-label text-destructive" data-testid="athena-update-restart-error" role="alert">
          {state.restartError}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button
          data-testid="athena-update-restart"
          disabled={state.restarting}
          onClick={() => void restartAthenaToUpdate()}
          size="sm"
          variant={running.count > 0 ? 'destructive' : 'default'}
        >
          {state.restarting ? <Loader2 className="size-3 animate-spin" /> : null}
          {state.restarting
            ? UPDATE_TEXT.restarting
            : running.count > 0
              ? UPDATE_TEXT.stopAndRestart(running.count)
              : UPDATE_TEXT.restart}
        </Button>
      </div>
    </div>
  )
}

export function AppUpdateActions({ state, view }: { state: AppUpdateState; view: UpdateView }) {
  const { download } = state
  const running = useStore($runningChats)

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
        <div className="flex items-center justify-between gap-2 text-label">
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
    return <RestartToUpdate running={running} state={state} />
  }

  return (
    <div className="grid gap-1.5">
      {download.phase === 'failed' ? (
        <p className="text-label text-destructive" data-testid="athena-update-download-error" role="alert">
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
