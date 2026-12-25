/**
 * Test fixture for F18 (project folders): put the renderer in a build and a client config, as main's snapshot would.
 *
 * `applyFoldersConfig({ F18: 'off' })` installs the feature policy (filter and JSON-RPC seam) and sets an Athena
 * snapshot whose `features` are the given exceptions; `{ variant: 'stock' }` makes it a stock build, and
 * `{ snapshot: false }` leaves no snapshot at all (tests without the Electron bridge). It returns the cleanup, which
 * restores allow-everything and no snapshot. Later F18 slices use it for every "row on / row off / stock" case.
 */

import type { DesktopVariant } from '../../../electron/athena/variant'
import { $clientConfig, type ClientConfigSnapshot } from '../managed/client-config'
import { installFeaturePolicy } from '../managed/feature-policy'

export interface FoldersConfigOptions {
  /** False: no snapshot (no bridge). Default true. */
  snapshot?: boolean
  variant?: DesktopVariant
}

/** A verified server snapshot for the researcher role with these feature exceptions. */
export function foldersSnapshot(
  features: Record<string, 'off' | 'on'> = {},
  variant: DesktopVariant = 'athena'
): ClientConfigSnapshot {
  return {
    config: { features, managed: { features: 'enforce' } },
    configVersion: 118,
    devOverridesActive: false,
    error: null,
    role: 'researcher',
    source: 'server',
    variant,
    verifiedAt: null
  }
}

/** Install the policy and the snapshot; returns the cleanup. */
export function applyFoldersConfig(
  features: Record<string, 'off' | 'on'> = {},
  { snapshot = true, variant = 'athena' }: FoldersConfigOptions = {}
): () => void {
  const off = installFeaturePolicy()
  $clientConfig.set(snapshot ? foldersSnapshot(features, variant) : null)

  return () => {
    off()
    $clientConfig.set(null)
  }
}
