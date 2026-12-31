/**
 * F39 slice 04: the folders of a project, on this computer, on the HPC and on Expedition. The plugin `athena_projects`
 * keeps them (`location.*`); hermes looks at a folder here, and main at a place elsewhere. This file asks and caches.
 *
 * - `useLocations(id)`: a project's places, asked when a page opens, when the window gets the focus and when
 *   `projects.db` changed. Places on the HPC are looked at again when the cluster is connected and the last look is
 *   over an hour ago, one at a time.
 * - `lookHere`, `lookOnHpc`, `findOnExpedition`: what a place is, before it is added. Only a place that was found is
 *   offered to be added, so one that is not there is never saved.
 * - `addLocation`, `changeLocation`, `removeLocation`: the plugin decides and answers the whole list.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect, useState } from 'react'

import { $projectsChangeTick } from '@/store/live-sync'
import { requestRoute } from '@/store/recovery-requests'

import type { ExpeditionProject } from '../../../electron/athena/expedition-projects'
import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import type {
  AthenaProjectLocationsApi,
  ProjectLocationCheckResult,
  ProjectLocationGit
} from '../../../electron/athena/project-location-types'
import { $hpcConnection } from '../managed/hpc-connection'

import { EXPEDITION_PROBLEMS, hpcProblem, LOCATION_TEXT, type PlaceProblem } from './location-words'
import { askPlugin } from './store'

export type Place = 'expedition' | 'hpc' | 'laptop'
export type Holds = 'code' | 'data' | 'documents' | 'mixed'
/** `unknown`: it is there, and Athena cannot read it. */
export type LocationState = 'missing' | 'ok' | 'read_only' | 'unknown'

/** A place as the plugin keeps it. */
export interface Location {
  /** Unix seconds of the last look; null for none. */
  checked_at: null | number
  git: null | ProjectLocationGit
  holds: Holds
  id: string
  /** The main copy of its repository. A place that is a copy of nothing is its own. */
  is_main: boolean
  /** On Expedition: the project's name. */
  label: null | string
  /** The project's own folder on this computer. */
  main_folder: boolean
  /** On Expedition: the project's id. */
  path: string
  place: Place
  project_id: string
  /** The first copy of the same repository; null for that one, and for a copy of nothing. */
  same_as: null | string
  state: LocationState
}

/** A place that was found, and is not in a project yet. */
export interface FoundPlace {
  /** How many chats work there and would come to the project. */
  chats: number
  git: null | ProjectLocationGit
  label: null | string
  /** Names of what is in it, a folder's with `/` at its end. */
  names: readonly string[]
  path: string
  place: Place
  state: 'ok' | 'read_only'
}

/** One the user chose to add. */
export interface NewPlace extends FoundPlace {
  holds: Holds
}

export type Looked = { found: FoundPlace } | { problem: PlaceProblem }

export const LOCATION_RPC = {
  chats: 'plugin.athena_projects.location.chats',
  list: 'plugin.athena_projects.location.list',
  look: 'plugin.athena_projects.location.look',
  remove: 'plugin.athena_projects.location.remove',
  save: 'plugin.athena_projects.location.save'
} as const

/** The parameter of a project's page that shows its settings. */
export const SETTINGS_PARAM = 'settings'

export const openProjectSettings = (projectId: string): void =>
  requestRoute(`${FOLDER_PAGE_ROUTE}?${new URLSearchParams({ id: projectId, [SETTINGS_PARAM]: '1' })}`)

const locationsApi = (): AthenaProjectLocationsApi | undefined =>
  (window as { athenaDesktop?: { projects?: AthenaProjectLocationsApi } }).athenaDesktop?.projects

// ── what a folder holds ───────────────────────────────────────────────────────

const HOLD_NAMES: readonly (readonly [Exclude<Holds, 'mixed'>, RegExp])[] = [
  [
    'code',
    /^(?:src|scripts?|workflows?|slurm|\.git|makefile|dockerfile|snakefile|pyproject\.toml|package\.json|description)\/?$|\.(?:py|r|rmd|ipynb|sh|sbatch|pl|jl|js|ts|c|cc|cpp|h|java|go|rs|nf|smk|wdl|sql|m)$/i
  ],
  [
    'data',
    /^(?:data|raw|results?|output|fastqs?|bams?|vcfs?)\/$|\.(?:csv|tsv|parquet|h5|h5ad|hdf5|rds|rdata|feather|bam|bai|cram|crai|vcf|bcf|bed|gtf|gff3?|fa|fasta|fastq|fq|npy|npz|sqlite|db|json|jsonl|zarr)(?:\.(?:gz|bz2|xz|zst|tbi|csi))?\/?$/i
  ],
  ['documents', /^(?:docs?|documents|papers|manuscripts?|notes)\/$|\.(?:docx?|pdf|pptx?|xlsx?|odt|rtf|md|txt|tex|bib)$/i]
]

/** A guess, from the names alone, that the user can change. A readme says nothing of the rest. */
export function guessHolds(names: readonly string[], git: boolean): Holds {
  if (git) {
    return 'code'
  }

  const told = names.filter(name => !/^(?:readme|license)\b/i.test(name))

  const counts = HOLD_NAMES.map(([holds, pattern]) => ({
    count: told.filter(name => pattern.test(name)).length,
    holds
  })).sort((a, b) => b.count - a.count)

  const all = counts.reduce((sum, { count }) => sum + count, 0)

  return all > 0 && counts[0]!.count >= all * 0.75 ? counts[0]!.holds : 'mixed'
}

// ── what a place is, before it is added ───────────────────────────────────────

interface LookAnswer {
  chats: number
  git: null | ProjectLocationGit
  line: string
  names: string[]
  path: string
  state: 'missing' | 'ok' | 'read_only' | 'refused'
}

/** A folder of the HPC that is not cleared from time to time (`is_scratch` of the plugin). */
export const isProjectSpace = ({ path, place }: Pick<Location, 'path' | 'place'>): boolean =>
  place === 'hpc' && !path.split('/').some(part => /^scratch/i.test(part))

/** A folder on this computer. `projectId` null: for a project that is not made yet. */
export async function lookHere(projectId: null | string, path: string): Promise<Looked> {
  try {
    const answer = await askPlugin<LookAnswer>(LOCATION_RPC.look, { path, project_id: projectId })

    return answer.state === 'ok' || answer.state === 'read_only'
      ? { found: { ...answer, label: null, place: 'laptop', state: answer.state } }
      : { problem: { text: answer.line } }
  } catch (error) {
    return { problem: { text: error instanceof Error ? error.message : String(error) } }
  }
}

async function checkHpc(path: string, others: readonly string[]): Promise<null | ProjectLocationCheckResult> {
  const answer = await locationsApi()
    ?.checkLocation({ others: [...others], path })
    .catch(() => null)

  return answer ?? null
}

/** A folder on the HPC. `others`: the project's folders there already. */
export async function lookOnHpc(path: string, others: readonly string[]): Promise<Looked> {
  const answer = await checkHpc(path, others)

  if (answer?.status !== 'ok') {
    return { problem: hpcProblem(answer) }
  }

  if (answer.sameAs !== null) {
    return { problem: { text: LOCATION_TEXT.sameFolder(answer.sameAs) } }
  }

  const { git, names, path: real, writable } = answer

  return {
    found: { chats: 0, git, label: null, names, path: real, place: 'hpc', state: writable ? 'ok' : 'read_only' }
  }
}

export type ExpeditionFound = { problem: PlaceProblem } | { projects: ExpeditionProject[]; truncated: boolean }

/** The projects on Expedition the user can open, with `search` in their name. */
export async function findOnExpedition(search: string): Promise<ExpeditionFound> {
  const answer = await locationsApi()
    ?.expeditionProjects(search ? { search } : {})
    .catch(() => null)

  return answer?.status === 'listed'
    ? { projects: answer.projects.filter(project => project.permission !== 'none'), truncated: answer.truncated }
    : { problem: EXPEDITION_PROBLEMS[answer?.status ?? 'bad_request'] }
}

export const expeditionPlace = (project: ExpeditionProject): FoundPlace => ({
  chats: 0,
  git: null,
  label: project.name,
  names: [],
  path: project.id,
  place: 'expedition',
  state: project.permission === 'read' ? 'read_only' : 'ok'
})

// ── the places of a project ───────────────────────────────────────────────────

export const $projectLocations = atom<Readonly<Record<string, readonly Location[]>>>({})

interface ListAnswer {
  locations: Location[]
  project_id: string
}

function keep({ locations, project_id }: ListAnswer): void {
  if (JSON.stringify($projectLocations.get()[project_id]) !== JSON.stringify(locations)) {
    $projectLocations.set({ ...$projectLocations.get(), [project_id]: locations })
  }
}

const change = async (method: string, params: Record<string, unknown>): Promise<void> =>
  keep(await askPlugin<ListAnswer>(method, params))

export const loadLocations = (projectId: string): Promise<void> => change(LOCATION_RPC.list, { project_id: projectId })

export const addLocation = (projectId: string, { git, holds, label, path, place, state }: NewPlace): Promise<void> =>
  change(LOCATION_RPC.save, {
    holds,
    path,
    place,
    project_id: projectId,
    // What a folder here is, hermes sees for itself.
    ...(place === 'laptop' ? {} : { git, label, state })
  })

export const changeLocation = (location: Location, changed: { holds?: Holds; is_main?: true }): Promise<void> =>
  change(LOCATION_RPC.save, { id: location.id, ...changed })

export const removeLocation = (location: Location): Promise<void> => change(LOCATION_RPC.remove, { id: location.id })

/** How many chats are in the project by this folder alone. */
export const chatsWith = async (location: Location): Promise<number> =>
  (await askPlugin<{ chats: number }>(LOCATION_RPC.chats, { id: location.id })).chats

/** Look at a place again and keep what was found. Answers what is in the way of a look; null when it was made. */
export async function lookAgain(location: Location): Promise<null | PlaceProblem> {
  const seen =
    location.place === 'hpc'
      ? await seenOnHpc(location)
      : location.place === 'expedition'
        ? await seenOnExpedition(location)
        : { state: undefined }

  if ('problem' in seen) {
    return seen.problem
  }

  try {
    await change(LOCATION_RPC.save, { id: location.id, ...seen })

    return null
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error) }
  }
}

type Seen = { git?: null | ProjectLocationGit; state: LocationState } | { problem: PlaceProblem }

const GONE: readonly string[] = ['not_a_folder', 'not_found']
const CLOSED: readonly string[] = ['refused', 'unreadable', 'unresolvable']

async function seenOnHpc({ path }: Location): Promise<Seen> {
  const answer = await checkHpc(path, [])

  if (answer?.status === 'ok') {
    return { git: answer.git, state: answer.writable ? 'ok' : 'read_only' }
  }

  return answer && GONE.includes(answer.status)
    ? { state: 'missing' }
    : answer && CLOSED.includes(answer.status)
      ? { state: 'unknown' }
      : { problem: hpcProblem(answer) }
}

async function seenOnExpedition({ label, path }: Location): Promise<Seen> {
  const answer = await findOnExpedition(label ?? '')

  if ('problem' in answer) {
    return answer
  }

  const project = answer.projects.find(({ id }) => id === path)

  return { state: project ? expeditionPlace(project).state : 'missing' }
}

const STALE_SECONDS = 3600

/** Look at the HPC's places that were not looked at for an hour. The first that gets no answer ends it. */
async function lookAtStale(projectId: string): Promise<void> {
  const before = Date.now() / 1000 - STALE_SECONDS

  for (const location of $projectLocations.get()[projectId] ?? []) {
    if (location.place === 'hpc' && (location.checked_at ?? 0) < before && (await lookAgain(location))) {
      return
    }
  }
}

export interface ProjectLocations {
  /** Why the list could not be read. */
  error: null | string
  /** Null until the first answer. */
  locations: null | readonly Location[]
  reload: () => void
}

export function useLocations(projectId: string): ProjectLocations {
  const locations = useStore($projectLocations)[projectId] ?? null
  const { state } = useStore($hpcConnection)
  const [error, setError] = useState<null | string>(null)
  const [asked, setAsked] = useState(0)
  const connected = state === 'connected' || state === 'paused'
  const known = locations !== null

  useEffect(() => {
    let there = true

    const load = () =>
      void loadLocations(projectId).then(
        () => there && setError(null),
        (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
      )

    load()

    const offDatabase = $projectsChangeTick.listen(load)

    window.addEventListener('focus', load)

    return () => {
      there = false
      offDatabase()
      window.removeEventListener('focus', load)
    }
  }, [asked, projectId])

  useEffect(() => {
    if (connected && known) {
      void lookAtStale(projectId)
    }
  }, [connected, known, projectId])

  return { error, locations, reload: () => setAsked(count => count + 1) }
}
