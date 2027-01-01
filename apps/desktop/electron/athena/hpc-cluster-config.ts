// Athena HPC cluster (F19 slices 09, 21, 24 and 25): what the signed client config says of the cluster (`hpc`): the login
// host the command runner signs in to, the programs an admin adds to the ones main refuses to run there, and the
// folders the agent is kept out of.
//
// The signed client config names it (`hpc.login_host`, `hpc.login_port`), not the settings form: so the host always
// has a pinned key (hpc-bridge-host-keys.ts) and an admin can change it. A laptop with no verified config, and a
// config from a server that does not send the section, get the bundled default's. A value that is not a host name
// or a port reads as absent.
//
// The local-models bridge keeps its own host, `local_models.login_host` (hpc-bridge.ts). Here only `hpcHosts` reads it:
// all hosts that are the cluster, the same list as the Guard's (athena's `athena_guard/config.py`, `hpc_hosts`).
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
//
// `hpc.max_project_level` (F39 slice 05) is the highest level a user can choose for a project (project-rules.ts), read
// the same way. With none stated there is no such limit.
//
// `hpc.small_jobs` (F39 slice 17) has an admin's own limits of the jobs Athena starts without asking (project-small-
// jobs.ts), read the same way. Each one only lowers Athena's own; one that is no whole number above 0 turns them off.
//
// `hpc.ask_unknown_jobs` (F39 slice 22) says whether Athena asks about a job in a project's folder that was not started
// from here (project-foreign-jobs.ts), read the same way. It asks unless the config says false.
//
// `hpc.slurm_owners` and `hpc.slurm_folder` (F39 slice 05) say more of where Slurm's own programs are on this cluster
// (hpc-slurm-programs.ts), read the same way. An owner that is no account's name, and a folder that is not a full path as
// the schema takes one, are dropped: Athena then trusts root alone, and looks in the system's PATH.

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import type { ClientConfigSnapshot } from './client-config-types'
import { deniedPath, HPC_MAX_DENIED_PATHS } from './hpc-cluster-types'
import { HPC_MAX_DENIED_COMMANDS, HPC_PROGRAM_NAME } from './hpc-deny-list'
import type { HpcSlurmSite } from './hpc-slurm-programs'
import { PROJECT_LEVELS, type ProjectLevel } from './project-rule-types'
import { SMALL_JOB_LIMITS, type SmallJobLimits } from './project-small-job-types'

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

/** The cluster's data-mover host, as the Guard has it (`DATA_MOVER_HOST` in athena_guard/hpc_text.py; a test compares). */
const DATA_MOVER_HOST = 'data.ccm.sickkids.ca'

/** Every host that is known to be the cluster: what comes from one may be its data. The Guard has the same list. */
export function hpcHosts(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): string[] {
  const stated = [snapshot?.config.hpc, snapshot?.config.local_models].map(section =>
    isRecord(section) && typeof section.login_host === 'string' ? section.login_host.trim().toLowerCase() : ''
  )

  return [...new Set([BUNDLED_DEFAULT_CONFIG.hpc.login_host, DATA_MOVER_HOST, ...stated])].filter(Boolean).sort()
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
 * The highest level an admin lets a project have (`hpc.max_project_level`). A value that is there and is no level counts
 * as `suggests`: an admin meant to limit something.
 */
export function hpcMaxProjectLevel(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): ProjectLevel {
  const stated = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc.max_project_level : undefined

  return stated === undefined || stated === null
    ? 'small'
    : (PROJECT_LEVELS.find(level => level === stated) ?? 'suggests')
}

/** What the admin's names for the limits are, and what one of them is in Athena's own. */
const SMALL_JOB_NAMES: Readonly<Record<string, { limit: keyof SmallJobLimits; times: number }>> = Object.freeze({
  at_once: { limit: 'atOnce', times: 1 },
  cpus: { limit: 'cpus', times: 1 },
  memory_gb: { limit: 'memoryMb', times: 1024 },
  minutes: { limit: 'minutes', times: 1 },
  per_day: { limit: 'perDay', times: 1 }
})

/**
 * The limits of a job that is started without asking (`hpc.small_jobs`): Athena's own, or the admin's where they are
 * lower. Null: there are none, since the config says something this build cannot read. An admin meant to limit something.
 */
export function hpcSmallJobLimits(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): null | SmallJobLimits {
  const stated = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc.small_jobs : undefined

  if (stated === undefined || stated === null) {
    return SMALL_JOB_LIMITS
  }

  if (!isRecord(stated)) {
    return null
  }

  const limits = { ...SMALL_JOB_LIMITS }

  for (const [name, value] of Object.entries(stated)) {
    const known = Object.hasOwn(SMALL_JOB_NAMES, name) ? SMALL_JOB_NAMES[name]! : null

    if (!known || !Number.isSafeInteger(value) || (value as number) < 1) {
      return null
    }

    limits[known.limit] = Math.min(limits[known.limit], (value as number) * known.times)
  }

  return limits
}

/** Whether Athena asks about a job that was not started from here (`hpc.ask_unknown_jobs`): unless it says false. */
export const hpcAskUnknownJobs = (snapshot: null | Pick<ClientConfigSnapshot, 'config'>): boolean =>
  !(isRecord(snapshot?.config.hpc) && snapshot.config.hpc.ask_unknown_jobs === false)

/** An account's name as athena's schema takes one (`SlurmOwner`), and the most of them. */
const ACCOUNT = /^[a-z_][a-z0-9_-]{0,31}$/
const MAX_OWNERS = 4

/** What the config says of the cluster's own Slurm programs (`hpc.slurm_owners`, `hpc.slurm_folder`): nothing by default. */
export function hpcSlurmSite(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): HpcSlurmSite {
  const section = isRecord(snapshot?.config.hpc) ? snapshot.config.hpc : {}
  const listed: unknown[] = Array.isArray(section.slurm_owners) ? section.slurm_owners : []
  const owners = listed.filter((name): name is string => typeof name === 'string' && ACCOUNT.test(name))

  return { folder: deniedPath(section.slurm_folder), owners: [...new Set(owners)].slice(0, MAX_OWNERS) }
}

// F26: which models may call the HPC tools. In a module of its own, with no imports, so the renderer can use it.
export { hpcAllowedModelIds, hpcAllowedModelIdsOf } from './hpc-allowed-models'
