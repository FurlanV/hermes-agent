// Athena's Project section (F39 slice 05): Slurm off for the commands the agent runs on the cluster in a chat of a
// project. The deny list (hpc-deny-list.ts) refuses a command that names `sbatch`; a script that calls it was run all the
// same. With this the script runs and its `sbatch` fails, with a line that names `hpc_submit`.
//
// - Main adds it to the driver of the chat's shell (hpc-shell-driver.ts) for the agent's own commands, for a session's
//   environment setup, also a ticket's, and for the shell's part of a submission (hpc-job-environment.ts). A workflow run
//   the user approved goes through the driver as it was. So does every command of a chat in no project.
// - `SLURM_CONF`, where every Slurm program reads its settings from, names a file that does not exist. The name says
//   what to do: it is in the program's own error.
// - **What only looks keeps working.** A folder of small programs comes first on the PATH, one for each Slurm program:
//   those that only answer questions (`squeue`, `sacct`, `scontrol show`, …) start the real one with the settings the
//   chat had; the others say at once what to use instead. It is in the chat's state folder and goes with it.
// - **Elsewhere, or later** (`AWAY`): `ssh` to another node, `crontab`, `at` and `batch` would run a command where Slurm is
//   not off. They say so too; `crontab -l`, and the `ssh` that git and rsync start by themselves, go through.
// - Neither is in the state the next command starts from: the chat's own `SLURM_CONF` and PATH are written down.
// - **It is not a wall.** A command that sets `SLURM_CONF` back, that starts from an empty environment, or that has
//   another node do the work gets through. hpc-slurm-off.test.ts tries each way and says how it went.

import { createHash } from 'node:crypto'

/** The settings file that does not exist: a Slurm program puts its name in the error. */
export const HPC_SLURM_OFF_CONF = '/nonexistent/start-jobs-only-with-the-tool-hpc_submit'

/** The programs that only answer questions, whatever they are given. */
export const HPC_SLURM_LOOKS: readonly string[] = Object.freeze([
  'sacct',
  'sdiag',
  'seff',
  'sinfo',
  'sprio',
  'squeue',
  'sreport',
  'sshare',
  'sstat'
])

/** The programs that answer questions with `show` or `list`, and change something with their other words. */
const LOOKS_WITH_SHOW: readonly string[] = Object.freeze(['sacctmgr', 'scontrol'])

/** The programs that start a job, now or later. */
const STARTS: readonly string[] = Object.freeze(['salloc', 'sbatch', 'scrontab', 'srun'])

export const HPC_SLURM_STARTS_TEXT =
  'athena: this chat is in a project, where a job starts only with the hpc_submit tool: it asks the user first. Do not look for another way.'

export const HPC_SLURM_CHANGES_TEXT =
  'athena: this chat is in a project, where commands only look at the queue. Cancel a job with the hpc_cancel tool.'

/** The programs that run a command on another node, or later. */
const AWAY: readonly string[] = Object.freeze(['at', 'batch', 'crontab', 'ssh'])

export const HPC_SLURM_AWAY_TEXT =
  'athena: this chat is in a project, where a command runs on this node and now, not on another node or later. Start a job with the hpc_submit tool: it asks the user first.'

/** A dollar before a brace: bash's own, in a template. */
const D = '$'

/** The program behind every name of the folder: sh, no more than a cluster has. */
const PROGRAM = String.raw`#!/bin/sh
name=${D}{0##*/}
here=${D}{0%/*}
case $name in
  ${STARTS.join(' | ')})
    echo '${HPC_SLURM_STARTS_TEXT}' >&2
    exit 1 ;;
  ${HPC_SLURM_LOOKS.join(' | ')}) ;;
  ${AWAY.join(' | ')})
    may=
    if [ "$name" = crontab ]; then
      [ "$*" = -l ] && may=1
    elif [ "$name" = ssh ]; then
      # The command of git's or rsync's, after the options and the host.
      skip= host= remote=
      for given; do
        if [ -n "$host" ]; then remote="$remote$given "
        elif [ -n "$skip" ]; then skip=
        else
          case $given in
            -[BbcDEeFIiJLlmOoPpQRSWw]) skip=1 ;;
            -*) ;;
            *) host=$given ;;
          esac
        fi
      done
      case $remote in
        *[\;\&\|\<\>\$\`]*) ;;
        'git-upload-pack '* | 'git-receive-pack '* | 'git-upload-archive '* | 'rsync --server '*) may=1 ;;
      esac
    fi
    if [ -z "$may" ]; then
      echo '${HPC_SLURM_AWAY_TEXT}' >&2
      exit 1
    fi ;;
  *)
    word=
    for given; do
      case $given in -*) ;; *) word=$given; break ;; esac
    done
    case $name:$word in
      ${LOOKS_WITH_SHOW.map(name => `${name}:show | ${name}:list | ${name}:ping | ${name}:version`).join(' | ')}) ;;
      *)
        echo '${HPC_SLURM_CHANGES_TEXT}' >&2
        exit 1 ;;
    esac ;;
esac
real=
IFS=:
for folder in $PATH; do
  [ "$folder" = "$here" ] && continue
  [ -f "$folder/$name" ] && [ -x "$folder/$name" ] && { real=$folder/$name; break; }
done
unset IFS
if [ -z "$real" ]; then
  echo "$name: command not found" >&2
  exit 127
fi
if [ -n "$__athena_slurm" ]; then
  SLURM_CONF=$__athena_slurm
  export SLURM_CONF
else
  unset SLURM_CONF
fi
exec "$real" "$@"
`

const NAMES = [...AWAY, ...LOOKS_WITH_SHOW, 'scancel', ...STARTS, ...HPC_SLURM_LOOKS]

/** The folder's name says which text is in it, so another version of Athena makes its own. */
const FOLDER = `slurm-${createHash('sha256').update(`${PROGRAM}${NAMES.join()}`).digest('hex').slice(0, 8)}`

/** Before the command: after the chat's variables are back, so nothing it kept undoes it. */
const BEFORE = String.raw`
  __athena_look=$1/${FOLDER}
  __athena_off=${HPC_SLURM_OFF_CONF}
  if [ ! -x "$__athena_look/${NAMES.at(-1)}" ]; then
    command -p mkdir -p "$__athena_look" &&
      builtin printf %s ${Buffer.from(PROGRAM).toString('base64')} | command -p base64 -d > "$__athena_look/athena" &&
      command -p chmod 700 "$__athena_look/athena" &&
      for __athena_name in ${NAMES.join(' ')}; do command -p ln -sf athena "$__athena_look/$__athena_name"; done
  fi 2>/dev/null
  builtin export __athena_slurm="$SLURM_CONF" SLURM_CONF="$__athena_off" PATH="$__athena_look:$PATH"
`

/** As the state is written down (this is inside the single quotes of the driver's own text). */
const AFTER = String.raw`
    if [ "${D}{SLURM_CONF-}" = "$__athena_off" ]; then
      if [ -n "${D}{__athena_slurm-}" ]; then builtin export SLURM_CONF="$__athena_slurm"; else builtin unset -v SLURM_CONF; fi
    fi
    PATH=${D}{PATH//"$__athena_look:"/}
`

function after(text: string, line: string, more: string): string {
  if (text.split(line).length !== 2) {
    throw new Error('the driver of the agent`s shell has changed: Slurm cannot be turned off')
  }

  return text.replace(line, () => line + more.slice(1))
}

/** The driver with Slurm off for the command it runs. */
export const hpcSlurmOffDriver = (driver: string): string =>
  after(after(driver, '\n  __athena_dir=$1\n', BEFORE), '\n    builtin umask 077\n', AFTER)
