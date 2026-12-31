// Athena's Project section (F39 slice 05): how far Athena may go in each project, decided and enforced in main.
//
// - **The level** of a project is one of project-rule-types.ts. The user sets it in the Compute tab, over Electron IPC
//   (`athena:projects:level-set`) from the main frame of one of the app's own windows. No socket has an operation for it
//   and no tool of the agent's reaches it. What each level lets Athena do is one table there (`PROJECT_RULES`).
// - **The file** is `$HERMES_HOME/athena/project-rules.json`, readable by the user only, written whole and renamed into
//   place:
//
//     { "v": 1, "max": a level, "projects": { "<projects.db id>": { "level": "suggests" | "asks" | "small", "levelAt": ISO, … } } }
//
//   `levelBack` beside them (`{ "at": ISO, "job": id }`): the level went back to `asks` when the user cancelled a job that
//   was not started from here (slice 22, `fallBack`). It is there until the user next sets a level.
//
//   Only main writes it. The plugin `athena_projects` and the Guard read it (hermes_cli/athena_project_level.py): `max`,
//   the admin's highest, is in it for them and is left out when there is none. Main goes by the config itself. It reads it once, when it is first asked,
//   and goes by what it holds from then on: a change of the file by anything else changes nothing here until the app
//   starts again. Fields main does not know are kept.
// - **A file that is missing or broken, a project that is not in it and a level this build does not know count as
//   `asks`**, never as more. A broken file is set aside when the user next sets a level.
// - **The highest level** is the admin's, `hpc.max_project_level` of the signed client config, read each time. A higher
//   choice of the user's is kept and counts as that one. `small` cannot be chosen in this version, and counts as `asks`.
// - **Which project a chat is in** is main's own answer (project-chats.ts), asked anew for each request. A chat that main
//   cannot place counts as one in a project at `asks`.
// - **Binding** (`ProjectBindings`). A session of a chat, on the cluster or in Expedition, belongs to the project the
//   dialog named when the user accepted it. When the chat is in another project by now, or in none, that session is over:
//   the agent proposes one again and the dialog says from where the chat was moved.
// - With row F39 off nothing here is asked, and every caller does what it did before.

import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { hpcMaxProjectLevel } from './hpc-cluster-config'
import { type ChatProject, isProject, projectOfChat } from './project-chats'
import {
  type ChatProjectShown,
  PROJECT_DEFAULT_LEVEL,
  PROJECT_LEVELS,
  type ProjectAction,
  projectAnswer,
  type ProjectLevel,
  type ProjectLevelBack,
  type ProjectLevelOff,
  type ProjectLevelResult,
  type ProjectLevelView
} from './project-rule-types'
import { PROJECTS_FEATURE } from './project-run-types'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_RULES_FILE = 'project-rules.json'

const VERSION = 1

/** The longest id of a project taken from a window. */
const PROJECT_ID = /^[A-Za-z0-9_.:-]{1,128}$/

/** What holds in a chat of a project. */
export interface ChatRule {
  level: ProjectLevel
  /** Null: main could not tell which project the chat is in. */
  project: null | { id: string; name: string }
}

export interface ProjectRulesOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  log?: (line: string) => void
  /** The highest level the admin allows. */
  max: () => ProjectLevel
  /** Whether row F39 is on. */
  on: () => boolean
}

type Entry = Record<string, unknown>

const isRecord = (value: unknown): value is Entry => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const lower = (a: ProjectLevel, b: ProjectLevel): ProjectLevel =>
  PROJECT_LEVELS.indexOf(a) <= PROJECT_LEVELS.indexOf(b) ? a : b

/** What each project has in the file; null when it is there and cannot be read. */
export function readProjectRules(athenaDir: string): null | Record<string, Entry> {
  let text: string

  try {
    text = readFileSync(path.join(athenaDir, PROJECT_RULES_FILE), 'utf8')
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT' ? {} : null
  }

  try {
    const data: unknown = JSON.parse(text)

    return isRecord(data) && data.v === VERSION && isRecord(data.projects)
      ? Object.fromEntries(Object.entries(data.projects).filter((entry): entry is [string, Entry] => isRecord(entry[1])))
      : null
  } catch {
    return null
  }
}

/** The highest level the file names; null when it names none. */
function maxInFile(athenaDir: string): unknown {
  try {
    return (JSON.parse(readFileSync(path.join(athenaDir, PROJECT_RULES_FILE), 'utf8')) as { max?: unknown }).max ?? null
  } catch {
    return null
  }
}

function writeProjectRules(athenaDir: string, max: ProjectLevel, projects: Record<string, Entry>): void {
  const file = path.join(athenaDir, PROJECT_RULES_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })

  const handle = openSync(tmp, 'w', 0o600)

  try {
    writeFileSync(handle, `${JSON.stringify({ ...(max === 'small' ? {} : { max }), projects, v: VERSION }, null, 2)}\n`)
    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)
}

/**
 * What each Profile's file said when it was first asked, and what the user set since: the cluster's and Expedition's
 * sockets and the windows go by the same one. `broken`: the file was there and could not be read.
 */
const held = new Map<string, { broken: boolean; projects: Record<string, Entry> }>()

/** The next question reads the file again, as after a start of the app (tests). */
export const forgetProjectRules = (athenaDir: string): void => {
  held.delete(athenaDir)
}

export class ProjectRules {
  constructor(private readonly options: ProjectRulesOptions) {}

  /** Whether row F39 is on. */
  on(): boolean {
    return this.options.on()
  }

  /** The level that counts for a project. */
  level(project: string): ProjectLevel {
    const chosen = this.held().projects[project]?.level
    const known = PROJECT_LEVELS.find(level => level === chosen) ?? PROJECT_DEFAULT_LEVEL

    // `small` is not in this version: whoever wrote it, Athena asks.
    return lower(lower(known, this.options.max()), 'asks')
  }

  /** What holds in a chat; null when it is in no project, or row F39 is off. */
  forChat(chat: null | string): ChatRule | null {
    if (!this.on()) {
      return null
    }

    const project = this.projectOf(chat)

    return project === null
      ? null
      : project === 'unknown'
        ? { level: PROJECT_DEFAULT_LEVEL, project: null }
        : { level: this.level(project.id), project }
  }

  /** The chat's rule when it lets Athena never do this; null when Athena may, or may ask. */
  forbids(chat: null | string, action: ProjectAction): ChatRule | null {
    const rule = this.forChat(chat)

    return rule && projectAnswer(rule.level, action) === 'never' ? rule : null
  }

  projectOf(chat: null | string): ChatProject {
    return projectOfChat(path.dirname(this.options.athenaDir), chat)
  }

  /** A project's level, for a window. */
  view(input: unknown): ProjectLevelResult {
    const project = isRecord(input) ? this.known(input.project) : 'bad_request'

    return typeof project === 'string' ? { status: project } : { status: 'ok', ...this.shown(project.id) }
  }

  /** The user sets a project's level in a window. */
  set(input: unknown): ProjectLevelResult {
    const level = isRecord(input) ? PROJECT_LEVELS.find(known => known === input.level) : undefined

    if (!isRecord(input) || !level || Object.keys(input).some(name => name !== 'level' && name !== 'project')) {
      return { status: 'bad_request' }
    }

    const project = this.known(input.project)

    if (typeof project === 'string') {
      return { status: project }
    }

    const why = this.off()[level]

    if (why) {
      return { status: 'off', why }
    }

    try {
      this.keep(project.id, level)
    } catch (error) {
      this.options.log?.(`[athena] project rules: not kept: ${error instanceof Error ? error.message : String(error)}`)

      return { status: 'not_saved' }
    }

    this.options.log?.(`[athena] project rules: the user set a level: ${level}`)

    return { status: 'ok', ...this.shown(project.id) }
  }

  /**
   * The user cancelled a job in the project that was not started from here: Athena asks before each job from now on. A
   * project where it only suggests stays there. Never throws.
   */
  fallBack(project: string, job: string): void {
    const { projects } = this.held()

    if (projects[project]?.level === 'suggests') {
      return
    }

    const at = new Date().toISOString()

    try {
      this.write({ ...projects, [project]: { ...projects[project], level: 'asks', levelAt: at, levelBack: { at, job } } })
      this.options.log?.('[athena] project rules: a level went back to asks')
    } catch (error) {
      this.options.log?.(`[athena] project rules: not kept: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Why the project is at `asks`, when a cancelled job is why. */
  back(project: string): null | ProjectLevelBack {
    const back = this.held().projects[project]?.levelBack

    return this.level(project) === 'asks' && isRecord(back) && typeof back.at === 'string' && typeof back.job === 'string'
      ? { at: back.at, job: back.job }
      : null
  }

  private shown(project: string): ProjectLevelView {
    const back = this.back(project)

    return { ...(back ? { back } : {}), level: this.level(project), off: this.off() }
  }

  private off(): Partial<Record<ProjectLevel, ProjectLevelOff>> {
    const max = this.options.max()
    const off: Partial<Record<ProjectLevel, ProjectLevelOff>> = { small: 'not_yet' }

    for (const level of PROJECT_LEVELS) {
      if (lower(level, max) !== level) {
        off[level] = 'admin'
      }
    }

    return off
  }

  private known(project: unknown): 'bad_request' | 'unknown_project' | { id: string } {
    if (typeof project !== 'string' || !PROJECT_ID.test(project)) {
      return 'bad_request'
    }

    return isProject(path.dirname(this.options.athenaDir), project) ? { id: project } : 'unknown_project'
  }

  private held(): { broken: boolean; projects: Record<string, Entry> } {
    const { athenaDir, log } = this.options
    const known = held.get(athenaDir)

    if (known) {
      return known
    }

    const read = readProjectRules(athenaDir)

    if (!read) {
      log?.('[athena] project rules: the file cannot be read; every project asks')
    }

    const first = { broken: read === null, projects: read ?? {} }

    held.set(athenaDir, first)

    return first
  }

  /** The admin's highest level is in the file for those that read it there. At the start, and when the config changed. */
  tellMax(): void {
    const max = this.options.max()

    if (!this.on() || (maxInFile(this.options.athenaDir) ?? 'small') === max) {
      return
    }

    try {
      this.write(this.held().projects)
    } catch (error) {
      this.options.log?.(`[athena] project rules: not kept: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private keep(project: string, level: ProjectLevel): void {
    const { projects } = this.held()

    const { levelBack: _, ...entry } = projects[project] ?? {}

    this.write({ ...projects, [project]: { ...entry, level, levelAt: new Date().toISOString() } })
  }

  private write(projects: Record<string, Entry>): void {
    const { athenaDir } = this.options
    const { broken } = this.held()

    if (broken) {
      const file = path.join(athenaDir, PROJECT_RULES_FILE)

      renameSync(file, `${file}.broken`)
    }

    writeProjectRules(athenaDir, this.options.max(), projects)
    held.set(athenaDir, { broken: false, projects })
  }
}

// ── The project a session was accepted for ──────────────────────────────────

interface Bound {
  /** The project's id; empty for a chat in none, `?` when main could not tell. */
  id: string
  name: string
}

const NO_PROJECT: Bound = { id: '', name: '' }

/** What a dialog named, to be bound when the user accepts it. */
export interface ShownProject {
  bound: Bound
  shown: ChatProjectShown
}

/** The projects the accepted sessions of one place belong to, by the chat's key there. */
export class ProjectBindings {
  private readonly bound = new Map<string, Bound>()
  /** The chats whose session is over because they moved, with the project they were in. */
  private readonly moved = new Map<string, Bound>()
  /** Of those, the ones whose agent was not told yet. */
  private readonly untold = new Set<string>()

  constructor(private readonly rules?: Pick<ProjectRules, 'on' | 'projectOf'>) {}

  /** What the dialog of a chat's session says. `named`: the project a plugin says the working directory is from. */
  show(key: string, chat: null | string, named: null | string = null): ShownProject {
    if (!this.rules?.on()) {
      return { bound: NO_PROJECT, shown: {} }
    }

    const bound = this.now(chat)
    const before = this.moved.get(key)?.name

    return {
      bound,
      shown: {
        ...(bound.id === '?' ? { projectUnknown: true as const } : bound.name ? { project: bound.name } : {}),
        ...(before && before !== bound.name ? { projectBefore: before } : {}),
        // Another name than main's own answer is no name: it changes nothing and is not shown.
        ...(named && named === bound.name ? { projectFolder: true as const } : {})
      }
    }
  }

  /** The user accepted the dialog that showed this. */
  accept(key: string, { bound }: ShownProject): void {
    this.bound.set(key, bound)
    this.moved.delete(key)
    this.untold.delete(key)
  }

  /** Whether the chat is still where its session was accepted. When it is not, the session is over. */
  holds(key: string, chat: null | string): boolean {
    if (!this.rules?.on()) {
      return true
    }

    const bound = this.bound.get(key) ?? NO_PROJECT

    if (bound.id === this.now(chat).id) {
      return true
    }

    this.bound.delete(key)
    this.moved.set(key, bound)
    this.untold.add(key)

    return false
  }

  /** Whether the chat's session is over because it moved, and its agent was not told. Asking is telling. */
  toldMoved(key: string): boolean {
    return this.untold.delete(key)
  }

  private now(chat: null | string): Bound {
    const project = this.rules!.projectOf(chat)

    return project === null ? NO_PROJECT : project === 'unknown' ? { id: '?', name: '' } : project
  }
}

// ── In main ─────────────────────────────────────────────────────────────────

/** The rules of a Profile, as the signed client config says now. */
export function projectRules(options: {
  athenaDir: string
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  log?: (line: string) => void
}): ProjectRules {
  const snapshot = () => options.clientConfig()?.snapshot() ?? null

  return new ProjectRules({
    athenaDir: options.athenaDir,
    log: options.log,
    max: () => hpcMaxProjectLevel(snapshot()),
    on: () => {
      const current = snapshot()

      return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(PROJECTS_FEATURE))
    }
  })
}
