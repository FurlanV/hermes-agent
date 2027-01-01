/**
 * Test fixture for F39 slice 04: stand-ins for the plugin's `location.*` calls and for main's look at a place on the HPC
 * and on Expedition. They keep a list, join copies of a repository and refuse as the real ones do
 * (athena:tests/client/test_projects_locations.py, electron/athena/project-locations.test.ts).
 */

import { vi } from 'vitest'

import type { ExpeditionState } from '../../../electron/athena/expedition-types'
import type { HpcClusterState } from '../../../electron/athena/hpc-cluster-types'
import type {
  AthenaProjectLocationsApi,
  ProjectLocationGit
} from '../../../electron/athena/project-location-types'
import { $expedition } from '../managed/expedition'
import { $hpcCluster } from '../managed/hpc-cluster'

import { $projectLocations, type Location } from './locations'
import { refusedBy } from './work-fixture'

export const GIT: ProjectLocationGit = {
  branch: 'main',
  head: 'a1b2c3d4',
  remote: 'https://git.example.org/lab/cohort.git'
}

export const HOME_FOLDER = '/Users/someone/Documents/Athena/Cohort study'
export const HPC_FOLDER = '/hpf/projects/lab/cohort'

export const location = (over: Partial<Location>): Location => ({
  checked_at: Math.floor(Date.now() / 1000),
  git: null,
  holds: 'documents',
  id: 'l_home',
  is_main: true,
  label: null,
  main_folder: false,
  path: HOME_FOLDER,
  place: 'laptop',
  project_id: 'p_0a1b2c3d',
  same_as: null,
  state: 'ok',
  ...over
})

export const homeFolder = (over: Partial<Location> = {}): Location => location({ main_folder: true, ...over })

export const onHpc = (over: Partial<Location> = {}): Location =>
  location({ git: GIT, holds: 'code', id: 'l_hpc', path: HPC_FOLDER, place: 'hpc', ...over })

/** What hermes says of a folder on this computer. */
export interface Here {
  chats?: number
  git?: null | ProjectLocationGit
  line?: string
  names?: string[]
  state?: 'missing' | 'ok' | 'read_only' | 'refused'
}

export interface FakeLocations {
  /** By path. A folder that is not in it is missing. */
  here: Record<string, Here>
  list: Location[]
  main: { [Call in keyof AthenaProjectLocationsApi]: ReturnType<typeof vi.fn<AthenaProjectLocationsApi[Call]>> }
  /** Answers a `plugin.athena_projects.location.*` call; undefined for any other. */
  request: (method: string, params?: Record<string, unknown>) => unknown
}

const look = (here: Here | undefined, path: string) => ({
  chats: 0,
  git: null,
  line: here ? '' : 'There is no folder here.',
  names: [],
  path,
  state: here ? 'ok' : 'missing',
  ...here
})

export function fakeLocations(list: Location[] = [homeFolder()]): FakeLocations {
  let made = 0

  const answer = (project_id: unknown) => ({ locations: structuredClone(fake.list), project_id })

  const save = (params: Record<string, unknown>) => {
    const old = fake.list.find(({ id }) => id === params.id)

    if (old) {
      fake.list = fake.list.map(place =>
        place.id === old.id
          ? { ...place, ...params, checked_at: Math.floor(Date.now() / 1000) }
          : params.is_main
            ? { ...place, is_main: false }
            : place
      )

      return { ...answer(old.project_id), id: old.id }
    }

    const { line, state, ...found } = look(fake.here[params.path as string], params.path as string)

    if (params.place === 'laptop' && state !== 'ok' && state !== 'read_only') {
      throw refusedBy(`not_allowed: ${line}`)
    }

    const git = (params.place === 'laptop' ? found.git : params.git) as Location['git']
    const same = git && fake.list.find(place => place.git?.remote === git.remote)
    const added = location({ ...(params as Partial<Location>), git, id: `l_new${++made}` })

    fake.list = [...fake.list, { ...added, is_main: !same, same_as: same ? (same.same_as ?? same.id) : null }]

    return { ...answer(params.project_id), id: added.id }
  }

  const fake: FakeLocations = {
    here: {},
    list,
    main: {
      checkLocation: vi.fn(async ({ path }) =>
        path === HPC_FOLDER
          ? { git: GIT, names: ['src/', 'run.sh'], path, sameAs: null, status: 'ok' as const, writable: true }
          : { status: 'not_found' as const }
      ),
      expeditionProjects: vi.fn(async () => ({
        projects: [
          { id: 'prj_7', name: 'Cohort counts', owner: 'researcher1', permission: 'write' as const, updated_at: null },
          { id: 'prj_8', name: 'Reference tables', owner: 'lab', permission: 'read' as const, updated_at: null }
        ],
        status: 'listed' as const,
        truncated: false
      }))
    },
    request: (method, params = {}) => {
      switch (method) {
        case 'plugin.athena_projects.location.chats':
          return { chats: fake.here[fake.list.find(({ id }) => id === params.id)!.path]?.chats ?? 0 }

        case 'plugin.athena_projects.location.list':
          return answer(params.project_id)

        case 'plugin.athena_projects.location.look':
          return look(fake.here[params.path as string], params.path as string)

        case 'plugin.athena_projects.location.remove':
          fake.list = fake.list.filter(({ id }) => id !== params.id)

          return answer('p_0a1b2c3d')

        case 'plugin.athena_projects.location.save':
          return save(params)

        default:
          return undefined
      }
    }
  }

  return fake
}

/** Rows F19 and F28 as they are when both are set up. Returns the cleanup. */
export function setUpElsewhere(expedition: Partial<ExpeditionState> = {}): () => void {
  $hpcCluster.set({ saved: true, settings: {}, signedIn: true } as unknown as HpcClusterState)
  $expedition.set({
    baseUrl: 'https://workbench.example.org',
    key: { canSave: true, saved: true },
    ...expedition
  })

  return () => {
    $hpcCluster.set(null)
    $expedition.set(null)
    $projectLocations.set({})
  }
}
