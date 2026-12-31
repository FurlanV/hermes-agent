/**
 * F37 slice 28: the overview of a project. The user writes in it, and Athena writes in it from the project's chats when
 * the administrator chose a model for that (`writer`). The backend keeps it in the project store, decides what is
 * written and tells it to the chats (`hermes_cli/athena_overview.py`); `tui_gateway/contracts/folders.py` says what each
 * call and field means.
 *
 * - `$overviewOn`: row F37d. Off, there is no section, no request and no note to a chat.
 * - `$projectOverviews`: the last answer, by project. Every call answers with the whole overview, and one that says
 *   nothing new changes nothing here.
 * - `refreshOverview(id)` asks for it; `saveOverview`, `undoOverview`, `answerSuggestion`, `pauseOverview` and
 *   `readEarlierChats` change it. Changes of a project go one after the other, and an answer that a later call has
 *   overtaken is left out.
 * - `addLine` saves a message of a chat as a line (F39 slice 16).
 * - `forgetChatLines(chat, remove)`: what Athena wrote from one chat, before that chat is deleted.
 */

import {
  JsonRpcGatewayError,
  type OverviewAddParams,
  type OverviewForgetChatResult,
  type OverviewLine,
  type OverviewResult,
  type OverviewSource,
  type OverviewSuggestion,
  type OverviewText,
  type OverviewUpdate,
  type OverviewWriter
} from '@hermes/shared'
import { atom, computed } from 'nanostores'

import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

import type { SeenLine } from './overview-lines'
import { foldersRequest } from './store'

export type { OverviewLine, OverviewSource, OverviewSuggestion, OverviewUpdate, OverviewWriter }

export const OVERVIEW_FEATURE = 'F37d'
export const OVERVIEW_ADD_RPC = 'overview.add'
export const OVERVIEW_FORGET_CHAT_RPC = 'overview.forget_chat'
export const OVERVIEW_GET_RPC = 'overview.get'
export const OVERVIEW_PAUSE_RPC = 'overview.pause'
export const OVERVIEW_READ_EARLIER_RPC = 'overview.read_earlier'
export const OVERVIEW_SET_RPC = 'overview.set'
export const OVERVIEW_SOURCE_RPC = 'overview.source'
export const OVERVIEW_SUGGESTION_RPC = 'overview.suggestion'
export const OVERVIEW_UNDO_RPC = 'overview.undo'

/** The parts, in the order the page has them. */
export const OVERVIEW_PARTS = ['question', 'now', 'decided', 'open'] as const

export type OverviewPart = (typeof OVERVIEW_PARTS)[number]

export interface ProjectOverview extends Record<OverviewPart, readonly OverviewLine[]> {
  /** The project's folder on the disk, which a file's path may start from. */
  folder: null | string
  update: null | OverviewUpdate
  writer: OverviewWriter
}

/** A change the backend refused, and the part it is about. */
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

/** Counts the times lines were taken out of overviews elsewhere in the app: an overview that is shown asks again. */
export const $overviewsStale = atom(0)

const isPart = (value: unknown): value is OverviewPart => OVERVIEW_PARTS.includes(value as OverviewPart)

const list = <T>(value: readonly T[] | undefined): T[] => (Array.isArray(value) ? value : [])

const readLine = (line: Partial<OverviewLine> & SeenLine): OverviewLine => ({
  changed: line.changed === true,
  id: line.id,
  owner: line.owner ?? 'user',
  places: list(line.places),
  sources: list(line.sources),
  suggestion: line.suggestion
    ? { ...line.suggestion, places: list(line.suggestion.places), sources: list(line.suggestion.sources) }
    : null,
  text: line.text
})

/** An answer, read defensively: an older backend has no sources, no update and no writer, and may leave a part out. */
function read(answer: Partial<OverviewResult>): ProjectOverview {
  return {
    ...(Object.fromEntries(OVERVIEW_PARTS.map(part => [part, list(answer[part]).map(readLine)])) as Record<
      OverviewPart,
      OverviewLine[]
    >),
    folder: answer.folder?.path ?? null,
    update: answer.update ? { ...answer.update, removed: list(answer.update.removed) } : null,
    writer: { earlier_chats: 0, left_out: 0, state: 'off', working: false, ...answer.writer }
  }
}

function keep(projectId: string, answer: Partial<OverviewResult>): ProjectOverview {
  const last = $projectOverviews.get()[projectId]
  const next = read(answer)

  if (last && JSON.stringify(last) === JSON.stringify(next)) {
    return last
  }

  $projectOverviews.set({ ...$projectOverviews.get(), [projectId]: next })

  return next
}

let calls = 0

/** By project: the number of the last call whose answer was kept, how many are under way, and the last change. */
const kept = new Map<string, number>()
const underWay = new Map<string, number>()
const changes = new Map<string, Promise<unknown>>()

const count = (projectId: string, by: number) => underWay.set(projectId, (underWay.get(projectId) ?? 0) + by)

function refusal(error: unknown): unknown {
  const data = error instanceof JsonRpcGatewayError ? (error.data as { reason?: unknown; section?: unknown }) : null

  return error instanceof Error && typeof data?.reason === 'string' && data.reason.startsWith('overview_')
    ? new OverviewRefusal(error.message, data.reason, isPart(data.section) ? data.section : null)
    : error
}

async function ask(projectId: string, method: string, params: object = {}): Promise<ProjectOverview> {
  const call = ++calls

  count(projectId, 1)

  try {
    const answer = await foldersRequest<Partial<OverviewResult>>(method, { id: projectId, ...params })

    // A later call was answered first: what it said is newer.
    if (call < (kept.get(projectId) ?? 0)) {
      return $projectOverviews.get()[projectId] ?? read(answer)
    }

    kept.set(projectId, call)

    return keep(projectId, answer)
  } catch (error) {
    throw refusal(error)
  } finally {
    count(projectId, -1)
  }
}

function change(projectId: string, method: string, params: object = {}): Promise<ProjectOverview> {
  const waiting = changes.get(projectId) ?? Promise.resolve()
  const mine = waiting.then(() => ask(projectId, method, params))

  changes.set(
    projectId,
    mine.catch(() => undefined)
  )

  return mine
}

/** Ask for the project's overview, unless a call of this project is under way: its answer says the same. */
export async function refreshOverview(projectId: string): Promise<void> {
  if (!underWay.get(projectId)) {
    await ask(projectId, OVERVIEW_GET_RPC)
  }
}

/** Store what the editor has; `seen` is every line it opened with. */
export function saveOverview(
  projectId: string,
  sections: Record<OverviewPart, OverviewText[]>,
  seen: readonly SeenLine[]
): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_SET_RPC, { sections, seen })
}

/** Save a message of a chat as a line of the user's (F39 slice 16). */
export function addLine(projectId: string, line: Omit<OverviewAddParams, 'id' | 'profile'>): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_ADD_RPC, line)
}

/** Take back the update that is shown. */
export function undoOverview(projectId: string, update: number): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_UNDO_RPC, { update })
}

/** Accept or dismiss what Athena suggests for a line of the user's. */
export function answerSuggestion(projectId: string, suggestion: number, accept: boolean): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_SUGGESTION_RPC, { accept, suggestion })
}

/** Whether Athena keeps this project's overview up to date. */
export function pauseOverview(projectId: string, paused: boolean): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_PAUSE_RPC, { paused })
}

/** Have Athena read the project's chats from before, too. It does so in the background: the answer says `working`. */
export function readEarlierChats(projectId: string): Promise<ProjectOverview> {
  return change(projectId, OVERVIEW_READ_EARLIER_RPC)
}

/** A chat, as a list of chats has it. */
export interface OverviewChat {
  id: string
  profile?: null | string
}

/** How many lines Athena wrote from this chat alone, in the overview of any project; with `remove`, take them out. */
export async function forgetChatLines({ id, profile }: OverviewChat, remove: boolean): Promise<number> {
  const params = { remove, session_id: id }

  const { lines } = await foldersRequest<OverviewForgetChatResult>(
    OVERVIEW_FORGET_CHAT_RPC,
    profile ? { ...params, profile } : params
  )

  if (remove) {
    $overviewsStale.set($overviewsStale.get() + 1)
  }

  return lines
}
