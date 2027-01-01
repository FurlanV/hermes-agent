/** "Athena, meanwhile" on a project's Overview (F39 slice 06): what runs and what waits, from doing.ts. */

import { useStore } from '@nanostores/react'

import { cn } from '@/lib/utils'

import type { ProjectChats } from '../folders/project-chats'
import { openProjectJob, PROJECT_RUNNING, useJobPlaces, useProjectJobs } from '../folders/project-running'
import { $hpcJobsView } from '../managed/hpc-jobs-view'

import { DAY_TEXT } from './day-words'
import { type Doing, doingNow } from './doing'
import { PauseAll, Paused } from './pause'
import { PlanThis, somePlan } from './plan-part'
import { SendsNote } from './plan-sent'
import type { WorkItem } from './work-types'

/** The id of the words that say where "Plan this" sends. */
const SENDS_NOTE = 'athena-meanwhile-sends'

function DoingRow({ doing, onOpen }: { doing: Doing; onOpen: (ticket: string) => void }) {
  const { job, plan, runs, ticket, title, words } = doing

  return (
    <li className="border-t border-(--ui-stroke-tertiary)" data-testid="athena-doing">
      <button
        aria-label={`${title}. ${words}${job ? ` ${PROJECT_RUNNING.open}` : ''}`}
        className="-mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-baseline gap-2.5 rounded-md px-2 py-3 text-left hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        data-ticket={ticket}
        onClick={() => (job ? openProjectJob(job) : onOpen(ticket!))}
        type="button"
      >
        <span
          aria-hidden
          className={cn(
            'size-2 shrink-0 rounded-full',
            runs ? 'bg-(--status-info)' : 'border-[1.5px] border-(--ui-text-tertiary)'
          )}
          data-runs={runs}
        />
        <span className="grid min-w-0 gap-0.5">
          <span className="text-body font-medium break-words text-foreground">{title}</span>
          <span className="text-label break-words text-(--ui-text-secondary)">{words}</span>
        </span>
      </button>
      {plan ? (
        <div className="flex flex-wrap items-center gap-2 pb-3 pl-4.5 empty:hidden">
          <PlanThis item={plan} note={SENDS_NOTE} />
        </div>
      ) : null}
    </li>
  )
}

export function Meanwhile({
  chats,
  items,
  onOpen,
  projectId,
  since
}: {
  chats: null | ProjectChats
  items: readonly WorkItem[]
  onOpen: (ticket: string) => void
  projectId: string
  since: null | number
}) {
  const view = useStore($hpcJobsView)
  const jobs = useProjectJobs(chats)
  const { places, unseen } = useJobPlaces()
  const doing = doingNow({ items, jobs, now: Date.now(), since, view })
  const blind = unseen.length > 0 ? PROJECT_RUNNING.unseenHint(unseen) : null
  const hint = blind ?? (doing.length === 0 && places.length > 0 ? PROJECT_RUNNING.noneHint(places) : null)

  return (
    <section aria-labelledby="athena-meanwhile" data-testid="athena-meanwhile">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2 pb-1.5">
        <h2 className="text-section text-foreground" id="athena-meanwhile">
          {DAY_TEXT.meanwhile}
        </h2>
        <PauseAll projectId={projectId} />
      </div>
      <Paused projectId={projectId} />
      {doing.length > 0 ? (
        <ul className="border-b border-(--ui-stroke-tertiary)">
          {doing.map(one => (
            <DoingRow doing={one} key={one.id} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <p className="border-t border-(--ui-stroke-tertiary) pt-3 text-body text-(--ui-text-secondary)">
          {blind ? PROJECT_RUNNING.unseen : DAY_TEXT.nothingRuns}
        </p>
      )}
      {somePlan(doing.flatMap(({ plan }) => plan ?? [])) ? (
        <div className="pt-2.5 empty:hidden">
          <SendsNote id={SENDS_NOTE} />
        </div>
      ) : null}
      {hint ? (
        <p className={cn('text-label text-(--ui-text-tertiary)', doing.length > 0 ? 'pt-2.5' : 'pt-0.5')}>{hint}</p>
      ) : null}
    </section>
  )
}
