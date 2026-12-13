// Athena Expedition (F28 slice 26): the names the Trash row of Settings › Expedition shares between main
// (expedition-trash.ts) and the renderer (src/athena/managed/expedition-trash.tsx). No Node import: the renderer
// bundles it.

/** The window's channels of the trash. Row F28's; `list` needs level `read`, `restore` and `empty` level `full`. */
export const EXPEDITION_TRASH_CHANNELS = Object.freeze({
  /** renderer → main: empty the trash of every covered project, for good. The user's own act, after a confirm. */
  empty: 'athena:expedition:trash:empty',
  /** renderer → main: the items of the trash of every covered project, newest first, at most 200. */
  list: 'athena:expedition:trash:list',
  /** renderer → main: `{ item }`, put one item back where the trash recorded. `item` is the id the list gave. */
  restore: 'athena:expedition:trash:restore'
})

/** The most items one list answers. */
export const EXPEDITION_TRASH_MAX_ITEMS = 200

/** The most projects one list or empty covers (the newest remembered sessions'). */
export const EXPEDITION_TRASH_MAX_PROJECTS = 20

/** One item of a project's trash, as the window is told it. */
export interface ExpeditionTrashItem {
  /** When it was deleted (ms), from its delete's folder; null when the folder's name does not say. */
  deletedAt: null | number
  /**
   * What the window sends back to restore it: an id main made for this item. Never a place: main keeps what it names,
   * and the place it goes back to is the trash's own record.
   */
  id: string
  kind: 'file' | 'folder'
  /** Where it was in the project, as the trash recorded it; null when the record does not say. */
  originalPath: null | string
  projectId: string
  projectName: string
  /** A file's size in bytes; null for a folder, or when the workbench did not say. */
  size: null | number
  /** Where it is now, in the project's trash. */
  trashPath: string
}

/** Why the trash could not be looked at, emptied or restored from, in one word. */
export type ExpeditionTrashFailure = 'failed' | 'key_refused' | 'no_key' | 'not_configured' | 'unreachable'

export type ExpeditionTrashListResult =
  | {
      /** Whether the role's level lets the user change the trash (`full`): Restore and "Empty trash" show only then. */
      canChange: boolean
      items: ExpeditionTrashItem[]
      /** Whether the trash holds more items than are listed. */
      more: boolean
      ok: true
      /** The covered projects whose trash could not be read: their names. */
      unread: string[]
      /** How many projects are covered: those of the remembered sessions. */
      projects: number
    }
  | { failure: ExpeditionTrashFailure; ok: false }

/** Why an item was not put back. */
export type ExpeditionTrashRestoreFailure =
  'exists' | 'failed' | 'key_refused' | 'no_key' | 'not_configured' | 'not_in_trash' | 'not_permitted' | 'unreachable'

export type ExpeditionTrashRestoreResult =
  { failure: ExpeditionTrashRestoreFailure; ok: false } | { ok: true; path: string; projectName: string }

export type ExpeditionTrashEmptyResult =
  | {
      /** How many of a delete's folders were removed for good. */
      emptied: number
      /** How many could not be removed (the workbench refused, or did not answer); they stay. */
      failed: number
      ok: true
    }
  | { failure: ExpeditionTrashFailure; ok: false }

/** `window.athenaDesktop.expeditionTrash`. */
export interface AthenaExpeditionTrashApi {
  empty: () => Promise<ExpeditionTrashEmptyResult>
  list: () => Promise<ExpeditionTrashListResult>
  restore: (item: string) => Promise<ExpeditionTrashRestoreResult>
}
