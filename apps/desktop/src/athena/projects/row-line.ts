/**
 * The line under a project's name in the left panel (F39 slice 03). One thing, the first of: what needs the user, a
 * job that failed, jobs that run, jobs that wait, Athena at work, an answer not read, how long it has been quiet.
 *
 * It joins what the plugin knows of the tickets (summary.ts) with what the window knows of the project's chats and of
 * the jobs they started. A job is in one of the two: the plugin has a chat's job only after it ended badly.
 */

import { computed, type ReadableAtom } from 'nanostores'

import { liveSessionProjectId, sessionRecency } from '@/app/chat/sidebar/projects/workspace-groups'
import { $workspaceIsPage } from '@/app/routes'
import { normalizeProfileKey } from '@/store/profile'
import { $projectOwnerBySessionId, $projects, $projectTree } from '@/store/projects'
import { $selectedStoredSessionId, $sessions } from '@/store/session'
import { $sessionDotStateById, sessionStatusBucket } from '@/store/session-dot-state'

import { $projectTreeOwner } from '../folders/new-chat-scope'
import { projectJobs } from '../folders/project-running'
import { $expeditionOverview } from '../managed/expedition-view'
import { $hpcJobsReadable, $hpcJobsView } from '../managed/hpc-jobs-view'
import { $jobFailures } from '../managed/job-attention-store'
import { JOB_CARD } from '../managed/job-card-words'
import { $jobsClock } from '../managed/job-records'
import { idsOf } from '../panel/chats'

import { $projectTabsOn } from './gate'
import { $workSummary, type JobsByPlace } from './summary'

const DAY = 86_400

export interface RowLine {
  /** It waits for the user. */
  needsYou: boolean
  text: string
}

/** What is known of one project. */
export interface ProjectFacts {
  failed: number
  /** When it was last used, in seconds; 0: never. */
  lastUsed: number
  needsYou: number
  queued: JobsByPlace
  running: JobsByPlace
  unread: number
  working: number
}

const PLACES: Readonly<Record<string, string>> = JOB_CARD.place

const sum = (jobs: JobsByPlace): number => Object.values(jobs).reduce((total, count) => total + count, 0)

/** "Job running on HPC", "3 jobs running". */
const jobWords = (jobs: JobsByPlace, doing: string): string => {
  const [place] = Object.keys(jobs)

  return sum(jobs) === 1 ? `Job ${doing} on ${PLACES[place!] ?? place}` : `${sum(jobs)} jobs ${doing}`
}

/** The line of a project. `now` in seconds. */
export function rowLine(facts: ProjectFacts, now: number): RowLine {
  const quiet = (text: string): RowLine => ({ needsYou: false, text })

  if (facts.needsYou > 0) {
    return { needsYou: true, text: facts.needsYou === 1 ? '1 needs you' : `${facts.needsYou} need you` }
  }

  if (facts.failed > 0) {
    return quiet(facts.failed === 1 ? 'Job failed' : `${facts.failed} jobs failed`)
  }

  if (sum(facts.running) > 0) {
    return quiet(jobWords(facts.running, 'running'))
  }

  if (sum(facts.queued) > 0) {
    return quiet(jobWords(facts.queued, 'queued'))
  }

  if (facts.working > 0) {
    return quiet('Athena is working')
  }

  if (facts.unread > 0) {
    return quiet(facts.unread === 1 ? '1 unread chat' : `${facts.unread} unread chats`)
  }

  const days = facts.lastUsed > 0 ? Math.floor((now - facts.lastUsed) / DAY) : 0

  return quiet(days > 0 ? `Quiet for ${days} ${days === 1 ? 'day' : 'days'}` : 'Nothing waiting')
}

/** The project of each chat, under every id the chat has had: as the left panel files it. Empty while the tabs are off. */
export const $projectOfChat: ReadableAtom<ReadonlyMap<string, string>> = computed(
  [$projectTabsOn, $projectOwnerBySessionId, $projects, $sessions, $projectTreeOwner],
  (on, owners, projects, sessions, treeOf) => {
    if (!on) {
      return new Map()
    }

    const projectOf = new Map(owners)

    for (const session of sessions) {
      const here = !session.profile || !treeOf?.profile || normalizeProfileKey(session.profile) === treeOf.profile
      const project = here ? liveSessionProjectId(session, projects, owners) : null

      for (const id of idsOf(session)) {
        if (project) {
          projectOf.set(id, project)
        } else {
          projectOf.delete(id)
        }
      }
    }

    return projectOf
  }
)

/** The project of the chat in the main area; null while a page is there. */
export const $projectOfOpenChat: ReadableAtom<null | string> = computed(
  [$workspaceIsPage, $selectedStoredSessionId, $projectOfChat],
  (page, chat, projectOf) => (!page && chat && projectOf.get(chat)) || null
)

const $chatJobs = computed(
  [$projectOfChat, $hpcJobsReadable, $hpcJobsView, $expeditionOverview, $jobFailures, $jobsClock],
  (projectOf, readable, view, overview, failures) => ({
    active: projectJobs(chat => projectOf.has(chat), { readable, view }, overview),
    failed: failures.unseen
  })
)

/** What each project's row says; empty until the plugin has answered. */
export const $rowLines: ReadableAtom<ReadonlyMap<string, RowLine>> = computed(
  [$projectTabsOn, $workSummary, $projectTree, $sessions, $projectOfChat, $chatJobs, $sessionDotStateById],
  (on, summary, tree, sessions, projectOf, jobs, dots) => {
    if (!on || !summary) {
      return new Map()
    }

    const facts = new Map(
      tree.map(({ id, lastActive }) => {
        const work = summary.get(id)

        return [
          id,
          {
            failed: 0,
            lastUsed: Math.max(lastActive ?? 0, work?.active_at ?? 0),
            needsYou: work?.needs_you ?? 0,
            queued: { ...work?.queued } as Record<string, number>,
            running: { ...work?.running } as Record<string, number>,
            unread: 0,
            working: 0
          }
        ]
      })
    )

    for (const session of sessions) {
      const project = facts.get(projectOf.get(session.id) ?? '')

      if (project) {
        const state = sessionStatusBucket(dots[session.id])

        project.lastUsed = Math.max(project.lastUsed, sessionRecency(session))
        project.needsYou += Number(state === 'needs-input')
        project.working += Number(state === 'working')
        project.unread += Number(state === 'unread')
      }
    }

    for (const { chat, place, waiting } of jobs.active) {
      const project = facts.get(projectOf.get(chat) ?? '')
      const places = waiting ? project?.queued : project?.running

      if (places) {
        places[place] = (places[place] ?? 0) + 1
      }
    }

    for (const { chat } of jobs.failed) {
      const project = facts.get(projectOf.get(chat ?? '') ?? '')

      if (project) {
        project.failed += 1
      }
    }

    const now = Date.now() / 1000

    return new Map([...facts].map(([id, known]) => [id, rowLine(known, now)]))
  }
)
