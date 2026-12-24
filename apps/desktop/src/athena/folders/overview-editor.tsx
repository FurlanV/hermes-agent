/**
 * Editing a project's overview (F37 slice 28): plain text for each part, a point on each line. What is sent says which
 * line each one was and what the editor opened with (overview-lines.ts), so a line Athena writes meanwhile is not lost
 * and a line that was not touched keeps its owner and its sources.
 */

import { type KeyboardEvent, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

import { OVERVIEW_PARTS, type OverviewPart, OverviewRefusal, type ProjectOverview, saveOverview } from './overview'
import { matchLines } from './overview-lines'
import { OVERVIEW_TEXT } from './overview-text'

const byPart = <T,>(value: (part: OverviewPart) => T) =>
  Object.fromEntries(OVERVIEW_PARTS.map(part => [part, value(part)])) as Record<OverviewPart, T>

function refusalText(error: unknown): string {
  if (error instanceof OverviewRefusal) {
    const say = OVERVIEW_TEXT.refused[error.reason]

    if (say && error.part) {
      return say(OVERVIEW_TEXT.label[error.part])
    }
  }

  return `${OVERVIEW_TEXT.failed}: ${error instanceof Error ? error.message : String(error)}`
}

export function OverviewEditor({
  first,
  onDone,
  overview,
  projectId
}: {
  /** The part that was clicked. */
  first: OverviewPart
  onDone: () => void
  overview: ProjectOverview
  projectId: string
}) {
  const id = useId()
  // As it was when the editor opened, whatever happens to it since.
  const [opened] = useState(overview)
  const [text, setText] = useState(() => byPart(part => opened[part].map(line => line.text).join('\n')))
  const [error, setError] = useState<null | string>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    setError(null)

    try {
      await saveOverview(
        projectId,
        byPart(part => matchLines(opened[part], text[part])),
        OVERVIEW_PARTS.flatMap(part => opened[part].map(line => ({ id: line.id, text: line.text })))
      )
      onDone()
    } catch (failure) {
      setError(refusalText(failure))
      setBusy(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !busy) {
      event.preventDefault()
      void save()
    }
  }

  return (
    <div className="mt-2 grid gap-2" onKeyDown={onKeyDown}>
      {OVERVIEW_PARTS.map(part => (
        <div className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-start" key={part}>
          <label className="pt-1.75 text-body text-(--ui-text-tertiary)" htmlFor={`${id}-${part}`}>
            {OVERVIEW_TEXT.label[part]}
          </label>
          <Textarea
            // The part was clicked to write in it.
            autoFocus={part === first}
            className="field-sizing-content min-h-9 resize-none"
            disabled={busy}
            id={`${id}-${part}`}
            onChange={event => {
              const { value } = event.target

              setText(now => ({ ...now, [part]: value }))
              setError(null)
            }}
            placeholder={OVERVIEW_TEXT.empty[part]}
            rows={1}
            spellCheck
            value={text[part]}
          />
        </div>
      ))}
      <div className="grid gap-2 ps-21">
        <p className="text-label text-(--ui-text-tertiary)">
          {OVERVIEW_TEXT.hint}
          {opened.writer.state === 'off' ? null : ` ${OVERVIEW_TEXT.yours}`}
        </p>
        {error ? (
          <p className="text-label text-(--status-danger)" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex gap-1.5">
          <Button disabled={busy} onClick={() => void save()} size="sm">
            {OVERVIEW_TEXT.save}
          </Button>
          <Button onClick={onDone} size="sm" variant="ghost">
            {OVERVIEW_TEXT.cancel}
          </Button>
        </div>
      </div>
    </div>
  )
}
