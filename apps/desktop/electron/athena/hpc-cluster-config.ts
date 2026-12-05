// Athena HPC cluster (F19 slices 09 and 21): what the signed client config says of the cluster (`hpc`): the login host
// the command runner signs in to, and the programs an admin adds to the ones main refuses to run there.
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

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import type { ClientConfigSnapshot } from './client-config-types'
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
