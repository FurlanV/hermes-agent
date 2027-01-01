// Athena's Project section (F39 slice 13): the folders of a project, as main reads them for itself.
//
// A window names a project and one of its places by their ids. Where that place is, main reads from `projects.db`, read
// only, each time: no path of a folder comes from the window. The rows are the plugin's (`athena_work_locations`,
// athena_projects/locations.py), beside hermes's `projects`.

import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PROJECTS_DB } from './project-chats'

const LOCATIONS = 'athena_work_locations'
const RESULTS = 'athena_work_results'

/** How long a read waits for a writer that locks the file. */
const BUSY_MS = 1000

/** An id as hermes and the plugin make them. */
const ID = /^[A-Za-z0-9_.:-]{1,128}$/

export interface ProjectPlace {
  id: string
  isMain: boolean
  path: string
  place: 'expedition' | 'hpc' | 'laptop'
  /** It was seen that nothing can be written there. */
  readOnly: boolean
}

export interface ProjectPlaces {
  id: string
  /** The project's main folder on this computer; null when it has none. */
  main: null | string
  places: ProjectPlace[]
}

export const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)

function reading<T>(hermesHome: string, read: (db: DatabaseSync) => T): null | T {
  const file = path.join(hermesHome, PROJECTS_DB)

  if (!existsSync(file)) {
    return null
  }

  const db = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MS })

  try {
    return read(db)
  } finally {
    db.close()
  }
}

const hasTable = (db: DatabaseSync, name: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined

/** The places of a project; null when there is no such project. Throws when the database cannot be read. */
export function projectPlaces(hermesHome: string, project: string): null | ProjectPlaces {
  return reading(hermesHome, db => {
    const row = db.prepare('SELECT id, primary_path FROM projects WHERE id = ?').get(project)

    if (!row) {
      return null
    }

    const rows = hasTable(db, LOCATIONS)
      ? db.prepare(`SELECT id, place, path, is_main, state FROM ${LOCATIONS} WHERE project_id = ? ORDER BY rowid`).all(project)
      : []

    return {
      id: project,
      main: typeof row.primary_path === 'string' && row.primary_path !== '' ? row.primary_path : null,
      places: rows.map(place => ({
        id: String(place.id),
        isMain: Boolean(place.is_main),
        path: String(place.path),
        place: place.place as ProjectPlace['place'],
        readOnly: place.state === 'read_only'
      }))
    }
  })
}

/** The main folders of all projects. */
export const mainFolders = (hermesHome: string): string[] =>
  reading(hermesHome, db =>
    db
      .prepare("SELECT DISTINCT primary_path FROM projects WHERE primary_path IS NOT NULL AND primary_path != ''")
      .all()
      .map(row => String(row.primary_path))
  ) ?? []

/** One place of a project, by the ids a window gives; null when the project does not have it. */
export function placeOf(
  hermesHome: string,
  project: unknown,
  location: unknown
): null | { place: ProjectPlace; project: ProjectPlaces } {
  const found = isId(project) && isId(location) ? projectPlaces(hermesHome, project) : null
  const place = found?.places.find(one => one.id === location)

  return found && place ? { place, project: found } : null
}

/**
 * The results a slice of an approved plan names, as the plan has them (`athena_work_results`, which the plugin fills when
 * the user approves the plan). Empty when it names none.
 */
export function namedResults(hermesHome: string, slice: string): string[] {
  return (
    reading(hermesHome, db =>
      hasTable(db, RESULTS)
        ? db
            .prepare(`SELECT path FROM ${RESULTS} WHERE slice_id = ? ORDER BY position`)
            .all(slice)
            .map(row => String(row.path))
        : []
    ) ?? []
  )
}

/** A ticket's title, for a dialog of main's; null when there is no such ticket, or it cannot be read now. */
export function ticketTitle(hermesHome: string, item: string): null | string {
  try {
    return reading(hermesHome, db => {
      const row = hasTable(db, 'athena_work_items')
        ? db.prepare('SELECT title FROM athena_work_items WHERE id = ?').get(item)
        : undefined

      return typeof row?.title === 'string' ? row.title : null
    })
  } catch {
    return null
  }
}
