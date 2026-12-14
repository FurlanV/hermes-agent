// Athena HPC cluster (F19 slice 24): what the hermes backend must not inherit from the Desktop's own environment.
//
// Hermes reads `HERMES_YOLO_MODE` once, when the backend starts, and with it runs every tool with no approval card
// (`tools/approval.py`). The ask-first cards of the HPC tools are approval cards (hpc-ask-first.ts), so a Desktop
// that was started from a shell with that variable set would show none of them. Electron main therefore takes
// the variable out of the environment it starts the backend with.
//
// - Only in an Athena build with feature row F19 or F28 on (F28 slice 14: the Expedition tools' cards are approval
//   cards too). In a stock build, and with both rows off, the environment is handed on as it is: upstream's
//   behaviour is kept, behind the flags.
// - This covers the environment only. It does not cover a backend that was already running when the Desktop
//   started (the Desktop attaches to it as it is), a `HERMES_YOLO_MODE` line in the Profile's own `.env`, which
//   hermes loads by itself, or the two other settings that skip a card (`approvals.mode: off`, cron's approve
//   mode). The per-chat switch (`/yolo`) is feature row S118b, which is not in an Athena build.
// - The cards guard against the model's mistakes and are not a boundary; see hpc-ask-first.ts.

import { profileBackendParentEnv } from '../backend-env'

import type { ClientConfigSnapshot } from './client-config-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'

/** The variables that make hermes skip every approval card. */
export const ATHENA_APPROVAL_BYPASS_ENV: readonly string[] = ['HERMES_YOLO_MODE']

/**
 * The environment the hermes backend is started with, from the one main would hand on: without the variables that
 * skip approval cards, while row F19 or row F28 is on in an Athena build. A new object; `env` is not changed. On
 * Windows a variable's name is matched whatever its case, as the system reads it.
 */
export function athenaBackendParentEnv<Env extends Record<string, string | undefined>>(
  env: Env,
  snapshot: null | Pick<ClientConfigSnapshot, 'config' | 'variant'>,
  platform: NodeJS.Platform = process.platform
): Env {
  if (!snapshot || snapshot.variant === 'stock') {
    return env
  }

  const rows = featureStates(snapshot.config)

  if (!rows.flag(HPC_CLUSTER_FEATURE) && !rows.flag(EXPEDITION_FEATURE)) {
    return env
  }

  const fold = (name: string) => (platform === 'win32' ? name.toUpperCase() : name)
  const dropped = new Set(ATHENA_APPROVAL_BYPASS_ENV.map(fold))

  return Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.has(fold(name)))) as Env
}

/**
 * The parent environment of every local hermes backend Electron main starts for `profile` (`hermes gateway ensure`
 * for a pooled profile and for the primary, `gateway restart` for a stale owner): the profile's backend environment
 * (`profileBackendParentEnv`), less the approval bypass as `athenaBackendParentEnv` decides. One function, so each
 * upstream call site carries one hook (P22 slice 02); after upstream v0.23.5 it is the preflight runner's
 * `buildParentEnv`, which serves the default-plugins preflight and the gateway start alike.
 */
export function athenaGatewayParentEnv(
  hermesHome: string,
  profile: string,
  snapshot: null | Pick<ClientConfigSnapshot, 'config' | 'variant'>
): NodeJS.ProcessEnv {
  return athenaBackendParentEnv(profileBackendParentEnv({ hermesHome, profile }), snapshot)
}
