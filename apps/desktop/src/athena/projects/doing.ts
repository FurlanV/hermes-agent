/**
 * What goes on without the user in a project (F39 slice 06): "Athena, meanwhile" on the Overview. Pure.
 *
 * `KINDS` is the list of what there is, in the order it is shown: a slice with something else that Athena does adds a
 * function there. A filled dot is for what runs, an empty one for what waits, and the words say it too.
 */

import type { ProjectJob } from '../folders/project-running'
import type { HpcJobsView } from '../managed/hpc-jobs-view'
import { JOB_CARD } from '../managed/job-card-words'
import { hpcJobKey } from '../managed/job-output-seen'

import { named, unblockedWords } from './backlog-words'
import { DAY_TEXT, queuedWords, runningWords, UNDO_TEXT } from './day-words'
import { FOREIGN_TEXT } from './foreign-words'
import { jobClock } from './job-clock'
import { nowWords } from './plan-words'
import { sliceNow } from './slice-words'
import { unsettledWords } from './words'
import { activeRun, isBeingCancelled, isUnsettledRun, type WorkItem } from './work-types'

export interface Doing {
  id: string
  /** A job of a chat, which opens at its card. Anything else is a ticket. */
  job?: ProjectJob
  /** It came free: the user can have it planned (slice 09). */
  plan?: WorkItem
  runs: boolean
  ticket?: string
  title: string
  words: string
}

export interface DoingContext {
  items: readonly WorkItem[]
  /** Of the project's chats. */
  jobs: readonly ProjectJob[]
  now: number
  /** What came free since then is told, in seconds. */
  since: null | number
  view: HpcJobsView
}

const ofTicket = (item: WorkItem, runs: boolean, words: string): Doing => ({
  id: item.id,
  runs,
  ticket: item.id,
  title: named(item),
  words
})

/** The tickets with a job that is not over: running, being cancelled, in the queue, or not confirmed. */
const jobsOfTickets = ({ items, now, view }: DoingContext): Doing[] => {
  const all = items.flatMap(item => {
    const run = activeRun(item)

    if (!run) {
      return []
    }

    if (item.undo?.asked) {
      return [ofTicket(item, run.state === 'running', UNDO_TEXT.asked)]
    }

    if (isUnsettledRun(run)) {
      return [ofTicket(item, false, `${unsettledWords(run)}.`)]
    }

    const { endsBy, ran } = jobClock(run, view, now)

    return [
      run.state === 'running'
        ? ofTicket(item, true, runningWords(ran, endsBy, new Date(now)))
        : ofTicket(item, false, queuedWords(run))
    ]
  })

  return [...all.filter(({ runs }) => runs), ...all.filter(({ runs }) => !runs)]
}

/** The jobs that chats started. One that belongs to a ticket is told there. */
const jobsOfChats = ({ items, jobs }: DoingContext): Doing[] => {
  const known = new Set(items.flatMap(item => item.runs.flatMap(run => (run.job_id ? [hpcJobKey(run.job_id)] : []))))

  return jobs
    .filter(({ key }) => !known.has(key))
    .map(job => ({
      id: job.key,
      job,
      runs: !job.waiting,
      title: job.name,
      words: `${JOB_CARD.place[job.place]}, ${job.time}.`
    }))
}

/** The jobs of nobody here (slice 22) that Slurm was asked to cancel. */
const beingCancelled = ({ items }: DoingContext): Doing[] =>
  items.filter(isBeingCancelled).map(item => ofTicket(item, item.foreign_job?.state === 'running', FOREIGN_TEXT.cancelling))

const planning = ({ items }: DoingContext): Doing[] =>
  items.filter(({ status }) => status === 'planning').map(item => ofTicket(item, item.plan?.now?.step !== 'waiting', item.plan?.now ? nowWords(item.plan.now) : DAY_TEXT.planning))

/** A slice of a plan that a chat works on (slice 11). One with a job is told by its job. */
const slices = ({ items }: DoingContext): Doing[] =>
  items.flatMap(item => {
    const now = activeRun(item) ? null : sliceNow(item)

    return now ? [ofTicket(item, now.runs, now.words)] : []
  })

const goAhead = ({ items }: DoingContext): Doing[] =>
  items
    .filter(item => item.status === 'needs_you' && item.ask?.kind === 'fix' && !activeRun(item))
    .map(item => ofTicket(item, false, DAY_TEXT.goAhead))

/** What came free. One that is being planned is told there, and a plan to review is the user's. */
const unblocked = ({ items, since }: DoingContext): Doing[] =>
  items.flatMap(item =>
    (item.status === 'backlog' || item.status === 'ready') && item.group === 'ready' && item.unblocked && since !== null && item.unblocked.at >= since
      ? [{ ...ofTicket(item, false, `${unblockedWords(item.unblocked.why)}.`), plan: item }]
      : []
  )

const KINDS: readonly ((context: DoingContext) => Doing[])[] = [
  jobsOfTickets,
  beingCancelled,
  jobsOfChats,
  slices,
  planning,
  unblocked,
  goAhead
]

export const doingNow = (context: DoingContext): Doing[] => KINDS.flatMap(kind => kind(context))
