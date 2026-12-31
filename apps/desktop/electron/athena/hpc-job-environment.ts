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

import { randomBytes } from 'node:crypto'

import { HPC_SLURM_OFF_CONF } from './hpc-slurm-off'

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
limit() {
  local value
  value=$(ulimit -S "-$1") || return
  [ "$value" = unlimited ] && value=${NO_LIMIT} || value=$((value * $3))
  printf 'SLURM_RLIMIT_%s=%s\0' "$2" "$value"
}
environment() {
  local entry
  ${LIMITS.map(([name, letter, size]) => `limit ${letter} ${name} ${size}`).join('; ')}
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
