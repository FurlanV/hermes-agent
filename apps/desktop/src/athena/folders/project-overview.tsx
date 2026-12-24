/**
 * "Overview" on a project's page (F37 slice 28, its first part): the question, where the work stands, what is decided
 * and what is open. The user writes it, and every chat of the project reads it (overview.ts).
 *
 * All four parts are always there: one with nothing in it says what goes there, and a click on it starts to write.
 * Without row F37d, or with a backend that does not know it, there is no section.
 */

import { useStore } from '@nanostores/react'
import { type KeyboardEvent, useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

import {
  $overviewOn,
  $projectOverviews,
  loadOverview,
  OVERVIEW_PARTS,
  type OverviewPart,
  OverviewRefusal,
  type ProjectOverview,
  saveOverview
} from './overview'
import { Heading, Quiet } from './project-parts'

export const OVERVIEW_TEXT = {
  cancel: 'Cancel',
  edit: 'Edit',
  editLabel: 'Edit the overview',
  empty: {
    decided: 'What is settled, so that no chat asks again',
    now: 'Where the work stands',
    open: 'What still needs an answer',
    question: 'What you want to find out'
  },
  failed: 'The overview could not be saved',
  hint: 'One point on each line. A chat that is open reads the change with your next message.',
  label: { decided: 'Decided', now: 'Now', open: 'Open', question: 'Question' },
  note: 'Every chat in this project reads it',
  refused: {
    overview_too_long: (part: string) => `Not saved. A line in ${part} is over 500 characters: make it shorter.`,
    overview_too_many: (part: string) => `Not saved. ${part} has more than 10 lines: this is a summary.`
  } as Record<string, (part: string) => string>,
  save: 'Save',
  title: 'Overview',
  write: (part: string) => `Write ${part}`
} as const

const ROW = 'grid grid-cols-[5.25rem_minmax(0,1fr)] border-t border-(--ui-stroke-tertiary)'

const asText = (overview: ProjectOverview): Record<OverviewPart, string> =>
  Object.fromEntries(OVERVIEW_PARTS.map(part => [part, overview[part].map(line => line.text).join('\n')])) as Record<
    OverviewPart,
    string
  >

function refusalText(error: unknown): string {
  if (error instanceof OverviewRefusal) {
    const say = OVERVIEW_TEXT.refused[error.reason]

    if (say && error.part) {
      return say(OVERVIEW_TEXT.label[error.part])
    }
  }

  return `${OVERVIEW_TEXT.failed}: ${error instanceof Error ? error.message : String(error)}`
}

function Editor({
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
  const [text, setText] = useState(() => asText(overview))
  const [error, setError] = useState<null | string>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    setError(null)

    try {
      await saveOverview(
        projectId,
        Object.fromEntries(OVERVIEW_PARTS.map(part => [part, text[part].split('\n')])) as Record<OverviewPart, string[]>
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
        <p className="text-label text-(--ui-text-tertiary)">{OVERVIEW_TEXT.hint}</p>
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

function Rows({ onWrite, overview }: { onWrite: (part: OverviewPart) => void; overview: ProjectOverview }) {
  return (
    <dl className="mt-1.75">
      {OVERVIEW_PARTS.map(part => (
        <div className={ROW} key={part}>
          <dt className="py-2 text-body text-(--ui-text-tertiary)">{OVERVIEW_TEXT.label[part]}</dt>
          <dd className="m-0 grid gap-1 py-2 text-body text-foreground">
            {overview[part].length > 0 ? (
              overview[part].map(line => (
                <span className="break-words" key={line.id}>
                  {line.text}
                </span>
              ))
            ) : (
              <button
                aria-label={OVERVIEW_TEXT.write(OVERVIEW_TEXT.label[part])}
                className="-mx-1.5 cursor-text rounded-md px-1.5 text-left text-(--ui-text-tertiary) hover:bg-(--ui-row-hover-background) hover:text-(--ui-text-secondary) focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => onWrite(part)}
                type="button"
              >
                {OVERVIEW_TEXT.empty[part]}
              </button>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function ProjectOverviewSection({ projectId }: { projectId: string }) {
  const on = useStore($overviewOn)
  const overview = useStore($projectOverviews)[projectId]
  const [writing, setWriting] = useState<null | OverviewPart>(null)

  useEffect(() => {
    if (on) {
      void loadOverview(projectId).catch(() => undefined)
    }
  }, [on, projectId])

  if (!on || !overview) {
    return null
  }

  return (
    <section data-testid="athena-project-overview">
      <Heading note={OVERVIEW_TEXT.note} title={OVERVIEW_TEXT.title}>
        {writing ? null : (
          <Quiet label={OVERVIEW_TEXT.editLabel} onClick={() => setWriting('question')}>
            {OVERVIEW_TEXT.edit}
          </Quiet>
        )}
      </Heading>
      {writing ? (
        <Editor first={writing} onDone={() => setWriting(null)} overview={overview} projectId={projectId} />
      ) : (
        <Rows onWrite={setWriting} overview={overview} />
      )}
    </section>
  )
}
