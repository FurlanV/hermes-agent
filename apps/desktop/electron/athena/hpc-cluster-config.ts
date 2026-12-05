// Athena HPC cluster (F19 slice 09): the login host the cluster's command runner signs in to.
//
// The signed client config names it (`hpc.login_host`, `hpc.login_port`), not the settings form: so the host always
// has a pinned key (hpc-bridge-host-keys.ts) and an admin can change it. A laptop with no verified config, and a
// config from a server that does not send the section, get the bundled default's. A value that is not a host name
// or a port reads as absent.
//
// The local-models bridge keeps its own host, `local_models.login_host` (hpc-bridge.ts); nothing here reads it.

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import type { ClientConfigSnapshot } from './client-config-types'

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
