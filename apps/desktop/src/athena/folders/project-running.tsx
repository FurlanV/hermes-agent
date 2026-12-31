/**
 * "Running now" on a project's page (F37 slice 23): the jobs that chats of the project started and that run or wait,
 * on the HPC or on Expedition. Without any it says so. For a role with neither place there is no section.
 *
 * It reads the lists the HPC and Expedition pages keep (hpc-jobs-view.ts, expedition-view.ts) and asks the cluster for
 * nothing. A list that is out of date is not shown: what it names may have ended. The section then says which place it
 * cannot see, and not that nothing runs. A click opens the job's chat, and
 * scrolls to its card when the chats have cards (row F37c) and the card's message is among those the chat loads first.
 */

import { useStore } from '@nanostores/react'

import { PRIMARY_SESSION_VIEW } from '@/app/chat/session-view'
import { sessionRoute } from '@/app/routes'
import { requestRoute } from '@/store/recovery-requests'

import { chatJobsStore, showJobCard } from '../managed/chat-jobs'
import { $expedition, $expeditionOn } from '../managed/expedition'
import { expeditionItemState } from '../managed/expedition-status-item'
import { $expeditionOverview } from '../managed/expedition-view'
import { $hpcSetUp, $hpcViewOn } from '../managed/hpc-connection'
import { $hpcJobsReadable, $hpcJobsView, type HpcJobsView } from '../managed/hpc-jobs-view'
import type { JobPlace } from '../managed/job-attention'
import { JOB_CARD } from '../managed/job-card-words'
import { $jobCardsOn } from '../managed/job-cards-row'
import { expeditionRunKey, hpcJobKey } from '../managed/job-output-seen'
import { $jobsClock, expeditionRunPhase, RUN_CURRENT_MS } from '../managed/job-records'
import { secondsBetween, slurmSeconds, timeWords } from '../managed/job-time'

import type { ProjectChats } from './project-chats'
import { EmptyPart, Heading } from './project-parts'

const PLACE: Record<JobPlace, string> = { expedition: 'Expedition', hpc: 'the HPC' }

export const PROJECT_RUNNING = {
  none: 'No jobs running',
  noneHint: (places: readonly JobPlace[]) =>
    `A job that a chat of this project starts on ${places.map(place => PLACE[place]).join(' or ')} shows here.`,
  open: 'Open its chat',
  running: 'running',
  soFar: (time: string) => `${time} so far`,
  title: 'Running now',
  unseen: 'Jobs cannot be seen now',
  unseenHint: (places: readonly JobPlace[]) =>
    `Athena has no up-to-date list from ${places.map(place => PLACE[place]).join(' or ')}.`,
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

/** The places that are set up and whose list of jobs is not up to date. */
function unseenPlaces(
  hpc: { readable: boolean; setUp: boolean; view: HpcJobsView },
  expedition: { overview: null | Pick<Overview, 'read_at'>; setUp: boolean },
  now = Date.now()
): JobPlace[] {
  const { at, failure, queueRead } = hpc.view
  const hpcSeen = hpc.readable && at !== null && failure === null && queueRead
  const runsSeen = expedition.overview !== null && now - Date.parse(expedition.overview.read_at) < RUN_CURRENT_MS

  return [
    ...(hpc.setUp && !hpcSeen ? (['hpc'] as const) : []),
    ...(expedition.setUp && !runsSeen ? (['expedition'] as const) : [])
  ]
}

export interface JobPlaces {
  /** Where this role can run jobs. */
  places: readonly JobPlace[]
  /** Those of them whose jobs cannot be seen now. */
  unseen: readonly JobPlace[]
}

export function useJobPlaces(): JobPlaces {
  const hpcOn = useStore($hpcViewOn)
  const expeditionOn = useStore($expeditionOn)
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const setUp = useStore($hpcSetUp)
  const overview = useStore($expeditionOverview)
  const expedition = useStore($expedition)

  useStore($jobsClock)

  const places: JobPlace[] = [...(hpcOn ? (['hpc'] as const) : []), ...(expeditionOn ? (['expedition'] as const) : [])]

  const unseen = unseenPlaces(
    { readable, setUp: hpcOn && setUp, view },
    {
      overview,
      setUp: expeditionOn && expedition !== null && expeditionItemState(expedition) !== 'not_set_up'
    }
  )

  return { places, unseen }
}

/** The jobs of these chats that run or wait, kept up to date. */
export function useProjectJobs(chats: null | ProjectChats): ProjectJob[] {
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const overview = useStore($expeditionOverview)

  useStore($jobsClock)

  return chats ? projectJobs(chats.has, { readable, view }, overview) : []
}

function NothingRuns() {
  const { places, unseen } = useJobPlaces()

  if (places.length === 0) {
    return null
  }

  return (
    <section data-testid="athena-project-running">
      <Heading title={PROJECT_RUNNING.title} />
      {unseen.length > 0 ? (
        <EmptyPart title={PROJECT_RUNNING.unseen}>{PROJECT_RUNNING.unseenHint(unseen)}</EmptyPart>
      ) : (
        <EmptyPart title={PROJECT_RUNNING.none}>{PROJECT_RUNNING.noneHint(places)}</EmptyPart>
      )}
    </section>
  )
}

/** The list, or that nothing runs. */
export function ProjectRunning({ chats }: { chats: null | ProjectChats }) {
  const jobs = useProjectJobs(chats)

  if (jobs.length === 0) {
    return chats && <NothingRuns />
  }

  return (
    <section data-testid="athena-project-running">
      <Heading title={PROJECT_RUNNING.title} />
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
