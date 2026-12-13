// Athena Expedition (F28 slice 26, decision 8, the user's half): the trash of the agent's deletes on the workbench, as
// the Trash row of Settings › Expedition sees it. The twin of the HPC's (hpc-trash.ts), over the workbench's file calls.
//
// The agent's `expedition_files` moves what it deletes to `<project>/.athena/trash/<stamp>/<name>`, with the place it
// came from in `.athena-origin` beside it (expedition-files.ts). Nothing the agent does removes anything from there.
// This is the window's side, over `athena:expedition:trash:list|restore|empty` (`EXPEDITION_TRASH_CHANNELS`).
//
// - **Which trash.** The settings page belongs to no chat, so it covers the projects of the remembered sessions: every
//   project a session was accepted in since the app started (`ExpeditionAgentSessions.projects`), the newest
//   `EXPEDITION_TRASH_MAX_PROJECTS`. The plan names a "default project" in Settings › Expedition too; no slice builds
//   that setting yet, so the remembered sessions' projects are all it covers. A project worked in before the app last
//   started is not covered until a session is accepted there again: its trash is emptied then, or on the workbench.
// - **`list`**: each item with its project, where it is in the trash, where it was (the record), when it was deleted
//   (its folder's stamp), what it is and a file's size, newest first, at most `EXPEDITION_TRASH_MAX_ITEMS`. A delete's
//   folder that holds only its record (a move that failed after the record was written, or a restore, which leaves the
//   record) is not listed. Paths pass the scrubber (`Expedition.scrubber`) before they leave main. Each item has an id
//   main made (a keyed hash of its project and place); main keeps what each id names.
// - **`restore`** takes such an id, never a place: main looks up what it named, and puts the item back where the trash
//   itself recorded, with the agent's own restore (`expeditionRestoreTrashItem`): never over something, never into
//   `.athena`, never outside the project. Level `full`.
// - **`empty`**: the user's own act, after one confirm in the window, and the only place Athena sends `DELETE`
//   (`deleteTrashItem` on the closed list, decision 8): one per entry of a covered project's `.athena/trash/`, each a
//   path main built from the trash's own listing, which must start with `.athena/trash/` and name one entry right
//   below it. Nothing else is ever deleted: the closed list's `trash_path` refuses any other path before it is sent.
//   Level `full`. No socket operation and no tool can reach it.
// - It is the user's own act, in the Athena window: it works while the agent's access is paused, and it shows no card.
//   It needs the saved key Athena may send (a refused key is not sent: the row says so).
// - Nothing of an item is logged; a refusal by the level is recorded as for every window channel (expedition.ts).

import { createHmac, randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { type Expedition, type ExpeditionChannelLevels, expeditionWindowChannel } from './expedition'
import type { ExpeditionAgentSessions } from './expedition-agent-session'
import type { ExpeditionCallFailure } from './expedition-call'
import {
  EXPEDITION_TRASH_FOLDER,
  EXPEDITION_TRASH_ORIGIN_FILE,
  expeditionFileItems,
  expeditionRestoreTrashItem,
  expeditionTrashItemOf,
  expeditionTrashOrigin
} from './expedition-files'
import {
  EXPEDITION_PARAMETERS,
  EXPEDITION_TRASH_PREFIX,
  type ExpeditionCall,
  ExpeditionCallRefused,
  type ExpeditionRequestOptions
} from './expedition-http'
import {
  type ExpeditionLevel,
  expeditionLevelOf,
  expeditionRefusalRecorder,
  type ExpeditionRefusedId
} from './expedition-level'
import {
  EXPEDITION_TRASH_CHANNELS,
  EXPEDITION_TRASH_MAX_ITEMS,
  EXPEDITION_TRASH_MAX_PROJECTS,
  type ExpeditionTrashEmptyResult,
  type ExpeditionTrashFailure,
  type ExpeditionTrashItem,
  type ExpeditionTrashListResult,
  type ExpeditionTrashRestoreFailure,
  type ExpeditionTrashRestoreResult
} from './expedition-trash-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { HPC_TRASH_STAMP, hpcTrashStampTime } from './hpc-files'
import { onMainPoliciesChanged } from './main-policy'

/** The most bytes of a trash record that are read: a path and its line's end. */
const ORIGIN_MAX_BYTES = 4097

/** How many calls of one list run at once. */
const AT_ONCE = 6

/** The most ids main keeps (the items of the last lists); the oldest go first. */
const MAX_KEPT_IDS = 2000

/** The words that mean nothing can be sent at all: the list says so, rather than a project it could not read. */
const STOPPING: readonly ExpeditionCallFailure[] = ['key_refused', 'no_key', 'not_configured']

type TrashExpedition = Pick<Expedition, 'call' | 'download' | 'scrubber'>

export interface ExpeditionTrashOptions {
  expedition: TrashExpedition
  /** The role's level now (from the verified config): `canChange` says whether it is `full`. */
  level: () => ExpeditionLevel
  log?: (line: string) => void
  /** The projects the trash covers: those of the remembered sessions, newest first. */
  projects: () => readonly { id: string; name: string }[]
}

interface Kept {
  projectId: string
  projectName: string
  trashPath: string
}

/** A call's end, with a request Athena refused to build read as `failed` (main builds every value; it never is). */
type Answer = { body: unknown; status: number } | { failure: ExpeditionCallFailure | 'refused' }

/** Run `work` over `items`, `AT_ONCE` at a time, in their order. */
async function inBatches<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []

  for (let at = 0; at < items.length; at += AT_ONCE) {
    results.push(...(await Promise.all(items.slice(at, at + AT_ONCE).map(work))))
  }

  return results
}

const listFailure = (failure: ExpeditionCallFailure | 'refused'): ExpeditionTrashFailure =>
  failure === 'key_refused' || failure === 'no_key' || failure === 'not_configured' || failure === 'unreachable'
    ? failure
    : 'failed'

export class ExpeditionTrash {
  /** A secret of this run: what each item's id is made with. */
  private readonly secret = randomBytes(32)
  /** What each id the window was given names. */
  private readonly kept = new Map<string, Kept>()
  private readonly log: (line: string) => void

  constructor(private readonly options: ExpeditionTrashOptions) {
    this.log = options.log ?? (() => {})
  }

  /** Forget every id given: the key was removed, or row F28 went off. */
  forget(): void {
    this.kept.clear()
  }

  /** The items of the trash of every covered project, newest first. */
  async list(): Promise<ExpeditionTrashListResult> {
    const projects = this.options.projects().slice(0, EXPEDITION_TRASH_MAX_PROJECTS)
    const canChange = this.options.level() === 'full'
    const unread: string[] = []

    // The delete's folders of each project: one listing of its trash.
    const folders = await inBatches(projects, async project => ({
      answer: await this.call('listFiles', { params: { path: EXPEDITION_TRASH_FOLDER, project_id: project.id } }),
      project
    }))

    const stamps: { project: { id: string; name: string }; stamp: string }[] = []

    for (const { answer, project } of folders) {
      if ('failure' in answer) {
        if (STOPPING.includes(answer.failure as ExpeditionCallFailure)) {
          return { failure: listFailure(answer.failure), ok: false }
        }

        // A project with no trash yet: nothing to list.
        if (answer.failure !== 'not_found') {
          unread.push(project.name)
        }

        continue
      }

      const items = expeditionFileItems(answer.body, EXPEDITION_TRASH_FOLDER)

      if (!items) {
        unread.push(project.name)

        continue
      }

      for (const item of items) {
        if (item.kind === 'folder' && HPC_TRASH_STAMP.test(item.name)) {
          stamps.push({ project, stamp: item.name })
        }
      }
    }

    if (projects.length > 0 && unread.length === projects.length && stamps.length === 0) {
      return { failure: 'unreachable', ok: false }
    }

    // Newest first across the projects: a stamp starts with its time.
    stamps.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0))

    const scrubber = this.options.expedition.scrubber()
    const listed: ExpeditionTrashItem[] = []
    let more = false

    for (let at = 0; at < stamps.length && !more; at += AT_ONCE) {
      const read = await inBatches(stamps.slice(at, at + AT_ONCE), ({ project, stamp }) => this.folder(project, stamp))

      for (const items of read) {
        if (items === null) {
          continue
        }

        for (const item of items) {
          if (listed.length >= EXPEDITION_TRASH_MAX_ITEMS) {
            more = true

            break
          }

          this.keep(item.id, { projectId: item.projectId, projectName: item.projectName, trashPath: item.trashPath })
          listed.push({
            ...item,
            originalPath: item.originalPath === null ? null : scrubber.text(item.originalPath),
            trashPath: scrubber.text(item.trashPath)
          })
        }
      }
    }

    return { canChange, items: listed, more, ok: true, projects: projects.length, unread }
  }

  /** Put back the item the window named by its id, where the trash recorded. */
  async restore(input: unknown): Promise<ExpeditionTrashRestoreResult> {
    const id = (input as { item?: unknown } | null | undefined)?.item
    const kept = typeof id === 'string' && this.kept.has(id) ? this.kept.get(id)! : null

    if (!kept) {
      return { failure: 'not_in_trash', ok: false }
    }

    let result: Awaited<ReturnType<typeof expeditionRestoreTrashItem>>

    try {
      result = await expeditionRestoreTrashItem(this.options.expedition, kept.projectId, kept.trashPath)
    } catch {
      return { failure: 'failed', ok: false }
    }

    if (result.status === 'restored') {
      this.kept.delete(id as string)

      return { ok: true, path: this.options.expedition.scrubber().text(result.path), projectName: kept.projectName }
    }

    return { failure: restoreFailure(result.status), ok: false }
  }

  /**
   * Empty the trash of every covered project for good: one `DELETE` per entry of its `.athena/trash/`, a path built
   * here from the trash's own listing. Answers how many were removed, and how many stay.
   */
  async empty(): Promise<ExpeditionTrashEmptyResult> {
    const projects = this.options.projects().slice(0, EXPEDITION_TRASH_MAX_PROJECTS)
    let emptied = 0
    let failed = 0

    for (const project of projects) {
      const answer = await this.call('listFiles', { params: { path: EXPEDITION_TRASH_FOLDER, project_id: project.id } })

      if ('failure' in answer) {
        if (STOPPING.includes(answer.failure as ExpeditionCallFailure)) {
          return { failure: listFailure(answer.failure), ok: false }
        }

        failed += answer.failure === 'not_found' ? 0 : 1

        continue
      }

      const entries = expeditionFileItems(answer.body, EXPEDITION_TRASH_FOLDER)

      if (!entries) {
        failed += 1

        continue
      }

      for (const entry of entries) {
        const trashPath = expeditionTrashEntry(entry.path)

        if (trashPath === null) {
          failed += 1

          continue
        }

        const removed = await this.call('deleteTrashItem', {
          params: { project_id: project.id, trash_path: trashPath }
        })

        if ('failure' in removed) {
          if (STOPPING.includes(removed.failure as ExpeditionCallFailure)) {
            return { failure: listFailure(removed.failure), ok: false }
          }

          failed += 1
        } else {
          emptied += 1
        }
      }

      for (const [id, kept] of this.kept) {
        if (kept.projectId === project.id) {
          this.kept.delete(id)
        }
      }
    }

    this.log(`[athena] expedition trash: emptied ${emptied} folder(s) in the window${failed ? `, ${failed} left` : ''}`)

    return { emptied, failed, ok: true }
  }

  /** The items of one delete's folder, with where its record says they were; null when it could not be read. */
  private async folder(
    project: { id: string; name: string },
    stamp: string
  ): Promise<(ExpeditionTrashItem & { originalPath: null | string })[] | null> {
    const folder = `${EXPEDITION_TRASH_FOLDER}/${stamp}`
    const answer = await this.call('listFiles', { params: { path: folder, project_id: project.id } })

    if ('failure' in answer) {
      return null
    }

    const items = (expeditionFileItems(answer.body, folder) ?? []).filter(
      item => item.name !== EXPEDITION_TRASH_ORIGIN_FILE && expeditionTrashItemOf(item.path) !== null
    )

    // A delete's folder that holds only its record is nothing to show.
    if (items.length === 0) {
      return []
    }

    let origin: null | string = null

    try {
      const record = await this.options.expedition.download('downloadFile', {
        limits: { maxBytes: ORIGIN_MAX_BYTES },
        params: { path: `${folder}/${EXPEDITION_TRASH_ORIGIN_FILE}`, project_id: project.id }
      })

      origin = 'failure' in record || record.truncated ? null : expeditionTrashOrigin(record.bytes)
    } catch {
      origin = null
    }

    return items.map(item => ({
      deletedAt: hpcTrashStampTime(stamp),
      id: this.idOf(project.id, item.path),
      kind: item.kind,
      originalPath: origin,
      projectId: project.id,
      projectName: project.name,
      size: item.size,
      trashPath: item.path
    }))
  }

  private idOf(projectId: string, trashPath: string): string {
    return createHmac('sha256', this.secret).update(`${projectId}\n${trashPath}`).digest('hex').slice(0, 32)
  }

  private keep(id: string, kept: Kept): void {
    this.kept.delete(id)
    this.kept.set(id, kept)

    while (this.kept.size > MAX_KEPT_IDS) {
      this.kept.delete(this.kept.keys().next().value as string)
    }
  }

  /** One call of the closed list, with what Athena refused to build read as a failure (nothing was sent then). */
  private async call<C extends ExpeditionCall>(call: C, options: ExpeditionRequestOptions<C>): Promise<Answer> {
    try {
      return await this.options.expedition.call(call, options)
    } catch (error) {
      if (error instanceof ExpeditionCallRefused) {
        return { failure: 'refused' }
      }

      throw error
    }
  }
}

/**
 * The path of an entry right below a project's `.athena/trash/`, as the empty may delete it; null for anything else.
 * The closed list checks it again (`trash_path`) before anything is sent.
 */
export function expeditionTrashEntry(path: string): null | string {
  if (!path.startsWith(EXPEDITION_TRASH_PREFIX)) {
    return null
  }

  const name = path.slice(EXPEDITION_TRASH_PREFIX.length)

  return name !== '' && !name.includes('/') && EXPEDITION_PARAMETERS.trash_path(path) ? path : null
}

function restoreFailure(status: string): ExpeditionTrashRestoreFailure {
  switch (status) {
    case 'exists':

    case 'not_permitted':

    case 'unreachable':

    case 'key_refused':

    case 'no_key':

    case 'not_configured':
      return status

    // No longer an item of the trash (restored or emptied meanwhile), or its record does not say where it was.
    case 'not_in_trash':

    case 'not_found':

    case 'bad_path':

    case 'refused':
      return 'not_in_trash'

    default:
      return 'failed'
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallExpeditionTrashOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** The running client-config source: row F28, and the role's level. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: TrashExpedition & Pick<Expedition, 'onRemoved'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** Tests only: the window channels' levels (default `EXPEDITION_CHANNEL_LEVELS`). */
  levels?: ExpeditionChannelLevels['levels']
  log: (line: string) => void
  /** The remembered sessions: their projects are what the trash covers. */
  sessions: Pick<ExpeditionAgentSessions, 'projects'>
}

export function installAthenaExpeditionTrash(options: InstallExpeditionTrashOptions): ExpeditionTrash {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const trash = new ExpeditionTrash({
    expedition: options.expedition,
    level: () => expeditionLevelOf(options.clientConfig()?.snapshot() ?? null),
    log: options.log,
    projects: () => options.sessions.projects()
  })

  // The ids name items of the key's user: they go with the key, and with row F28.
  options.expedition.onRemoved(() => trash.forget())
  onMainPoliciesChanged(() => {
    const current = options.clientConfig()?.snapshot() ?? null

    if (!current || current.variant === 'stock' || !featureStates(current.config).flag(EXPEDITION_FEATURE)) {
      trash.forget()
    }
  })

  // Row F28's channels, from an app window's main frame, at the level each declares (`EXPEDITION_CHANNEL_LEVELS`:
  // `list` is `read`, `restore` and `empty` are `full`).
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    levels: options.levels,
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  options.ipcMain.handle(
    EXPEDITION_TRASH_CHANNELS.list,
    guarded(EXPEDITION_TRASH_CHANNELS.list, () => trash.list())
  )
  options.ipcMain.handle(
    EXPEDITION_TRASH_CHANNELS.restore,
    // The window names an item by the id the list gave, never a place.
    guarded(EXPEDITION_TRASH_CHANNELS.restore, payload => trash.restore(payload))
  )
  options.ipcMain.handle(
    EXPEDITION_TRASH_CHANNELS.empty,
    // The user confirmed in the window; the only `DELETE` Athena sends.
    guarded(EXPEDITION_TRASH_CHANNELS.empty, () => trash.empty())
  )

  return trash
}
