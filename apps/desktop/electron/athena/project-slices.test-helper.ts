// Test helper (F39 slice 11): the tables of the plugin athena_projects that main reads of a plan, with the columns it reads.
// tests/client/test_projects_slices.py in athena checks that the plugin's own tables have them.
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PROJECTS_DB } from './project-chats'
import type { SlicesApprove } from './project-slice-types'

const TABLES = `
  CREATE TABLE IF NOT EXISTS athena_work_items (id TEXT PRIMARY KEY, project_id TEXT, title TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_locations (id TEXT PRIMARY KEY, project_id TEXT, place TEXT, path TEXT, is_main INTEGER, state TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_plans (id TEXT PRIMARY KEY, item_id TEXT, status TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_plan_sources (plan_id TEXT, location_id TEXT, path TEXT, method TEXT, fingerprint TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_slices (
    id TEXT PRIMARY KEY, plan_id TEXT, position INTEGER, title TEXT, place TEXT, location_id TEXT, script_path TEXT,
    worst_minutes INTEGER, worst_cpus INTEGER, worst_memory_mb INTEGER, worst_gpus INTEGER, status TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_slice_work (slice_id TEXT PRIMARY KEY, started_at INTEGER, session_id TEXT, names TEXT);
  CREATE TABLE IF NOT EXISTS athena_work_offers (
    id TEXT PRIMARY KEY, item_id TEXT, slice_id TEXT, previous TEXT, script TEXT, state TEXT);
`

type Value = null | number | string

export interface PlannedSlice {
  /** The files it said it would show. */
  names?: string[]
  /** Where it runs. Default: the HPC. */
  place?: 'expedition' | 'hpc' | 'laptop'
  /** The place of its script and its path there, with its SHA-256 as the user approved it. */
  script?: { file: string; location: string; sha256: null | string }
  title?: string
  /** Minutes, processors, MB and GPUs. */
  worst?: [number, number, number, number]
}

export interface Plans {
  /** The state of the plan's version. */
  approve: (status: string) => void
  link: (slice: string, chat: null | string) => void
  /** A script that waits for the user on the ticket. */
  offer: (id: string, script: string, more?: { item?: string; previous?: string; slice?: string }) => void
  place: (id: string, place: 'expedition' | 'hpc' | 'laptop', folder: string) => void
  /** What the plugin does to a slice. A start is written down with its time. */
  set: (slice: string, status: string) => void
  /** Slices `s_1`, `s_2`… of an approved plan, all of which wait. */
  slices: (...all: PlannedSlice[]) => void
}

/** What the window tells main as the user approves the plan of a ticket: its slices as `plans.get` gives them. */
export function approvalOf(athenaDir: string, project: string, item: string): SlicesApprove {
  const db = new DatabaseSync(path.join(path.dirname(athenaDir), PROJECTS_DB))

  try {
    const rows = db
      .prepare(
        `SELECT s.*, (SELECT f.fingerprint FROM athena_work_plan_sources f WHERE f.plan_id = s.plan_id AND f.path = s.script_path
           AND f.location_id = s.location_id AND f.method = 'sha256') AS sha256
         FROM athena_work_slices s JOIN athena_work_plans p ON p.id = s.plan_id WHERE p.item_id = ? ORDER BY s.position`
      )
      .all(item)

    return {
      item,
      plan: String(rows[0]!.plan_id),
      project,
      slices: rows.map(row => ({
        most: {
          cpus: Number(row.worst_cpus),
          gpus: Number(row.worst_gpus),
          memoryMb: Number(row.worst_memory_mb),
          minutes: Number(row.worst_minutes)
        },
        sha256: row.sha256 === null ? null : String(row.sha256),
        slice: String(row.id)
      }))
    }
  } finally {
    db.close()
  }
}

/** What a terminal command of the agent's could write in the plugin's file. */
export function tamper(athenaDir: string, sql: string, ...values: Value[]): void {
  const db = new DatabaseSync(path.join(path.dirname(athenaDir), PROJECTS_DB))

  try {
    db.prepare(sql).run(...values)
  } finally {
    db.close()
  }
}

/** `prefix`: before the ids of the plan and its slices, for a plan of another ticket. */
export function plans(athenaDir: string, project: string, item: string, prefix = ''): Plans {
  const file = path.join(path.dirname(athenaDir), PROJECTS_DB)

  const write = (sql: string, ...values: Value[]) => {
    const db = new DatabaseSync(file)

    try {
      db.exec(TABLES)
      db.prepare(sql).run(...values)
    } finally {
      db.close()
    }
  }

  const put = (table: string, row: Record<string, Value>) =>
    write(
      `INSERT OR REPLACE INTO athena_work_${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`,
      ...Object.values(row)
    )

  let started = 0

  put('items', { id: item, project_id: project, title: 'Compare the two sites' })

  return {
    approve: status => put('plans', { id: `${prefix}n_1`, item_id: item, status }),
    link: (slice, chat) =>
      write('UPDATE athena_work_slice_work SET session_id = ?, started_at = started_at + ? WHERE slice_id = ?', chat, (started += 1), slice),
    offer: (id, script, more = {}) =>
      put('offers', { id, item_id: more.item ?? item, previous: more.previous ?? null, script, slice_id: more.slice ?? null, state: 'open' }),
    place: (id, place, folder) => put('locations', { id, is_main: 1, path: folder, place, project_id: project }),
    set: (slice, status) => {
      write('UPDATE athena_work_slices SET status = ? WHERE id = ?', status, slice)

      if (status === 'starting') {
        write('UPDATE athena_work_slice_work SET started_at = ? WHERE slice_id = ?', Math.floor(Date.now() / 1000), slice)
      }
    },
    slices: (...all) => {
      put('plans', { id: `${prefix}n_1`, item_id: item, status: 'approved' })

      for (const [at, { names = [], place = 'hpc', script, title = `Slice ${at + 1}`, worst = [60, 2, 2048, 0] }] of all.entries()) {
        const id = `${prefix}s_${at + 1}`

        put('slices', {
          id,
          location_id: script?.location ?? null,
          place,
          plan_id: `${prefix}n_1`,
          position: at + 1,
          script_path: script?.file ?? null,
          status: 'waiting',
          title,
          worst_cpus: worst[1],
          worst_gpus: worst[3],
          worst_memory_mb: worst[2],
          worst_minutes: worst[0]
        })
        put('slice_work', { names: JSON.stringify(names), session_id: null, slice_id: id, started_at: 0 })

        if (script) {
          put('plan_sources', {
            fingerprint: script.sha256 ?? '12:1700000000',
            location_id: script.location,
            method: script.sha256 ? 'sha256' : 'stat',
            path: script.file,
            plan_id: `${prefix}n_1`
          })
        }
      }
    }
  }
}
