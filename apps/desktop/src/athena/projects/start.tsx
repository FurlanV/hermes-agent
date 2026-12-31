/**
 * The page a project opens on once (F39 slice 15), in place of its name and tabs, while the project has chats or files
 * and never had a brief: what Athena drafted from them, the tickets found in its backlog folder, where work can run and
 * how far Athena may go. It is made of the parts those have elsewhere.
 *
 * - "Looks right" imports the files with a tick and opens the project. Files that were left are said first, on the page.
 * - "Start empty instead" imports nothing and takes away what Athena wrote.
 * - Leaving it any other way changes nothing: it is there again when the project is opened again (start-store.ts).
 * - A part that has nothing to say in this project or for this role is one line, or is not there.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { cn } from '@/lib/utils'

import { PROJECT_LEVELS, type ProjectLevel } from '../../../electron/athena/project-rule-types'
import { $overviewOn, $projectOverviews, OVERVIEW_PARTS, type OverviewPart, pauseOverview } from '../folders/overview'
import { useFreshOverview } from '../folders/overview-fresh'
import { Heading } from '../folders/project-parts'
import { $hpcConnection } from '../managed/hpc-connection'
import { $managedModels } from '../managed/model-policy'

import { BacklogPickList, type BacklogPicks, NotRead, useBacklogPicks } from './backlog-review'
import {
  type BacklogFile,
  type BacklogImported,
  type BacklogLook,
  importBacklog,
  useBacklogFolder
} from './backlog-store'
import { BACKLOG_TEXT, refusalWords } from './backlog-words'
import { COMPUTE_TEXT, LEVEL_WORDS } from './compute-words'
import { chooseLevel, useProjectLevel } from './level'
import { ActionButton, useReach } from './location-list'
import { PLACE_WORDS, placeStatus } from './location-words'
import { modelWords } from './model-words'
import { StartBrief, StartFiles } from './start-brief'
import { finishStart, type StartContents, useFirstDraft } from './start-store'
import { briefState, briefWords, LEVEL_NOTES, SOME_MODEL, START_TEXT, ticketWords } from './start-words'

const RULE = 'mt-1.5 border-t border-(--ui-stroke-tertiary) pt-3'
const NOTE = 'text-label text-pretty text-(--ui-text-secondary)'

function Tickets({
  busy,
  files,
  left,
  look: { error, folder, reload },
  picks
}: {
  busy: boolean
  files: readonly BacklogFile[]
  /** The files the last import left. */
  left: BacklogImported['left']
  look: BacklogLook
  picks: BacklogPicks
}) {
  const [open, setOpen] = useState(false)
  const made = (folder?.rows.length ?? 0) - files.length

  return (
    <section className="min-w-0" data-testid="athena-start-tickets">
      <Heading title={START_TEXT.tickets}>
        {files.length > 0 ? <span className="text-label text-(--ui-text-tertiary)">{files.length}</span> : null}
      </Heading>
      <div className={cn(RULE, 'grid justify-items-start gap-2')}>
        {error && !folder ? (
          <>
            <p className={NOTE} role="alert">
              {BACKLOG_TEXT.failed(error)}
            </p>
            <Button onClick={reload} size="sm" type="button" variant="outline">
              {BACKLOG_TEXT.tryAgain}
            </Button>
          </>
        ) : null}
        {folder && !folder.there ? <p className={NOTE}>{START_TEXT.noFolder}</p> : null}
        {folder?.there && folder.rows.length === 0 ? <p className={NOTE}>{START_TEXT.noFiles}</p> : null}
        {made > 0 ? <p className={NOTE}>{START_TEXT.taken(made)}</p> : null}
        {left.length > 0 ? (
          <ul className="grid gap-0.5 text-label break-words text-(--status-warning)" role="alert">
            {left.map(({ path, why }) => (
              <li key={path}>{BACKLOG_TEXT.left(path, why)}</li>
            ))}
          </ul>
        ) : null}
        {files.length > 0 ? (
          <>
            <p className={NOTE}>{ticketWords(picks.rows, files.length - picks.rows.length)}</p>
            <p className={NOTE}>{START_TEXT.textStays}</p>
            <button
              aria-expanded={open}
              className="flex cursor-pointer items-center gap-1.5 rounded-sm text-label text-primary outline-none focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setOpen(!open)}
              type="button"
            >
              <DisclosureCaret open={open} />
              {START_TEXT.correct}
            </button>
            {open ? (
              <div className="@container/review w-full">
                <BacklogPickList disabled={busy} files={files} picks={picks} />
              </div>
            ) : null}
          </>
        ) : null}
        {folder ? <NotRead folder={folder} /> : null}
      </div>
    </section>
  )
}

/** The HPC and Expedition, as far as this role has them. Nothing for one that has neither. */
function Where() {
  const reach = useReach()
  const { username } = useStore($hpcConnection)

  const places = [
    ...(reach.hpc === 'off' ? [] : (['hpc'] as const)),
    ...(reach.expedition && reach.expedition.baseUrl !== null ? (['expedition'] as const) : [])
  ]

  return places.length > 0 ? (
    <section className="min-w-0" data-testid="athena-start-places">
      <Heading title={START_TEXT.where} />
      <ul className={cn(RULE, 'grid gap-2.5 text-body')}>
        {places.map(place => {
          const { action, look, text } = placeStatus({ place, state: 'ok' }, reach)

          return (
            <li className="flex min-h-6 items-center justify-between gap-3" key={place}>
              <span className="text-foreground">{PLACE_WORDS[place]}</span>
              <span className="flex min-w-0 items-center gap-2 text-label text-(--ui-text-tertiary)">
                <span className="truncate">
                  {place === 'hpc' && look === 'good' && username ? START_TEXT.connectedAs(username) : text}
                </span>
                {action ? <ActionButton action={action} /> : null}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  ) : null
}

function Level({ projectId }: { projectId: string }) {
  const id = useId()
  const { failed, reload, view } = useProjectLevel(projectId)
  const [notSaved, setNotSaved] = useState(false)

  const choose = async (level: ProjectLevel) => {
    setNotSaved(false)
    setNotSaved(!(await chooseLevel(projectId, level)))
  }

  if (!view) {
    return failed ? (
      <div className={cn(NOTE, 'grid justify-items-start gap-2')}>
        <p role="alert">{COMPUTE_TEXT.levelFailed}</p>
        <Button onClick={reload} size="sm" type="button" variant="outline">
          {COMPUTE_TEXT.tryAgain}
        </Button>
      </div>
    ) : null
  }

  return (
    <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0" data-testid="athena-start-level">
      <legend className="p-0 pb-2 text-section text-foreground">{START_TEXT.level}</legend>
      {PROJECT_LEVELS.map(level => {
        const why = view.off[level]

        return (
          <label
            className={cn(
              'flex gap-3 rounded-lg px-3 py-2.5 text-body has-focus-visible:outline-2 has-focus-visible:outline-ring',
              level === view.level
                ? 'bg-(--ui-row-active-background)'
                : why
                  ? null
                  : 'cursor-pointer hover:bg-(--ui-row-hover-background)'
            )}
            key={level}
          >
            <input
              aria-describedby={`${id}-${level}`}
              aria-label={LEVEL_WORDS[level]}
              checked={level === view.level}
              className="mt-0.75 size-3.5 shrink-0 appearance-none rounded-full border border-(--ui-text-tertiary) outline-none checked:border-4 checked:border-primary disabled:opacity-50"
              disabled={why !== undefined}
              name={id}
              onChange={() => void choose(level)}
              type="radio"
            />
            <span className="grid min-w-0">
              <span className={cn('font-medium', why ? 'text-(--ui-text-tertiary)' : 'text-foreground')}>
                {LEVEL_WORDS[level]}
              </span>
              <span
                className={cn('text-label', why ? 'text-(--ui-text-tertiary)' : 'text-(--ui-text-secondary)')}
                id={`${id}-${level}`}
              >
                {why ? START_TEXT.levelOff[why] : LEVEL_NOTES[level]}
              </span>
            </span>
          </label>
        )
      })}
      {notSaved ? (
        <p className="text-label text-(--status-danger)" role="alert">
          {COMPUTE_TEXT.notSaved}
        </p>
      ) : null}
    </fieldset>
  )
}

interface StartPageProps {
  contents: StartContents
  name: string
  onOver: () => void
  projectId: string
}

export function StartPage({ contents, name, onOver, projectId }: StartPageProps) {
  const title = useRef<HTMLHeadingElement>(null)
  const section = useRef<HTMLDivElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const { again, draft, offer, sendFiles } = useFirstDraft(projectId, onOver)
  const models = useStore($managedModels)
  const overviewOn = useStore($overviewOn)
  const overview = useStore($projectOverviews)[projectId]
  const [writing, setWriting] = useState<null | OverviewPart>(null)
  const look = useBacklogFolder(projectId, true)
  const files = look.folder?.rows.filter(({ item }) => item === null) ?? []
  const picks = useBacklogPicks(files)
  const [left, setLeft] = useState<BacklogImported['left']>([])
  const [busy, setBusy] = useState<'empty' | 'open' | null>(null)
  const [failure, setFailure] = useState<null | string>(null)

  const hasBrief = overviewOn && draft?.on !== false
  const lines = overview ? OVERVIEW_PARTS.reduce((sum, part) => sum + overview[part].length, 0) : 0
  const state = briefState(draft, lines)

  useFreshOverview({
    on: hasBrief,
    projectId,
    section,
    working: state === 'reading' || draft?.file_draft?.state === 'reading',
    writing: writing !== null
  })

  // The page takes the place of the one before it.
  useEffect(() => title.current?.focus(), [])

  const write = (part: null | OverviewPart) => {
    setWriting(part)

    if (part === null) {
      // The field that had the focus is gone.
      requestAnimationFrame(() => edit.current?.focus())
    }
  }

  const finish = async (empty: boolean) => {
    setBusy(empty ? 'empty' : 'open')
    setFailure(null)
    setLeft([])

    try {
      if (!empty && picks.rows.length > 0) {
        const answer = await importBacklog(projectId, picks.rows)

        if (answer.left.length > 0) {
          // The user looks at those again, and presses again.
          setLeft(answer.left)
          look.reload()
          setBusy(null)

          return
        }
      }

      await finishStart(projectId, empty)
      onOver()
    } catch (error) {
      setFailure(START_TEXT.notDone(refusalWords(error)))
      setBusy(null)
    }
  }

  // Before the folder was read nobody knows what would be imported.
  const known = look.folder !== null || look.error !== null

  return (
    <div
      className="@container/project h-full overflow-y-auto pt-[calc(var(--titlebar-height)+0.125rem)] [scrollbar-gutter:stable]"
      data-testid="athena-project-start"
      ref={section}
    >
      <div className="mx-auto flex min-h-full w-full max-w-320 flex-col gap-6 ps-8 pe-6 *:min-w-0">
        <header className="grid max-w-[44rem] justify-items-start gap-1.5">
          <h1 className="text-page-title break-words text-foreground outline-none" ref={title} tabIndex={-1}>
            {hasBrief && lines > 0 ? START_TEXT.title(name) : START_TEXT.titleEmpty(name)}
          </h1>
          {hasBrief ? (
            <p className="text-body text-pretty text-(--ui-text-secondary)" role="status">
              {briefWords(draft, lines, contents, id => modelWords(models, id) ?? SOME_MODEL)}
            </p>
          ) : null}
          {hasBrief && state === 'failed' ? (
            <Button className="mt-1" onClick={again} size="sm" type="button" variant="outline">
              {START_TEXT.tryAgain}
            </Button>
          ) : null}
          {hasBrief && state === 'paused' ? (
            <Button
              className="mt-1"
              onClick={() => void pauseOverview(projectId, false).then(again, again)}
              size="sm"
              type="button"
              variant="outline"
            >
              {START_TEXT.resume}
            </Button>
          ) : null}
        </header>
        <div
          className={cn(
            'grid items-start gap-x-12 gap-y-7',
            hasBrief ? '@min-[48rem]/project:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : 'max-w-[44rem]'
          )}
        >
          {hasBrief && overview ? (
            <StartBrief
              edit={edit}
              files={draft ? <StartFiles draft={draft} offer={offer} onSend={sendFiles} /> : null}
              onWrite={write}
              overview={overview}
              projectId={projectId}
              writing={writing}
            />
          ) : hasBrief ? (
            <div />
          ) : null}
          <div className="grid min-w-0 gap-7">
            <Tickets busy={busy !== null} files={files} left={left} look={look} picks={picks} />
            <Where />
            <Level projectId={projectId} />
          </div>
        </div>
        {/* Always in sight: the files can be longer than the page. */}
        <div className="sticky bottom-0 mt-auto grid gap-2 bg-(--ui-chat-surface-background) pt-3 pb-7">
          {failure ? (
            <p className="text-label break-words text-(--status-danger)" role="alert">
              {failure}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={busy !== null || writing !== null || !known}
              onClick={() => void finish(false)}
              type="button"
            >
              {busy === 'open' ? START_TEXT.opening : START_TEXT.open}
            </Button>
            <Button
              disabled={busy !== null || writing !== null}
              onClick={() => void finish(true)}
              type="button"
              variant="ghost"
            >
              {START_TEXT.empty}
            </Button>
            {writing ? <span className="text-label text-(--ui-text-tertiary)">{START_TEXT.editFirst}</span> : null}
          </div>
        </div>
      </div>
    </div>
  )
}
