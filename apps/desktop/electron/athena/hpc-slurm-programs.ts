// Athena HPC cluster (F39 slice 05): Slurm's own programs, for main's own commands. The agent's shell, the user's start
// files on the cluster and the PATH that comes from them can all name another `sbatch`: the agent writes to that
// account. So main finds the programs once for each connection and from then on runs them by their full path.
//
// - **Where they are** is asked in an empty environment, after `/etc/profile` alone and with no home, so nothing the
//   account can write says it. A program counts when it and every folder above it belong to root and nobody else may
//   write there; so do the link that leads to it and the folders above that.
// - **An administrator can say more** (`HpcSlurmSite`, `hpc.slurm_owners` and `hpc.slurm_folder` of the signed client
//   config): other accounts that Slurm's programs may belong to, never the user's own, and the one folder they are in.
//   What is in that folder has to pass the same check.
// - **How they run** (`cleanBash`): a bash that reads no start file, in an environment of the home, the PATH of
//   `/etc/profile`, and what that sets for Slurm (`SLURM_CONF`, `LD_LIBRARY_PATH`). Of the two lists of folders only
//   those that pass the check are kept, with the system's own at the end of the PATH. hpc-queue.ts `runScript` runs all
//   of main's scripts that way once the programs are known on the connection.
// - **None is found** (`not_found`): the site has them elsewhere, or in folders others may write to. Main then submits
//   nothing in a project, and says so. Outside projects it goes on as before.
// - **What `sbatch` adds by itself** (`addsNoOptions`, F39 slice 17): a cluster can have plugins of Slurm's that change what
//   `sbatch` is asked for (`CliFilterPlugins`). Before a job that goes without asking, and for no other, main asks Slurm's
//   own `scontrol` for them, once for each connection.
// - Only while row F39 is on. With it off nothing is asked, and every script runs as it did.
// - The login shell of the account runs each command line, and may read a start file of the account's before it
//   (`~/.bashrc`). What such a file puts on the PATH or defines does not reach these programs; one that takes the whole
//   line in its place cannot be seen from here.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { hpcExec, shellQuote } from './hpc-exec'

/** Without the first three there is no submission. */
const NEEDED = ['sbatch', 'scancel', 'squeue'] as const

const PROGRAMS = [...NEEDED, 'sacct', 'scontrol'] as const

export type HpcSlurmProgram = (typeof PROGRAMS)[number]

export interface HpcSlurm {
  /** What `/etc/profile` sets of the few variables main's own commands get. */
  environment: Readonly<Record<string, string>>
  /** The start file of the system itself. */
  profile: string
  /** Each program's full path; null for one that was not found, or that others may change. */
  programs: Readonly<Record<HpcSlurmProgram, null | string>>
}

/** The variables main's own commands get, where the system's profile sets them. */
const VARIABLES = ['PATH', 'SLURM_CONF', 'LD_LIBRARY_PATH'] as const

/** The system's own folders of programs. */
export const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin'

/** Where the tools of main's own commands are, on every system. */
const TOOLS_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

/** What counts as the system's own. Tests give a stand-in's. */
export interface HpcSlurmTrust {
  /** The number of the user the programs belong to. */
  owner: number
  profile: string
  /** The folder from which on each folder down to a program is checked. */
  top: string
}

/** What the signed client config says of a cluster's Slurm (hpc-cluster-config.ts `hpcSlurmSite`). */
export interface HpcSlurmSite {
  /** The one folder its programs are in; null: wherever `/etc/profile`'s PATH has them. */
  folder: null | string
  /** Accounts they may belong to besides root, by name. */
  owners: readonly string[]
}

const NO_SITE: HpcSlurmSite = Object.freeze({ folder: null, owners: [] })

const SYSTEM: HpcSlurmTrust = Object.freeze({ owner: 0, profile: '/etc/profile', top: '/' })

/** The profile of a cluster can take seconds. */
const READ_MS = 30_000

/**
 * The command line that runs a script in a clean bash (see above). `args`: as for `runScript`, each a word that needs no
 * quotes, or quoted.
 */
export function cleanBash(
  environment: Readonly<Record<string, string>>,
  script: string,
  args: readonly string[] = [],
  home = '"$HOME"'
): string {
  const set = Object.entries(environment).map(([name, value]) => `${name}=${shellQuote(value)}`)
  const encoded = Buffer.from(script, 'utf8').toString('base64')

  return [
    `/usr/bin/env -i HOME=${home}`,
    ...set,
    `/bin/bash --noprofile --norc -c 'eval "$(echo ${encoded} | base64 -d)"' athena`,
    ...args
  ].join(' ')
}

/** Each program's name, for a script that runs in a clean bash: the full path, or nothing that runs. */
export const slurmNames = ({ programs }: HpcSlurm): string =>
  Object.entries(programs)
    .map(([name, path]) => `${name}() { ${path === null ? 'return 127' : `${shellQuote(path)} "$@"`}; }`)
    .join('\n')

function findScript(
  mark: string,
  { owner, profile, top }: HpcSlurmTrust,
  programs: readonly string[],
  variables: readonly string[],
  site: HpcSlurmSite
): string {
  return String.raw`
exec </dev/null
cd /
USER=$(id -un); LOGNAME=$USER; export USER LOGNAME
PATH=${SYSTEM_PATH}
[ -r ${shellQuote(profile)} ] && . ${shellQuote(profile)} >/dev/null 2>&1
theirs=$PATH; PATH=${TOOLS_PATH}
owners=" ${owner} "
for name in ${site.owners.map(shellQuote).join(' ')}; do
  id=$(id -u -- "$name" 2>/dev/null) && [ -n "$id" ] && [ "$id" != "$(id -u)" ] && owners="$owners$id "
done
owned() {
  local at=$1 said user group mode; local -a all
  while [ "$at" != ${shellQuote(top)} ] && [ -n "$at" ] && [ "$at" != / ]; do all+=("$at"); at=${'$'}{at%/*}; done
  all+=(${shellQuote(top)})
  said=$(stat -L -c '%u %g %a' -- "$@" "${'$'}{all[@]}" 2>/dev/null || stat -L -f '%u %g %Lp' -- "$@" "${'$'}{all[@]}" 2>/dev/null) || return 1
  while read -r user group mode; do
    case $owners in *" $user "*) ;; *) return 1 ;; esac
    [ $((0$mode & 2)) = 0 ] || return 1
    [ $((0$mode & 16)) = 0 ] || [ "$group" = 0 ] || return 1
  done <<< "$said"
}
safe() {
  local real
  case $1 in /*) ;; *) return 1 ;; esac
  real=$(readlink -f -- "$1") && owned "$1" && owned "$real"
}
folders() {
  local at kept=; local -a all
  IFS=: read -r -a all <<< "$1"
  for at in "${'$'}{all[@]}"; do ! safe "$at" || kept="$kept:$at"; done
  printf '%s\n' "${'$'}{kept#:}"
}
where() { ${site.folder === null ? 'PATH=$theirs type -aP "$1"' : `printf '%s\n' ${shellQuote(site.folder)}/"$1"`}; }
for name in ${programs.join(' ')}; do
  while read -r at; do
    ! safe "$at" || [ ! -f "$at" ] || [ ! -x "$at" ] || { printf '%s\n' "${mark}:program:$name:$at"; break; }
  done <<< "$(where "$name")"
done
for name in ${variables.join(' ')}; do
  case $name in
    PATH) value=$(folders "$theirs"); value=${'$'}{value:+$value:}$PATH ;;
    LD_LIBRARY_PATH) value=$(folders "$LD_LIBRARY_PATH") ;;
    *) value=${'$'}{!name} ;;
  esac
  [ -z "$value" ] || printf '%s\n' "${mark}:set:$name:$value"
done
printf '%s\n' "${mark}:end"
`
}

export interface HpcOwnPrograms {
  /** What `/etc/profile` sets of the variables that were asked for. */
  environment: Readonly<Record<string, string>>
  programs: Readonly<Record<string, null | string>>
}

/**
 * Find programs of the system's own, also for others of main's commands (project-git-hpc.ts). Null: the cluster did not
 * answer, or not to the end. `names` and `variables` are fixed words of ours.
 */
export async function findHpcPrograms(
  client: Client,
  names: readonly string[],
  variables: readonly string[],
  trust: HpcSlurmTrust = SYSTEM,
  site: HpcSlurmSite = NO_SITE
): Promise<HpcOwnPrograms | null> {
  const mark = `athena-${randomBytes(8).toString('hex')}`
  const line = cleanBash({ PATH: TOOLS_PATH }, findScript(mark, trust, names, variables, site), [], '/nonexistent')
  const answer = await hpcExec(client, line, { timeoutMs: READ_MS }).catch(() => null)
  const lines = (answer?.stdout ?? '').split('\n')

  if (!lines.includes(`${mark}:end`)) {
    return null
  }

  const said = (kind: string, name: string): null | string =>
    lines.find(text => text.startsWith(`${mark}:${kind}:${name}:`))?.slice(`${mark}:${kind}:${name}:`.length) ?? null

  return {
    environment: Object.fromEntries(
      variables.map(name => [name, said('set', name)]).filter((entry): entry is [string, string] => entry[1] !== null)
    ),
    programs: Object.fromEntries(names.map(name => [name, said('program', name)]))
  }
}

type Found = 'not_found' | 'unreachable' | HpcSlurm

/** Find Slurm's. `unreachable`: the cluster did not answer, or not to the end. */
async function find(client: Client, trust: HpcSlurmTrust, site: HpcSlurmSite): Promise<Found> {
  const found = await findHpcPrograms(client, PROGRAMS, VARIABLES, trust, site)

  if (!found) {
    return 'unreachable'
  }

  const { environment } = found
  const programs = found.programs as HpcSlurm['programs']

  return NEEDED.every(name => programs[name] !== null) ? { environment, profile: trust.profile, programs } : 'not_found'
}

/** What is known on each connection, and what the config said of the cluster when it was asked. */
const known = new WeakMap<Client, { found: Promise<Found>; site: string }>()

/** Who asks a connection for the programs. */
const askers = new WeakMap<Client, () => Promise<Found | undefined>>()

/** The programs, when they were found on this connection. Asks the cluster nothing. */
export async function foundHpcSlurm(client: Client): Promise<HpcSlurm | null> {
  const slurm = await known.get(client)?.found

  return slurm && typeof slurm === 'object' ? slurm : null
}

/**
 * Before a command that changes something (`scancel`): whether it may run now. When the connection did not say where
 * Slurm's programs are it is asked once more, so that the command does not go by the account's PATH meanwhile.
 */
export const readyForSlurm = async (client: Client): Promise<boolean> => (await askers.get(client)?.()) !== 'unreachable'

/** Plugins of `sbatch` that only read what it is asked for. Not `user_defaults`, which adds the options of a file of the
 * account's, nor `lua`, which runs a script of the cluster's. */
const ONLY_READ: ReadonlySet<string> = new Set(['syslog'])

/** What is known of the plugins, with the programs of a connection. */
const plugins = new WeakMap<HpcSlurm, Promise<boolean | null>>()

/** Null: Slurm did not say it. */
async function readPlugins(client: Client, { environment, programs }: HpcSlurm): Promise<boolean | null> {
  if (programs.scontrol === null) {
    return null
  }

  const line = cleanBash(environment, `exec ${shellQuote(programs.scontrol)} show config </dev/null`)
  const answer = await hpcExec(client, line, { timeoutMs: READ_MS }).catch(() => null)
  const found = answer?.code === 0 ? [...answer.stdout.matchAll(/^CliFilterPlugins[ \t]*=[ \t]*(.*)$/gm)] : []

  if (found.length !== 1) {
    return null
  }

  const named = found[0]![1]!.trim()

  return named === '(null)' || named === '' || named.split(',').every(name => ONLY_READ.has(name.trim().replace(/^cli_filter\//, '')))
}

/**
 * Whether Slurm's own `sbatch` gives a job only the options it is asked for. False too when a plugin is not known here, or
 * Slurm did not say which there are: that is asked again the next time.
 */
export async function addsNoOptions(client: Client): Promise<boolean> {
  const slurm = await foundHpcSlurm(client)

  if (!slurm) {
    return false
  }

  const asked = plugins.get(slurm) ?? readPlugins(client, slurm)

  plugins.set(slurm, asked)

  const said = await asked

  if (said === null) {
    plugins.delete(slurm)
  }

  return said === true
}

/** Finds the programs once for each connection, while row F39 is on. */
export class HpcSlurmPrograms {
  constructor(
    private readonly options: {
      log?: (line: string) => void
      on: () => boolean
      /** What the signed client config says of the cluster now. */
      site?: () => HpcSlurmSite
      trust?: HpcSlurmTrust
    }
  ) {}

  /** From now on, a command that changes something on this connection waits for the programs (`readyForSlurm`). */
  watch(client: Client): void {
    askers.set(client, () => this.of(client))
  }

  /** The programs; undefined while row F39 is off. One that did not answer is asked again. Never rejects. */
  async of(client: Client): Promise<Found | undefined> {
    if (!this.options.on()) {
      return undefined
    }

    const site = this.options.site?.() ?? NO_SITE
    const said = JSON.stringify(site)
    const before = known.get(client)

    if (before?.site === said) {
      return before.found
    }

    const asked = { found: find(client, this.options.trust ?? SYSTEM, site), site: said }

    known.set(client, asked)

    const slurm = await asked.found

    if (slurm === 'unreachable') {
      if (known.get(client) === asked) {
        known.delete(client)
      }
    } else if (slurm === 'not_found') {
      this.options.log?.(
        '[athena] hpc slurm: no Slurm programs of the system`s own were found; no job is submitted in a project'
      )
    }

    return slurm
  }
}
