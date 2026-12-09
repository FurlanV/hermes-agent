/**
 * F18 slice 06: the left panel opens grouped by folder in the Athena build.
 *
 * Upstream keeps the Project grouping as one stored flag per scope, `false` until the user picks Project. Here the
 * flag of the one-profile scope is stored as a choice instead: `true` or `false` once the user picked a grouping, and
 * no value at all until then. With no choice, `store/layout.ts` falls back to `$foldersFirst`: grouped by folder while
 * Athena's folders are on (the Athena build, rows F18 and F18p on), by date otherwise, as upstream ships. A stored
 * choice always wins, so a user who picked date keeps date, and "Reset view" removes the choice.
 *
 * The all-profiles scope keeps upstream's date default: it groups by owner and has no folder tree of its own.
 */

import type { ReadableAtom } from 'nanostores'

import type { Codec } from '@/lib/persisted'

import { $athenaFoldersOn } from './gate'

/** Whether a scope with no stored grouping choice shows the folder tree. */
export const $foldersFirst: ReadableAtom<boolean> = $athenaFoldersOn

/** A stored yes/no, or null while the user never chose (the key is absent; writing null removes it). */
export const STORED_CHOICE: Codec<boolean | null> = {
  decode: raw => raw === 'true',
  encode: value => (value === null ? null : String(value))
}
