/**
 * F39 slice 13: bringing a project's files where they are needed. Main does all of it and decides what is allowed
 * (electron/athena/project-bring.ts); this file asks, asks the user what main leaves to them, and keeps what was said of
 * each file until the next time.
 *
 * - Nothing here replaces a file: where one has the name, main says so and the user may keep both.
 * - `$bringing`: by a file's place and path, what runs for it now, or what the last try said.
 * - `useBringing(id, hpc)`: keeps a project's results and moves. The files are listed again when main brought some or a move
 *   ended (`$broughtFiles`, file-store.ts).
 */

import { atom } from 'nanostores'
import { useEffect } from 'react'

import { confirm } from '@/store/confirm'

import type {
  AthenaProjectBringApi,
  CloneAsk,
  CopyResult,
  MeasuredFile,
  MeasureResult,
  ProjectMove,
  ResultsRule,
  ResultsView
} from '../../../electron/athena/project-bring-types'

import {
  cloneStopWords,
  copyProblemWords,
  existsQuestion,
  moveProblemWords,
  pullSaid,
  RULES_TEXT,
  type Said,
  syncedQuestion
} from './bring-words'
import { $broughtFiles, type FileAt, type FilesAnswer } from './file-store'
import { addLocation, guessHolds, lookHere } from './locations'

export type Bringing = { busy: 'copy' | 'pull' } | { said: Said }
export type ShownResults = Extract<ResultsView, { status: 'ok' }>

export const $bringing = atom<Readonly<Record<string, Bringing>>>({})
export const $projectResults = atom<Readonly<Record<string, ShownResults>>>({})
export const $projectMoves = atom<Readonly<Record<string, readonly ProjectMove[]>>>({})

const MOVES_MS = 5_000

const bringApi = (): Partial<AthenaProjectBringApi> | undefined =>
  (window as { athenaDesktop?: { projects?: Partial<AthenaProjectBringApi> } }).athenaDesktop?.projects

export const fileKey = ({ location_id, path }: Pick<FileAt, 'location_id' | 'path'>): string => `${location_id}:${path}`

const setFor = (key: string, now: Bringing | null): void => {
  const { [key]: _gone, ...others } = $bringing.get()

  $bringing.set(now ? { ...others, [key]: now } : others)
}

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const bad = (text: string): Said => ({ text, tone: 'bad' })

/** Run one thing for a file; one at a time for each. */
async function during(at: FileAt, busy: 'copy' | 'pull', work: () => Promise<null | Said>): Promise<void> {
  const key = fileKey(at)
  const now = $bringing.get()[key]

  if (now && 'busy' in now) {
    return
  }

  setFor(key, { busy })

  const said = await work().catch((error: unknown) => bad(words(error)))

  setFor(key, said && { said })
}

/** The path of a file from its place's folder; null for the folder itself. */
export function pathIn(answer: FilesAnswer, at: FileAt): null | string {
  const folder = answer.places.find(place => place.location_id === at.location_id)?.path.replace(/\/+$/, '')

  return folder !== undefined && at.path.startsWith(`${folder}/`) ? at.path.slice(folder.length + 1) : null
}

export const pull = (project: string, at: FileAt): Promise<void> =>
  during(at, 'pull', async () => {
    const result = await bringApi()?.pull?.({ location: at.location_id, project })

    return result ? pullSaid(result) : null
  })

// ── one file ────────────────────────────────────────────────────────────────

/** Copy, and ask the user what main leaves to them. Null: they said no. */
async function asking(copy: (yes: { keepBoth?: true; synced?: true }) => Promise<CopyResult>): Promise<CopyResult | null> {
  let result = await copy({})
  const yes: { keepBoth?: true; synced?: true } = {}

  if (result.status === 'synced') {
    if (!(await confirm(syncedQuestion(result.service)))) {
      return null
    }

    yes.synced = true
    result = await copy(yes)
  }

  if (result.status === 'exists') {
    if (!(await confirm(existsQuestion(result.path)))) {
      return null
    }

    yes.keepBoth = true
    result = await copy(yes)
  }

  return result
}

function copySaid(result: CopyResult | null): null | Said {
  switch (result?.status) {
    case 'copied':
      return { text: result.already ? 'It is there already.' : 'Copied.', tone: 'quiet' }

    case 'problem':
      return bad(copyProblemWords(result.why))

    case undefined:
      return null

    default:
      return bad(copyProblemWords('failed'))
  }
}

export const copyHere = (project: string, at: FileAt, path: string): Promise<void> =>
  during(at, 'copy', async () => {
    const api = bringApi()

    return copySaid(
      api?.copyHere ? await asking(yes => api.copyHere!({ location: at.location_id, path, project, ...yes })) : null
    )
  })

/** Copy a file the user dropped to a folder on the HPC. What went wrong; null when it is there, or they said no. */
export async function sendToHpc(project: string, location: string, path: string): Promise<null | string> {
  const api = bringApi()

  const said = copySaid(
    api?.sendToHpc ? await asking(yes => api.sendToHpc!({ location, path, project, ...yes })) : null
  )

  return said?.tone === 'bad' ? said.text : null
}

export async function measure(project: string, paths: string[]): Promise<MeasuredFile[]> {
  const result: MeasureResult | { status: 'bad_request' } | undefined = await bringApi()?.measure?.({ paths, project })

  return result?.status === 'measured' ? result.files : []
}

// ── moves on the HPC ────────────────────────────────────────────────────────

export async function loadMoves(project: string): Promise<readonly ProjectMove[]> {
  const result = await bringApi()?.moves?.({ project })

  if (result?.status === 'ok') {
    $projectMoves.set({ ...$projectMoves.get(), [project]: result.moves })
  }

  return $projectMoves.get()[project] ?? []
}

/** Start a move. Why it did not start; null when it runs. */
export async function move(project: string, at: FileAt, path: string, to: string): Promise<null | string> {
  const result = await bringApi()?.move?.({ from: { location: at.location_id, path }, project, to })

  if (result?.status !== 'started') {
    return moveProblemWords(result?.status === 'problem' ? result.why : 'failed')
  }

  $projectMoves.set({
    ...$projectMoves.get(),
    [project]: [result.move, ...($projectMoves.get()[project] ?? []).filter(({ id }) => id !== result.move.id)]
  })

  return null
}

// ── the rules, and what they copied ─────────────────────────────────────────

const keepResults = (project: string, view: ResultsView | undefined): boolean => {
  if (view?.status !== 'ok') {
    return false
  }

  $projectResults.set({ ...$projectResults.get(), [project]: view })

  return true
}

export const loadResults = async (project: string): Promise<boolean> =>
  keepResults(project, await bringApi()?.results?.({ project }))

export async function setResultsRule(project: string, rule: Partial<ResultsRule>): Promise<void> {
  if (!keepResults(project, await bringApi()?.setResultsRule?.({ project, rule }))) {
    throw new Error(RULES_TEXT.notSaved)
  }
}

// ── folders of this computer ────────────────────────────────────────────────

/** Add a folder of this computer to the project, as it is found. Rejects with the words that say why not. */
export async function addFolderHere(project: string, path: string): Promise<void> {
  const looked = await lookHere(project, path)

  if ('problem' in looked) {
    throw new Error(looked.problem.text)
  }

  await addLocation(project, { ...looked.found, holds: guessHolds(looked.found.names, looked.found.git !== null) })
}

/** Clone a repository. Where it is now; rejects with the words that say why not. */
export async function clone(ask: CloneAsk): Promise<string> {
  const result = await bringApi()?.clone?.(ask)

  if (result?.status === 'cloned') {
    return result.path
  }

  throw new Error(cloneStopWords(result?.status === 'stopped' ? result.why : result?.status === 'busy' ? 'busy' : 'failed'))
}

export const stopClone = (): void => void bringApi()?.cloneStop?.()

// ── a project's page ────────────────────────────────────────────────────────

const listAgain = (project: string): void =>
  $broughtFiles.set({ ...$broughtFiles.get(), [project]: ($broughtFiles.get()[project] ?? 0) + 1 })

/** Keep what is known of a project's results and moves. `hpc`: whether the HPC is in reach; null when this app does not
 *  have it. */
export function useBringing(project: string, hpc: boolean | null): void {
  useEffect(() => {
    if (hpc !== null) {
      void loadResults(project).catch(() => undefined)
    }

    return bringApi()?.onFilesChanged?.(changed => {
      if (changed === project) {
        if (hpc !== null) {
          void loadResults(project).catch(() => undefined)
        }

        listAgain(project)
      }
    })
  }, [hpc, project])

  useEffect(() => {
    if (!hpc) {
      return
    }

    let there = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const isMoving = (moves: readonly ProjectMove[]) => moves.filter(({ state }) => state === 'moving').map(({ id }) => id)

    const turn = async () => {
      const before = isMoving($projectMoves.get()[project] ?? [])
      const now = isMoving(await loadMoves(project).catch(() => $projectMoves.get()[project] ?? []))

      if (there && before.some(id => !now.includes(id))) {
        listAgain(project)
      }

      arm()
    }

    const arm = () => {
      clearTimeout(timer)

      if (there && isMoving($projectMoves.get()[project] ?? []).length > 0) {
        timer = setTimeout(() => void turn(), MOVES_MS)
      }
    }

    void turn()

    // A move the user starts is looked after from then on.
    const stop = $projectMoves.listen(arm)

    return () => {
      there = false
      clearTimeout(timer)
      stop()
    }
  }, [hpc, project])
}
