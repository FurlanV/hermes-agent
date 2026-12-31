/**
 * Test fixture for F39 slice 12: stand-ins for the plugin's `files.*` calls and for main's listing of a place on the HPC
 * and on Expedition. The plugin's rows are written out here; how it makes them is tested in the plugin
 * (athena:tests/client/test_projects_files.py), and main's listing in electron/athena/project-files.test.ts.
 */

import { vi } from 'vitest'

import type { AthenaProjectFilesApi } from '../../../electron/athena/project-file-types'

import { $projectFiles, type FileAt, type FilePlace, type FileRow } from './file-store'
import type { Location } from './locations'
import { PROJECT } from './work-fixture'

/** Thursday 10 December 2026, 09:00 on this computer. */
export const NOW = new Date(2026, 11, 10, 9).getTime() / 1000
/** The Monday before it, 14:10. */
export const MONDAY = new Date(2026, 11, 7, 14, 10).getTime() / 1000

export const at = (location: Location, path = '', over: Partial<FileAt> = {}): FileAt => ({
  exact: true,
  is_main: location.is_main,
  listed_at: NOW,
  location_id: location.id,
  managed_path: null,
  path: path ? `${location.path}/${path}` : location.path,
  place: location.place,
  scratch: false,
  ...over
})

export const fileRow = (name: string, where: FileAt[], over: Partial<FileRow> = {}): FileRow => ({
  at: where,
  count: null,
  git: null,
  group: 'documents',
  id: `${where[0]!.location_id}:file:${name}`,
  kind: 'file',
  modified_at: MONDAY,
  more: false,
  name,
  needed_by: [],
  secret: false,
  size: 2048,
  what: null,
  whole_place: false,
  within: null,
  ...over
})

export const folderRow = (name: string, where: FileAt[], over: Partial<FileRow> = {}): FileRow =>
  fileRow(name, where, { count: 3, id: `${where[0]!.location_id}:folder:${name}`, kind: 'folder', size: 5 * 1024 ** 2, ...over })

const placeOf = ({ id, label, path, place }: Location): FilePlace => ({
  commits: [],
  label,
  listed_at: NOW,
  location_id: id,
  more: '',
  name: path.split('/').at(-1)!,
  names: 12,
  path,
  place,
  trouble: ''
})

export interface FakeFiles {
  /** The files of a row, by its id. */
  inside: Record<string, FileRow[]>
  main: { [Call in keyof AthenaProjectFilesApi]: ReturnType<typeof vi.fn<AthenaProjectFilesApi[Call]>> }
  places: FilePlace[]
  /** Answers a `plugin.athena_projects.files.*` call; undefined for any other. */
  request: (method: string, params?: Record<string, unknown>) => unknown
  rows: FileRow[]
}

export function fakeFiles(locations: readonly Location[], rows: FileRow[] = []): FakeFiles {
  const answer = (shown: FileRow[], left = 0) =>
    structuredClone({ left, now: NOW, places: fake.places, project_id: PROJECT, rows: shown })

  const list = ({ find, inside, place }: Record<string, unknown>) => {
    if (inside) {
      return answer(fake.inside[inside as string] ?? [])
    }

    const words = String(find ?? '').toLowerCase()
    const all = [...fake.rows, ...(find ? Object.values(fake.inside).flat() : [])]

    return answer(
      all.filter(
        row => row.name.toLowerCase().includes(words) && (!place || row.at.some(where => where.place === place))
      )
    )
  }

  const keep = ({ location_id, more, trouble }: Record<string, unknown>) => {
    fake.places = fake.places.map(place =>
      place.location_id !== location_id
        ? place
        : trouble
          ? { ...place, trouble: String(trouble) }
          : { ...place, listed_at: NOW, more: more as FilePlace['more'], trouble: '' }
    )

    return answer(fake.rows)
  }

  const fake: FakeFiles = {
    inside: {},
    main: {
      listExpeditionFiles: vi.fn(async () => ({ files: [], git: null, more: '' as const, status: 'listed' as const })),
      listHpcFiles: vi.fn(async () => ({ files: [], git: null, more: '' as const, status: 'listed' as const }))
    },
    places: locations.map(placeOf),
    request: (method, params = {}) => {
      switch (method) {
        case 'plugin.athena_projects.files.keep':
          return keep(params)

        case 'plugin.athena_projects.files.list':
          return list(params)

        case 'plugin.athena_projects.files.look':
          return answer(fake.rows)

        default:
          return undefined
      }
    },
    rows
  }

  return fake
}

export const forgetFiles = (): void => $projectFiles.set({})
