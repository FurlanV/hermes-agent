// Athena's Project section (F39 slice 11): what main asks of a plan before a job of it goes to the cluster.
//
// The plugin `athena_projects` has the plans and starts the slices (`slice.start`, in athena); main submits their jobs. It
// takes no word of a request for what permits one: a request names a slice, a run or an offer by its id, and main reads
// what these are in `$HERMES_HOME/projects.db`, read only, each time it is asked.
//
// - **A job of a slice** is submitted while the slice is `starting` in the approved plan (`isOpen`): the user started it,
//   and no job of it was sent. The plugin sets that after its own checks (the version on the screen, the files of the
//   plan, the slices before), and takes it away when the job is in the record, so a slice gets one job for each start.
//   The plugin may be behind: main's own record is asked too whether a job of this start ended already (`isTaken`).
// - **A chat that works on a slice** (`work`) can only submit that slice's job, one script and no workflow run, within its
//   worst case. While its plan is not over it can submit no other: what comes next is started by the user.
// - **A paused project** (project-rules.ts) sends nothing. That is asked before anything else, and again in the one step
//   that writes the run down.
// - **What the user approved** is in main's own signed record too (project-approvals.ts): the plugin's file is one that a
//   terminal command can write to. A slice is `confirmed` while its plan has the script and the worst case of that record.
//   Else a window shows the script and says so, nothing is sent without its SHA-256 from there, and the smaller of the two
//   worst cases counts.
// - **Where the script is** (`findScript`). The user approved a file by its SHA-256. On the HPC it is where the plan says.
//   One that is on this computer is looked for under the same name in the project's folders there. When none has it, a
//   Submit is refused, unless main has a way to copy it (`bring`): then the Submit copies it first.
// - The slice's script that Athena wrote, and one in place of the script of a job that stopped, is an **offer**: a path the
//   plugin keeps. What is in it main reads itself, and the user sees it before it is sent.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

import type { Client } from 'ssh2'

import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { hpcResolve } from './hpc-files'
import { hpcFilesStep, lineValue } from './hpc-files-node'
import type { HpcSubmitResult, HpcTicketRun } from './hpc-jobs'
import { comparedWith, type ProjectApprovals } from './project-approvals'
import { CHATS_DB, type ProjectNamed, PROJECTS_DB, reading } from './project-chats'
import type { ProjectRunPlace } from './project-run-types'
import { readProjectRuns } from './project-runs'
import type { ProjectScriptRefusal, SliceMost } from './project-slice-types'

/** The longest script that is read. */
export const SCRIPT_MAX_BYTES = 256 * 1024

/** How long each step on the login node may take. */
const STEP_MS = 20_000

/** The most chats between a helper of the agent, or a chat that was made shorter, and the one the slice names. */
const MAX_PARENTS = 16

const ID = /^[A-Za-z0-9_.:-]{1,128}$/
const SHA256 = /^[0-9a-f]{64}$/

/** A slice of the plan that counts for its ticket, or of one that did. */
export interface SliceWork {
  /** The plan has the script and the worst case that main wrote down when the user approved it. */
  confirmed: boolean
  id: string
  item: string
  /** The most it may use: by the plan, and by main's record of the approval when there is one. */
  most: SliceMost
  /** The files it said it would show. */
  names: string[]
  /** Whether each slice of its plan passed. */
  over: boolean
  /** Where it runs: `laptop`, `hpc` or `expedition`. */
  place: string
  /** The state of its plan's version. */
  plan: string
  /** The id of that version. */
  planId: string
  /** The most it may use, as the plan says it now. */
  planned: SliceMost
  position: number
  project: string
  /** Null: it has none yet. `file` is its path in the place `location`; `sha256`: as the plan has it. */
  script: null | { file: string; folder: string; location: string; place: string; sha256: null | string }
  /** When the user last started it, in seconds; 0: never. */
  startedAt: number
  status: string
  title: string
}

/** A script that Athena wrote and offers on a ticket. */
export interface ScriptOffer {
  item: string
  previous: null | string
  script: string
  slice: null | string
}

/**
 * Copies a file from this computer to a folder of the project on the HPC, never over another file: `sendTo` of slice 13's
 * project-bring.ts.
 */
export type BringScript = (ask: {
  /** Its full path here. */
  file: string
  /** The id of the place on the HPC. */
  location: string
  project: string
  /** Its path from that place's folder. */
  to: string
}) => Promise<{ path: string; status: 'copied' | 'exists' } | { status: string; why?: string }>

export interface ProjectSlicesOptions {
  /** What main wrote down when the user approved a slice. Default: nothing, so none is confirmed. */
  approvals?: Pick<ProjectApprovals, 'of'>
  athenaDir: string
  /** Default: main has no way to copy a file there. */
  bring?: BringScript
  deniedPaths: () => readonly string[]
  now?: () => number
  /** Whether rows F39 and F39c are on. */
  on: () => boolean
  /** The chat's project when the user paused it. */
  pausedIn: (chat: null | string) => null | ProjectNamed
  /** Whether the user paused the project. */
  paused: (project: string) => boolean
}

/** What a chat's job is told before anything else is asked of it. */
export type ChatWork = null | { refused: HpcSubmitResult } | { slice: SliceWork }

export type FoundScript =
  | ProjectScriptRefusal
  | { status: 'connection_lost' }
  /** `copy`: it is on this computer only, and goes to this place of the project before it is submitted. */
  | { copy?: Copy; script: string; sha256: string; text: string }

interface Copy {
  /** Its full path here. */
  file: string
  folder: string
  location: string
  to: string
}

/** Whether a job of the slice may be submitted: the user started it, and none was. */
export const isOpen = (slice: Pick<SliceWork, 'plan' | 'status'>): boolean =>
  slice.plan === 'approved' && slice.status === 'starting'

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)

const hasTables = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'athena_work_slice_work'").get() !== undefined

const SLICE = `
  SELECT s.*, p.status AS plan_status, p.item_id, i.project_id, w.names, w.started_at, l.path AS folder, l.place AS script_place,
    (SELECT f.fingerprint FROM athena_work_plan_sources f WHERE f.plan_id = s.plan_id AND f.location_id = s.location_id
      AND f.path = s.script_path AND f.method = 'sha256') AS approved,
    NOT EXISTS (SELECT 1 FROM athena_work_slices o WHERE o.plan_id = s.plan_id AND o.status <> 'passed') AS plan_over
  FROM athena_work_slices s
  JOIN athena_work_plans p ON p.id = s.plan_id
  JOIN athena_work_items i ON i.id = p.item_id
  LEFT JOIN athena_work_slice_work w ON w.slice_id = s.id
  LEFT JOIN athena_work_locations l ON l.id = s.location_id`

function names(value: unknown): string[] {
  try {
    const read: unknown = JSON.parse(text(value))

    return Array.isArray(read) ? read.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

function sliceOf(row: Record<string, unknown>): SliceWork {
  const file = text(row.script_path)
  const approved = text(row.approved)

  const planned = {
    cpus: count(row.worst_cpus),
    gpus: count(row.worst_gpus),
    memoryMb: count(row.worst_memory_mb),
    minutes: count(row.worst_minutes)
  }

  return {
    confirmed: false,
    id: text(row.id),
    item: text(row.item_id),
    most: planned,
    names: names(row.names),
    over: Boolean(row.plan_over),
    place: text(row.place),
    plan: text(row.plan_status),
    planId: text(row.plan_id),
    planned,
    position: count(row.position),
    project: text(row.project_id),
    script:
      file && text(row.folder)
        ? {
            file,
            folder: text(row.folder),
            location: text(row.location_id),
            place: text(row.script_place),
            sha256: SHA256.test(approved) ? approved : null
          }
        : null,
    startedAt: count(row.started_at),
    status: text(row.status),
    title: text(row.title)
  }
}

const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** A file's bytes as text; null when they are none. */
function textOf(bytes: Buffer): null | string {
  try {
    return bytes.includes(0) ? null : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export class ProjectSlices {
  private readonly home: string

  constructor(private readonly options: ProjectSlicesOptions) {
    this.home = path.dirname(options.athenaDir)
  }

  on(): boolean {
    return this.options.on()
  }

  paused(project: string): boolean {
    return this.options.paused(project)
  }

  private compared(row: Record<string, unknown>): SliceWork {
    const slice = sliceOf(row)

    return comparedWith(slice, this.options.approvals?.of(slice) ?? null)
  }

  /** The slice of this id; null when there is none. Throws when the file cannot be read. */
  of(id: string): null | SliceWork {
    return this.read(db => {
      const row = ID.test(id) ? db.prepare(`${SLICE} WHERE s.id = ?`).get(id) : undefined

      return row ? this.compared(row) : null
    })
  }

  /** The slice a chat works on, or worked on last, in a plan that still counts. Throws as `of` does. */
  ofChat(chat: null | string): null | SliceWork {
    return chat === null
      ? null
      : this.read(db => {
          const any = db.prepare('SELECT 1 FROM athena_work_slice_work WHERE session_id IS NOT NULL LIMIT 1').get()
          const chats = any ? this.withParents(chat) : []
          const marks = chats.map(() => '?').join(', ')

          const row = db
            .prepare(
              `${SLICE} WHERE w.session_id IN (${marks}) AND p.status IN ('approved', 'in_review')
               ORDER BY w.started_at DESC, s.position DESC LIMIT 1`
            )
            .get(...chats)

          return row ? this.compared(row) : null
        })
  }

  /** A script that waits for the user on a ticket; null when there is none of this id. */
  offer(id: string): null | ScriptOffer {
    return this.read(db => {
      const row = ID.test(id)
        ? db.prepare("SELECT * FROM athena_work_offers WHERE id = ? AND state = 'open'").get(id)
        : undefined

      return row
        ? {
            item: text(row.item_id),
            previous: text(row.previous) || null,
            script: text(row.script),
            slice: text(row.slice_id) || null
          }
        : null
    })
  }

  /** The project's folders on the HPC, the main one first. */
  folders(project: string): { id: string; path: string; readOnly: boolean }[] {
    return (
      this.read(db =>
        db
          .prepare(
            `SELECT id, path, state FROM athena_work_locations WHERE project_id = ? AND place = 'hpc'
             ORDER BY is_main DESC, path`
          )
          .all(project)
          .map(row => ({ id: text(row.id), path: text(row.path).replace(/\/+$/, ''), readOnly: row.state === 'read_only' }))
      ) ?? []
    )
  }

  /** The project's folder on the HPC that holds a file, by their paths; null when none does. */
  folderOf(project: string, file: string): null | string {
    const holding = this.folders(project)
      .map(({ path: at }) => at)
      .filter(folder => insideFolder(file, folder))

    return holding.sort((a, b) => b.length - a.length)[0] ?? null
  }

  /**
   * What stands in the way of a job a chat asks for, or the slice it is of; null for a chat of neither. Whatever cannot be
   * read stands in the way: a chat of a slice is never taken for one that is of none.
   */
  work(chat: null | string, workflow: boolean, place: ProjectRunPlace = 'hpc'): ChatWork {
    if (!this.on()) {
      return null
    }

    const paused = this.options.pausedIn(chat)

    if (paused) {
      return { refused: { project: paused.name, status: 'project_paused' } }
    }

    let slice: null | SliceWork

    try {
      slice = this.ofChat(chat)
    } catch {
      return { refused: { position: 0, status: 'slice_not_open' } }
    }

    if (!slice || slice.over) {
      return null
    }

    // A job of the other place is none of this slice's.
    if (!isOpen(slice) || slice.place !== place || this.isTaken(slice)) {
      return { refused: { position: slice.position, status: 'slice_not_open' } }
    }

    return workflow ? { refused: { status: 'slice_no_workflow' } } : { slice }
  }

  /** Why a ticket's job is not submitted now: its project is paused, or its slice was not started, or is over. */
  ticket({
    item,
    project,
    slice
  }: Pick<HpcTicketRun, 'item' | 'project' | 'slice'>): Extract<HpcSubmitResult, { status: 'project_paused' | 'slice_not_open' }> | null {
    if (this.paused(project)) {
      return { project: '', status: 'project_paused' }
    }

    if (slice === null) {
      return null
    }

    let found: null | SliceWork

    try {
      found = this.of(slice)
    } catch {
      found = null
    }

    return found && found.item === item && isOpen(found) && !this.isTaken(found)
      ? null
      : { position: found?.position ?? 0, status: 'slice_not_open' }
  }

  /**
   * Whether the job of this start ran already, by main's own record: the plugin takes an end in later, and says until then
   * that the slice starts. One that is not over is told as that (`already_running`). The end is what tells it from the job
   * of the start before, which was over then; the plugin writes a start down in whole seconds. An end that lies ahead is
   * from before the clock was set back, and says nothing.
   */
  private isTaken({ id, startedAt }: SliceWork): boolean {
    const now = this.options.now?.() ?? Date.now()
    const ends = readProjectRuns(this.options.athenaDir).flatMap(run => (run.slice === id && run.end ? [Date.parse(run.end.at)] : []))

    return ends.some(at => at >= (startedAt + 1) * 1000 && at <= now)
  }

  /** The script the user approved with the plan, where it is now. */
  async findScript(client: Client, slice: SliceWork): Promise<FoundScript> {
    const script = slice.script!
    const refused = (problem: ProjectScriptRefusal['problem']) => ({ problem, script: script.file, status: 'slice_script' as const })

    if (script.place === 'hpc') {
      const found = await this.readScript(client, `${script.folder.replace(/\/+$/, '')}/${script.file}`)

      return found === 'missing' ? refused('gone') : found
    }

    const folders = this.folders(slice.project)
    let other = false

    for (const folder of folders) {
      const found = await this.readScript(client, `${folder.path}/${script.file}`)

      if (found === 'missing') {
        continue
      }

      if (!('sha256' in found) || found.sha256 === script.sha256) {
        return found
      }

      other = true
    }

    const into = folders.find(({ readOnly }) => !readOnly)

    if (other || !this.options.bring || !into) {
      return refused(other ? 'other' : 'here')
    }

    const here = this.readHere(script)
    const { id, path: folder } = into

    return here && here.sha256 === script.sha256
      ? {
          copy: { file: here.file, folder, location: id, to: script.file },
          script: `${folder}/${script.file}`,
          sha256: here.sha256,
          text: here.text
        }
      : refused('gone')
  }

  /** Copy the script the user approved to the HPC. Whatever is there then has to be it: its SHA-256 is compared again. */
  async bring(client: Client, slice: SliceWork, { copy, sha256 }: Extract<FoundScript, { sha256: string }>): Promise<FoundScript> {
    const refused = (problem: ProjectScriptRefusal['problem']) => ({ problem, script: slice.script!.file, status: 'slice_script' as const })
    const { file, location, to } = copy!
    const answer = await this.options.bring!({ file, location, project: slice.project, to }).catch(() => ({ status: 'problem', why: 'failed' }))

    if (!('path' in answer)) {
      return answer.why === 'not_connected' || answer.why === 'connection_lost' ? { status: 'connection_lost' } : refused('here')
    }

    const found = await this.readScript(client, answer.path)

    return found === 'missing' ? refused('here') : !('sha256' in found) || found.sha256 === sha256 ? found : refused('other')
  }

  /** A script on the HPC, whole. */
  async readScript(client: Client, file: string): Promise<'missing' | FoundScript> {
    const denied = this.options.deniedPaths()
    const refused = { problem: 'unread', script: file, status: 'slice_script' } as const
    const at = await hpcResolve(client, 'follow', file, { workingDirectory: '/', write: [] }, STEP_MS, denied)

    if ('failure' in at) {
      return { status: 'connection_lost' }
    }

    if (at.kind === 'missing') {
      return 'missing'
    }

    if (at.path === null || at.kind !== 'file' || deniedFolderOf(at.path, at.denied) || deniedFolderOf(file, denied)) {
      return refused
    }

    const answer = await hpcFilesStep(client, 'read', [at.path, file, '0', String(SCRIPT_MAX_BYTES + 1)], {
      maxBytes: 2 * SCRIPT_MAX_BYTES + 4096,
      timeoutMs: STEP_MS
    })

    if ('failure' in answer) {
      return { status: 'connection_lost' }
    }

    const said = answer.payload && Number(lineValue(answer, 'size')) <= SCRIPT_MAX_BYTES ? textOf(answer.payload) : null

    return said === null ? refused : { script: at.path, sha256: hashOf(answer.payload!), text: said }
  }

  /** A script on this computer, inside the place the plan names. */
  private readHere({ file, folder }: NonNullable<SliceWork['script']>): null | { file: string; sha256: string; text: string } {
    try {
      const root = realpathSync(folder)
      const real = realpathSync(path.join(root, file))

      if (path.relative(root, real).startsWith('..') || statSync(real).size > SCRIPT_MAX_BYTES) {
        return null
      }

      const bytes = readFileSync(real)
      const said = textOf(bytes)

      return said === null ? null : { file: real, sha256: hashOf(bytes), text: said }
    } catch {
      return null
    }
  }

  private withParents(chat: string): string[] {
    const file = path.join(this.home, CHATS_DB)
    const chats = [chat]

    if (existsSync(file)) {
      reading(file, db => {
        const find = db.prepare('SELECT parent_session_id FROM sessions WHERE id = ?')

        for (let at = chat; chats.length <= MAX_PARENTS; chats.push(at)) {
          at = text(find.get(at)?.parent_session_id).trim()

          if (at === '' || chats.includes(at)) {
            return
          }
        }
      })
    }

    return chats
  }

  /** Read hermes's file of the projects; null when it is not there, or has no slices yet. */
  private read<T>(ask: (db: DatabaseSync) => T): null | T {
    const file = path.join(this.home, PROJECTS_DB)

    return existsSync(file) ? reading(file, db => (hasTables(db) ? ask(db) : null)) : null
  }
}
