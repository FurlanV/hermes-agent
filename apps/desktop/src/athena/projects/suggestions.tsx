/**
 * "Suggested by Athena" on a project's Backlog tab (F39 slice 08): the tasks picked up from its chats, each with the
 * user's own words and a link to where they said it. The user keeps one, drops it, or merges it into the ticket it
 * overlaps with. Nothing goes away without Undo while the tab is open.
 *
 * The list beside a chat has the same rows without the words (chat-side.tsx).
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useEffectEvent, useId } from 'react'

import { Button } from '@/components/ui/button'
import { isEditableTarget, OVERLAY_SURFACE } from '@/lib/keybinds/combo'

import { $suggestionsOn } from './gate'
import { KeepSendsNote } from './plan-sent'
import { useProjectWork } from './store'
import { type Answer, isWaiting, openQuote, type Sorting, useSorting } from './suggestion-store'
import { answeredWords, chatName, overlapWords, saidWords, SUGGESTION_TEXT, toSortWords } from './suggestion-words'
import { UndoAnswer } from './undo-answer'
import { NEEDS_YOU_TEXT } from './words'
import type { WorkItem, WorkQuote } from './work-types'

/** The chat's name. It opens the chat at the user's message. */
export function QuoteLink({ quote }: { quote: WorkQuote }) {
  const name = chatName(quote)

  return (
    <Button
      aria-label={SUGGESTION_TEXT.openAt(name)}
      className="max-w-full min-w-0 shrink text-label font-normal text-primary hover:text-primary"
      onClick={() => void openQuote(quote)}
      size="xs"
      type="button"
      variant="ghost"
    >
      <span className="truncate">{name}</span>
    </Button>
  )
}

function Waiting({ children, item, sorting, words }: { children?: ReactNode; item: WorkItem; sorting: Sorting; words: boolean }) {
  const { overlaps, quotes, title } = item
  const [quote] = quotes
  const keep = overlaps ? SUGGESTION_TEXT.merge : SUGGESTION_TEXT.keep

  const button = (how: Answer, label: string) => (
    <Button
      aria-label={NEEDS_YOU_TEXT.label(label, title)}
      disabled={sorting.busy !== null}
      onClick={() => sorting.answer(item, how)}
      size="sm"
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  )

  return (
    <>
      <h3 className="text-body font-medium break-words text-foreground">{title}</h3>
      {words && quote ? (
        <p className="text-label break-words text-(--ui-text-secondary)">
          {quote.gone ? SUGGESTION_TEXT.gone : saidWords(quote)}
        </p>
      ) : null}
      {overlaps ? (
        <p className="text-label break-words text-(--status-warning)">{overlapWords(overlaps.title)}</p>
      ) : null}
      <div className="mt-1 flex items-center gap-2">
        {button('keep', keep)}
        {button('drop', SUGGESTION_TEXT.drop)}
        {children}
      </div>
    </>
  )
}

/** The rows of a list of suggestions. `words`: with what the user said, and the chat's name. */
export function SuggestionRows({ label, sorting, words = false }: { label: string; sorting: Sorting; words?: boolean }) {
  return (
    <ul aria-labelledby={label} className="grid" ref={sorting.list}>
      {sorting.rows.map(item => (
        <li
          className="grid gap-1 border-b border-(--ui-stroke-tertiary) py-3.5"
          data-suggestion={item.id}
          data-testid="athena-suggestion"
          key={item.id}
        >
          {isWaiting(item) ? (
            <Waiting item={item} sorting={sorting} words={words}>
              {words && item.quotes[0] && !item.quotes[0].gone ? (
                <span className="-mr-2 ml-auto flex min-w-0">
                  <QuoteLink quote={item.quotes[0]} />
                </span>
              ) : null}
            </Waiting>
          ) : (
            <>
              <p className="text-body font-medium break-words text-foreground">{item.title}</p>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <p className="min-w-0 text-label break-words text-(--ui-text-secondary)" role="status">
                  {answeredWords(item)}
                </p>
                <span onClickCapture={() => sorting.onUndo(item)}>
                  <UndoAnswer item={item} />
                </span>
              </div>
            </>
          )}
          {sorting.failure?.id === item.id ? (
            <p className="text-label break-words text-(--status-danger)" role="alert">
              {sorting.failure.words}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

const KEYS: Readonly<Record<string, Answer>> = { d: 'drop', k: 'keep' }

/** K and D answer the suggestion that has the focus, or the first that waits. Not while the user types or in a dialog. */
function useSortingKeys({ answer, list, waiting }: Sorting): void {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const how = KEYS[event.key.toLowerCase()]
    const at = event.target instanceof Element ? event.target : document.body
    const page = list.current?.closest('[data-slot="athena-project"]')

    if (
      !how ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.repeat ||
      isEditableTarget(at) ||
      document.querySelector(OVERLAY_SURFACE) ||
      !(at === document.body || page?.contains(at))
    ) {
      return
    }

    const focused = at.closest<HTMLElement>('[data-suggestion]')?.dataset.suggestion
    const item = focused ? waiting.find(({ id }) => id === focused) : waiting[0]

    if (item) {
      event.preventDefault()
      answer(item, how)
    }
  })

  useEffect(() => {
    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

function Suggested({ sorting }: { sorting: Sorting }) {
  const id = useId()
  const { waiting } = sorting

  useSortingKeys(sorting)

  return (
    <section aria-labelledby={id} className="min-w-0" data-testid="athena-suggestions">
      <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4 border-b border-(--ui-stroke-tertiary) pb-2">
        <h2 className="text-section text-foreground" id={id}>
          {SUGGESTION_TEXT.title}
        </h2>
        <span className="text-label text-(--ui-text-tertiary)" role="status">
          {toSortWords(waiting)}
        </span>
      </div>
      {waiting.length === 0 ? (
        <p className="pt-3.5 text-body text-(--ui-text-secondary)">{SUGGESTION_TEXT.allSorted}</p>
      ) : null}
      <div className="pt-3 empty:hidden">
        <KeepSendsNote waiting={waiting} />
      </div>
      <SuggestionRows label={id} sorting={sorting} words />
      {waiting.length > 0 ? (
        <p className="pt-3 text-label text-(--ui-text-tertiary)">{SUGGESTION_TEXT.hint}</p>
      ) : null}
    </section>
  )
}

/**
 * The backlog (`children`) with the suggestions beside it, or above it in a narrow window. Alone when there are none.
 * `top`: what stands above both.
 */
export function WithSuggestions({
  children,
  items,
  top
}: {
  children: ReactNode
  items: readonly WorkItem[]
  top: ReactNode
}) {
  const sorting = useSorting(items, () => true)
  const some = sorting.rows.length > 0

  return (
    <div className={some ? 'grid gap-6' : 'grid max-w-3xl gap-6'}>
      {top}
      <div className={some ? 'grid items-start gap-x-12 gap-y-8 @min-[52rem]/project:grid-cols-2' : 'grid'}>
        {some ? <Suggested sorting={sorting} /> : null}
        <div className="grid min-w-0 gap-6">{children}</div>
      </div>
    </div>
  )
}

/** "5 new", after the name of the Backlog tab. */
export function SuggestionCount({ projectId }: { projectId: string }) {
  return useStore($suggestionsOn) ? <Count projectId={projectId} /> : null
}

function Count({ projectId }: { projectId: string }) {
  const count = (useProjectWork(projectId).items ?? []).filter(isWaiting).length

  return count > 0 ? `${count.toLocaleString('en-US')} new` : null
}
