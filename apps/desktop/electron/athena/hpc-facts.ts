// Athena HPC cluster facts (F23): what Athena learned from the HPC team's FAQ ("HPC FAQ" on the HPC wiki) and
// turned into behaviour. Row F23, "Cluster facts", gates it: the sentences on waiting jobs (slice 08), and later the
// `scratch` field of `hpc_submit` and the wall-time tiers. Corrected texts and the companion skill are not behind it.
//
// The row needs row F19: what it changes lives in F19's tools and F20's view, so with row F19 off it is off too,
// whatever its own flag says (`hpcFactsOn`). On by default; an admin can turn it off per role. With it off, what it
// gates is as before F23.

import type { ClientConfigSnapshot } from './client-config-types'
import { featureStates } from './feature-registry'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'

/** The feature row of the cluster facts. */
export const HPC_FACTS_FEATURE = 'F23'

/**
 * Whether F23's behaviour is on for this client config: the Athena build, with rows F19 and F23 on. Ask it for each
 * request or answer, so a config sync takes effect at once.
 */
export function hpcFactsOn(snapshot: null | Pick<ClientConfigSnapshot, 'config' | 'variant'>): boolean {
  if (!snapshot || snapshot.variant === 'stock') {
    return false
  }

  const rows = featureStates(snapshot.config)

  return rows.flag(HPC_CLUSTER_FEATURE) && rows.flag(HPC_FACTS_FEATURE)
}
