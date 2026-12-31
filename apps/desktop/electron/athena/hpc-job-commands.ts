// Athena HPC cluster: the command lines that give a job to Slurm (F19 slice 27, F39 slices 02 and 05). hpc-jobs.ts says
// when each one runs, and reads its answer.
//
// - **As before F39**: `sbatch` by its name in the chat's shell, for the dry run (`--test-only`) and for the job itself.
// - **With Slurm's own programs** (hpc-slurm-programs.ts), while row F39 is on and the cluster has them where nobody but
//   root may write: the dry run is one command of main's own, outside the chat's shell. For the job, the chat's shell
//   only writes its environment down, with Slurm off, and the end of the same command, which is main's, submits it
//   (hpc-job-environment.ts). Neither runs a program that the agent, or a start file of the account, can choose.
// - **A job that goes without asking** (F39 slice 17, `own`): no shell of a chat or a ticket takes part. The dry run and
//   the job are main's own commands, in a folder main gives and in an environment main makes.
// - **The script main read** (F39 slice 05): where the job leaves a receipt, or Slurm's own programs submit it, `sbatch`
//   gets the script on its input, the very bytes whose SHA-256 was compared, and not its path. Slurm then calls a job
//   with no name of its own `sbatch`, so main names it as Slurm would have: by the script's file name.

import { posix } from 'node:path'

import type { Client } from 'ssh2'

import { hpcExec, shellQuote } from './hpc-exec'
import { cleanEnvironment, ENVIRONMENT_FLAG, environmentFile, saveEnvironment, withEnvironment } from './hpc-job-environment'
import { type HpcJobValues, hpcSbatchFlags } from './hpc-job-types'
import { hpcReceiptCommand, hpcReceiptFailed, hpcScriptOnce, hpcScriptSame } from './hpc-receipt'
import { HPC_SHELL_STATE_ROOT } from './hpc-shell-driver'
import { cleanBash, type HpcSlurm } from './hpc-slurm-programs'

/**
 * The Athena tag of a chat's jobs: the job's Slurm comment. Never the chat's id: a piece of its shell's key. With the
 * token of the job's run when it was written down (F39 slice 02), so a job whose answer was lost is found by it.
 */
export const hpcJobTag = (key: string, token: null | string = null): string =>
  `athena:${key.slice(0, 12)}${token === null ? '' : `:${token}`}`

/** `sbatch`, the given words, the flags, then the script (null: it is on the input), every word quoted. */
const sbatchWords = (values: HpcJobValues, script: null | string, extra: readonly string[], sbatch = 'sbatch'): string =>
  [sbatch, ...extra, ...hpcSbatchFlags(values), ...(script === null ? [] : [script])].map(shellQuote).join(' ')

const printed = (line: string): string => `builtin printf '%s\\n' ${shellQuote(line)}`

/** The `case` that goes on only while the script has this SHA-256; else it prints `other` and fails. */
const whileSame = (path: string, { other, sha256 }: { other: string; sha256: string }): string =>
  `${hpcScriptSame({ path, sha256 })} ;; *) ${printed(other)}; exit 1 ;; esac; `

/**
 * The command line main runs in the chat's shell: `sbatch`, the given words, the flags, then the script; in a subshell
 * with the shell's exported `SBATCH_*` variables removed, so they neither reach `sbatch` nor stay changed after. `same`:
 * only while the script has this SHA-256; else the command prints `other` and fails.
 */
export function hpcSbatchCommand(
  values: HpcJobValues,
  script: string,
  extra: readonly string[],
  same: null | { other: string; sha256: string } = null
): string {
  return `(unset $(compgen -A export SBATCH_); ${same ? whileSame(script, same) : ''}exec ${sbatchWords(values, script, extra)})`
}

export interface HpcJobCommand {
  /** The key of the chat's shell. */
  key: string
  /** More words for `sbatch` (F39 slice 17). Default: none. */
  more?: readonly string[]
  /** Whether the script names the job itself (`hpcScriptNamesJob`). */
  named: boolean
  /** The folder of a job that goes without asking: the command is whole, and runs in no shell. Default: null. */
  own?: null | string
  /** What the command prints when the script is another one. */
  other: string
  /** Where its receipt goes (hpc-receipt.ts); null: it leaves none. */
  receipt: null | { root: string; token: string; waitSeconds?: number }
  script: string
  sha256: string
  /** Slurm's own programs; null: by their names, in the chat's shell. */
  slurm: HpcSlurm | null
  values: HpcJobValues
}

/** What the chat's shell runs for a job, and what main's own part does after it (`HpcShellRun`). */
export function hpcJobCommand(job: HpcJobCommand): { command: string; slurmOff?: boolean; then?: string } {
  const { key, more: given = [], named, other, own = null, receipt, script, sha256, slurm, values } = job
  const words = ['--parsable', `--comment=${hpcJobTag(key, receipt?.token)}`, ...given]

  if (!receipt && !slurm) {
    return { command: hpcSbatchCommand(values, script, words, { other, sha256 }) }
  }

  const more = [...(slurm ? [ENVIRONMENT_FLAG] : []), ...(named ? [] : [`--job-name=${posix.basename(script)}`])]
  const sbatch = sbatchWords(values, null, [...words, ...more], slurm?.programs.sbatch ?? undefined)

  const submit = receipt
    ? hpcReceiptCommand({
        ...receipt,
        sbatch,
        scancel: slurm?.programs.scancel ?? undefined,
        script: { path: script, sha256 },
        tag: hpcJobTag(key, receipt.token)
      })
    : `(unset $(compgen -A export SBATCH_); builtin set -- ${hpcScriptOnce.read(script)}; ` +
      `${hpcScriptOnce.same(1, sha256)} ;; *) ${printed(other)}; exit 1 ;; esac; ${hpcScriptOnce.into(1, sbatch)})`

  if (!slurm) {
    return { command: submit }
  }

  const failed = receipt ? hpcReceiptFailed(receipt.token) : ':'

  if (own !== null) {
    return { command: cleanBash(slurm.environment, cleanEnvironment(slurm, own, submit, failed)) }
  }

  const file = environmentFile()

  return {
    command: saveEnvironment(file),
    slurmOff: true,
    then: cleanBash(slurm.environment, withEnvironment(file, submit, failed), ['"$1"'])
  }
}

/** Run the whole command of a job that goes without asking. It answers in the words of a shell (`HpcShellOutcome`). */
export async function runHpcOwnJob(
  client: Client,
  command: string,
  timeoutMs: number
): Promise<{ exitCode: number; output: string; status: 'done' } | { status: 'connection_lost' | 'cut_off' | 'running' }> {
  const answer = await hpcExec(client, command, { timeoutMs }).catch(() => null)

  return !answer
    ? { status: 'connection_lost' }
    : answer.code !== null
      ? { exitCode: answer.code, output: answer.stdout, status: 'done' }
      // Its channel is closed, and the command goes on: it does not mind the hang-up.
      : { status: answer.timedOut ? 'running' : 'cut_off' }
}

/** How the dry run went. `slow`: it did not answer in time, or was cut: it says nothing. */
export type HpcJobTest = { code: number; output: string } | 'connection_lost' | 'slow' | 'start_folder_missing'

/**
 * `sbatch --test-only`, by main itself. `folder`: where the chat's first command starts, which must be there. `own`: it is
 * the folder of a job that goes without asking.
 */
export async function testHpcJob(
  client: Client,
  { programs, environment }: HpcSlurm,
  job: { folder: string; key: string; own?: boolean; more?: readonly string[]; script: string; values: HpcJobValues },
  timeoutMs: number
): Promise<HpcJobTest> {
  const missing = `__ATHENA_NO_FOLDER_${job.key}__`

  const script = [
    `${job.own ? '' : `[ -r "$HOME/${HPC_SHELL_STATE_ROOT}/${job.key}/state" ] || `}cd -- ${shellQuote(job.folder)} 2>/dev/null || { echo ${missing}; exit 1; }`,
    `exec ${sbatchWords(job.values, job.script, ['--test-only', ...(job.more ?? [])], programs.sbatch!)} 2>&1`
  ].join('\n')

  const answer = await hpcExec(client, cleanBash(environment, script), { timeoutMs }).catch(() => null)

  if (!answer) {
    return 'connection_lost'
  }

  if (answer.stdout.trim() === missing) {
    return 'start_folder_missing'
  }

  return answer.code === null ? 'slow' : { code: answer.code, output: answer.stdout }
}
