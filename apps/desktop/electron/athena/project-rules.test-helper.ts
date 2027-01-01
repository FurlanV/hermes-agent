// Test helper (F39 slice 05): hermes's two files that say which project a chat is in, with the columns main reads, in the
// Profile of a test. tests/hermes_cli/test_athena_chat_project_main.py checks main against hermes's own files.
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { CHATS_DB, PROJECTS_DB } from './project-chats'

export interface Places {
  /** A chat works in this folder; null: it has none. Asked again it moves there. `ended`: it is over, and why. */
  chat: (id: string, cwd: null | string, more?: { ended?: string; parent?: string; repository?: string; title?: string }) => void
  /** A folder of the Profile's computer, made. */
  folder: (name: string) => string
  /** A folder of a project on the HPC, as athena_projects keeps it. */
  onHpc: (project: string, folder: string) => void
  /** A project of Expedition in a project. */
  onExpedition: (project: string, id: string) => void
  /** A project with these folders; answers its id. */
  project: (id: string, name: string, folders: readonly string[], archived?: boolean) => string
  /** The project is removed. */
  without: (id: string) => void
}

export function hermesPlaces(athenaDir: string): Places {
  const home = path.dirname(athenaDir)
  const disk = path.join(home, 'disk')
  let made = 0

  rmSync(disk, { force: true, recursive: true })

  const writing = (file: string, sql: string, ...values: (null | number | string)[]) => {
    const db = new DatabaseSync(path.join(home, file))

    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT, archived INTEGER, created_at INTEGER, primary_path TEXT);
        CREATE TABLE IF NOT EXISTS project_folders (project_id TEXT, path TEXT);
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY, cwd TEXT, git_repo_root TEXT, parent_session_id TEXT, title TEXT, ended_at REAL, end_reason TEXT
        );
      `)
      db.prepare(sql).run(...values)
    } finally {
      db.close()
    }
  }

  const located = (project: string, place: string, at: string) => {
    writing(PROJECTS_DB, 'CREATE TABLE IF NOT EXISTS athena_work_locations (project_id TEXT, place TEXT, path TEXT)')
    writing(PROJECTS_DB, 'INSERT INTO athena_work_locations VALUES (?, ?, ?)', project, place, at)
  }

  return {
    chat: (id, cwd, more = {}) =>
      writing(
        CHATS_DB,
        'INSERT OR REPLACE INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        cwd,
        more.repository ?? null,
        more.parent ?? null,
        more.title ?? null,
        more.ended ? 1 : null,
        more.ended ?? null
      ),
    folder: name => {
      mkdirSync(path.join(disk, name), { recursive: true })

      return path.join(disk, name)
    },
    onExpedition: (project, id) => located(project, 'expedition', id),
    onHpc: (project, folder) => located(project, 'hpc', folder),
    project: (id, name, folders, archived = false) => {
      writing(PROJECTS_DB, 'INSERT OR REPLACE INTO projects (id, name, archived, created_at) VALUES (?, ?, ?, ?)', id, name, Number(archived), (made += 1))
      writing(PROJECTS_DB, 'DELETE FROM project_folders WHERE project_id = ?', id)

      for (const folder of folders) {
        writing(PROJECTS_DB, 'INSERT INTO project_folders VALUES (?, ?)', id, folder)
      }

      return id
    },
    without: id => {
      writing(PROJECTS_DB, 'DELETE FROM projects WHERE id = ?', id)
      writing(PROJECTS_DB, 'DELETE FROM project_folders WHERE project_id = ?', id)
    }
  }
}
