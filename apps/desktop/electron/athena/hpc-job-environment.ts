// Athena HPC cluster (F39 slice 05): the environment of a job, apart from the programs that submit it.
//
// A job has always got the environment and the folder of the chat's shell (Slurm's `--export=ALL`): modules, a conda
// environment, what the session's setup set. To pass that on, `sbatch` ran in that shell, where the agent's own words
// decide what runs. Now the shell only writes its environment down, with Slurm off like every command of the agent's
// (`saveEnvironment`), and main's own part of the same command (`withEnvironment`, hpc-shell-driver.ts `then`) gives it to
// Slurm's `sbatch` as data: `--export-file`, on an open file, in a clean bash (hpc-slurm-programs.ts).
//
// What the job gets is what it got: every exported variable and function but `SBATCH_*`, the folder, the umask, and the
// limits of the shell (`sbatch` drops the limits it wrote down itself when it is given a file, so they are written here).
// The differences: `sbatch` takes DISPLAY, ENVIRONMENT and HOSTNAME from no file; and a SLURM_* or LD_* variable of the
// chat's still reaches the job, but not the `sbatch` that submits it.
//
// **A job that goes without asking** (F39 slice 17, project-small-jobs.ts) gets none of that: the agent, or a file that the
// session's setup reads, can put a function or a PATH in a shell, and the script the user saw would run it. Main makes its
// environment (`cleanEnvironment`): what the system's `/etc/profile` alone sets, read with no home and without its functions,
// and with the PATH and the LD_LIBRARY_PATH of the folders that nobody but the system may change (hpc-slurm-programs.ts).
// None of this keeps out the options `sbatch` can take from a file of the account's (`~/.slurm/defaults`): Slurm's plugin
// finds the home by the user's id, whatever HOME says. Where the cluster has such a plugin, the job asks (`addsNoOptions`).

import { randomBytes } from 'node:crypto'

import { shellQuote } from './hpc-exec'
import { HPC_SLURM_OFF_CONF } from './hpc-slurm-off'
import { type HpcSlurm, SYSTEM_PATH } from './hpc-slurm-programs'

/** The file of one submission, in the chat's state folder. */
export const environmentFile = (): string => `job-env-${randomBytes(8).toString('hex')}`

/** For the chat's shell: write down its folder and its environment, each entry ended by a zero byte. */
export const saveEnvironment = (file: string): string =>
  `{ builtin printf '%s\\0' "$PWD"; /usr/bin/env -0; } >| "$__athena_dir/${file}"`

/** The limits a job takes from the shell, each with its letter for `ulimit` and what one of it is in bytes. */
const LIMITS = [
  ['CPU', 't', 1],
  ['FSIZE', 'f', 1024],
  ['DATA', 'd', 1024],
  ['STACK', 's', 1024],
  ['CORE', 'c', 1024],
  ['RSS', 'm', 1024],
  ['NPROC', 'u', 1],
  ['NOFILE', 'n', 1],
  ['MEMLOCK', 'l', 1024],
  ['AS', 'v', 1024]
] as const

/** `RLIM_INFINITY`, as Slurm writes it. */
const NO_LIMIT = '18446744073709551615'

/** The descriptor `sbatch` reads the environment from. */
const DESCRIPTOR = 4

/** The word that makes `sbatch` take the job's environment from there. */
export const ENVIRONMENT_FLAG = `--export-file=${DESCRIPTOR}`

/** For bash: a limit as Slurm writes it, and all of them. */
const LIMIT = String.raw`limit() {
  local value
  value=$(ulimit -S "-$1") || return
  [ "$value" = unlimited ] && value=${NO_LIMIT} || value=$((value * $3))
  printf 'SLURM_RLIMIT_%s=%s\0' "$2" "$value"
}`

const ALL_LIMITS = LIMITS.map(([name, letter, size]) => `limit ${letter} ${name} ${size}`).join('; ')

/**
 * Main's own part of the command: `submit` runs in the folder the shell was in, with the environment ready on the
 * descriptor. `$1` is the chat's state folder. `failed`: what runs, with the words in `$said`, when there is nothing to
 * submit with.
 */
export function withEnvironment(file: string, submit: string, failed: string): string {
  return String.raw`
trap '' HUP
fail() { said=$1; printf '%s\n' "$said"; ${failed}; exit 1; }
exec 5< "$1/${file}" || fail 'The shell of the chat did not say what its environment is. Nothing was submitted.'
rm -f -- "$1/${file}"
folder=
IFS= read -r -d '' folder <&5
[ -n "$folder" ] && cd -- "$folder" || fail "The folder of the chat's shell cannot be entered. Nothing was submitted."
${LIMIT}
environment() {
  local entry
  ${ALL_LIMITS}
  while IFS= read -r -d '' entry; do
    case $entry in
      SBATCH_* | __athena_look=* | __athena_off=* | __athena_slurm= | SLURM_RLIMIT_* | SLURM_CONF=${HPC_SLURM_OFF_CONF}) ;;
      __athena_slurm=*) printf 'SLURM_CONF=%s\0' "${'$'}{entry#*=}" ;;
      PATH="$look"/slurm-*:*) printf 'PATH=%s\0' "${'$'}{entry#*:}" ;;
      *) printf '%s\0' "$entry" ;;
    esac
  done
}
look=$1
exec ${DESCRIPTOR}< <(environment <&5) 5<&-
${submit}
`
}

/**
 * The whole command of a job that goes without asking, for a clean bash (`cleanBash`): `submit` runs in `folder` with the
 * environment main makes ready on the descriptor.
 */
export function cleanEnvironment({ environment, profile }: Pick<HpcSlurm, 'environment' | 'profile'>, folder: string, submit: string, failed: string): string {
  const own = Object.entries(environment).map(([name, value]) => `printf '%s\\0' ${shellQuote(`${name}=${value}`)}`)

  return String.raw`
trap '' HUP
cd -- ${shellQuote(folder)} || { echo 'The folder of the job cannot be entered. Nothing was submitted.'; ${failed}; exit 1; }
${LIMIT}
profile() (
  exec </dev/null
  cd /
  export USER LOGNAME HOME=/nonexistent PATH=${SYSTEM_PATH}
  [ ! -r ${shellQuote(profile)} ] || . ${shellQuote(profile)} >/dev/null 2>&1
  exec /usr/bin/env -0
)
environment() {
  local entry
  USER=$(/usr/bin/id -un); LOGNAME=$USER
  ${ALL_LIMITS}
  printf '%s\0' "HOME=$HOME" "USER=$USER" "LOGNAME=$USER" SHELL=/bin/bash
  ${own.join('; ')}
  profile | while IFS= read -r -d '' entry; do
    case $entry in
      BASH_* | ENV=* | HOME=* | LD_* | LOGNAME=* | OLDPWD=* | PATH=* | PROMPT_COMMAND=* | PWD=* | SBATCH_* | SHELL=* | SHLVL=* | SLURM_* | USER=* | _=*) ;;
      *) printf '%s\0' "$entry" ;;
    esac
  done
}
exec ${DESCRIPTOR}< <(environment)
${submit}
`
}
