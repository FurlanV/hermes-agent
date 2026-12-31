/**
 * F39 slice 04: adding a folder to a project, under the list. The user names a place, Athena looks at it, and only one
 * that was found can be added. What was found is said first: whether it can be written, whether it is a git repository,
 * what it seems to hold (the user can change that) and how many chats will move to the project.
 */

import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { selectDesktopPaths } from '@/lib/desktop-fs'
import { isSubmitEnter } from '@/lib/ime'
import { cn } from '@/lib/utils'

import type { ExpeditionProject } from '../../../electron/athena/expedition-projects'

import { ActionButton } from './location-list'
import { gitWords, HOLDS_WORDS, LOCATION_TEXT, PLACE_WORDS, type PlaceProblem } from './location-words'
import {
  expeditionPlace,
  findOnExpedition,
  type FoundPlace,
  guessHolds,
  type Holds,
  type Looked,
  lookHere,
  lookOnHpc,
  type NewPlace,
  type Place
} from './locations'

export interface AddPlaceProps {
  /** The places there are already. */
  known: readonly { path: string; place: Place }[]
  /** Leaves the dialog this is in, before Settings opens. */
  leave?: () => void
  /** Rejects with the words that say why it was not added. */
  onAdd: (place: NewPlace) => Promise<void> | void
  onDone: () => void
  place: Place
  /** Null: the project is not made yet. */
  projectId: null | string
}

const LABEL = 'text-body text-(--ui-text-secondary)'

/** The last question asked is the one that is answered. */
function useLook() {
  const [looked, setLooked] = useState<Looked | null>(null)
  const [busy, setBusy] = useState(false)
  const asked = useRef(0)

  const forget = () => {
    asked.current += 1
    setBusy(false)
    setLooked(null)
  }

  const ask = async (question: Promise<Looked>) => {
    const mine = ++asked.current

    setBusy(true)

    const answer = await question

    if (mine === asked.current) {
      setBusy(false)
      setLooked(answer)
    }
  }

  useEffect(() => () => void (asked.current += 1), [])

  return { ask, busy, forget, looked, show: setLooked }
}

export function AddPlace(props: AddPlaceProps) {
  const { known, leave, onAdd, onDone, place, projectId } = props
  const look = useLook()
  const [adding, setAdding] = useState(false)
  const [holds, setHolds] = useState<Holds | null>(null)
  const heading = useId()
  const found = look.looked && 'found' in look.looked ? look.looked.found : null
  const problem = look.looked && 'problem' in look.looked ? look.looked.problem : null

  const ask = (question: Promise<Looked>) => {
    setHolds(null)

    void look.ask(
      question.then(answer =>
        'found' in answer && known.some(other => other.place === place && other.path === answer.found.path)
          ? { problem: { text: LOCATION_TEXT.inProject } }
          : answer
      )
    )
  }

  const add = async () => {
    if (!found || adding) {
      return
    }

    setAdding(true)

    try {
      await onAdd({ ...found, holds: holds ?? guessHolds(found.names, found.git !== null) })
      onDone()
    } catch (error) {
      setAdding(false)
      look.show({ problem: { text: error instanceof Error ? error.message : String(error) } })
    }
  }

  return (
    <section
      aria-labelledby={heading}
      className="mt-3 grid gap-3 rounded-xl bg-(--ui-bg-quinary) px-4 pt-3 pb-4"
      data-testid="athena-project-place-add"
      onKeyDown={event => {
        // Escape leaves this part. In an open list, which is not inside it on the page, it closes the list alone.
        if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
          event.stopPropagation()
          onDone()
        }
      }}
    >
      <h3 className="text-body font-medium text-foreground" id={heading}>
        {PLACE_WORDS[place]}
      </h3>
      {place === 'expedition' ? (
        <ChooseProject
          chosen={found?.path ?? null}
          disabled={adding}
          onChoose={project => ask(Promise.resolve({ found: expeditionPlace(project) }))}
          onProblem={text => look.show({ problem: text })}
        />
      ) : (
        <ChoosePath
          busy={look.busy}
          disabled={adding}
          onChange={look.forget}
          onLook={path =>
            ask(
              place === 'hpc'
                ? lookOnHpc(
                    path,
                    known.filter(other => other.place === 'hpc').map(other => other.path)
                  )
                : lookHere(projectId, path)
            )
          }
          place={place}
        />
      )}
      <Answer
        busy={look.busy && place !== 'expedition'}
        found={found}
        holds={holds ?? (found ? guessHolds(found.names, found.git !== null) : 'mixed')}
        leave={leave}
        onHolds={setHolds}
        problem={problem}
      />
      <div className="flex gap-2">
        <Button disabled={!found || adding} onClick={() => void add()} size="sm" type="button">
          {LOCATION_TEXT.addHere}
        </Button>
        <Button disabled={adding} onClick={onDone} size="sm" type="button" variant="ghost">
          {LOCATION_TEXT.cancel}
        </Button>
      </div>
    </section>
  )
}

function Answer({
  busy,
  found,
  holds,
  leave,
  onHolds,
  problem
}: {
  busy: boolean
  found: FoundPlace | null
  holds: Holds
  leave?: () => void
  onHolds: (holds: Holds) => void
  problem: null | PlaceProblem
}) {
  const id = useId()
  const git = found ? gitWords(found.git) : null

  return (
    <>
      {/* Always there, so that what appears in it is read aloud. */}
      <div className="grid gap-0.5 text-label empty:hidden" data-testid="athena-project-place-found" role="status">
        {busy ? <p className="text-(--ui-text-tertiary)">{LOCATION_TEXT.checking}</p> : null}
        {problem && !busy ? <p className="text-(--status-danger)">{problem.text}</p> : null}
        {found && !busy ? (
          <>
            {found.place === 'expedition' ? null : (
              <p className="font-mono break-all text-(--ui-text-secondary)">{found.path}</p>
            )}
            <p className={found.state === 'ok' ? 'text-(--status-success)' : 'text-(--ui-text-secondary)'}>
              {found.state === 'ok' ? LOCATION_TEXT.foundOk : LOCATION_TEXT.foundReadOnly}
            </p>
            {git ? <p className="text-(--ui-text-secondary)">{git}</p> : null}
            {found.chats > 0 ? <p className="text-foreground">{LOCATION_TEXT.chatsMove(found.chats)}</p> : null}
          </>
        ) : null}
      </div>
      {problem?.action && !busy ? (
        <div>
          <ActionButton action={problem.action} leave={leave} />
        </div>
      ) : null}
      {found && !busy ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className={LABEL} htmlFor={id}>
            {LOCATION_TEXT.holds}
          </label>
          <Select onValueChange={value => onHolds(value as Holds)} value={holds}>
            <SelectTrigger className="w-48" id={id} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(HOLDS_WORDS) as Holds[]).map(kind => (
                <SelectItem key={kind} value={kind}>
                  {HOLDS_WORDS[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </>
  )
}

function ChoosePath({
  busy,
  disabled,
  onChange,
  onLook,
  place
}: {
  busy: boolean
  disabled: boolean
  onChange: () => void
  onLook: (path: string) => void
  place: 'hpc' | 'laptop'
}) {
  const id = useId()
  const [path, setPath] = useState('')
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => field.current?.focus(), [])

  const look = () => {
    if (path.trim()) {
      onLook(path.trim())
    }
  }

  const browse = async () => {
    const [picked] = await selectDesktopPaths({
      directories: true,
      multiple: false,
      title: LOCATION_TEXT.pickTitle
    }).catch(() => [])

    if (picked) {
      setPath(picked)
      onLook(picked)
    }
  }

  return (
    <div className="grid gap-1.5">
      <label className={LABEL} htmlFor={id}>
        {LOCATION_TEXT.field[place]}
      </label>
      <div className="flex items-center gap-2">
        <Input
          aria-describedby={place === 'hpc' ? `${id}-hint` : undefined}
          autoComplete="off"
          className="min-w-0 flex-1 font-mono"
          disabled={disabled}
          id={id}
          onChange={event => {
            setPath(event.target.value)
            onChange()
          }}
          onKeyDown={event => {
            if (isSubmitEnter(event)) {
              event.preventDefault()
              look()
            }
          }}
          ref={field}
          spellCheck={false}
          value={path}
        />
        {place === 'laptop' ? (
          <Button disabled={disabled} onClick={() => void browse()} type="button" variant="secondary">
            {LOCATION_TEXT.browse}
          </Button>
        ) : null}
        <Button disabled={disabled || busy || !path.trim()} onClick={look} type="button" variant="secondary">
          {LOCATION_TEXT.check}
        </Button>
      </div>
      {place === 'hpc' ? (
        <p className="text-label text-(--ui-text-tertiary)" id={`${id}-hint`}>
          {LOCATION_TEXT.hpcHint}
        </p>
      ) : null}
    </div>
  )
}

const FIND_DELAY_MS = 300

function ChooseProject({
  chosen,
  disabled,
  onChoose,
  onProblem
}: {
  chosen: null | string
  disabled: boolean
  onChoose: (project: ExpeditionProject) => void
  onProblem: (problem: PlaceProblem) => void
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const [list, setList] = useState<null | { projects: readonly ExpeditionProject[]; truncated: boolean }>(null)
  const tell = useRef(onProblem)
  const field = useRef<HTMLInputElement>(null)

  tell.current = onProblem

  useEffect(() => field.current?.focus(), [])

  useEffect(() => {
    let there = true

    const timer = window.setTimeout(
      () =>
        void findOnExpedition(search.trim()).then(answer => {
          if (!there) {
            return
          }

          if ('problem' in answer) {
            setList({ projects: [], truncated: false })
            tell.current(answer.problem)
          } else {
            setList(answer)
          }
        }),
      search ? FIND_DELAY_MS : 0
    )

    return () => {
      there = false
      window.clearTimeout(timer)
    }
  }, [search])

  return (
    <div className="grid gap-1.5">
      <label className={LABEL} htmlFor={id}>
        {LOCATION_TEXT.expeditionFind}
      </label>
      <Input
        autoComplete="off"
        disabled={disabled}
        id={id}
        onChange={event => setSearch(event.target.value)}
        ref={field}
        spellCheck={false}
        value={search}
      />
      {list === null ? (
        <p className="text-label text-(--ui-text-tertiary)" role="status">
          {LOCATION_TEXT.checking}
        </p>
      ) : (
        <ul aria-label={LOCATION_TEXT.chooseExpedition} className="max-h-48 overflow-y-auto">
          {list.projects.map(project => (
            <li key={project.id}>
              <Button
                aria-pressed={project.id === chosen}
                className={cn('h-auto w-full justify-start gap-2 py-1.5 text-left font-normal', project.id === chosen && 'bg-(--ui-bg-tertiary)')}
                disabled={disabled}
                onClick={() => onChoose(project)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <span className="min-w-0 truncate text-foreground">{project.name}</span>
                {project.owner ? (
                  <span className="shrink-0 text-label text-(--ui-text-tertiary)">{project.owner}</span>
                ) : null}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {list?.projects.length === 0 ? (
        <p className="text-label text-(--ui-text-tertiary)">{LOCATION_TEXT.expeditionNone}</p>
      ) : null}
      {list?.truncated ? (
        <p className="text-label text-(--ui-text-tertiary)">{LOCATION_TEXT.expeditionMore}</p>
      ) : null}
    </div>
  )
}
