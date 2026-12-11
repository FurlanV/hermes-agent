// Athena HPC cluster (F19 slices 09, 21, 24 and 25): what the signed client config says of the cluster (`hpc`): the login
// host the command runner signs in to, the programs an admin adds to the ones main refuses to run there, and the
// folders the agent is kept out of.
//
// The signed client config names it (`hpc.login_host`, `hpc.login_port`), not the settings form: so the host always
// has a pinned key (hpc-bridge-host-keys.ts) and an admin can change it. A laptop with no verified config, and a
// config from a server that does not send the section, get the bundled default's. A value that is not a host name
// or a port reads as absent.
//
// The local-models bridge keeps its own host, `local_models.login_host` (hpc-bridge.ts); nothing here reads it.
//
// `hpc.denied_commands` (slice 21) is a list of program names. It is read from the verified snapshot each time it
// is asked for, so a config sync takes effect with no build and no restart. It only ever adds to the list in the
// Desktop's code (hpc-deny-list.ts): nothing here, and no value of the config, takes an entry off that one. The
// bundled default states none. An entry that is not a bare program name is dropped, and so is everything past
// the schema's limit.
//
// `hpc.ask_first_commands` (slice 24) is a list of program names too, read the same way. A command that starts one
// asks the user first (hpc-ask-first.ts). It only adds to the kinds in the Desktop's code. A program on both lists
// is refused: the deny list is looked at first.
//
// `hpc.denied_paths` (slice 25) is a list of folders on the cluster, read the same way, so a config sync takes
// effect with no build and no restart. No session may name one, or a folder inside one (hpc-agent-session.ts,
// hpc-cluster.ts); the file tool refuses a path under one (hpc-files.ts); and a command whose text names one is
// refused (hpc-deny-list.ts). An entry that is not a full path as the schema takes one is dropped. The bundled
// default states none, so with no verified config nothing is denied.

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import type { ClientConfigSnapshot } from './client-config-types'
import { deniedPath, HPC_MAX_DENIED_PATHS } from './hpc-cluster-types'
import { HPC_MAX_DENIED_COMMANDS, HPC_PROGRAM_NAME } from './hpc-deny-list'

export interface HpcClusterLogin {
  host: string
  port: number
}

/** A host name as athena's schema takes one (`HostName` in athena_schemas/client_config.py). */
const HOST_NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const hostName = (value: unknown): null | string => (typeof value === 'string' && HOST_NAME.test(value) ? value : null)

const portNumber = (value: unknown): null | number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535 ? value : null

/** The cluster's login host and port under a snapshot; the bundled default's when there is none (null). */
export function hpcClusterLogin(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): HpcClusterLogin {
  const section = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc : {}

  return {
    host: hostName(section.login_host) ?? BUNDLED_DEFAULT_CONFIG.hpc.login_host,
    port: portNumber(section.login_port) ?? BUNDLED_DEFAULT_CONFIG.hpc.login_port
  }
}

/**
 * The programs the signed client config adds to the ones main refuses on the cluster (`hpc.denied_commands`): bare
 * program names, each once. Empty with no snapshot, no section, no list, or a value that is not a list.
 */
export function hpcDeniedCommands(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): string[] {
  const section = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc : {}
  const listed: unknown[] = Array.isArray(section.denied_commands) ? section.denied_commands : []

  const names = listed.filter((name): name is string => typeof name === 'string' && HPC_PROGRAM_NAME.test(name))

  return [...new Set(names)].slice(0, HPC_MAX_DENIED_COMMANDS)
}

/**
 * The folders on the cluster the signed client config keeps the agent out of (`hpc.denied_paths`): full paths, each
 * once. Empty with no snapshot, no section, no list, or a value that is not a list.
 */
export function hpcDeniedPaths(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): string[] {
  const section = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc : {}
  const listed: unknown[] = Array.isArray(section.denied_paths) ? section.denied_paths : []
  const folders = listed.map(deniedPath).filter((folder): folder is string => folder !== null)

  return [...new Set(folders)].slice(0, HPC_MAX_DENIED_PATHS)
}

/**
 * The programs the signed client config adds to the commands that ask the user first (`hpc.ask_first_commands`):
 * bare program names, each once. Empty with no snapshot, no section, no list, or a value that is not a list.
 */
export function hpcAskFirstCommands(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): string[] {
  const section = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc : {}
  const listed: unknown[] = Array.isArray(section.ask_first_commands) ? section.ask_first_commands : []

  const names = listed.filter((name): name is string => typeof name === 'string' && HPC_PROGRAM_NAME.test(name))

  return [...new Set(names)].slice(0, HPC_MAX_DENIED_COMMANDS)
}

/**
 * The ids of the models whose requests may call the HPC tools (`hpc.allowed_models`, F26), in `models.allowed`
 * order: with the key left out (or not a list), every bridge model of `models.allowed` and no other; with a list,
 * exactly its ids that are `models.allowed` ids, so an empty list means none. Read from the verified snapshot each
 * time it is asked for, so a config sync takes effect with no restart. No snapshot: none.
 *
 * The twin of athena's `athena_schemas.client_config.hpc_allowed_model_ids`; both pass the cases of
 * `fixtures/hpc-allowed-models.json`, a byte-equal copy of athena's `tests/client/fixtures/hpc-allowed-models.json`.
 */
export function hpcAllowedModelIds(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): string[] {
  return hpcAllowedModelIdsOf(snapshot?.config ?? null)
}

/** `hpcAllowedModelIds` of a config document itself. */
export function hpcAllowedModelIdsOf(config: unknown): string[] {
  const models = isRecord(config) && isRecord(config.models) ? config.models : {}
  const listed: unknown[] = Array.isArray(models.allowed) ? models.allowed : []

  const entries = listed.filter(
    (entry): entry is Record<string, unknown> & { id: string } => isRecord(entry) && typeof entry.id === 'string'
  )

  const section = isRecord(config) && isRecord(config.hpc) ? config.hpc : {}
  const chosen = section.allowed_models

  if (!Array.isArray(chosen)) {
    return entries.filter(entry => entry.provider === 'bridge').map(entry => entry.id)
  }

  const named = new Set(chosen.filter((id): id is string => typeof id === 'string'))

  return entries.filter(entry => named.has(entry.id)).map(entry => entry.id)
}
