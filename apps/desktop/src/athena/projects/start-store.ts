/**
 * F39 slice 15: the page a project opens on once. The plugin `athena_projects` decides whether it is shown and keeps
 * that it was finished; hermes makes the first draft of the brief, which is the project's overview (folders/overview.ts).
 * This file asks.
 *
 * - `useStart(id)`: whether the project opens on that page, asked once for each time the project is opened. Undefined
 *   until the answer. A gateway that does not know the call has no such page.
 * - `useFirstDraft(id, onOver)`: begins the draft from the chats, or goes on with it, and follows it until it is made.
 *   The lines are in the overview, which is read again as they come. **No text of a file is sent before `sendFiles`**,
 *   which the button calls with the offer the user saw: the model and the files, and no other.
 * - `finishStart(id, empty)`: the user is done with the page.
 */

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'

import { $overviewOn, refreshOverview } from '../folders/overview'
import { foldersRequest } from '../folders/store'
import { $hpcConnection } from '../managed/hpc-connection'

import { askPlugin, WorkRefusal } from './store'

export const START_RPC = {
  draft: 'plugin.athena_projects.start.draft',
  files: 'plugin.athena_projects.start.files',
  finish: 'plugin.athena_projects.start.finish',
  get: 'plugin.athena_projects.start.get',
  open: 'plugin.athena_projects.start.open',
  readFiles: 'plugin.athena_projects.start.read_files'
} as const

/** What the project has. */
export interface StartContents {
  chats: number
  files: number
  /** There are more files than were counted. */
  more_files: boolean
}

/** The part of the draft that is made from files. */
export interface FileDraft {
  /** How many files the user said yes to. */
  asked: number
  /** The model they said yes to, by its id in the client config. */
  model: null | string
  /** Whether an administrator lets a model read files. */
  on: boolean
  state: 'done' | 'failed' | 'none' | 'reading'
  /** Of a failed one: `changed`, `model`, `refused`, `places`, `folder` or `error`. */
  why: string
}

/** What the button would send. */
export interface FilesOffer {
  files: readonly string[]
  model: string
  /** Why there are no files to offer: `places` or `folder`. */
  why: string
}

export interface FirstDraft {
  /** How many chats were read. */
  chats: number
  /** Not there in an older gateway: then no file is offered. */
  file_draft?: FileDraft
  /** The files that were read, from the project's folder. */
  files: readonly string[]
  /** The models that got text of the chats, or the one that will, by their ids in the client config. */
  models?: readonly string[]
  /** Whether a model can write it: `off`, none is chosen; `waiting`, it cannot be reached. */
  model: 'off' | 'on' | 'paused' | 'waiting'
  /** Row F37d, as the gateway has it. */
  on: boolean
  state: 'done' | 'failed' | 'none' | 'reading'
  /** Of a failed one: `model` or `error`. */
  why: string
}

type StartAnswer = Partial<StartContents> & { show?: boolean }

/** The projects that opened on their tabs: one does not turn into its start page while the app is open. */
const opened = new Set<string>()

/** For tests. */
export const forgetStarts = (): void => opened.clear()

export interface Start {
  /** The page is over, and the project is there. */
  over: () => void
  /** Null: the project opens on its tabs. */
  start: null | StartContents | undefined
}

export function useStart(projectId: string): Start {
  const [start, setStart] = useState<null | StartContents | undefined>(opened.has(projectId) ? null : undefined)

  const over = useCallback(() => {
    opened.add(projectId)
    setStart(null)
  }, [projectId])

  useEffect(() => {
    if (opened.has(projectId)) {
      return
    }

    let there = true

    // Not `askPlugin`: a gateway with an older plugin still has the tickets.
    foldersRequest<StartAnswer>(START_RPC.get, { project_id: projectId }).then(
      ({ chats = 0, files = 0, more_files = false, show }) => {
        if (there && show === true) {
          setStart({ chats, files, more_files })
        } else if (there) {
          over()
        }
      },
      // It is asked again when the project is opened again.
      () => there && setStart(null)
    )

    return () => {
      there = false
    }
  }, [over, projectId])

  return { over, start }
}

export const DRAFT_EVERY_MS = 2_000
export const DRAFT_WAITING_MS = 10_000

const NOT_ANSWERED: FirstDraft = { chats: 0, files: [], model: 'on', on: true, state: 'failed', why: 'error' }

export interface FollowedDraft {
  again: () => void
  /** Null until the first answer. */
  draft: FirstDraft | null
  /** Null while there is nothing to offer. */
  offer: FilesOffer | null
  sendFiles: (offer: FilesOffer) => void
}

/** What a click on the button would send, asked again after each try. Nothing is sent by asking. */
function useFilesOffer(projectId: string, draft: FirstDraft | null, tries: number): FilesOffer | null {
  const [offer, setOffer] = useState<FilesOffer | null>(null)
  const { state: hpc } = useStore($hpcConnection)
  const { on = false, state } = draft?.file_draft ?? {}
  const wanted = on && draft?.model === 'on' && (state === 'none' || state === 'failed')

  useEffect(() => {
    setOffer(null)

    if (!wanted) {
      return
    }

    let there = true

    askPlugin<{ offer: FilesOffer | null }>(START_RPC.files, { project_id: projectId }).then(
      answer => there && setOffer(answer.offer),
      () => undefined
    )

    return () => {
      there = false
    }
  }, [hpc, projectId, tries, wanted])

  return offer
}

/** `onOver`: the page was finished in another window. */
export function useFirstDraft(projectId: string, onOver: () => void): FollowedDraft {
  const [draft, setDraft] = useState<FirstDraft | null>(null)
  const [tries, setTries] = useState(0)
  const { state: hpc } = useStore($hpcConnection)

  const ask = useCallback(
    async (method: string, more: Record<string, unknown> = {}) => {
      try {
        setDraft((await askPlugin<{ draft: FirstDraft }>(method, { ...more, project_id: projectId })).draft)
      } catch (error) {
        if (error instanceof WorkRefusal && error.code === 'stale') {
          onOver()
        } else if (method === START_RPC.open) {
          setDraft(NOT_ANSWERED)
        } else if (method === START_RPC.readFiles) {
          setDraft(now => now?.file_draft ? { ...now, file_draft: { ...now.file_draft, state: 'failed', why: 'error' } } : now)
        }
      }

      if ($overviewOn.get()) {
        await refreshOverview(projectId).catch(() => undefined)
      }
    },
    [onOver, projectId]
  )

  // Signed in to the HPC, a model there can be asked.
  useEffect(() => void ask(START_RPC.open), [ask, hpc])

  const reading = draft?.state === 'reading' || draft?.file_draft?.state === 'reading'
  const waiting = draft?.model === 'waiting' && draft.state !== 'done'

  useEffect(() => {
    if (!reading && !waiting) {
      return
    }

    const timer = window.setInterval(
      () => void ask(reading ? START_RPC.draft : START_RPC.open),
      reading ? DRAFT_EVERY_MS : DRAFT_WAITING_MS
    )

    return () => window.clearInterval(timer)
  }, [ask, reading, waiting])

  const sendFiles = ({ files, model }: FilesOffer) => {
    void ask(START_RPC.readFiles, { files, model }).then(() => setTries(count => count + 1))
  }

  return {
    again: () => void ask(START_RPC.open, { again: true }),
    draft,
    offer: useFilesOffer(projectId, draft, tries),
    sendFiles
  }
}

/** `empty`: without what Athena wrote. The user's own lines stay. */
export const finishStart = (projectId: string, empty: boolean): Promise<void> =>
  askPlugin(START_RPC.finish, { empty, project_id: projectId })
