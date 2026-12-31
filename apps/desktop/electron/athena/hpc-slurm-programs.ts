// Athena HPC cluster (F39 slice 05): Slurm's own programs, for main's own commands. The agent's shell, the user's start
// files on the cluster and the PATH that comes from them can all name another `sbatch`: the agent writes to that
// account. So main finds the programs once for each connection and from then on runs them by their full path.
//
// - **Where they are** is asked in an empty environment, after `/etc/profile` alone and with no home, so nothing the
//   account can write says it. A program counts when it and every folder above it belong to root and nobody else may
//   write there; so do the link that leads to it and the folders above that.
// - **How they run** (`cleanBash`): a bash that reads no start file, in an environment of the home, the PATH of
//   `/etc/profile`, and what that sets for Slurm (`SLURM_CONF`, `LD_LIBRARY_PATH`). hpc-queue.ts `runScript` runs all of
//   main's scripts that way once the programs are known on the connection.
// - **None is found** (`not_found`): the site has them elsewhere, or in folders others may write to. Main then submits
//   nothing in a project, and says so. Outside projects it goes on as before.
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
  /** Each program's full path; null for one that was not found, or that others may change. */
  programs: Readonly<Record<HpcSlurmProgram, null | string>>
}

/** The variables main's own commands get, where the system's profile sets them. */
const VARIABLES = ['PATH', 'SLURM_CONF', 'LD_LIBRARY_PATH'] as const

/** The system's own folders of programs. */
export const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin'

/** What counts as the system's own. Tests give a stand-in's. */
export interface HpcSlurmTrust {
  /** The number of the user the programs belong to. */
  owner: number
  profile: string
  /** The folder from which on each folder down to a program is checked. */
  top: string
}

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
  variables: readonly string[]
): string {
  return String.raw`
exec </dev/null
cd /
USER=$(id -un); LOGNAME=$USER; export USER LOGNAME
[ -r ${shellQuote(profile)} ] && . ${shellQuote(profile)} >/dev/null 2>&1
owned() {
  local at=$1 said user group mode; local -a all
  while [ "$at" != ${shellQuote(top)} ] && [ -n "$at" ] && [ "$at" != / ]; do all+=("$at"); at=$(dirname -- "$at"); done
  all+=(${shellQuote(top)})
  said=$(stat -L -c '%u %g %a' -- "$@" "${'$'}{all[@]}" 2>/dev/null || stat -L -f '%u %g %Lp' -- "$@" "${'$'}{all[@]}" 2>/dev/null) || return 1
  while read -r user group mode; do
    [ "$user" = ${owner} ] && [ $((0$mode & 2)) = 0 ] || return 1
    [ $((0$mode & 16)) = 0 ] || [ "$group" = 0 ] || return 1
  done <<< "$said"
}
for name in ${programs.join(' ')}; do
  while read -r at; do
    case $at in /*) ;; *) continue ;; esac
    real=$(readlink -f -- "$at") && owned "$at" && owned "$real" && printf '%s\n' "${mark}:program:$name:$at" && break
  done <<< "$(type -aP "$name")"
done
for name in ${variables.join(' ')}; do
  [ -z "${'$'}{!name}" ] || printf '%s\n' "${mark}:set:$name:${'$'}{!name}"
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
  trust: HpcSlurmTrust = SYSTEM
): Promise<HpcOwnPrograms | null> {
  const mark = `athena-${randomBytes(8).toString('hex')}`
  const line = cleanBash({ PATH: SYSTEM_PATH }, findScript(mark, trust, names, variables), [], '/nonexistent')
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

/** Find Slurm's. `unreachable`: the cluster did not answer, or not to the end. */
async function find(client: Client, trust: HpcSlurmTrust): Promise<'not_found' | 'unreachable' | HpcSlurm> {
  const found = await findHpcPrograms(client, PROGRAMS, VARIABLES, trust)

  if (!found) {
    return 'unreachable'
  }

  const { environment } = found
  const programs = found.programs as HpcSlurm['programs']

  return NEEDED.every(name => programs[name] !== null) ? { environment, programs } : 'not_found'
}

/** What is known on each connection. */
const known = new WeakMap<Client, Promise<'not_found' | 'unreachable' | HpcSlurm>>()

/** The programs, when they were found on this connection. Asks the cluster nothing. */
export async function foundHpcSlurm(client: Client): Promise<HpcSlurm | null> {
  const slurm = await known.get(client)

  return slurm && typeof slurm === 'object' ? slurm : null
}

/** Finds the programs once for each connection, while row F39 is on. */
export class HpcSlurmPrograms {
  constructor(
    private readonly options: { log?: (line: string) => void; on: () => boolean; trust?: HpcSlurmTrust }
  ) {}

  /** The programs; undefined while row F39 is off. One that did not answer is asked again. Never rejects. */
  async of(client: Client): Promise<'not_found' | 'unreachable' | HpcSlurm | undefined> {
    if (!this.options.on()) {
      return undefined
    }

    const before = known.get(client)

    if (before) {
      return before
    }

    const asked = find(client, this.options.trust ?? SYSTEM)

    known.set(client, asked)

    const slurm = await asked

    if (slurm === 'unreachable') {
      known.delete(client)
    } else if (slurm === 'not_found') {
      this.options.log?.(
        '[athena] hpc slurm: no Slurm programs of the system`s own were found; no job is submitted in a project'
      )
    }

    return slurm
  }
}
