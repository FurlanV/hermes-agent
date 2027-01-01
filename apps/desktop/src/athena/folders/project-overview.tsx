/**
 * "Overview" on a project's page (F37 slice 28): the question, where the work stands, what is decided and what is open.
 * The user writes in it, and Athena does from the project's chats when the administrator chose a model for that. Every
 * chat of the project reads it (overview.ts).
 *
 * - All four parts are always there: one with nothing in it says what goes there, and a click on it starts to write.
 * - After a line: where it comes from (overview-sources.tsx). Under a line of the user's: what Athena suggests for it,
 *   as Athena never changes such a line.
 * - The heading says what Athena did last. A click on that marks the changed lines and shows the removed ones. Nothing
 *   else tells the user of an update.
 *
 * Without row F37d, or with a backend that does not know it, there is no section.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import {
  $overviewOn,
  $projectOverviews,
  answerSuggestion,
  OVERVIEW_PARTS,
  type OverviewLine,
  type OverviewPart,
  OverviewRefusal,
  type OverviewSuggestion,
  pauseOverview,
  type ProjectOverview,
  refreshOverview,
  undoOverview
} from './overview'
import { OverviewEditor } from './overview-editor'
import { useFreshOverview } from './overview-fresh'
import { LineSources, PlaceMark, QUIET_LINK } from './overview-sources'
import { OVERVIEW_TEXT, updatedWords } from './overview-text'
import { Heading, Quiet } from './project-parts'

export { OVERVIEW_TEXT }

const ROW = 'grid grid-cols-[5.25rem_minmax(0,1fr)] border-t border-(--ui-stroke-tertiary)'
const TERM = 'py-2 text-body text-(--ui-text-tertiary)'
/** The same four parts side by side, as many as fit: the brief under a page's other work (F39 slice 06). */
const BRIEF = 'mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-x-6 gap-y-4'
const BRIEF_TERM = 'text-label text-(--ui-text-tertiary)'
const BRIEF_LINES = 'm-0 mt-0.5 grid grid-cols-[minmax(0,1fr)] gap-1 text-body text-(--ui-text-secondary)'

const LINES = 'm-0 grid grid-cols-[minmax(0,1fr)] gap-1 py-2 text-body text-foreground'

const failureText = (error: unknown): string =>
  error instanceof OverviewRefusal && error.reason === 'overview_not_last'
    ? OVERVIEW_TEXT.notLast
    : `${OVERVIEW_TEXT.notDone}: ${error instanceof Error ? error.message : String(error)}`

/** What the heading says beside "Overview". */
function Note({
  marking,
  onMark,
  onResume,
  overview
}: {
  marking: boolean
  onMark: () => void
  onResume: () => void
  overview: ProjectOverview
}) {
  const { update, writer } = overview
  const paused = writer.state === 'paused'

  // While the changes are shown the sentence stays: it is the way to hide them.
  if (writer.working && !paused && !marking) {
    return <span>{OVERVIEW_TEXT.working}</span>
  }

  return (
    <>
      {update ? (
        <Tip label={marking ? OVERVIEW_TEXT.hideChanges : OVERVIEW_TEXT.showChanges}>
          <button
            aria-pressed={marking}
            className={cn(QUIET_LINK, 'text-left', marking && 'text-foreground underline')}
            onClick={onMark}
            type="button"
          >
            {updatedWords(update)}
          </button>
        </Tip>
      ) : null}
      {paused ? (
        <span className="flex gap-x-2">
          {OVERVIEW_TEXT.paused}
          <button
            aria-label={OVERVIEW_TEXT.menuResume}
            className={cn(QUIET_LINK, 'font-medium text-(--ui-text-secondary)')}
            onClick={onResume}
            type="button"
          >
            {OVERVIEW_TEXT.resume}
          </button>
        </span>
      ) : update ? null : (
        <span>
          {writer.state === 'on'
            ? OVERVIEW_TEXT.keeps
            : writer.state === 'waiting'
              ? OVERVIEW_TEXT.waiting
              : OVERVIEW_TEXT.note}
        </span>
      )}
    </>
  )
}

function Suggestion({
  folder,
  line,
  onAnswer,
  part,
  suggestion
}: {
  folder: null | string
  line: OverviewLine
  onAnswer: (accept: boolean) => void
  part: OverviewPart
  suggestion: OverviewSuggestion
}) {
  return (
    <div className="mt-0.5 rounded-lg bg-(--ui-bg-quinary) px-3 py-2" data-slot="athena-overview-suggestion">
      <p className="break-words text-(--ui-text-secondary)">
        {suggestion.kind === 'remove' ? (
          OVERVIEW_TEXT.remove[part]
        ) : (
          <>
            {OVERVIEW_TEXT.suggests} <span className="text-foreground">{suggestion.text}</span>
          </>
        )}{' '}
        <LineSources folder={folder} sources={suggestion.sources} /> <PlaceMark places={suggestion.places} />
      </p>
      <div className="mt-0.5 -ml-2 flex">
        <Button
          aria-label={OVERVIEW_TEXT.acceptLabel(line.text)}
          className="text-label text-primary hover:text-primary"
          onClick={() => onAnswer(true)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {OVERVIEW_TEXT.accept}
        </Button>
        <Button
          aria-label={OVERVIEW_TEXT.dismissLabel(line.text)}
          className="text-label font-normal"
          onClick={() => onAnswer(false)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {OVERVIEW_TEXT.dismiss}
        </Button>
      </div>
    </div>
  )
}

function Rows({
  brief,
  marking,
  onAnswer,
  onWrite,
  overview
}: {
  brief: boolean
  marking: boolean
  onAnswer: (suggestion: number, accept: boolean) => void
  onWrite: (part: OverviewPart) => void
  overview: ProjectOverview
}) {
  const { folder, update } = overview

  return (
    <dl className={brief ? BRIEF : 'mt-1.75'}>
      {OVERVIEW_PARTS.map(part => (
        <div className={brief ? undefined : ROW} key={part}>
          <dt className={brief ? BRIEF_TERM : TERM}>{OVERVIEW_TEXT.label[part]}</dt>
          <dd className={brief ? BRIEF_LINES : LINES}>
            {overview[part].length > 0 ? (
              overview[part].map(line => (
                <div key={line.id}>
                  <p
                    className={cn(
                      'break-words',
                      marking && line.changed && '-mx-1.5 rounded-md bg-(--status-info-soft) px-1.5'
                    )}
                  >
                    {line.text} <LineSources folder={folder} sources={line.sources} />{' '}
                    <PlaceMark places={line.places} />{' '}
                    {marking && line.changed ? (
                      <span className="ms-0.5 text-small-print font-medium text-(--status-info)">
                        {OVERVIEW_TEXT.changed}
                      </span>
                    ) : null}
                  </p>
                  {line.suggestion ? (
                    <Suggestion
                      folder={folder}
                      line={line}
                      onAnswer={accept => onAnswer(line.suggestion!.id, accept)}
                      part={part}
                      suggestion={line.suggestion}
                    />
                  ) : null}
                </div>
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
      {marking && update && update.removed.length > 0 ? (
        <div className={brief ? undefined : ROW}>
          <dt className={brief ? BRIEF_TERM : TERM}>{OVERVIEW_TEXT.removed}</dt>
          <dd className={brief ? BRIEF_LINES : LINES}>
            {update.removed.map((line, at) => (
              <del className="break-words text-(--ui-text-tertiary)" key={at}>
                {line}
              </del>
            ))}
          </dd>
        </div>
      ) : null}
    </dl>
  )
}

/** `brief`: its four parts side by side, under this name, on a page that is itself called Overview. */
export function ProjectOverviewSection({
  brief,
  projectId
}: {
  brief?: { edit: string; title: string }
  projectId: string
}) {
  const on = useStore($overviewOn)
  const overview = useStore($projectOverviews)[projectId]
  const [writing, setWriting] = useState<null | OverviewPart>(null)
  /** The update whose changes are shown. */
  const [marked, setMarked] = useState<null | number>(null)
  const [failure, setFailure] = useState<null | string>(null)
  /** How many things the user did here: what was clicked may be gone after one. */
  const [done, setDone] = useState(0)
  const section = useRef<HTMLElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const busy = useRef(false)

  useFreshOverview({
    on,
    projectId,
    section,
    working: overview?.writer.working ?? false,
    writing: writing !== null
  })

  // The focus goes to the button that is always there when the one that had it is gone.
  useEffect(() => {
    if (done > 0 && document.activeElement === document.body) {
      edit.current?.focus()
    }
  }, [done])

  if (!on || !overview) {
    return null
  }

  const { update, writer } = overview
  const marking = update !== null && update.id === marked

  /** One at a time: a second click on what is being done does nothing. */
  const run = async (call: () => Promise<unknown>) => {
    if (busy.current) {
      return
    }

    busy.current = true
    setFailure(null)

    try {
      await call()
    } catch (error) {
      setFailure(failureText(error))
      // It may have failed because the overview is not what the page shows.
      void refreshOverview(projectId).catch(() => undefined)
    }

    busy.current = false
    setDone(count => count + 1)
  }

  const stopWriting = () => {
    setWriting(null)
    setDone(count => count + 1)
  }

  return (
    <section data-testid="athena-project-overview" ref={section}>
      <Heading
        note={
          writing ? (
            OVERVIEW_TEXT.note
          ) : (
            <Note
              marking={marking}
              onMark={() => setMarked(marking ? null : update!.id)}
              onResume={() => void run(() => pauseOverview(projectId, false))}
              overview={overview}
            />
          )
        }
        title={brief?.title ?? OVERVIEW_TEXT.title}
      >
        {writing ? null : (
          <div className="flex shrink-0 items-center gap-1.5">
            {update ? (
              <Quiet label={OVERVIEW_TEXT.undoLabel} onClick={() => void run(() => undoOverview(projectId, update.id))}>
                {OVERVIEW_TEXT.undo}
              </Quiet>
            ) : null}
            <Quiet label={brief?.edit ?? OVERVIEW_TEXT.editLabel} onClick={() => setWriting('question')} ref={edit}>
              {OVERVIEW_TEXT.edit}
            </Quiet>
          </div>
        )}
      </Heading>
      {failure && !writing ? (
        <p className="mt-1 text-label text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
      {writing ? (
        <OverviewEditor first={writing} onDone={stopWriting} overview={overview} projectId={projectId} />
      ) : (
        <Rows
          brief={brief !== undefined}
          marking={marking}
          onAnswer={(suggestion, accept) => void run(() => answerSuggestion(projectId, suggestion, accept))}
          onWrite={setWriting}
          overview={overview}
        />
      )}
      {writer.left_out > 0 && !writing ? (
        <p className="border-t border-(--ui-stroke-tertiary) pt-2 text-label text-(--ui-text-tertiary)">
          {OVERVIEW_TEXT.leftOut(writer.left_out)}
        </p>
      ) : null}
    </section>
  )
}
