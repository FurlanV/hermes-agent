/**
 * A project's Backlog tab (F39 slice 07): its tickets in the plugin's groups, and the files of its `backlog` folder that
 * can become tickets. Files that nobody has looked at yet are shown for review first (backlog-review.tsx); later ones
 * wait behind a line at the top. Nothing is imported and no ticket changes by itself.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { cn } from '@/lib/utils'

import { EmptyPart } from '../folders/project-parts'
import { JobStateMark } from '../managed/job-state-mark'

import { AddTicketDialog } from './add-ticket'
import { BACKLOG_TAB } from './address'
import { Added, AddToBoard, AskToRank, ProposedOrder } from './backlog-board'
import { BacklogReview, NotRead } from './backlog-review'
import { type BacklogImported, useBacklogFolder } from './backlog-store'
import { BACKLOG_GROUPS, BACKLOG_TEXT, GROUP_NAMES, GROUP_NOTES, groupLine } from './backlog-words'
import { $planningOn, $projectBoardOn, $suggestionsOn } from './gate'
import type { LeftTicket } from './needs-you'
import { PlanActions, somePlan } from './plan-part'
import { SendsNote } from './plan-sent'
import { PLAN_TEXT, planLine } from './plan-words'
import { useProjectWork } from './store'
import { WithSuggestions } from './suggestions'
import type { ProjectTabProps } from './tabs'
import { ticketState } from './words'
import type { WorkItem } from './work-types'

/** The id of the words that say where "Plan this" sends. */
const SENDS_NOTE = 'athena-backlog-sends'

function TicketRow({
  action,
  item,
  news,
  onOpen,
  onSlices,
  slices
}: {
  action?: ReactNode
  item: WorkItem
  news: boolean
  onOpen: () => void
  onSlices: () => void
  /** The slices of its plan are shown. */
  slices: boolean
}) {
  const id = useId()
  const row = useRef<HTMLLIElement>(null)
  /** Its id, once the user pressed something in this row. */
  const clicked = useRef(new Set<string>())
  const planning = useStore($planningOn)
  const line = groupLine(item)
  const plan = planLine(item)
  const state = item.group === 'in_work' ? ticketState(item) : null
  const parts = item.plan?.slices ?? []

  // "Plan this" and Stop take each other's place: the focus stays with the ticket.
  useEffect(() => {
    if (clicked.current.size > 0 && document.activeElement === document.body) {
      row.current?.querySelector<HTMLElement>('[data-ticket]')?.focus()
    }

    clicked.current.clear()
  }, [item.rev])

  return (
    <li
      className={cn(
        'flex items-center gap-2 border-b border-(--ui-stroke-tertiary)',
        (planning || item.plan) && 'flex-wrap gap-y-0 *:data-[ticket]:basis-40'
      )}
      onClickCapture={() => clicked.current.add(item.id)}
      ref={row}
    >
      {parts.length > 0 ? (
        <button
          aria-controls={slices ? id : undefined}
          aria-expanded={slices}
          aria-label={PLAN_TEXT.slicesOf(item.title)}
          className="-mx-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--ui-text-tertiary) outline-none hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onClick={onSlices}
          type="button"
        >
          <DisclosureCaret open={slices} />
        </button>
      ) : null}
      <button
        className="-mx-2 grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-4 rounded-md px-2 py-2.5 text-left text-body outline-none hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        data-testid="athena-backlog-ticket"
        data-ticket={item.id}
        onClick={onOpen}
        type="button"
      >
        <span className="font-medium break-words text-foreground">{item.title}</span>
        {item.ref ? <span className="text-label text-(--ui-text-tertiary)">{item.ref}</span> : null}
        {line || plan || state || news ? (
          <span className="col-span-full mt-0.5 grid gap-0.5 text-label break-words text-(--ui-text-secondary)">
            {line ? <span>{line}</span> : null}
            {plan ? <span data-testid="athena-backlog-plan">{plan}</span> : null}
            {state ? <JobStateMark look={state.look} text={state.text} /> : null}
            {news ? <span className="text-(--status-warning)">{BACKLOG_TEXT.fileNews}</span> : null}
          </span>
        ) : null}
      </button>
      <div className="my-1.5 flex max-w-full flex-wrap items-center gap-2 empty:hidden">
        <PlanActions item={item} note={SENDS_NOTE} />
        {action}
      </div>
      {slices && parts.length > 0 ? (
        <ol className="grid basis-full gap-1.5 pb-3 pl-6 text-label text-(--ui-text-secondary)" id={id}>
          {parts.map(({ position, shows, title }) => (
            <li className="break-words" key={position}>
              {`${position}. `}
              <span className="font-medium text-foreground">{title}</span>
              {` · ${shows}`}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  )
}

/** A group with its note. `closed`: only its name and number, until it is opened. */
function Group({
  action,
  children,
  closed = false,
  count,
  name,
  note
}: {
  action?: ReactNode
  children: ReactNode
  closed?: boolean
  count: number
  name: string
  note?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(!closed)

  return (
    <section aria-labelledby={id}>
      <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4 border-b border-(--ui-stroke-tertiary) pb-2">
        <h2 className="text-section text-foreground" id={id}>
          {closed ? (
            <button
              aria-expanded={open}
              className="flex cursor-pointer items-center gap-1.5 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setOpen(!open)}
              type="button"
            >
              <DisclosureCaret open={open} />
              {name}
              <span className="font-normal text-(--ui-text-tertiary)">{count}</span>
            </button>
          ) : (
            name
          )}
        </h2>
        {note ? <span className="text-label text-(--ui-text-tertiary)">{note}</span> : null}
        {action}
      </div>
      {open ? children : null}
    </section>
  )
}

/** Its plan is written, or waits for the user: the ticket goes on the board once that is over. */
const isPlanned = ({ status }: WorkItem): boolean => status === 'planning' || status === 'plan_review'

function Groups({
  items,
  news,
  onOpen,
  path,
  projectId
}: {
  items: readonly WorkItem[]
  news: ReadonlySet<string>
  onOpen: (id: string) => void
  /** The project's folder; null while it is not known. */
  path: null | string
  projectId: string
}) {
  const board = useStore($projectBoardOn)
  const [added, setAdded] = useState<null | string>(null)
  const [failure, setFailure] = useState<null | string>(null)
  /** The ticket whose slices are shown: one at a time. */
  const [opened, setOpened] = useState<null | string>(null)
  const top = useRef<HTMLDivElement>(null)
  const rows = (group: WorkItem['group']) => items.filter(item => item.group === group)

  const list = (group: readonly WorkItem[]) => (
    <ul>
      {group.map(item => (
        <TicketRow
          action={
            board && (item.group === 'ready' || item.group === 'blocked') && !isPlanned(item) ? (
              <AddToBoard
                item={item}
                onAdded={() => {
                  setFailure(null)
                  setAdded(item.id)
                  // Its button is gone with its row.
                  top.current?.focus()
                }}
                onFailure={setFailure}
              />
            ) : undefined
          }
          item={item}
          key={item.id}
          news={news.has(item.id)}
          onOpen={() => onOpen(item.id)}
          onSlices={() => setOpened(opened === item.id ? null : item.id)}
          slices={opened === item.id}
        />
      ))}
    </ul>
  )

  // The board has them.
  const inWork = board ? [] : rows('in_work')

  return (
    <>
      {board ? (
        <div className="grid gap-3 outline-none empty:hidden" ref={top} tabIndex={-1}>
          <div className="empty:hidden" role="status">
            {added ? <Added item={items.find(({ id }) => id === added)} /> : null}
          </div>
          {failure ? (
            <p className="text-body break-words text-(--status-danger)" role="alert">
              {failure}
            </p>
          ) : null}
          <ProposedOrder items={items} onAnswered={() => top.current?.focus()} projectId={projectId} />
        </div>
      ) : null}
      {inWork.length > 0 ? (
        <Group count={inWork.length} name={BACKLOG_TEXT.inWork}>
          {list(inWork)}
        </Group>
      ) : null}
      {BACKLOG_GROUPS.map(group => {
        const found = rows(group)

        return found.length > 0 || group === 'ready' ? (
          <Group
            action={board && group === 'ready' && found.length > 1 && path ? <AskToRank path={path} /> : undefined}
            closed={group === 'done'} count={found.length} key={group} name={GROUP_NAMES[group]} note={GROUP_NOTES[group]}>
            {group === 'ready' && somePlan(found) ? (
              <div className="pt-2.5 empty:hidden">
                <SendsNote id={SENDS_NOTE} />
              </div>
            ) : null}
            {found.length > 0 ? (
              list(found)
            ) : (
              <p className="py-2.5 text-body text-(--ui-text-secondary)">{BACKLOG_TEXT.noneReady}</p>
            )}
          </Group>
        ) : null
      })}
    </>
  )
}

/** What the import did: how many tickets it made, and each file it left. */
function Imported({ answer }: { answer: BacklogImported }) {
  return (
    <div className="grid gap-1 text-body text-(--ui-text-secondary)" data-testid="athena-backlog-imported">
      <p>{BACKLOG_TEXT.imported(answer.imported.length)}</p>
      {answer.left.length > 0 ? (
        <ul className="grid gap-0.5 text-label break-words text-(--status-warning)">
          {answer.left.map(({ path, why }) => (
            <li key={path}>{BACKLOG_TEXT.left(path, why)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
      <p role="alert">{BACKLOG_TEXT.failed(message)}</p>
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        {BACKLOG_TEXT.tryAgain}
      </Button>
    </div>
  )
}

export function BacklogTab({ projectId, view }: ProjectTabProps) {
  const [, setParams] = useSearchParams()
  const left = (useLocation().state as LeftTicket | null)?.ticket
  const work = useProjectWork(projectId)
  const suggesting = useStore($suggestionsOn)
  const look = useBacklogFolder(projectId, work.on)
  const [adding, setAdding] = useState(false)
  /** The user opened or closed the review; null while they did neither. */
  const [reviewing, setReviewing] = useState<boolean | null>(null)
  const [imported, setImported] = useState<BacklogImported | null>(null)
  const page = useRef<HTMLDivElement>(null)
  const { folder } = look
  const items = work.items?.filter(item => item.kind === 'ticket' && item.group)
  const loaded = Boolean(items && (folder || look.error))

  // The ticket the user comes from.
  useEffect(() => {
    if (loaded && left) {
      page.current?.querySelector<HTMLElement>(`[data-ticket="${CSS.escape(left)}"]`)?.focus()
    }
  }, [left, loaded])

  // The Import or Not now button is gone.
  useEffect(() => {
    if (reviewing === false) {
      page.current?.focus()
    }
  }, [reviewing])

  if (!work.on) {
    return <p className="text-body text-(--ui-text-secondary)">{BACKLOG_TEXT.off}</p>
  }

  if (!items || !(folder || look.error)) {
    return work.error ? <Failure message={work.error} onRetry={work.reload} /> : null
  }

  const files = folder?.rows ?? []
  const taken = new Set(items.map(({ file }) => file))
  // The tickets are known before the folder is read again.
  const fresh = files.filter(({ item, path }) => !item && !taken.has(path))
  const news = new Set(files.flatMap(({ item }) => (item && item.says.length > 0 ? [item.id] : [])))
  // Nobody has looked at this folder yet.
  const first = fresh.length > 0 && fresh.length === files.length
  const open = (item: string) => setParams({ id: projectId, item, tab: BACKLOG_TAB })

  if (folder && fresh.length > 0 && (reviewing ?? first)) {
    return (
      <BacklogReview
        files={fresh}
        folder={folder}
        onClose={() => setReviewing(false)}
        onImported={answer => {
          setImported(answer)
          setReviewing(false)
          look.reload()
        }}
        projectId={projectId}
      />
    )
  }

  const top = (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="grid min-w-0 flex-1 gap-2" role="status">
        {imported ? <Imported answer={imported} /> : null}
        {folder && fresh.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-body text-(--ui-text-secondary)">{BACKLOG_TEXT.notTickets(fresh.length, folder.folder)}</p>
            <Button onClick={() => setReviewing(true)} size="xs" type="button" variant="outline">
              {BACKLOG_TEXT.look}
            </Button>
          </div>
        ) : null}
        {folder ? <NotRead folder={folder} /> : null}
      </div>
      <Button onClick={() => setAdding(true)} size="sm" type="button" variant="outline">
        {BACKLOG_TEXT.add}
      </Button>
    </div>
  )

  const list = (
    <>
      {look.error ? <Failure message={look.error} onRetry={look.reload} /> : null}
      {items.length > 0 ? (
        <Groups items={items} news={news} onOpen={open} path={view?.folder.path ?? null} projectId={projectId} />
      ) : fresh.length === 0 && folder ? (
        <EmptyPart title={BACKLOG_TEXT.empty}>{BACKLOG_TEXT.emptyHint(folder.folder)}</EmptyPart>
      ) : null}
      {adding ? (
        <AddTicketDialog items={items} onAdded={item => open(item.id)} onClose={() => setAdding(false)} projectId={projectId} />
      ) : null}
    </>
  )

  return (
    <div
      className={suggesting ? 'outline-none' : 'grid max-w-3xl gap-6 outline-none'}
      data-testid="athena-backlog"
      ref={page}
      tabIndex={-1}
    >
      {suggesting ? (
        <WithSuggestions items={work.items ?? []} top={top}>
          {list}
        </WithSuggestions>
      ) : (
        <>
          {top}
          {list}
        </>
      )}
    </div>
  )
}
