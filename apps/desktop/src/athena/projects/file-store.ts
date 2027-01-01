/**
 * F39 slice 12: what is in all the places of a project. The plugin `athena_projects` keeps the last list of each and
 * makes the rows (`files.*`); hermes reads the folders here, and main those on the HPC and on Expedition. This file asks,
 * carries main's answer to the plugin and caches the rows.
 *
 * - `useProjectFiles(id, reach)`: the last lists at once, then a new look at each place: when the tab opens, when a place
 *   comes in reach or is added, and when a file was added here. Main leaves out a place it listed in the last five
 *   minutes. `refresh` is the user's: all places that can be reached, now; so is a look after files were brought.
 * - A place that cannot be reached is not asked. Its last list stays, with its date.
 * - `findFiles`, `filesIn`: a search over all of it, and the files of one row.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useCallback, useEffect, useState } from 'react'

import type { AthenaProjectFilesApi, ProjectFilesResult } from '../../../electron/athena/project-file-types'

import { placeStatus, type Reach } from './location-words'
import type { Place } from './locations'
import { askPlugin } from './store'

export type FileGroup = 'code' | 'data' | 'documents'

/** Where a row is. */
export interface FileAt {
  /** Whether `path` is the name there. */
  exact: boolean
  is_main: boolean
  listed_at: null | number
  location_id: string
  /** In the folder Athena made: the path its files are removed by. */
  managed_path: null | string
  path: string
  place: Place
  scratch: boolean
}

export interface GitCopy {
  branch: string
  /** Null for a copy on the HPC: it is not asked. */
  changed: null | number
  committed_at: null | number
  head: string
  location_id: string
}

/** Where a copy stands beside the main one. */
export interface GitBeside {
  ahead: null | number
  behind: null | number
  branch: string
  location_id: string
  main_branch: string
  /** `both`: each has commits the other lacks. `branches`: they are on different ones. */
  state: 'ahead' | 'behind' | 'both' | 'branches' | 'same' | 'unknown'
}

export interface FileRow {
  at: FileAt[]
  /** How many files are in it; null for a file. */
  count: null | number
  /** How many of its files are copied to this computer (slice 13), and how many of these are older than the originals;
   *  null when none is. A file's own copy is in `at`. */
  copied?: { files: number; older: number } | null
  git: { compared: GitBeside[]; copies: GitCopy[]; remote: boolean } | null
  group: FileGroup
  id: string
  /** `loose`: many files beside each other at the top of a place. */
  kind: 'file' | 'folder' | 'link' | 'loose' | 'repository'
  modified_at: null | number
  /** It was not read whole. */
  more: boolean
  name: string
  /** The tickets that name it, for a row in a scratch space. */
  needed_by: { id: string; title: string }[]
  /** It likely holds a password or a key. */
  secret: boolean
  size: null | number
  what: 'jobs' | 'tickets' | null
  /** The place itself, as the code it holds. */
  whole_place: boolean
  /** For a file found in a row: the row's name. */
  within: null | string
}

export interface FilePlace {
  /** The commits the other copies of its repository are at. */
  commits: string[]
  label: null | string
  listed_at: null | number
  location_id: string
  more: '' | 'names' | 'time'
  name: string
  names: number
  path: string
  place: Place
  /** Why the last look gave no list. */
  trouble: string
}

export interface FilesAnswer {
  /** How many more there are than `rows`. */
  left: number
  /** The plugin's clock, in Unix seconds. */
  now: number
  places: FilePlace[]
  project_id: string
  rows: FileRow[]
}

export const FILES_RPC = {
  keep: 'plugin.athena_projects.files.keep',
  list: 'plugin.athena_projects.files.list',
  look: 'plugin.athena_projects.files.look'
} as const

export const $projectFiles = atom<Readonly<Record<string, FilesAnswer>>>({})

/** How often files of a project were brought somewhere while its page was open (bring-store.ts): it is listed again. */
export const $broughtFiles = atom<Readonly<Record<string, number>>>({})

const filesApi = (): AthenaProjectFilesApi | undefined =>
  (window as { athenaDesktop?: { projects?: AthenaProjectFilesApi } }).athenaDesktop?.projects

const ask = async (projectId: string, method: string, params: Record<string, unknown>): Promise<FilesAnswer> => {
  const answer = await askPlugin<FilesAnswer>(method, params)

  $projectFiles.set({ ...$projectFiles.get(), [projectId]: answer })

  return answer
}

/** What has these words in its name, in all places or in one. */
export const findFiles = (projectId: string, find: string, place?: Place): Promise<FilesAnswer> =>
  askPlugin<FilesAnswer>(FILES_RPC.list, { find, project_id: projectId, ...(place ? { place } : {}) })

/** The files of a row. */
export const filesIn = (projectId: string, row: string): Promise<FilesAnswer> =>
  askPlugin<FilesAnswer>(FILES_RPC.list, { inside: row, project_id: projectId })

export const inReach = (place: Place, reach: Reach): boolean =>
  place === 'laptop' || placeStatus({ place, state: 'ok' }, reach).look === 'good'

/** Ask main for one place and hand its answer to the plugin. */
async function lookThere(projectId: string, { commits, location_id, path, place }: FilePlace, again: boolean) {
  const api = filesApi()

  const seen: null | ProjectFilesResult | undefined = await (
    place === 'hpc' ? api?.listHpcFiles({ again, commits, path }) : api?.listExpeditionFiles({ again, path })
  )?.catch(() => null)

  if (seen?.status === 'listed') {
    await ask(projectId, FILES_RPC.keep, { files: seen.files, git: seen.git, location_id, more: seen.more })
  } else if (seen?.status !== 'recent') {
    await ask(projectId, FILES_RPC.keep, {
      location_id,
      trouble: seen?.status === 'trouble' ? seen.trouble : 'failed'
    })
  }
}

async function look(projectId: string, reach: Reach, again: boolean): Promise<void> {
  const { places } = await ask(projectId, FILES_RPC.look, { project_id: projectId })

  for (const { location_id } of places) {
    // The commits of the copies here are those of the look just made.
    const place = $projectFiles.get()[projectId]?.places.find(known => known.location_id === location_id)

    if (place && place.place !== 'laptop' && inReach(place.place, reach)) {
      await lookThere(projectId, place, again).catch((error: unknown) => {
        // It left the project meanwhile. The others are still looked at.
        if (!(error instanceof Error && error.name === 'WorkRefusal')) {
          throw error
        }
      })
    }
  }
}

const running = new Map<string, { done: Promise<void>; why: string }>()

/** One look at a project at a time. One for the same reason is that one; any other comes after it. */
function lookOnce(projectId: string, reach: Reach, why: string, again = false): Promise<void> {
  const under = running.get(projectId)

  if (under?.why === why) {
    return under.done
  }

  const done = (under?.done ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => look(projectId, reach, again))
    .finally(() => running.get(projectId)?.done === done && running.delete(projectId))

  running.set(projectId, { done, why })

  return done
}

export interface ProjectFiles {
  /** Null until the first answer. */
  answer: FilesAnswer | null
  /** Why the last call gave nothing. */
  error: null | string
  looking: boolean
  refresh: () => void
}

/** `changed`: a word that is another one when there may be new files, such as after a place was added; empty while that
 *  is not known yet. */
export function useProjectFiles(projectId: string, reach: Reach, changed: string): ProjectFiles {
  const answer = useStore($projectFiles)[projectId] ?? null
  const brought = useStore($broughtFiles)[projectId] ?? 0
  const [first] = useState(brought)
  const [error, setError] = useState<null | string>(null)
  const [looking, setLooking] = useState(0)
  const hpc = inReach('hpc', reach)
  const expedition = inReach('expedition', reach)

  const run = useCallback(
    (work: () => Promise<unknown>) => {
      let there = true

      setLooking(count => count + 1)
      work()
        .then(
          () => there && setError(null),
          (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
        )
        .finally(() => setLooking(count => count - 1))

      return () => {
        there = false
      }
    },
    []
  )

  useEffect(() => {
    void ask(projectId, FILES_RPC.list, { project_id: projectId }).catch(() => undefined)
  }, [projectId])

  useEffect(
    () => (changed ? run(() => lookOnce(projectId, reach, `${changed} ${hpc} ${expedition}`)) : undefined),
    // Only what can be reached matters of `reach`, which is a new object each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [changed, expedition, hpc, projectId, run]
  )

  useEffect(
    () => (brought > first ? run(() => lookOnce(projectId, reach, `brought ${brought}`, true)) : undefined),
    // As above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [brought, first, projectId, run]
  )

  return { answer, error, looking: looking > 0, refresh: () => void run(() => lookOnce(projectId, reach, 'asked', true)) }
}
