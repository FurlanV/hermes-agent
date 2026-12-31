// Athena's Project section (F39 slice 18): the look for a job that was created on the workbench and never answered. The
// run was written down before it was asked for, and its token is the end of the job's name (expedition-run-name.ts).
//
// The workbench is asked for the name first. When that finds none, every job of the project is read: whether its search
// takes a part of a name is not known, and "there is none" is what lets the user submit again.

import type { Expedition } from './expedition'
import { expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { expeditionJobUser } from './expedition-owner'
import { expeditionRunTokenOf } from './expedition-run-name'

const PAGE = 100

/** More jobs than a project has: past it nobody can say that there is none. */
const MAX_PAGES = 50

/** `unsure`: the workbench did not say, or not of all jobs. `none`: it has no such job, or no such project. */
export type FoundExpeditionJob = 'none' | 'unsure' | { createdAt: null | string; jobId: string; script: string }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The job of a run, by its token, among those of the key's user. */
export async function findExpeditionJob(
  expedition: Pick<Expedition, 'call'>,
  { projectId, token, username }: { projectId: string; token: string; username: string }
): Promise<FoundExpeditionJob> {
  const mine = (body: unknown): FoundExpeditionJob | null => {
    if (!isRecord(body) || expeditionRunTokenOf(text(body.name)) !== token || !EXPEDITION_PARAMETERS.job_id(text(body.id))) {
      return null
    }

    // A copy of the project has a copy of the job, which is its owner's.
    return (expeditionJobUser(body) ?? username) === username
      ? { createdAt: text(body.created_at) || null, jobId: text(body.id), script: text(body.script) }
      : null
  }

  const read = async (search: null | string): Promise<FoundExpeditionJob> => {
    let next = ''

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await expeditionOpCall(expedition, 'listJobs', {
        params: { project_id: projectId },
        query: {
          page_size: PAGE,
          sort: '-created_at',
          ...(next ? { page_token: next } : {}),
          ...(search === null ? {} : { search_filter: JSON.stringify({ name: search }) })
        }
      })

      if ('failure' in answer) {
        return answer.failure === 'not_found' ? 'none' : 'unsure'
      }

      const jobs = isRecord(answer.body) ? (answer.body.jobs ?? []) : null

      if (!Array.isArray(jobs)) {
        return 'unsure'
      }

      const found = jobs.map(mine).find(Boolean)

      if (found) {
        return found
      }

      next = text((answer.body as Record<string, unknown>).next_page_token)

      if (!next) {
        return 'none'
      }
    }

    return 'unsure'
  }

  const named = await read(token)

  return typeof named === 'object' ? named : read(null)
}
