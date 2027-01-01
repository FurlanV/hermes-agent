/**
 * Pause a project (F39 slice 11, row F39c). Main keeps the pause and holds every start to it, after a restart too: plans,
 * slices, and jobs, whether Athena or the user would start them. What runs goes on. Both are said where it is paused.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'

import { $planningOn } from './gate'
import { type Pause, pauseProject, useProjectLevel } from './level'
import { PAUSE_TEXT } from './slice-words'

/** Null while it is not paused, and before main said so. */
export function usePause(projectId: string): Pause {
  const on = useStore($planningOn)
  const { view } = useProjectLevel(projectId)

  return (on && view?.paused) || null
}

function useSetPause(projectId: string) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const set = async (paused: boolean) => {
    setBusy(true)
    setFailed(!(await pauseProject(projectId, paused)))
    setBusy(false)
  }

  return { busy, failed, set }
}

const Failed = () => (
  <p className="text-label text-(--status-danger)" role="alert">
    {PAUSE_TEXT.failed}
  </p>
)

/** "Pause all", beside what Athena does. While it is paused the button is in the words that say so (`Paused`). */
export function PauseAll({ projectId }: { projectId: string }) {
  const on = useStore($planningOn)
  const paused = usePause(projectId)
  const { busy, failed, set } = useSetPause(projectId)

  return on && !paused ? (
    <>
      <Button
        className="-my-1 -mr-2 text-label text-primary hover:text-primary"
        disabled={busy}
        onClick={() => void set(true)}
        size="xs"
        type="button"
        variant="ghost"
      >
        {PAUSE_TEXT.pause}
      </Button>
      {failed ? <Failed /> : null}
    </>
  ) : null
}

/** That the project is paused, what that means, and the way on. Nothing while it is not. */
export function Paused({ projectId }: { projectId: string }) {
  const paused = usePause(projectId)
  const { busy, failed, set } = useSetPause(projectId)

  return (
    <div aria-live="polite" className={paused ? undefined : 'sr-only'} data-testid="athena-paused">
      {paused ? (
        <div className="grid justify-items-start gap-2 rounded-xl bg-(--ui-bg-quinary) px-4 py-3">
          <p className="text-body text-(--ui-text-secondary)">
            <span className="font-medium text-foreground">{`${PAUSE_TEXT.paused}.`}</span> {PAUSE_TEXT.what}
          </p>
          <Button disabled={busy} onClick={() => void set(false)} size="sm" type="button" variant="outline">
            {PAUSE_TEXT.go}
          </Button>
          {failed ? <Failed /> : null}
        </div>
      ) : null}
    </div>
  )
}
