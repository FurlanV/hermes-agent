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
//   `paused` and `pausedAt` beside them (slice 11): the user paused the project with "Pause all". The one in the note
//   counts too, so that taking it out of the file starts nothing. While it holds, no job of the project is submitted,
//   by a chat, a ticket or a slice, the user's own Submit too: whoever wants one goes on first. What runs goes on.
//
//   Only main writes it. The plugin `athena_projects` and the Guard read it (hermes_cli/athena_project_level.py): `max`,
//   the admin's highest, is in it for them and is left out when there is none. Main goes by the config itself. It reads it once, when it is first asked,
//   and goes by what it holds from then on: a change of the file by anything else changes nothing here until the app
//   starts again. Fields main does not know are kept.
// - **Main's own note** (project-note.ts) has each level too, and the project of each chat. **Where the file and the note
//   differ the lower level counts**, and the Compute tab says so (`problem`). A project neither knows, and a level this
//   build does not know, is at `asks`, never at more. With a file that cannot be read, or a note that is not main's own,
//   every project is at `suggests` until the user sets its level; a broken file is then set aside.
// - **The highest level** is the admin's, `hpc.max_project_level` of the signed client config, read each time. A higher
//   choice of the user's is kept and counts as that one. `small` counts, and can be chosen, only while its row and those
//   it needs are on and no admin turned it off (F39 slice 17, project-small-jobs.ts); else it counts as `asks`. The note
//   has it only when the user chose it in a window: `small` that something else put in the file is `asks` there.
// - **Which project a chat is in** is main's own answer (project-chats.ts), asked anew for each request. A chat that main
//   cannot place gets the lowest level any project has; so does every chat when hermes's list of the projects is gone or
//   empty while a project or a chat of one is written down. When the user removes a project in a window, main forgets it
//   (`forget`); one that is removed another way stays written down. Where its folder and its repository are in two projects, the lower
//   level of the two counts.
// - **Whether there is a project** (`any`): an archived one counts too, unless main never saw it in use (`look`): who
//   changes hermes's list could archive them all.
// - **A chat that moved** to where Athena may do more, by any means, keeps the level it had until the user accepts a
//   session whose dialog says so. The other way the new level counts at once.
// - **Binding** (`ProjectBindings`). A session of a chat, on the cluster or in Expedition, belongs to the project the
//   dialog named when the user accepted it. When the chat is in another project by now, or in none, that session is over:
//   the agent proposes one again and the dialog says from where the chat was moved.
// - With row F39 off nothing here is asked, and every caller does what it did before.

import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { hpcMaxProjectLevel, hpcSmallJobLimits } from './hpc-cluster-config'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import { allProjects, type ChatProject, chatTitle, hasProjects, isProject, type ProjectNamed, projectOfChat } from './project-chats'
import { forgetProjectNote, type NotedProject, ProjectNote } from './project-note'
import {
  type ChatProjectShown,
  type ChatShown,
  PROJECT_DEFAULT_LEVEL,
  PROJECT_LEVELS,
  type ProjectAction,
  projectAnswer,
  type ProjectLevel,
  type ProjectLevelBack,
  type ProjectLevelOff,
  type ProjectLevelProblem,
  type ProjectLevelResult,
  type ProjectLevelView
} from './project-rule-types'
import { PLANS_FEATURE, PROJECTS_FEATURE } from './project-run-types'
import { SMALL_JOBS_FEATURE } from './project-small-job-types'
import { shownName } from './shown-text'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_RULES_FILE = 'project-rules.json'

const VERSION = 1

/** The longest id of a project taken from a window. */
const PROJECT_ID = /^[A-Za-z0-9_.:-]{1,128}$/

/** The longest id of a chat taken from a window. */
const MAX_CHAT = 256

/** What holds in a chat of a project. */
export interface ChatRule {
  level: ProjectLevel
  /** The chat moved here from a project where Athena may do less, and the user has not accepted that yet. */
  moved?: true
  /** Null: main could not tell which project the chat is in. For a chat that moved to no project, the one it was in. */
  project: null | ProjectNamed
}

export interface ProjectRulesOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  log?: (line: string) => void
  /** The highest level the admin allows. */
  max: () => ProjectLevel
  /** Whether row F39 is on. */
  on: () => boolean
  /** Whether row F39c is on: without it there is no pause (default: there is none). */
  pauses?: () => boolean
  /**
   * Whether "Runs small jobs" is there (F39 slice 17): null, or why it cannot be chosen (default: this version does not
   * have it).
   */
  small?: () => null | ProjectLevelOff
}

type Entry = Record<string, unknown>

const isRecord = (value: unknown): value is Entry => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const FULL = PROJECT_LEVELS.length

/** How far Athena may go: more than any level where there is no project. */
const rank = (level: null | ProjectLevel): number => (level === null ? FULL : PROJECT_LEVELS.indexOf(level))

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
  forgetProjectNote(athenaDir)
}

export class ProjectRules {
  private readonly hermesHome: string
  private readonly note: ProjectNote

  constructor(private readonly options: ProjectRulesOptions) {
    this.hermesHome = path.dirname(options.athenaDir)
    this.note = new ProjectNote(options.athenaDir, options.log, () =>
      Object.values(this.held().projects).some(({ level }) => level !== undefined)
    )
  }

  /** Whether row F39 is on. */
  on(): boolean {
    return this.options.on()
  }

  /** The level that counts for a project. */
  level(project: string): ProjectLevel {
    if (this.lost()) {
      return 'suggests'
    }

    const noted = this.note.get().projects.get(project)?.level ?? PROJECT_DEFAULT_LEVEL

    // Where `small` is not to be had it counts as `asks`, whoever wrote it.
    return [noted, this.options.max(), this.noSmall() ? ('asks' as const) : ('small' as const)].reduce(lower, this.inFile(project))
  }

  /** Why "Runs small jobs" is not to be had; null when it is. */
  private noSmall(): null | ProjectLevelOff {
    return this.options.small ? this.options.small() : 'not_yet'
  }

  /** Whether a project can be at "Runs small jobs" now. */
  hasSmall(): boolean {
    return this.noSmall() === null
  }

  /** Whether a project was ever at "Runs small jobs", by the note; true too when it is not main's own. */
  hadSmall(): boolean {
    const { bad, projects } = this.note.get()

    return bad || [...projects.values()].some(({ level, small }) => small === true || level === 'small')
  }

  /** The signature of what main keeps of the small jobs (project-small-record.ts); null while there is none to be had. */
  sign(text: string): null | string {
    return this.note.sign(text)
  }

  /** What holds in a chat; null when it is in no project, or row F39 is off. */
  forChat(chat: null | string): ChatRule | null {
    if (!this.on()) {
      return null
    }

    const found = this.projectOf(chat)

    if (found === 'unknown') {
      return { level: this.lowest(), project: null }
    }

    const level = found ? this.levelOf(found) : null
    const project = found && { id: found.id, name: found.name }
    const before = this.notedOf(chat)

    if (before && before.id !== project?.id && rank(this.level(before.id)) < rank(level)) {
      return { level: this.level(before.id), moved: true, project: project ?? before }
    }

    this.remember(chat, project)

    return project && level && { level, project }
  }

  /**
   * The chat's rule when it lets Athena never do this; null when Athena may, or may ask. A chat that moved and was not
   * accepted there has no session (`ProjectBindings.holds`): it is asked for one, which is what the user has to say.
   */
  forbids(chat: null | string, action: ProjectAction): ChatRule | null {
    const rule = this.forChat(chat)

    return rule && !rule.moved && projectAnswer(rule.level, action) === 'never' ? rule : null
  }

  /** Whether the user paused the project. */
  paused(project: string): boolean {
    return (
      this.pauses() &&
      (this.held().projects[project]?.paused === true || this.note.get().projects.get(project)?.paused === true)
    )
  }

  /** The chat's project when it is paused; of a chat main cannot place, any project that is. */
  pausedIn(chat: null | string): null | ProjectNamed {
    const found = this.pauses() ? this.projectOf(chat) : null

    // Also one that hermes's list has no more.
    const noted = [...this.note.get().projects].map(([id, { name }]) => ({ id, name }))

    const some =
      found === 'unknown'
        ? [...(allProjects(this.hermesHome) ?? []), ...noted]
        : found
          ? [found, ...(found.other ? [found.other] : [])]
          : []

    const { id, name } = some.find(project => this.paused(project.id)) ?? {}

    return id === undefined ? null : { id, name: name! }
  }

  /** Whether plans, their slices and the pause are there: rows F39 and F39c. */
  pauses(): boolean {
    return this.on() && (this.options.pauses?.() ?? false)
  }

  projectOf(chat: null | string): ChatProject {
    const found = projectOfChat(this.hermesHome, chat)

    // With a project written down there was a list of them.
    return found === null && !allProjects(this.hermesHome)?.length && this.remembers() ? 'unknown' : found
  }

  /** The project a chat moved from, when Athena may do more where it is now, and the user has not accepted that. */
  movedFrom(chat: null | string): null | ProjectNamed {
    return this.forChat(chat)?.moved ? this.notedOf(chat) : null
  }

  /** The user accepted a session that said the chat is in this project; empty: in none. */
  accepted(chat: null | string, project: ProjectNamed): void {
    if (chat !== null && this.on() && !this.lost()) {
      this.keepChat(chat, project.id === '' ? null : project)
    }
  }

  /** Whether there is a project. False with row F39 off. */
  any(): boolean {
    if (!this.on()) {
      return false
    }

    this.look()

    const projects = allProjects(this.hermesHome)

    // One that cannot be read may hold some.
    return projects?.some(({ archived }) => !archived) || this.remembers() || (!projects && hasProjects(this.hermesHome))
  }

  /** Write down the projects in use that main has not seen yet, so that one that goes later is known to have been there. */
  look(): void {
    if (!this.on() || this.lost()) {
      return
    }

    const known = this.note.get().projects
    const fresh = (allProjects(this.hermesHome) ?? []).filter(({ archived, id }) => !archived && !known.has(id))

    if (fresh.length > 0 && this.note.ready()) {
      this.note.keep({
        projects: Object.fromEntries(fresh.map(({ id, name }) => [id, this.toNote(id, name)]))
      })
    }
  }

  /** The user opened a chat in a window: its project is written down before its agent asks for anything. */
  opened(input: unknown): void {
    if (isRecord(input) && typeof input.chat === 'string' && input.chat !== '' && input.chat.length <= MAX_CHAT) {
      this.forChat(input.chat)
    }
  }

  /** The user removed a project in a window. Only one that hermes has no more is forgotten, with its chats. */
  forget(input: unknown): { status: 'bad_request' | 'not_saved' | 'ok' } {
    const project = isRecord(input) ? input.project : undefined
    const projects = allProjects(this.hermesHome)

    if (typeof project !== 'string' || !PROJECT_ID.test(project) || !projects || projects.some(({ id }) => id === project)) {
      return { status: 'bad_request' }
    }

    if (this.lost()) {
      return { status: 'not_saved' }
    }

    try {
      const { [project]: had, ...rest } = this.held().projects

      if (had) {
        this.write(rest)
      }

      return { status: this.note.keep({ gone: [project] }) ? 'ok' : 'not_saved' }
    } catch (error) {
      this.options.log?.(`[athena] project rules: not kept: ${error instanceof Error ? error.message : String(error)}`)

      return { status: 'not_saved' }
    }
  }

  /** The chat of a request as the user knows it, for a dialog. Empty with row F39 off. */
  shown(chat: null | string): ChatShown {
    if (!this.on()) {
      return {}
    }

    const title = chatTitle(this.hermesHome, chat)
    const project = this.projectOf(chat)

    return {
      chat: { known: title !== undefined && project !== 'unknown', title: title ? shownName(title) : null },
      ...(project && project !== 'unknown' ? { chatProject: shownName(project.name) } : {})
    }
  }

  /** The level of a chat's project: the lower one, where its folder and its repository are in two. */
  private levelOf({ id, other }: Exclude<ChatProject, 'unknown' | null>): ProjectLevel {
    return other ? lower(this.level(id), this.level(other.id)) : this.level(id)
  }

  /** The lowest level any project has. */
  private lowest(): ProjectLevel {
    const projects = allProjects(this.hermesHome)

    const ids = projects?.length
      ? projects.map(({ id }) => id)
      : [...this.note.get().projects.keys(), ...Object.keys(this.held().projects)]

    return ids.map(id => this.level(id)).reduce(lower, this.lost() ? 'suggests' : PROJECT_DEFAULT_LEVEL)
  }

  /** Whether the levels are not known: the file cannot be read, or the note is not main's own. */
  private lost(): boolean {
    return this.held().broken || this.note.get().bad
  }

  /** Whether a level or a chat of a project is written down. */
  private remembers(): boolean {
    const { chats, projects } = this.note.get()

    return this.lost() || projects.size + chats.size + Object.keys(this.held().projects).length > 0
  }

  private inFile(project: string): ProjectLevel {
    const chosen = this.held().projects[project]?.level

    return PROJECT_LEVELS.find(level => level === chosen) ?? PROJECT_DEFAULT_LEVEL
  }

  /** The project main last knew a chat in. */
  private notedOf(chat: null | string): null | ProjectNamed {
    const { chats, projects } = this.note.get()
    const id = chat === null ? undefined : chats.get(chat)

    return id === undefined ? null : { id, name: projects.get(id)?.name ?? '' }
  }

  private remember(chat: null | string, project: null | ProjectNamed): void {
    if (chat !== null && project && !this.lost() && this.note.get().chats.get(chat) !== project.id) {
      this.keepChat(chat, project)
    }
  }

  private keepChat(chat: string, project: null | ProjectNamed): void {
    const known = project === null || this.note.get().projects.has(project.id)

    this.note.keep({
      chats: { [chat]: project?.id ?? null },
      projects: known ? {} : { [project.id]: this.toNote(project.id, project.name) }
    })
  }

  /** What the note keeps of a project, as the file has it. `small` only when the user chose it now, or it has it already. */
  private toNote(project: string, name: string, chosen: null | string = null): NotedProject {
    const paused = this.held().projects[project]?.paused === true
    const noted = this.note.get().projects.get(project)
    const level = lower(this.inFile(project), chosen === project || noted?.level === 'small' ? 'small' : 'asks')
    const small = level === 'small' || noted?.level === 'small' || noted?.small === true

    return { level, name, ...(paused ? { paused: true as const } : {}), ...(small ? { small: true as const } : {}) }
  }

  /** A project's level, for a window. */
  view(input: unknown): ProjectLevelResult {
    const project = isRecord(input) ? this.known(input.project) : 'bad_request'

    return typeof project === 'string' ? { status: project } : { status: 'ok', ...this.seen(project.id) }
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

    return { status: 'ok', ...this.seen(project.id) }
  }

  /** The user pauses a project in a window, or lets it go on. */
  pause(input: unknown): ProjectLevelResult {
    if (!isRecord(input) || typeof input.paused !== 'boolean' || Object.keys(input).length !== 2 || !this.pauses()) {
      return { status: 'bad_request' }
    }

    const project = this.known(input.project)

    if (typeof project === 'string') {
      return { status: project }
    }

    const { projects } = this.held()
    const { paused: _paused, pausedAt: _at, ...entry } = projects[project.id] ?? {}
    const now = input.paused ? { paused: true, pausedAt: new Date().toISOString() } : {}

    try {
      this.write({ ...projects, [project.id]: { ...entry, ...now } })
    } catch (error) {
      this.options.log?.(`[athena] project rules: not kept: ${error instanceof Error ? error.message : String(error)}`)

      return { status: 'not_saved' }
    }

    this.options.log?.(`[athena] project rules: the user ${input.paused ? 'paused a project' : 'let a project go on'}`)

    return { status: 'ok', ...this.seen(project.id) }
  }

  /**
   * The user cancelled a job in the project that was not started from here: Athena asks before each job from now on. A
   * project where it only suggests stays there. Never throws.
   */
  fallBack(project: string, job: string): void {
    if (this.level(project) === 'suggests') {
      return
    }

    const { projects } = this.held()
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

  private seen(project: string): ProjectLevelView {
    const back = this.back(project)
    const problem = this.problem(project)
    const since = this.held().projects[project]?.pausedAt

    return {
      ...(back ? { back } : {}),
      level: this.level(project),
      off: this.off(),
      ...(this.paused(project) ? { paused: typeof since === 'string' ? { at: since } : {} } : {}),
      ...(problem ? { problem } : {})
    }
  }

  /** Why the level that counts may not be the one the user chose. */
  private problem(project: string): ProjectLevelProblem | undefined {
    if (this.lost() || this.held().projects[project]?.levelLost === true) {
      return 'unreadable'
    }

    const noted = this.note.get().projects.get(project)

    return noted && noted.level !== this.inFile(project) ? 'changed' : undefined
  }

  private off(): Partial<Record<ProjectLevel, ProjectLevelOff>> {
    const max = this.options.max()
    const small = this.noSmall()
    const off: Partial<Record<ProjectLevel, ProjectLevelOff>> = small ? { small } : {}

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
      log?.('[athena] project rules: the file cannot be read; every project only suggests until its level is set')
    }

    const first = { broken: read === null, projects: read ?? {} }

    held.set(athenaDir, first)

    return first
  }

  /** The admin's highest level is in the file for those that read it there. At the start, and when the config changed. */
  tellMax(): void {
    const max = this.options.max()

    // With a file or a note that cannot be read all stays as it is until the user sets a level.
    if (!this.on() || this.lost() || (maxInFile(this.options.athenaDir) ?? 'small') === max) {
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
    const { levelBack: _back, levelLost: _lost, ...entry } = projects[project] ?? {}

    this.write({ ...projects, [project]: { ...entry, level, levelAt: new Date().toISOString() } }, project)
  }

  /** Write the file, and in the note the levels that are not as they were. `chosen`: the project whose level the user set. */
  private write(given: Record<string, Entry>, chosen: null | string = null): void {
    const { athenaDir } = this.options
    const { broken, projects: before } = this.held()
    const named = allProjects(this.hermesHome) ?? []

    if (!this.note.ready()) {
      throw new Error('the note of the levels cannot be written now')
    }

    const lost = this.lost()
      ? Object.fromEntries(
          [...named.map(({ id }) => id), ...Object.keys(given)]
            .filter(id => given[id] === before[id])
            .map(id => [id, { ...given[id], level: 'suggests', levelLost: true }])
        )
      : {}

    const projects: Record<string, Entry> = { ...given, ...lost }

    if (broken) {
      const file = path.join(athenaDir, PROJECT_RULES_FILE)

      renameSync(file, `${file}.broken`)
    }

    writeProjectRules(athenaDir, this.options.max(), projects)

    const changed = Object.keys(projects).filter(id => projects[id] !== before[id])

    held.set(athenaDir, { broken: false, projects })

    const noted = changed.map((id): [string, NotedProject] => [
      id,
      this.toNote(id, named.find(project => project.id === id)?.name ?? '', chosen)
    ])

    if (noted.length > 0 && !this.note.keep({ projects: Object.fromEntries(noted) })) {
      throw new Error('the note of the levels cannot be read now')
    }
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
  chat: null | string
  shown: ChatProjectShown
}

/** What the bindings ask of the rules. */
export type ProjectPlaces = Pick<ProjectRules, 'accepted' | 'movedFrom' | 'on' | 'projectOf'>

/** The projects the accepted sessions of one place belong to, by the chat's key there. */
export class ProjectBindings {
  private readonly bound = new Map<string, Bound>()
  /** The chats whose session is over because they moved, with the project they were in. */
  private readonly moved = new Map<string, Bound>()
  /** Of those, the ones whose agent was not told yet. */
  private readonly untold = new Set<string>()

  constructor(private readonly rules?: ProjectPlaces) {}

  /** What the dialog of a chat's session says. `named`: the project a plugin says the working directory is from. */
  show(key: string, chat: null | string, named: null | string = null): ShownProject {
    if (!this.rules?.on()) {
      return { bound: NO_PROJECT, chat, shown: {} }
    }

    const bound = this.now(chat)
    // Also after a start of the app, which forgets the sessions.
    const from = this.rules.movedFrom(chat)
    const before = this.moved.get(key)?.name || from?.name

    return {
      bound,
      chat,
      shown: {
        ...(bound.id === '?' ? { projectUnknown: true as const } : bound.name ? { project: shownName(bound.name) } : {}),
        ...(before && before !== bound.name ? { projectBefore: shownName(before) } : {}),
        ...(from ? { projectMore: true as const } : {}),
        // Another name than main's own answer is no name: it changes nothing and is not shown.
        ...(named && named === bound.name ? { projectFolder: true as const } : {})
      }
    }
  }

  /** The user accepted the dialog that showed this. */
  accept(key: string, { bound, chat }: ShownProject): void {
    if (bound.id !== '?') {
      this.rules?.accepted(chat, bound)
    }

    this.bound.set(key, bound)
    this.moved.delete(key)
    this.untold.delete(key)
  }

  /** The project a session was accepted for; empty: none, or it is not known. */
  of(key: string): string {
    const { id } = this.bound.get(key) ?? NO_PROJECT

    return id === '?' ? '' : id
  }

  /** Whether the chat is still where its session was accepted. When it is not, the session is over. */
  holds(key: string, chat: null | string): boolean {
    if (!this.rules?.on()) {
      return true
    }

    const bound = this.bound.get(key) ?? NO_PROJECT

    if (bound.id === this.now(chat).id && !this.rules.movedFrom(chat)) {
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

  const row = (feature: string) => {
    const current = snapshot()

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(feature))
  }

  return new ProjectRules({
    athenaDir: options.athenaDir,
    log: options.log,
    max: () => hpcMaxProjectLevel(snapshot()),
    on: () => row(PROJECTS_FEATURE),
    pauses: () => row(PLANS_FEATURE),
    small: () =>
      ![PROJECTS_FEATURE, PLANS_FEATURE, HPC_CLUSTER_FEATURE, SMALL_JOBS_FEATURE].every(row)
        ? 'not_yet'
        : hpcSmallJobLimits(snapshot())
          ? null
          : 'admin'
  })
}
