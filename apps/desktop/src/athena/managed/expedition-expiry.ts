/**
 * The warning before one of the user's workbench keys expires (F28 slice 47), in words, for Settings › Expedition
 * and the status item. Main reads the user's key list once a day while connected and tells the window only the
 * comment and expiry date of each key that expires within 14 days (`ExpeditionState.expiring`). The workbench does
 * not say which of the user's keys Athena holds, so every key that expires soon is named.
 */

import { EXPEDITION_EXPIRY_WARNING_DAYS, type ExpeditionExpiringKey } from '../../../electron/athena/expedition-types'

export const EXPEDITION_EXPIRY = {
  /** The page's sentence after the keys. */
  howToReplace:
    'Make a new key on the workbench, with the steps under "Make a key for Athena", and save it here before then.',
  /** The status item's popover. */
  howToReplaceShort: 'Make a new key on the workbench and save it in Settings › Expedition before then.',
  title: `A workbench key expires within ${EXPEDITION_EXPIRY_WARNING_DAYS} days`,
  whichKey:
    'The workbench does not say which of your keys Athena holds, so every key of yours that expires soon is named.'
} as const

/** A date as the page writes it: "December 20, 2026", on this computer's calendar. */
export function expeditionExpiryDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })
}

/** A date as the status bar writes it: "Dec 20". */
export function expeditionExpiryShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
}

/** One key's line: its comment, or that it has none, and its date. */
export function expeditionExpirySentence(key: ExpeditionExpiringKey): string {
  const which = key.comment ? `The key "${key.comment}"` : 'A key with no comment'

  return `${which} expires on ${expeditionExpiryDate(key.expiresAt)}.`
}

/** The few words after the label in the bar, for the soonest key: "key expires Dec 20". */
export function expeditionExpiryLabel(expiring: readonly ExpeditionExpiringKey[]): null | string {
  const soonest = expiring[0]

  return soonest ? `key expires ${expeditionExpiryShortDate(soonest.expiresAt)}` : null
}
