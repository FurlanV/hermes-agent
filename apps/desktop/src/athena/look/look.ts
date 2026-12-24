/**
 * F37: the Athena look, behind feature row F37 (on by default).
 *
 * While the row is on, `<html>` carries `data-athena-look` and the rules in `look.css` apply; with it off, or in the
 * stock variant, the app looks as Hermes draws it. The attribute is set from the preload's snapshot before the first
 * render, and follows a new client config without a restart.
 *
 * CSS asks the attribute. Code asks `$athenaLook`, only for what CSS cannot reach.
 */

// Before the look: always defined, and the look gives them other values.
import '../status-colors.css'
import '../text-sizes.css'
import './look.css'

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'

import { isTransparentWindow } from '@/lib/transparent-windows'

import { featureStates } from '../../../electron/athena/feature-registry'
import { $clientConfig, type ClientConfigSnapshot } from '../managed/client-config'

export const LOOK_FEATURE = 'F37'
export const LOOK_ATTRIBUTE = 'data-athena-look'

/** The flag of a row the window asks for itself (the row has no entries). Never on in the stock variant. */
export const rowIsOn = (snapshot: ClientConfigSnapshot | null, feature: string): boolean =>
  snapshot?.variant !== 'stock' && featureStates(snapshot?.config ?? {}).flag(feature)

/** The row itself, in every kind of window: what a window stores for the others to start with follows this one. */
export const $athenaLookRow = computed($clientConfig, snapshot => rowIsOn(snapshot, LOOK_FEATURE))

/** The HUD, the pet and the other see-through windows draw themselves, and never have the look. */
export const $athenaLook = computed($athenaLookRow, on => on && !isTransparentWindow())

export const useAthenaLook = (): boolean => useStore($athenaLook)

/** Keep the attribute in step with the row. Called once at boot; returns the unsubscribe. */
export function installAthenaLook(): () => void {
  const off = $athenaLook.subscribe(on => document.documentElement.toggleAttribute(LOOK_ATTRIBUTE, on))

  return () => {
    off()
    document.documentElement.removeAttribute(LOOK_ATTRIBUTE)
  }
}
