/**
 * "Connected to" on a ticket's page (F39 slice 07): what it waits for, what waits for it, where it came from and its
 * file. A ticket it waits for is out of the way once it is done; anything else when the user says so here.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { sessionTitle } from '@/lib/chat-runtime'
import { $sessions } from '@/store/session'

import { openHpcJobChat } from '../managed/hpc-jobs-section'

import { linkTicket, type TicketText } from './backlog-store'
import { CONNECTED_TEXT, fileStateWords, FORM_TEXT, named, refusalWords, unblockedWords } from './backlog-words'
import { Part } from './story'
import { TicketFormDialog } from './ticket-form'
import { type Wait, waitProblem, WaitsForField } from './waits-for'
import type { WorkItem, WorkWait } from './work-types'

function Row({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="grid gap-x-6 gap-y-0.5 border-b border-(--ui-stroke-tertiary) py-2.5 text-body @min-[20rem]/connected:grid-cols-[auto_minmax(0,1fr)]">
      <dt className="text-(--ui-text-tertiary)">{label}</dt>
      <dd className="m-0 grid min-w-0 gap-1 break-words text-foreground @min-[20rem]/connected:justify-items-end @min-[20rem]/connected:text-right">
        {children}
      </dd>
    </div>
  )
}

function Link({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button
      className="max-w-full cursor-pointer rounded-sm text-left break-words text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring @min-[20rem]/connected:text-right"
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  )
}

/** One thing that is in the way. */
function Blocker({ item, onOpen, wait }: { item: WorkItem; onOpen: (id: string) => void; wait: WorkWait }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)

  const clear = async () => {
    setBusy(true)
    setFailure(null)

    try {
      await linkTicket(item, { clear: wait.id })
    } catch (error) {
      setFailure(refusalWords(error))
      setBusy(false)
    }
  }

  const name = named({ ref: wait.ref, title: wait.text })

  return (
    <div className="grid min-w-0 gap-0.5 @min-[20rem]/connected:justify-items-end">
      {wait.item_id ? <Link onClick={() => onOpen(wait.item_id!)}>{name}</Link> : <span>{name}</span>}
      <Button
        aria-label={CONNECTED_TEXT.clearOf(name)}
        className="-mx-2 justify-self-start text-label font-normal text-(--ui-text-tertiary) hover:text-foreground @min-[20rem]/connected:justify-self-end"
        disabled={busy}
        onClick={() => void clear()}
        size="xs"
        type="button"
        variant="ghost"
      >
        {CONNECTED_TEXT.clear}
      </Button>
      {failure ? (
        <p className="text-label text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
    </div>
  )
}

function WaitDialog({ item, items, onClose }: { item: WorkItem; items: readonly WorkItem[]; onClose: () => void }) {
  const [wait, setWait] = useState<Wait>({ outside: '' })
  const [checked, setChecked] = useState(false)
  const known = new Set(item.waits_for.map(({ item_id }) => item_id))

  return (
    <TicketFormDialog
      onClose={onClose}
      onSubmit={() => {
        setChecked(true)

        return waitProblem(wait) ? null : wait ? linkTicket(item, wait) : Promise.resolve()
      }}
      submit={FORM_TEXT.save}
      title={CONNECTED_TEXT.addWaitTitle}
    >
      {busy => (
        <WaitsForField
          disabled={busy}
          items={items.filter(({ id }) => id !== item.id && !known.has(id))}
          label={FORM_TEXT.waitsFor}
          onChange={setWait}
          problem={checked ? waitProblem(wait) : null}
          value={wait}
        />
      )}
    </TicketFormDialog>
  )
}

/** The chat it came from, by its name where the app has it. */
function FromChat({ chat }: { chat: string }) {
  const known = useStore($sessions).find(({ id }) => id === chat)

  return <Link onClick={() => openHpcJobChat(chat)}>{known ? sessionTitle(known) : CONNECTED_TEXT.fromChat}</Link>
}

/** Work that is still ahead: something can be in its way. */
const isAhead = ({ status }: WorkItem): boolean => ['backlog', 'later', 'ready', 'todo'].includes(status)

export function ConnectedTo({
  item,
  items,
  text
}: {
  item: WorkItem
  /** The project's tickets, for what this one waits for. */
  items: readonly WorkItem[]
  text: null | TicketText
}) {
  const [params, setParams] = useSearchParams()
  const [adding, setAdding] = useState(false)
  const add = useRef<HTMLButtonElement>(null)
  const ahead = isAhead(item)
  const state = text?.file_says ? fileStateWords(text.file_says.state) : null
  const file = text?.file_says?.path ?? item.file
  const from = item.chat ? null : item.origin === 'import' ? CONNECTED_TEXT.fromFiles : item.origin === 'user' ? CONNECTED_TEXT.fromUser : null

  const open = (id: string) =>
    setParams({ ...Object.fromEntries(params), item: id })

  if (!ahead && !item.chat && !from && !file && item.unblocks.length === 0) {
    return null
  }

  return (
    <Part title={CONNECTED_TEXT.title}>
      <div className="@container/connected grid justify-items-start gap-2" data-testid="athena-ticket-connected">
        <dl className="m-0 w-full border-t border-(--ui-stroke-tertiary) empty:hidden">
          {item.waits_for.length > 0 && ahead ? (
            <Row label={CONNECTED_TEXT.waitsFor}>
              {item.waits_for.map(wait => (
                <Blocker item={item} key={wait.id} onOpen={open} wait={wait} />
              ))}
            </Row>
          ) : item.unblocked && ahead ? (
            <Row label={CONNECTED_TEXT.waitsFor}>
              <span className="text-(--ui-text-secondary)">{unblockedWords(item.unblocked.why)}</span>
            </Row>
          ) : null}
          {item.unblocks.length > 0 ? (
            <Row label={CONNECTED_TEXT.unblocks}>
              {item.unblocks.map(other => (
                <Link key={other.item_id} onClick={() => open(other.item_id)}>
                  {named(other)}
                </Link>
              ))}
            </Row>
          ) : null}
          {item.chat || from ? (
            <Row label={CONNECTED_TEXT.from}>{item.chat ? <FromChat chat={item.chat} /> : from}</Row>
          ) : null}
          {file ? (
            <Row label={CONNECTED_TEXT.file}>
              <span className="font-mono text-label">{file}</span>
              {state ? <span className="text-label text-(--status-warning)">{state}</span> : null}
            </Row>
          ) : null}
        </dl>
        {ahead ? (
          <Button
            className="-ml-2 text-label font-normal text-(--ui-text-tertiary) hover:text-foreground"
            onClick={() => setAdding(true)}
            ref={add}
            size="xs"
            type="button"
            variant="ghost"
          >
            {CONNECTED_TEXT.addWait}
          </Button>
        ) : null}
      </div>
      {adding ? (
        <WaitDialog
          item={item}
          items={items}
          onClose={() => {
            setAdding(false)
            add.current?.focus()
          }}
        />
      ) : null}
    </Part>
  )
}
