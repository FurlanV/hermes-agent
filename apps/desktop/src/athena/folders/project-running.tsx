/**
 * "Running now" on a project's page (F37 slice 23): the jobs that chats of the project started and that run or wait,
 * on the HPC or on Expedition. Without any there is nothing, not even the heading.
 *
 * It reads the lists the HPC and Expedition pages keep (hpc-jobs-view.ts, expedition-view.ts) and asks the cluster for
 * nothing. A list that is out of date is not shown: what it names may have ended. A click opens the job's chat, and
 * scrolls to its card when the chats have cards (row F37c) and the card's message is among those the chat loads first.
 */

import { useStore } from '@nanostores/react'

import { PRIMARY_SESSION_VIEW } from '@/app/chat/session-view'
import { sessionRoute } from '@/app/routes'
import { requestRoute } from '@/store/recovery-requests'

import { chatJobsStore, showJobCard } from '../managed/chat-jobs'
import { $expeditionOverview } from '../managed/expedition-view'
import { $hpcJobsReadable, $hpcJobsView, type HpcJobsView } from '../managed/hpc-jobs-view'
import type { JobPlace } from '../managed/job-attention'
import { JOB_CARD } from '../managed/job-card-words'
import { $jobCardsOn } from '../managed/job-cards-row'
import { expeditionRunKey, hpcJobKey } from '../managed/job-output-seen'
import { $jobsClock, expeditionRunPhase, RUN_CURRENT_MS } from '../managed/job-records'
import { secondsBetween, slurmSeconds, timeWords } from '../managed/job-time'

import type { ProjectChats } from './project-chats'

export const PROJECT_RUNNING = {
  open: 'Open its chat',
  running: 'running',
  soFar: (time: string) => `${time} so far`,
  title: 'Running now',
  waiting: 'waiting to start'
} as const

export interface ProjectJob {
  chat: string
  key: string
  name: string
  place: JobPlace
  /** "12 min so far". */
  time: string
  waiting: boolean
}

type Overview = NonNullable<ReturnType<typeof $expeditionOverview.get>>

const timeOf = (waiting: boolean, elapsed: null | number): string =>
  waiting
    ? PROJECT_RUNNING.waiting
    : elapsed === null
      ? PROJECT_RUNNING.running
      : PROJECT_RUNNING.soFar(timeWords(elapsed))

/** The jobs of these chats that run or wait, by lists that are up to date. Pure. */
export function projectJobs(
  inProject: ProjectChats['has'],
  hpc: { readable: boolean; view: HpcJobsView },
  overview: null | Pick<Overview, 'jobs' | 'read_at'>,
  now = Date.now()
): ProjectJob[] {
  const hpcJobs = hpc.readable && hpc.view.failure === null ? hpc.view.jobs : []
  const read = overview ? Date.parse(overview.read_at) : Number.NaN
  const runs = overview && now - read < RUN_CURRENT_MS ? overview.jobs : []

  return [
    ...hpcJobs.flatMap(job => {
      const waiting = job.phase === 'waiting'

      return job.phase !== 'ended' && job.chat && inProject(job.chat)
        ? [
            {
              chat: job.chat,
              key: hpcJobKey(job.id),
              name: job.name || job.id,
              place: 'hpc' as const,
              // An array's time is one of its tasks'.
              time: timeOf(waiting, job.array ? null : slurmSeconds(job.elapsed)),
              waiting
            }
          ]
        : []
    }),
    ...runs.flatMap(job =>
      (job.runs ?? []).flatMap(run => {
        const phase = expeditionRunPhase(run)

        return phase !== 'ended' && job.chat && inProject(job.chat)
          ? [
              {
                chat: job.chat,
                key: expeditionRunKey({ jobId: job.id, projectId: job.project_id, runId: run.id }),
                name: job.name || job.id,
                place: 'expedition' as const,
                time: timeOf(phase === 'waiting', secondsBetween(run.started_at, run.ended_at, read)),
                waiting: phase === 'waiting'
              }
            ]
          : []
      })
    )
  ]
}

/** How long a chat may take to load before the click is only an opened chat. */
const LOAD_MS = 15_000
const LOOK_AGAIN_MS = 100

let asked = 0

/** Open the job's chat, and go to its card once the message that started the job is drawn. */
export function openProjectJob({ chat, key }: Pick<ProjectJob, 'chat' | 'key'>): void {
  const mine = ++asked
  const until = Date.now() + LOAD_MS
  const jobs = chatJobsStore(PRIMARY_SESSION_VIEW.$messages)

  requestRoute(sessionRoute(chat))

  if (!$jobCardsOn.get()) {
    return
  }

  const look = () => {
    const job = jobs.get().find(item => item.key === key)
    const pane = document.querySelector('[data-composer-target="main"]')

    if (mine !== asked) {
      return
    }

    if (job && pane?.querySelector('[data-slot="aui_thread-viewport"]')) {
      void showJobCard(pane, job)
    } else if (Date.now() < until) {
      setTimeout(look, LOOK_AGAIN_MS)
    }
  }

  setTimeout(look, LOOK_AGAIN_MS)
}

/** The list, or nothing. */
export function ProjectRunning({ chats }: { chats: null | ProjectChats }) {
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const overview = useStore($expeditionOverview)

  useStore($jobsClock)

  const jobs = chats ? projectJobs(chats.has, { readable, view }, overview) : []

  if (jobs.length === 0) {
    return null
  }

  return (
    <section data-testid="athena-project-running">
      <h2 className="text-section text-foreground">{PROJECT_RUNNING.title}</h2>
      <ul className="mt-1.5" data-slot="athena-project-jobs">
        {jobs.map(job => (
          <li className="border-t border-(--ui-stroke-tertiary)" key={job.key}>
            <button
              aria-label={`${job.name}, ${JOB_CARD.place[job.place]}, ${job.time}. ${PROJECT_RUNNING.open}`}
              className="-mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-md px-2 py-2.75 text-left hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onClick={() => openProjectJob(job)}
              type="button"
            >
              <span
                aria-hidden
                className={
                  job.waiting
                    ? 'size-1.75 shrink-0 rounded-full bg-(--status-neutral) ring-3 ring-(--status-neutral-soft)'
                    : 'size-1.75 shrink-0 rounded-full bg-(--status-info) ring-3 ring-(--status-info-soft)'
                }
              />
              <span className="grid min-w-0">
                <span className="truncate text-body font-medium text-foreground" data-slot="athena-job-name">
                  {job.name}
                </span>
                <span className="text-label text-(--ui-text-tertiary)">
                  {JOB_CARD.place[job.place]} · {job.time}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
