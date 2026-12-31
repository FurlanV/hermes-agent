/**
 * The Inbox (F39 slice 20): what waits for the user in every project, the most useful first, each with its answers. A
 * page at `/projects-inbox` with a row in the left panel, both there only while row F39g is on.
 *
 * - The rows, their answers and Undo are those of the Overview (you.tsx), about the same tickets: an answer here is an
 *   answer there. The order is the Overview's too (order.py), over all projects.
 * - It has the questions, which is what the number in the panel counts. What a user does without being asked, and
 *   suggestions to sort, stay on the project's own list.
 * - One call for all projects, `work.summary` (summary.ts), which the panel's rows need anyway.
 * - Hermes's own Inbox (`/inbox`, row S113) is another thing, the results of scheduled jobs, and stays off.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'

import { PageSearchShell } from '@/app/page-search-shell'
import { type RouteContribution, ROUTES_AREA, SIDEBAR_NAV_AREA, type SidebarNavContribution } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { registry } from '@/contrib/registry'
import { $projects } from '@/store/projects'

import { INBOX_PAGE_ROUTE, inboxTicketPath, projectPagePath } from './address'
import { DAY_TEXT } from './day-words'
import { $projectInboxOn } from './gate'
import { useLeftTicket } from './needs-you'
import { $projectWork, projectsApi, refreshRuns } from './store'
import { $inboxOpened, $openQuestions, $summaryError, $workSummary, type OpenQuestions, refreshSummary } from './summary'
import { SITTING_MS } from './visit'
import { INBOX_TEXT, NEEDS_YOU_TEXT } from './words'
import type { WorkItem } from './work-types'
import { DayRows, DayRowsHead, useDayRows } from './you'

/** The id of the page's contributions (the route, the row in the left panel). */
export const PROJECT_INBOX_ID = 'athena-projects-inbox'

/** At the right of the row in the left panel: how many questions wait, in all projects. Nothing for none. */
export function InboxCount() {
  const projects = useStore($workSummary)
  const count = [...(projects?.values() ?? [])].reduce((sum, { needs_you }) => sum + needs_you, 0)

  return count > 0 ? (
    <span className="ml-auto shrink-0 font-semibold text-(--status-warning) tabular-nums">
      <span className="sr-only">{`, ${INBOX_TEXT.count(count)}`}</span>
      <span aria-hidden>{count}</span>
    </span>
  ) : null
}

/** How many Inboxes are on the screen: a page can be open in a split too. */
let open = 0
/** When the user came, in seconds, and when they last looked, in ms. */
let came = 0
let looked = 0

/**
 * What is answered while the user looks stays, with its Undo. One sitting is one look, as on a project's page
 * (visit.ts): also when they go to a project and come back.
 */
function useInboxOpen(): void {
  useEffect(() => {
    const look = () => {
      if (Date.now() - looked > SITTING_MS) {
        came = Math.floor(Date.now() / 1000)
      }

      looked = Date.now()
      $inboxOpened.set(came)
      void refreshSummary()
    }

    const away = () => {
      looked = Date.now()
    }

    open += 1
    look()
    window.addEventListener('focus', look)
    window.addEventListener('blur', away)

    return () => {
      window.removeEventListener('focus', look)
      window.removeEventListener('blur', away)
      away()
      open -= 1

      if (open === 0) {
        $inboxOpened.set(null)
      }
    }
  }, [])
}

/** Main's runs, for what a refused rerun says about its folder. */
function useRuns(): void {
  useEffect(() => {
    const read = () => void refreshRuns()

    read()

    return projectsApi()?.onChanged(read)
  }, [])
}

/** The tickets as they are now: an answer moves one before the next summary comes. */
function useNewest({ items }: OpenQuestions): readonly WorkItem[] {
  const work = useStore($projectWork)

  return items.map(item => {
    const known = work[item.project_id]?.find(({ id }) => id === item.id)

    return known && known.rev > item.rev ? known : item
  })
}

function Questions({ questions }: { questions: OpenQuestions }) {
  const navigate = useNavigate()
  const names = new Map(useStore($projects).map(({ id, name }) => [id, name]))
  const items = useNewest(questions)
  const [rows, onAnswering] = useDayRows(questions.rows, items)
  const list = useRef<HTMLDivElement>(null)

  useLeftTicket(list)

  if (rows.length === 0) {
    return (
      <div className="border-t border-(--ui-stroke-tertiary) pt-3 text-body">
        <p className="text-(--ui-text-secondary)">{DAY_TEXT.nothing}</p>
        <p className="mt-0.5 text-label text-(--ui-text-tertiary)">{INBOX_TEXT.nothingHint}</p>
      </div>
    )
  }

  const openTicket = (ticket: string, plan?: boolean) => {
    const item = items.find(({ id }) => id === ticket)

    if (item) {
      navigate(inboxTicketPath(item.project_id, ticket, plan))
    }
  }

  return (
    <section aria-labelledby="athena-inbox-rows" ref={list}>
      <DayRowsHead id="athena-inbox-rows" rows={rows} title={NEEDS_YOU_TEXT.title} />
      <DayRows
        above={({ project_id }) => {
          const name = names.get(project_id) ?? ''

          return (
            <Button
              aria-label={INBOX_TEXT.openProject(name)}
              className="-my-1 -ml-2 max-w-full justify-self-start text-label font-normal text-(--ui-text-tertiary)"
              onClick={() => navigate(projectPagePath(project_id))}
              size="xs"
              type="button"
              variant="ghost"
            >
              <span className="truncate">{name}</span>
            </Button>
          )
        }}
        onAnswering={onAnswering}
        onOpen={openTicket}
        rows={rows}
      />
      {rows.every(({ answered }) => answered) ? (
        <p className="pt-3 text-body text-(--ui-text-secondary)">{DAY_TEXT.allDone}</p>
      ) : null}
    </section>
  )
}

export function InboxPage() {
  const questions = useStore($openQuestions)
  const error = useStore($summaryError)

  // The panel keeps it up to date too, but can be closed.
  useStore($workSummary)
  useInboxOpen()
  useRuns()

  return (
    <PageSearchShell data-testid="athena-inbox" searchHidden>
      <div className="h-full overflow-y-auto pt-[calc(var(--titlebar-height)+0.125rem)] [scrollbar-gutter:stable]">
        <div className="mx-auto grid w-full max-w-320 grid-cols-[minmax(0,48rem)] gap-6 ps-8 pe-6 pb-7">
          <header>
            <h1 className="text-page-title text-foreground">{INBOX_TEXT.title}</h1>
            <p className="text-body text-(--ui-text-secondary)">{INBOX_TEXT.hint}</p>
          </header>
          {questions ? (
            <Questions questions={questions} />
          ) : error ? (
            <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
              <p role="alert">{DAY_TEXT.failed(error)}</p>
              <Button onClick={() => void refreshSummary()} size="sm" type="button" variant="outline">
                {DAY_TEXT.tryAgain}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </PageSearchShell>
  )
}

// ── where the page is ───────────────────────────────────────────────────────

const register = (): (() => void) =>
  registry.registerMany([
    {
      area: ROUTES_AREA,
      data: { path: INBOX_PAGE_ROUTE } satisfies RouteContribution,
      id: PROJECT_INBOX_ID,
      render: () => <InboxPage />,
      source: 'athena',
      title: INBOX_TEXT.title
    },
    // Its place, under Search, is in look/nav.tsx: the page is there only with the look.
    {
      area: SIDEBAR_NAV_AREA,
      data: {
        codicon: 'inbox',
        label: INBOX_TEXT.title,
        path: INBOX_PAGE_ROUTE,
        trailing: InboxCount
      } satisfies SidebarNavContribution,
      id: PROJECT_INBOX_ID,
      source: 'athena'
    }
  ])

/** Put the page and its row in the app while row F39g is on. Called once at boot; returns the removal. */
export function installProjectInbox(): () => void {
  let remove: (() => void) | null = null

  const off = $projectInboxOn.subscribe(on => {
    if (on && !remove) {
      remove = register()
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
