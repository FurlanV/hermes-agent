/**
 * F37 slice 28, its first part: the overview of a project that the user writes. The backend keeps it in the project
 * store and tells it to the project's chats (`hermes_cli/athena_overview.py`): a chat gets it with its first message,
 * and again with the next one after it changed. Athena writes nothing in it by itself.
 *
 * - `$overviewOn`: row F37d. Off, there is no section, no request and no note to a chat.
 * - `loadOverview(id)`, `saveOverview(id, parts)`: ask and store; `$projectOverviews` has the last answer by project.
 */

import { JsonRpcGatewayError } from '@hermes/shared'
import { atom, computed } from 'nanostores'

import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

import { foldersRequest } from './store'

export const OVERVIEW_FEATURE = 'F37d'
export const OVERVIEW_GET_RPC = 'overview.get'
export const OVERVIEW_SET_RPC = 'overview.set'

/** The parts, in the order the page has them. */
export const OVERVIEW_PARTS = ['question', 'now', 'decided', 'open'] as const

export type OverviewPart = (typeof OVERVIEW_PARTS)[number]

export interface OverviewLine {
  id: number
  owner: 'athena' | 'user'
  text: string
}

export type ProjectOverview = Record<OverviewPart, readonly OverviewLine[]>

/** A save the backend refused, and the part it is about. */
export class OverviewRefusal extends Error {
  constructor(
    message: string,
    readonly reason: string,
    readonly part: OverviewPart | null
  ) {
    super(message)
    this.name = 'OverviewRefusal'
  }
}

export const $overviewOn = computed($clientConfig, snapshot => rowIsOn(snapshot, OVERVIEW_FEATURE))

export const $projectOverviews = atom<Readonly<Record<string, ProjectOverview>>>({})

const isPart = (value: unknown): value is OverviewPart => OVERVIEW_PARTS.includes(value as OverviewPart)

/** Cache an answer, read defensively: another backend may leave a part out. */
function keep(projectId: string, answer: Partial<ProjectOverview>): ProjectOverview {
  const next = Object.fromEntries(
    OVERVIEW_PARTS.map(part => [part, Array.isArray(answer[part]) ? answer[part] : []])
  ) as unknown as ProjectOverview

  $projectOverviews.set({ ...$projectOverviews.get(), [projectId]: next })

  return next
}

export async function loadOverview(projectId: string): Promise<ProjectOverview> {
  return keep(projectId, await foldersRequest<ProjectOverview>(OVERVIEW_GET_RPC, { id: projectId }))
}

export async function saveOverview(
  projectId: string,
  sections: Record<OverviewPart, string[]>
): Promise<ProjectOverview> {
  try {
    return keep(projectId, await foldersRequest<ProjectOverview>(OVERVIEW_SET_RPC, { id: projectId, sections }))
  } catch (error) {
    const data = error instanceof JsonRpcGatewayError ? (error.data as { reason?: unknown; section?: unknown }) : null

    if (error instanceof Error && typeof data?.reason === 'string' && data.reason.startsWith('overview_')) {
      throw new OverviewRefusal(error.message, data.reason, isPart(data.section) ? data.section : null)
    }

    throw error
  }
}
