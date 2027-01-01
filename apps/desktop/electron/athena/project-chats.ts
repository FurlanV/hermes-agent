// Athena's Project section (F39 slice 05): which project a chat is in, as main works it out for itself.
//
// What the agent may do in a chat depends on the chat's project (project-rules.ts), so main never takes a project's name
// from a request: a tool, a plugin and a program that speaks the socket can all name another one. It reads hermes's own
// files, read only, each time it is asked:
//
// - `$HERMES_HOME/projects.db`: the projects and their folders;
// - `$HERMES_HOME/state.db`: the chat's working folder and its repository (`sessions`). A chat with no folder of its own
//   that another one started (a helper of the agent) is where that one is.
//
// **The rule** is hermes's (`hermes_cli/athena_chat_project.py`, and `tui_gateway/project_tree.py` before it): the
// longest project folder that holds the chat's working folder, or the repository the working folder is a worktree of.
// First by the paths as they are written, then with links resolved, on the active projects; then the same for the
// archived ones. tests/hermes_cli/test_athena_chat_project_main.py compares the two on the same folders.
//
// The answer is a project, `null` for a chat that is in none, or `unknown`: the chat or a file could not be read, or the
// chat is over (`ended_at`): a chat that asks for something is not. The caller holds `unknown` to the strictest rules
// (project-rules.ts), never to none.
//
// The working folder and the repository can be in two projects, and a text file named `.git` is enough to say in which
// repository a folder is. The answer is then the one hermes gives, with the other in `other`: the caller takes the lower
// level of the two.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** The chat's project; null: in none; `unknown`: main could not tell. */
export type ChatProject = 'unknown' | null | ({ other?: ProjectNamed } & ProjectNamed)

export interface ProjectNamed {
  id: string
  name: string
}

export const PROJECTS_DB = 'projects.db'
export const CHATS_DB = 'state.db'

/** How long a read waits for a writer that locks the file. */
const BUSY_MS = 1000

/** The most chats between a helper of the agent and the chat of the user. */
const MAX_PARENTS = 16

interface Project {
  archived: boolean
  folders: string[]
  id: string
  name: string
}

interface Place {
  cwd: string
  ended: boolean
  repository: string
}

export function reading<T>(file: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MS })

  try {
    return read(db)
  } finally {
    db.close()
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function readProjects(file: string): Project[] {
  return reading(file, db => {
    const folders = db.prepare('SELECT project_id, path FROM project_folders').all()

    return db
      .prepare('SELECT id, name, archived FROM projects ORDER BY created_at, id')
      .all()
      .map(row => ({
        archived: Boolean(row.archived),
        folders: folders.filter(folder => folder.project_id === row.id).map(folder => text(folder.path)),
        id: String(row.id),
        name: text(row.name)
      }))
  })
}

/** The row of a chat. Every column, so that a state.db of another version of hermes answers what it has. */
const CHAT = 'SELECT * FROM sessions WHERE id = ?'

/** Where a chat works; null when there is no such chat. */
function readPlace(file: string, chat: string): null | Place {
  return reading(file, db => {
    const find = db.prepare(CHAT)
    let row = find.get(chat)
    // One that was made shorter goes on under its id, though its row is ended.
    const ended = (row?.ended_at ?? null) !== null && row?.end_reason !== 'compression'

    for (let step = 0; row && step < MAX_PARENTS; step += 1) {
      const place = { cwd: text(row.cwd), ended, repository: text(row.git_repo_root) }
      const parent = text(row.parent_session_id)

      if (place.cwd !== '' || place.repository !== '' || parent === '') {
        return place
      }

      row = find.get(parent)
    }

    return null
  })
}

const isWindowsPath = (value: string): boolean => /^(?:[A-Za-z]:[/\\]|\\|\/\/)/.test(value)

/** A path's parts, as hermes compares them: `_comparison_segments` of project_tree.py. */
function parts(value: string): string[] {
  const all = value
    .replace(/[/\\]+$/, '')
    .split(/[/\\]/)
    .filter(part => part !== '')
    .map(part => part.normalize('NFC'))

  return isWindowsPath(value) ? all.map(part => part.toLowerCase()) : all
}

function real(value: string): string {
  let at = value
  let rest = ''

  // A folder that is gone: the part of the path that is there, resolved, and the rest as it is.
  while (at !== '') {
    try {
      return path.join(realpathSync(at), rest)
    } catch {
      const above = path.dirname(at)

      if (above === at) {
        break
      }

      rest = path.join(path.basename(at), rest)
      at = above
    }
  }

  return value
}

/** The main folder of the repository a folder is in, also from one of its worktrees; empty when it is in none. */
export function mainRepository(folder: string): string {
  for (let at = folder; at !== ''; ) {
    const git = path.join(at, '.git')

    if (existsSync(git)) {
      return statSync(git).isDirectory() ? real(at) : (ofWorktree(git) ?? real(at))
    }

    const above = path.dirname(at)

    if (above === at) {
      break
    }

    at = above
  }

  return ''
}

/** A worktree's `.git` is a file that names its folder in the repository, which names what the worktrees share. */
function ofWorktree(git: string): null | string {
  try {
    const named = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, 'utf8'))?.[1]?.trim()

    if (!named) {
      return null
    }

    const own = path.resolve(path.dirname(git), named)
    const shared = realpathSync(path.resolve(own, readFileSync(path.join(own, 'commondir'), 'utf8').trim()))

    return path.basename(shared) === '.git' ? path.dirname(shared) : null
  } catch {
    // A submodule, or a worktree whose repository is gone: the folder itself is the top of it.
    return null
  }
}

/** The project whose folder is the longest that holds one of these places. On a tie the working folder's comes first. */
function holding(projects: readonly Project[], places: readonly string[], read: (value: string) => string): null | Project {
  let best: null | { depth: number; project: Project } = null

  for (const place of new Set(places.filter(value => value !== '').map(read))) {
    const wanted = parts(place)

    for (const project of projects) {
      for (const folder of project.folders) {
        const has = folder === '' ? [] : parts(read(folder))

        if (has.length > (best?.depth ?? 0) && has.length <= wanted.length && has.every((part, at) => part === wanted[at])) {
          best = { depth: has.length, project }
        }
      }
    }
  }

  return best?.project ?? null
}

/** The project that holds one of these places: an active one first. */
function projectOf(projects: readonly Project[], places: readonly string[]): null | ProjectNamed {
  for (const archived of [false, true]) {
    const some = projects.filter(project => project.archived === archived)
    const found = holding(some, places, value => value) ?? holding(some, places, real)

    if (found) {
      return { id: found.id, name: found.name }
    }
  }

  return null
}

/** The name of a chat as hermes shows it: null when it has none yet; undefined when there is no such chat. Never throws. */
export function chatTitle(hermesHome: string, chat: null | string): null | string | undefined {
  try {
    const row = chat === null ? undefined : reading(path.join(hermesHome, CHATS_DB), db => db.prepare(CHAT).get(chat))

    return row && (text(row.title) || null)
  } catch {
    return undefined
  }
}

/** Every project, archived ones too; null when there is no file, or none that can be read. */
export function allProjects(hermesHome: string): null | ({ archived: boolean } & ProjectNamed)[] {
  try {
    return readProjects(path.join(hermesHome, PROJECTS_DB)).map(({ archived, id, name }) => ({ archived, id, name }))
  } catch {
    return null
  }
}

/** Whether hermes has a file of projects at all. */
export const hasProjects = (hermesHome: string): boolean => existsSync(path.join(hermesHome, PROJECTS_DB))

/** The project a chat is in now. `chat`: hermes's id of it; null when a request names none. Never throws. */
export function projectOfChat(hermesHome: string, chat: null | string): ChatProject {
  const file = path.join(hermesHome, PROJECTS_DB)

  try {
    if (!existsSync(file)) {
      return null
    }

    const projects = readProjects(file)

    if (projects.length === 0) {
      return null
    }

    const place = chat === null ? null : readPlace(path.join(hermesHome, CHATS_DB), chat)

    if (!place || place.ended) {
      return 'unknown'
    }

    const places = [place.cwd, (place.cwd && mainRepository(place.cwd)) || place.repository]
    const found = projectOf(projects, places)
    const other = places.map(one => projectOf(projects, [one])).find(one => one && one.id !== found?.id)

    return found && { ...found, ...(other ? { other } : {}) }
  } catch {
    return 'unknown'
  }
}

/** The folders on the HPC of the projects that are not archived (athena_projects writes them). Never throws. */
export function projectHpcFolders(hermesHome: string): { folder: string; project: string }[] {
  const file = path.join(hermesHome, PROJECTS_DB)

  try {
    return !existsSync(file)
      ? []
      : reading(file, db =>
          db
            .prepare(
              `SELECT l.project_id, l.path FROM athena_work_locations l JOIN projects p ON p.id = l.project_id
               WHERE l.place = 'hpc' AND NOT p.archived ORDER BY p.created_at, p.id, l.path`
            )
            .all()
            .map(row => ({ folder: String(row.path), project: String(row.project_id) }))
        )
  } catch {
    // Also when the plugin has not made its table yet: no project has a folder there.
    return []
  }
}

/** Whether a project that is not archived has this place: a folder on the HPC, or a project of Expedition. */
export function isProjectLocation(hermesHome: string, place: 'expedition' | 'hpc', at: string): boolean {
  const file = path.join(hermesHome, PROJECTS_DB)

  try {
    return (
      existsSync(file) &&
      reading(file, db =>
        db
          .prepare(
            `SELECT 1 FROM athena_work_locations l JOIN projects p ON p.id = l.project_id
             WHERE l.place = ? AND l.path = ? AND NOT p.archived`
          )
          .get(place, at)
      ) !== undefined
    )
  } catch {
    return false
  }
}

/** Whether there is a project of this id. False also when the file cannot be read. */
export function isProject(hermesHome: string, id: string): boolean {
  const file = path.join(hermesHome, PROJECTS_DB)

  try {
    return existsSync(file) && readProjects(file).some(project => project.id === id)
  } catch {
    return false
  }
}
