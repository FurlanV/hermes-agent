/**
 * F39 slice 07: the project's `backlog` folder and the tickets made from it or by hand. The plugin `athena_projects`
 * reads the files and never writes them; it decides each group and each move. This file asks.
 *
 * - `useBacklogFolder(id)`: what is in the folder now, asked when the tab opens, when the window gets the focus and after
 *   an import. The files' text stays in the plugin: only titles and the words that decided come here.
 * - `useTicketText(item)`: what a ticket's page needs beside `work.get`: the goal, which stays in the file, and what the
 *   file says now. Asked again when the ticket changes and when the window gets the focus.
 * - The other functions change a ticket. One the plugin refuses is read again (`change` in store.ts) and rejects.
 */

import { useEffect, useState } from 'react'

import { askPlugin, change, keepOne, refreshWork } from './store'
import type { BacklogGroup, WorkItem } from './work-types'

export const BACKLOG_RPC = {
  add: 'plugin.athena_projects.item.add',
  check: 'plugin.athena_projects.item.check',
  edit: 'plugin.athena_projects.item.edit',
  import: 'plugin.athena_projects.backlog.import',
  item: 'plugin.athena_projects.item.get',
  link: 'plugin.athena_projects.item.link',
  move: 'plugin.athena_projects.item.move',
  scan: 'plugin.athena_projects.backlog.scan',
  settle: 'plugin.athena_projects.backlog.settle'
} as const

/** One thing a file says that its ticket does not. */
export interface FileSays {
  now: string
  /** Of a group: the words of the file that decide it. */
  sentence?: string
  what: 'checks' | 'cleared' | 'file' | 'group' | 'title' | 'waits_for'
}

/** A file of the folder, and the group its words put it in. */
export interface BacklogFile {
  checks: number
  group: BacklogGroup
  /** Its ticket; null when it has none. */
  item: { id: string; says: readonly FileSays[] } | null
  notes: readonly string[]
  /** What it waits for outside the folder, in its own words. */
  outside: readonly string[]
  path: string
  ref: null | string
  /** The sentence the words are in. */
  sentence: string
  sha256: string
  title: string
  waits_for: readonly { path: string; ref: null | string; title: string }[]
  /** Where the words that decided are; `unread` when no rule reads its status, `nothing` when it says none. */
  where: 'name' | 'nothing' | 'readme' | 'status' | 'title' | 'unread' | 'waits'
  words: string
}

export interface BacklogFolder {
  /** Its name in the project's folder. */
  folder: string
  left_out: readonly { path: string; why: string }[]
  /** It has more files than are read; `most` is how many are. */
  more: boolean
  most: number
  rows: readonly BacklogFile[]
  there: boolean
}

/** A file the user ticked, with the group the user saw or chose. */
export interface BacklogPick {
  group: BacklogGroup
  path: string
  sha256: string
  waits_for?: string
}

export interface BacklogImported {
  imported: readonly string[]
  left: readonly { path: string; why: string }[]
}

export interface NewTicket {
  answers?: readonly string[]
  checks?: readonly string[]
  goal?: string
  later?: boolean
  outside?: string
  title: string
  waits_for?: readonly string[]
}

export interface TicketEdit {
  checks?: readonly { id?: string; text: string }[]
  doer?: 'both' | 'user'
  /** In seconds; null for no date. */
  due_at?: null | number
  /** Empty: the text of the file again. */
  goal?: string
  /** Null: what Athena assumes. */
  minutes?: null | number
  title?: string
}

export interface TicketText {
  /** What the file says now; null for a ticket without one. `state` is `same`, `new` or why it cannot be read. */
  file_says: null | { path: string; says: readonly FileSays[]; sha256: null | string; state: string }
  goal: null | string
  goal_from: 'file' | 'ticket' | null
}

const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export interface BacklogLook {
  error: null | string
  /** Null until the first answer. */
  folder: BacklogFolder | null
  reload: () => void
}

export function useBacklogFolder(projectId: string, on: boolean): BacklogLook {
  const [folder, setFolder] = useState<BacklogFolder | null>(null)
  const [error, setError] = useState<null | string>(null)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    if (!on) {
      return
    }

    let there = true
    let last = 0

    const load = () => {
      const mine = ++last

      // A late answer of an older look says nothing about now.
      const current = () => there && mine === last

      askPlugin<BacklogFolder>(BACKLOG_RPC.scan, { project_id: projectId }).then(
        next => {
          if (current()) {
            setFolder(next)
            setError(null)
          }
        },
        (failure: unknown) => current() && setError(wordsOf(failure))
      )
    }

    load()
    window.addEventListener('focus', load)

    return () => {
      there = false
      window.removeEventListener('focus', load)
    }
  }, [asked, on, projectId])

  return { error, folder, reload: () => setAsked(count => count + 1) }
}

/** Null until it is there, and when it cannot be read: the page then shows what `work.get` said. */
export function useTicketText({ id, rev }: WorkItem): null | TicketText {
  const [text, setText] = useState<null | TicketText>(null)

  useEffect(() => {
    let there = true

    const load = () =>
      void askPlugin<TicketText>(BACKLOG_RPC.item, { item_id: id }).then(
        next => there && setText(next),
        () => undefined
      )

    load()
    window.addEventListener('focus', load)

    return () => {
      there = false
      window.removeEventListener('focus', load)
    }
  }, [id, rev])

  return text
}

export async function importBacklog(projectId: string, rows: readonly BacklogPick[]): Promise<BacklogImported> {
  const answer = await askPlugin<BacklogImported>(BACKLOG_RPC.import, { project_id: projectId, rows })

  // They are made: a page that is behind asks again by itself.
  await refreshWork(projectId).catch(() => undefined)

  return answer
}

export async function addTicket(projectId: string, ticket: NewTicket): Promise<WorkItem> {
  const item = await askPlugin<WorkItem>(BACKLOG_RPC.add, { ...ticket, project_id: projectId })

  keepOne(item)

  return item
}

const changeItem = (item: WorkItem, method: string, params: Record<string, unknown>): Promise<void> =>
  change(item, method, { ...params, item_id: item.id, rev: item.rev })

export const editTicket = (item: WorkItem, edit: TicketEdit): Promise<void> =>
  changeItem(item, BACKLOG_RPC.edit, { ...edit })

export const tickCheck = (item: WorkItem, checkId: string, done: boolean): Promise<void> =>
  changeItem(item, BACKLOG_RPC.check, { check_id: checkId, done })

export const moveTicket = (item: WorkItem, to: string, reason?: string): Promise<void> =>
  changeItem(item, BACKLOG_RPC.move, reason ? { reason, to } : { to })

/**
 * A move on the board (slice 14), to a column or within one. `after`: the ticket it goes behind there, null for the
 * first place. The mouse, the keyboard and the menu all end here. The order of the others and the last moves are new
 * then, so all is read again.
 */
export async function moveOnBoard(item: WorkItem, to: string, after?: null | string): Promise<void> {
  await changeItem(item, BACKLOG_RPC.move, after === undefined ? { to } : { after, to })
  await refreshWork(item.project_id).catch(() => undefined)
}

/** One more thing it waits for, or the link that is not in the way any more. */
export const linkTicket = (
  item: WorkItem,
  link: { clear: string } | { outside: string } | { waits_for: string }
): Promise<void> => changeItem(item, BACKLOG_RPC.link, link)

/** The user looked at what the file says: take it into the ticket, or leave the ticket as it is. */
export const settleFile = (item: WorkItem, sha256: string, take: boolean): Promise<void> =>
  changeItem(item, BACKLOG_RPC.settle, { sha256, take })
