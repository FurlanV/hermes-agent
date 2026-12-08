// Athena HPC cluster: what "Test connection" checks once it is signed in (F19 slice 14).
//
// Two commands on the login host, each with a time limit (hpc-exec.ts), stopping at the first thing that is wrong:
//   1. the project folder exists and can be written to: a file with a random name is made in it and removed again.
//      It is made with `noclobber`, so a file that is there is never touched, and removed before anything is
//      answered, so nothing is left behind;
//   2. Slurm answers (`sinfo`), and the default account and partition, when the user gave them, are ones the user
//      has: the partitions `sinfo` lists, and the accounts `sacctmgr` lists for the signed-in user.
//
// Each line a script answers with starts with a random mark made for this run, so whatever the login shell's
// profile prints is not read as an answer. The folder is checked by a plain `sh`; Slurm by a login `bash`, since
// a cluster puts Slurm on the path in the profile.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcClusterSettings, HpcTestFailure } from './hpc-cluster-types'
import { hpcExec, type HpcExecResult, shellQuote } from './hpc-exec'

export interface HpcChecksOptions {
  /** How long each of the commands may take. */
  commandTimeoutMs: number
}

/** The lines of an output that carry this run's mark, without it. */
function marked(result: HpcExecResult, mark: string): string[] {
  return result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith(`${mark}:`))
    .map(line => line.slice(mark.length + 1))
}

/** Why a command gave no answer of ours: it ran out of time, or the connection went under it. */
const silent = (result: HpcExecResult): HpcTestFailure =>
  !result.timedOut && result.code === null ? 'unreachable' : 'no_answer'

async function checkFolder(client: Client, folder: string, options: HpcChecksOptions): Promise<HpcTestFailure | null> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `d=${shellQuote(folder)}`,
    `[ -d "$d" ] || { echo ${mark}:missing; exit 0; }`,
    `f="$d/.${mark}"`,
    `if ( set -C; : > "$f" ) 2>/dev/null; then rm -f -- "$f"; echo ${mark}:writable; else echo ${mark}:readonly; fi`
  ].join('\n')

  const result = await hpcExec(client, `sh -c ${shellQuote(script)}`, { timeoutMs: options.commandTimeoutMs })
  const [answer] = marked(result, mark)

  if (answer === 'writable') {
    return null
  }

  return answer === 'missing' ? 'folder_missing' : answer === 'readonly' ? 'folder_not_writable' : silent(result)
}

/** The names a script listed under a word (`<mark>:partition:<name>`), lower case: Slurm's names ignore case. */
const listed = (lines: readonly string[], word: string): Set<string> =>
  new Set(lines.filter(line => line.startsWith(`${word}:`)).map(line => line.slice(word.length + 1).toLowerCase()))

async function checkSlurm(
  client: Client,
  settings: Pick<HpcClusterSettings, 'account' | 'partition'>,
  options: HpcChecksOptions
): Promise<HpcTestFailure | null> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `p=$(sinfo -h -o %R 2>/dev/null) || { echo ${mark}:slurm:down; exit 0; }`,
    `echo ${mark}:slurm:up`,
    `printf '%s\\n' "$p" | sed 's/^/${mark}:partition:/'`,
    // The accounts are asked for only when there is one to check: not every cluster lets a user list them.
    ...(settings.account === null
      ? []
      : [
          `if a=$(sacctmgr -nP show associations user="$(id -un)" format=account 2>/dev/null); then`,
          `echo ${mark}:accounts:up; printf '%s\\n' "$a" | sed 's/^/${mark}:account:/'`,
          `else echo ${mark}:accounts:down; fi`
        ])
  ].join('\n')

  const result = await hpcExec(client, `bash -lc ${shellQuote(script)}`, { timeoutMs: options.commandTimeoutMs })
  const lines = marked(result, mark)

  if (!lines.includes('slurm:up')) {
    // `sinfo` failed, was not found, or did not answer in time. Only a connection that went is another matter.
    return silent(result) === 'unreachable' ? 'unreachable' : 'slurm_unavailable'
  }

  if (settings.account !== null) {
    if (!lines.includes('accounts:up')) {
      return 'accounts_unavailable'
    }

    if (!listed(lines, 'account').has(settings.account.toLowerCase())) {
      return 'unknown_account'
    }
  }

  return settings.partition !== null && !listed(lines, 'partition').has(settings.partition.toLowerCase())
    ? 'unknown_partition'
    : null
}

/** The first thing wrong with the cluster for these settings, over a signed-in connection; null when nothing is. */
export async function checkCluster(
  client: Client,
  settings: Pick<HpcClusterSettings, 'account' | 'partition' | 'projectFolder'>,
  options: HpcChecksOptions
): Promise<HpcTestFailure | null> {
  try {
    return (await checkFolder(client, settings.projectFolder, options)) ?? (await checkSlurm(client, settings, options))
  } catch {
    // The command could not be started: the connection went between the sign-in and here.
    return 'unreachable'
  }
}
