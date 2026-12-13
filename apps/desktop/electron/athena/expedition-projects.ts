// Athena Expedition (F28 slice 20, design E): the `projects` operation of the Expedition socket, which is what the
// agent's `expedition_projects` tool lists (athena `client/athena_expedition`, `tools.projects`).
//
// - One read, level `read`, that needs no session: `GET /api/v2/projects` (the closed list's `listProjects`), a page
//   at a time (`page_size`, `page_token`), with `search_filter` `{"name": <text>}` when the agent names a text. Main
//   builds the request from the fixed path: the agent gives at most the text, never an address or a header.
// - The list is cut at `EXPEDITION_PROJECTS_CAP` projects. Main reads pages until it has one more than the cap, the
//   workbench has no more, or it read `EXPEDITION_PROJECTS_MAX_PAGES` pages; the answer says `truncated: true` when
//   there was more than it passes on.
// - Each project is passed on field by field, and only these: `id`, `name`, `owner` (the owner's user name),
//   `updated_at` (its last change, as the workbench writes it) and `permission`, what the key's user may do in it:
//   - `write`: change its files and jobs (the workbench's write or admin);
//   - `operator`: only start and stop the jobs it has (operator);
//   - `read`: only read it (read, viewer);
//   - `none`: none of these (a business user, who may only open its applications).
//   Nothing else of a project (its description, its environment variables, its creator, collaborators) is passed on:
//   what the agent reads goes to the model.
// - The answer is `{status: 'listed', projects, truncated, cap}`, or one word of expedition-call.ts
//   (`not_configured`, `no_key`, `key_refused`, `unreachable`, `not_permitted`, `not_found`, `workbench_error`).

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'

/** The most projects an answer holds. */
export const EXPEDITION_PROJECTS_CAP = 50

/** The most pages read for one answer: a workbench that answers short pages still ends. */
export const EXPEDITION_PROJECTS_MAX_PAGES = 5

/** The page size asked for. */
const PAGE_SIZE = EXPEDITION_PROJECTS_CAP

/** The longest name text the agent may search for. */
export const EXPEDITION_PROJECTS_MAX_SEARCH = 128

/** The request's whole deadline: a few reads (30 s each at most, expedition-http.ts) with room. */
export const EXPEDITION_PROJECTS_DEADLINE_MS = 120_000

const MAX_TEXT = 256
const MAX_CHAT_LENGTH = 256

/** What the key's user may do in a project, in the tools' words. */
export type ExpeditionPermission = 'none' | 'operator' | 'read' | 'write'

/** One project as the agent is told it. */
export interface ExpeditionProject {
  id: string
  name: string
  /** The owner's user name; null when the workbench names none. */
  owner: null | string
  permission: ExpeditionPermission
  /** The last change, as the workbench writes it (ISO 8601); null when it gives none. */
  updated_at: null | string
}

/** The `result` of a `projects` request. */
export type ExpeditionProjectsResult =
  | { cap: number; projects: ExpeditionProject[]; status: 'listed'; truncated: boolean }
  | { status: ExpeditionCallFailure }

/** An id the workbench made, as expedition-http.ts takes one in a path. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

// eslint-disable-next-line no-control-regex -- the point: a control character is taken out.
const CONTROL = /[\u0000-\u001f\u007f]/g

// eslint-disable-next-line no-control-regex -- the point: a control character is refused.
const HAS_CONTROL = /[\u0000-\u001f\u007f]/

/** A short text of the workbench's, with no control character; null when it is not one. */
const text = (value: unknown): null | string => {
  if (typeof value !== 'string') {
    return null
  }

  const cleaned = value.replace(CONTROL, ' ').trim()

  return cleaned === '' || cleaned.length > MAX_TEXT ? null : cleaned
}

/** What the key's user may do in a project, from the workbench's `ProjectPermissions`. */
export function expeditionPermissionOf(permissions: unknown): ExpeditionPermission {
  const can = isRecord(permissions) ? permissions : {}

  if (can.write === true || can.admin === true) {
    return 'write'
  }

  if (can.operator === true) {
    return 'operator'
  }

  return can.read === true ? 'read' : 'none'
}

/** A project of the workbench's, as the agent is told it; null when it is not one (no id Athena can use). */
export function expeditionProjectOf(value: unknown): ExpeditionProject | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !ID.test(value.id)) {
    return null
  }

  return {
    id: value.id,
    name: text(value.name) ?? value.id,
    owner: isRecord(value.owner) ? text(value.owner.username) : null,
    permission: expeditionPermissionOf(value.permissions),
    updated_at: text(value.updated_at)
  }
}

/** The arguments of a `projects` request: the chat (not used) and the name text. Anything else is a bad request. */
function readArgs(args: Record<string, unknown>): { search: null | string } {
  const { chat, search } = args

  if (
    Object.keys(args).some(name => name !== 'chat' && name !== 'search') ||
    (chat !== undefined && chat !== null && (typeof chat !== 'string' || chat.length > MAX_CHAT_LENGTH)) ||
    (search !== undefined && search !== null && typeof search !== 'string')
  ) {
    throw new HpcSocketError('bad_request')
  }

  const wanted = typeof search === 'string' ? search.trim() : ''

  if (wanted.length > EXPEDITION_PROJECTS_MAX_SEARCH || HAS_CONTROL.test(wanted)) {
    throw new HpcSocketError('bad_request')
  }

  return { search: wanted === '' ? null : wanted }
}

/** List the key's user's projects, cut at the cap. */
export async function listExpeditionProjects(
  expedition: Pick<Expedition, 'call'>,
  search: null | string = null
): Promise<ExpeditionProjectsResult> {
  const projects: ExpeditionProject[] = []
  let token = ''
  let more = false

  for (let page = 0; page < EXPEDITION_PROJECTS_MAX_PAGES; page++) {
    const answer = await expeditionOpCall(expedition, 'listProjects', {
      query: {
        page_size: PAGE_SIZE,
        page_token: token === '' ? undefined : token,
        search_filter: search === null ? undefined : JSON.stringify({ name: search })
      }
    })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const { body } = answer

    if (!isRecord(body) || (body.projects !== undefined && !Array.isArray(body.projects))) {
      return { status: 'workbench_error' }
    }

    for (const item of (body.projects ?? []) as unknown[]) {
      const project = expeditionProjectOf(item)

      if (project) {
        projects.push(project)
      }
    }

    const next = typeof body.next_page_token === 'string' ? body.next_page_token : ''

    // A token the closed list would refuse is no page Athena can ask for: what was read is the list.
    more = next !== '' && next.length <= 1024 && !HAS_CONTROL.test(next)

    if (projects.length > EXPEDITION_PROJECTS_CAP || !more) {
      break
    }

    token = next
  }

  return {
    cap: EXPEDITION_PROJECTS_CAP,
    projects: projects.slice(0, EXPEDITION_PROJECTS_CAP),
    status: 'listed',
    truncated: projects.length > EXPEDITION_PROJECTS_CAP || more
  }
}

/** The `projects` operation over `expedition`. */
export function expeditionProjectsOp(expedition: Pick<Expedition, 'call'>): HpcSocketOp {
  return {
    deadlineMs: EXPEDITION_PROJECTS_DEADLINE_MS,
    run: async args => listExpeditionProjects(expedition, readArgs(args).search)
  }
}
