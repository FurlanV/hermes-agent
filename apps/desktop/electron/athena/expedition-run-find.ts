// Athena's Project section (F39 slice 18): the look for a job that was created on the workbench and never answered. The
// run was written down before it was asked for, and its token is the end of the job's name (expedition-run-name.ts).
//
// The workbench is asked for the name first. When that finds none, every job of the project is read: whether its search
// takes a part of a name is not known, and "there is none" is what lets the user submit again.

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { expeditionJobUser } from './expedition-owner'
import { expeditionRunTokenOf } from './expedition-run-name'

const PAGE = 100

/** More jobs than a project has: past it nobody can say that there is none. */
const MAX_PAGES = 50

/**
 * `none`: it has no such job, or no such project. `unsure`: the workbench did not say (its failure), or what it said is
 * not enough: a job without the name of its user, or more jobs than are read (null).
 */
export type FoundExpeditionJob = 'none' | { createdAt: null | string; jobId: string; script: string } | { unsure: ExpeditionCallFailure | null }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The job of a run, by its token, among those of the key's user. */
export async function findExpeditionJob(
  expedition: Pick<Expedition, 'call'>,
  { projectId, token, username }: { projectId: string; token: string; username: string }
): Promise<FoundExpeditionJob> {
  let nameless = false

  const mine = (body: unknown): FoundExpeditionJob | null => {
    if (!isRecord(body) || expeditionRunTokenOf(text(body.name)) !== token || !EXPEDITION_PARAMETERS.job_id(text(body.id))) {
      return null
    }

    const user = expeditionJobUser(body)

    nameless ||= user === null

    // A copy of the project has a copy of the job, which is its owner's.
    return user === username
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
        return answer.failure === 'not_found' ? 'none' : { unsure: answer.failure }
      }

      const jobs = isRecord(answer.body) ? (answer.body.jobs ?? []) : null

      if (!Array.isArray(jobs)) {
        return { unsure: 'workbench_error' }
      }

      const found = jobs.map(mine).find(Boolean)

      if (found) {
        return found
      }

      next = text((answer.body as Record<string, unknown>).next_page_token)

      if (!next) {
        return nameless ? { unsure: null } : 'none'
      }
    }

    return { unsure: null }
  }

  const named = await read(token)

  return typeof named === 'object' && 'jobId' in named ? named : read(null)
}
