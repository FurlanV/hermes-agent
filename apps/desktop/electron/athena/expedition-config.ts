// Athena Expedition (F28 slice 08): what the signed client config says of the Cloudera AI Workbench (`expedition`):
// the address the Expedition tools call with the user's own key, what the agent may do there, and the models whose
// requests may call the tools.
//
// The signed client config names the address (`expedition.base_url`), not the settings page: a typed address could
// collect keys, and an admin can change it. It is read from the verified snapshot only (`AthenaClientConfig.snapshot`
// in client-config.ts, which verifies the JWS), each time it is asked for, so a config sync takes effect with no
// restart. A laptop with no verified config gets the bundled default's section: the default address, level `read`
// and no model (the bundled default names none).
//
// A config without the section reads as athena's defaults: the address `EXPEDITION_BASE_URL`, level `read` (F28
// decision 16) and the role's local (bridge) models, by `hpc.allowed_models`'s rule (hpc-allowed-models.ts).
//
// A section athena's server would refuse is refused here as a whole: `expeditionConfig` answers null, and Expedition
// is then not configured on this laptop. That is an address that is not `https://` and a host name alone, a level
// other than exactly `read` or `full`, or a model list that is not a list of `models.allowed` ids, each once and at
// most 64. The HPC's login host instead reads a bad value as absent and takes the bundled default; that rule would
// widen here: a model list with one bad id would read as left out, which means the local models, and a level this
// build does not know is no level it should guess at. Refusing sends the key nowhere and lets no model in. The server
// never signs such a section (athena `athena_schemas.client_config.Expedition`), so only a server newer than this
// build could send one. A field this build does not know is ignored, as athena's client parse ignores it.
//
// The twin of athena's `Expedition` (strict parse), `expedition_allowed_model_ids` and `expedition_level`; both pass
// the cases of `fixtures/expedition-config.json`, a byte-equal copy of athena's
// `tests/client/fixtures/expedition-config.json`.
//
// Slice 38: while a snapshot's dev overrides are active (an unmanaged build started with `ATHENA_DEV_OVERRIDES=1`,
// client-config.ts), `expeditionConfig` also takes a loopback address with a port, the stand-in workbench's
// (expedition-dev.ts); the rest of the section is checked as above. `expeditionConfigOf`, the twin, never does.

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import type { ClientConfigSnapshot } from './client-config-types'
import { isExpeditionDevAddress } from './expedition-dev'
import { sectionAllowedModelIdsOf } from './hpc-allowed-models'

export const EXPEDITION_LEVELS = ['read', 'full'] as const

/** What the agent may do on the workbench: `read` (status, projects, reading) or `full` (also writing, jobs). */
export type ExpeditionLevel = (typeof EXPEDITION_LEVELS)[number]

/** The workbench's address when a config names none (athena's `EXPEDITION_BASE_URL`). */
export const EXPEDITION_BASE_URL: string = BUNDLED_DEFAULT_CONFIG.expedition.base_url

/** The level when a config names none (F28 decision 16). */
export const EXPEDITION_DEFAULT_LEVEL: ExpeditionLevel = 'read'

/** The most models `expedition.allowed_models` may name (athena's `EXPEDITION_MAX_ALLOWED_MODELS`). */
export const EXPEDITION_MAX_ALLOWED_MODELS = 64

export interface ExpeditionConfig {
  /**
   * The workbench's address: `https://` and a host name, with no port, path, trailing `/`, query or user name (a
   * loopback address with a port only while dev overrides are active, slice 38).
   */
  baseUrl: string
  /** What the agent may do there. */
  level: ExpeditionLevel
  /** The ids of the models whose requests may call the Expedition tools, in `models.allowed` order. */
  allowedModels: string[]
}

/** The address as athena's schema takes it (`WorkbenchUrl` in athena_schemas/client_config.py). */
const WORKBENCH_URL = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/

/** A model id as athena's schema takes one (`ModelAlias`). */
const MODEL_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isLevel = (value: unknown): value is ExpeditionLevel =>
  typeof value === 'string' && (EXPEDITION_LEVELS as readonly string[]).includes(value)

/** The ids `models.allowed` lists. */
function allowedIds(config: Record<string, unknown>): Set<string> {
  const models = isRecord(config.models) ? config.models : {}
  const listed: unknown[] = Array.isArray(models.allowed) ? models.allowed : []

  return new Set(listed.flatMap(entry => (isRecord(entry) && typeof entry.id === 'string' ? [entry.id] : [])))
}

/** Whether athena's server takes `expedition.allowed_models` as stated (left out or null: yes). */
function modelListAccepted(chosen: unknown, known: Set<string>): boolean {
  if (chosen === undefined || chosen === null) {
    return true
  }

  if (!Array.isArray(chosen) || chosen.length > EXPEDITION_MAX_ALLOWED_MODELS) {
    return false
  }

  const ids = chosen.filter((id): id is string => typeof id === 'string' && MODEL_ALIAS.test(id) && known.has(id))

  return ids.length === chosen.length && new Set(ids).size === ids.length
}

/** What `expeditionConfig` reads of a snapshot: the config, and whether dev overrides are merged into it. */
export type ExpeditionConfigSnapshot = Pick<ClientConfigSnapshot, 'config'> &
  Partial<Pick<ClientConfigSnapshot, 'devOverridesActive'>>

/**
 * The workbench, the level and the models under a client-config snapshot: the verified config's `expedition`
 * section, or the bundled default's with no snapshot. Null when the section is one athena's server would refuse:
 * Expedition is then not configured. Slice 38: with the snapshot's dev overrides active, a loopback address with a
 * port is taken too (the stand-in's), and nothing else changes.
 */
export function expeditionConfig(snapshot: ExpeditionConfigSnapshot | null): ExpeditionConfig | null {
  const config = snapshot ? snapshot.config : BUNDLED_DEFAULT_CONFIG
  const section = isRecord(config) && isRecord(config.expedition) ? config.expedition : null

  if (snapshot?.devOverridesActive === true && section && isExpeditionDevAddress(section.base_url)) {
    const checked = expeditionConfigOf({ ...config, expedition: { ...section, base_url: EXPEDITION_BASE_URL } })

    return checked && { ...checked, baseUrl: section.base_url }
  }

  return expeditionConfigOf(config)
}

/** `expeditionConfig` of a config document itself. */
export function expeditionConfigOf(config: unknown): ExpeditionConfig | null {
  const document = isRecord(config) ? config : {}

  if (!('expedition' in document)) {
    return {
      allowedModels: sectionAllowedModelIdsOf(document, 'expedition'),
      baseUrl: EXPEDITION_BASE_URL,
      level: EXPEDITION_DEFAULT_LEVEL
    }
  }

  const section = document.expedition

  if (!isRecord(section)) {
    return null
  }

  const baseUrl = 'base_url' in section ? section.base_url : EXPEDITION_BASE_URL
  const level = 'level' in section ? section.level : EXPEDITION_DEFAULT_LEVEL

  if (typeof baseUrl !== 'string' || !WORKBENCH_URL.test(baseUrl) || !isLevel(level)) {
    return null
  }

  if (!modelListAccepted(section.allowed_models, allowedIds(document))) {
    return null
  }

  return { allowedModels: sectionAllowedModelIdsOf(document, 'expedition'), baseUrl, level }
}
