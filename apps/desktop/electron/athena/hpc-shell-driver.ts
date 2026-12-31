// Athena HPC cluster (F19 slice 17): the driver of the agent's shell, and the command line that starts it.
//
// To the agent a chat has one shell on the login node, whose directory, variables, functions and aliases carry from
// one `hpc_run` call to the next. Underneath there is no kept-open shell (slice 04 says why not): each command is its
// own `exec` of this driver, a short bash script, and what carries is written to a state file on the cluster when
// the command ends and read back when the next one starts.
//
// - Where the state is: `$HOME/.athena-hpc/state/<key>/state` on the cluster, the folder 0700 and the file 0600. The
//   home, and not the project folder: the state holds the variables the user exported, a project folder is often
//   readable by a group, and every login node sees the same home, so a reconnect that lands on another node finds
//   the state. `<key>` is made by main from the chat's id (hpc-run.ts); the id itself never reaches the cluster.
// - What the state is: bash's own listing of each variable (`declare -p <name>`), every function, which functions
//   are exported, and the aliases, in that order. The working directory is the listed `PWD`. Shell options
//   (`set -e`, `shopt`) and the job table (`jobs`, `fg`, `wait`) are not in it.
// - A chat's first command (no state yet) runs under a login bash, so it starts from what the profile gives (the
//   modules, Slurm on the PATH), in the start folder. Later commands start from the state alone.
// - What the driver prints, with the run's random token in each line of its own:
//     `__ATHENA_<token>__:begin\n`       before the command starts: what came before it (a profile's greeting, the
//                                         login shell's noise) is not output of the command;
//     `\n__ATHENA_<token>__:<code>\n`   after it ended, with its exit code: what came before is its output, to the
//                                         byte, whatever still holds the output open (a background child);
//     `\n__ATHENA_<token>__:nodir\n`    in place of the command: the start folder cannot be entered;
//     `\n__ATHENA_<token>__:nostate\n`  in place of the command: the state folder cannot be made or written.
// - What the driver reads, on the channel's input: the lines `INT`, `TERM` and `KILL`, each sent as that signal to
//   the command's process group. The end of the input (main closed the channel, the connection dropped, the app
//   quit) hangs the command up (`HUP`).
// - The command runs with its input closed and its errors in its output, in a process group of its own. With a CPU
//   limit, each process of the command may use that many seconds (the kernel ends it; the command cannot lift the
//   limit), and writes no core file when the limit stops it. With the nice flag the driver and all it starts run at the lowest priority. Slice 26 sets both; until
//   then main passes neither.
// - The script and the command travel as base64, and every other argument is hex or a number: no quoting rule of
//   the user's login shell (bash, zsh or tcsh) can change what runs. `bash` is named, so the login shell need not
//   be one. The script works with bash 3.2 (macOS, where the tests run) and later (the cluster).

import { hpcSlurmOffDriver } from './hpc-slurm-off'

/** The driver, as it is read. `hpcShellCommandLine` sends it without its comment lines. */
export const HPC_SHELL_DRIVER = String.raw`
# The Athena HPC shell driver: one command of a chat's shell on the login node.
#
#   $1 key      names the chat's state folder, $HOME/.athena-hpc/state/<key>
#   $2 token    marks this run's two lines on the output
#   $3 cpu      CPU seconds each process of the command may use; 0 for no limit
#   $4 nice     1 to run at the lowest priority
#   $5 folder   where a chat's first command starts (base64)
#   $6 command  (base64)
#
# Before the command is started nothing is kept in a variable: only the positional parameters, which the command
# does not inherit and the state does not hold.
if [ "$7" != login ]; then
  # The channel's input is the control line. It moves to fd 3; nothing a profile or the command runs can read it.
  exec 3<&0 </dev/null
  # A chat's first command starts from what a login gives (the profile puts the modules and Slurm in place).
  [ -r "$HOME/.athena-hpc/state/$1/state" ] || exec "$BASH" -l -c "$BASH_EXECUTION_STRING" athena "$1" "$2" "$3" "$4" "$5" "$6" login
fi
umask 077
set -- "$HOME/.athena-hpc/state/$1" "$2" "$3" "$4" "$(builtin printf %s "$5" | base64 -d)" "$(builtin printf %s "$6" | base64 -d)"
[ "$4" = 1 ] && renice -n 19 -p $$ >/dev/null 2>&1
# Everything printed before this line (a profile's greeting) is not the command's output.
builtin printf '__ATHENA_%s__:begin\n' "$2"
if ! { mkdir -p "$1" && chmod 700 "$1" && [ -w "$1" ]; } 2>/dev/null; then
  builtin printf '\n__ATHENA_%s__:nostate\n' "$2"
  exit 1
fi
if [ ! -r "$1/state" ] && ! builtin cd -- "$5" 2>/dev/null; then
  builtin printf '\n__ATHENA_%s__:nodir\n' "$2"
  exit 1
fi
# The command, in a subshell that is its own process group ("set -m"), so a signal reaches the command and what it
# started and not this driver. Its input is closed and its errors go to its output.
set -m
(
  # Job control off again inside: the command's own pipelines stay in this group, where the signals land.
  set +m
  # Each process counts its own CPU time; the command cannot lift the hard limit. A process the limit stops dumps
  # core, and a cluster may let it write gigabytes into the folder (slice 07): not under the limit.
  if [ "$3" != 0 ]; then
    ulimit -S -t "$3"
    ulimit -H -t $(($3 + 5))
    ulimit -S -c 0
  fi
  if [ -r "$1/state" ]; then
    # What the command before left: variables, functions, aliases. The dump also lists bash's own read-only
    # variables, which cannot be set: those errors are not shown.
    builtin source "$1/state" 2>/dev/null
    set -- "$1" "$2" "$3" "$4" "$5" "$6" "$OLDPWD"
    if ! builtin cd -- "$PWD" 2>/dev/null; then
      builtin printf 'athena: the folder %s is gone; this command runs in the home folder\n' "$PWD"
      builtin cd
    fi
    OLDPWD=$7
  fi
  # Writes the state down: once, when the command is over, however it ended (its last line, "exit", "set -e", a
  # signal bash dies of). The file is replaced whole, and only by a save that ran to its end, so one that is cut
  # (the signal that ended the command also ends the listing of the names) leaves the state from before.
  # - Kept as text, run with "eval": inside a function "declare -p" would list the function's own view.
  # - Each variable is written by name: with no name, bash 3.2 lists in a form that loses "export" and cannot be
  #   read back. Bash's own variables and what belongs to one connection are left out, so the next command has
  #   its own. "declare -Fx" carries which functions are exported ("module" is, on a cluster).
  __athena_dir=$1
  __athena_save='builtin unset -v __athena_save
    builtin umask 077
    {
      builtin declare -p IFS || :
      builtin unset -v IFS __athena_name
      for __athena_name in $(builtin compgen -v); do
        case $__athena_name in
          __athena_* | IFS | BASH* | EUID | UID | PPID | SHELLOPTS | SHLVL | GROUPS | FUNCNAME | PIPESTATUS | DIRSTACK) continue ;;
          RANDOM | SECONDS | LINENO | HISTCMD | _) continue ;;
          HOSTNAME | SSH_CLIENT | SSH_CONNECTION | SSH_TTY | SSH_AUTH_SOCK | KRB5CCNAME | XDG_RUNTIME_DIR | XDG_SESSION_ID) continue ;;
        esac
        builtin declare -p "$__athena_name"
      done
      builtin declare -f
      builtin declare -Fx
      builtin alias -p
      [ -n "$__athena_name" ]
    } > "$__athena_dir/state.new" 2>/dev/null && command -p mv -f "$__athena_dir/state.new" "$__athena_dir/state"'
  builtin trap 'builtin eval "$__athena_save"' EXIT
  # Aliases are read like in a terminal. Not while the state was read: a function would be saved with its aliases
  # already replaced, and again each time.
  builtin shopt -s expand_aliases
  builtin eval "set --"$'\n'"$6"
  # The command ran to its end. It may have set an EXIT trap of its own in place of ours: save here.
  set -- "$?"
  builtin eval "$__athena_save"
  builtin exit "$1"
) </dev/null 2>&1 3<&- &
job=$!
# The control line: INT, TERM or KILL signal the command's group. The end of the input (Athena closed the channel,
# or the connection dropped) hangs it up.
(
  while IFS= read -r line <&3; do
    case $line in INT | TERM | KILL) kill -"$line" -- -"$job" ;; esac
  done
  kill -HUP -- -"$job"
) >/dev/null 2>&1 &
reader=$!
wait "$job" 2>/dev/null
code=$?
kill "$reader" 2>/dev/null
# The end line: what came before it is the command's output, whatever still holds the output open.
builtin printf '\n__ATHENA_%s__:%d\n' "$2" "$code"
exit "$code"
`

/** In `$HOME` on the cluster: the folder of the chats' state folders. Also in the driver's text. */
export const HPC_SHELL_STATE_ROOT = '.athena-hpc/state'

/** What the driver prints in place of an exit code when it did not run the command. */
export type HpcShellDriverWord = 'nodir' | 'nostate'

/** The line before the command's output. */
export const hpcShellBeginLine = (token: string): string => `__ATHENA_${token}__:begin\n`

/** What the line after the command's output starts with; the exit code or a driver word and a newline follow. */
export const hpcShellEndMark = (token: string): string => `\n__ATHENA_${token}__:`

export interface HpcShellDriverRun {
  /** The command, as the agent wrote it. */
  command: string
  /** CPU seconds each process of the command may use; 0 for no limit. */
  cpuSeconds: number
  /** Where a chat's first command starts. */
  folder: string
  /** Names the chat's state folder: hex. */
  key: string
  /** Whether the command runs at the lowest priority. */
  nice: boolean
  /** Whether Slurm is off for the command: the agent's own, in a chat of a project (F39 slice 05, hpc-slurm-off.ts). */
  slurmOff?: boolean
  /**
   * Main's own part of the command: one line that the driver runs once the chat's command is over, however it ended,
   * outside the chat's shell and its process group. `$1` is the chat's state folder. What it prints follows the
   * command's output, and its exit code is the one that is answered (F39 slice 05, hpc-job-environment.ts).
   */
  then?: string
  /** Marks this run's lines: hex, new for each run. */
  token: string
}

const wire = (driver: string): string =>
  Buffer.from(
    driver
      .split('\n')
      .filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
      .join('\n')
  ).toString('base64')

const WIRE_DRIVER = wire(HPC_SHELL_DRIVER)

const WIRE_DRIVER_SLURM_OFF = wire(hpcSlurmOffDriver(HPC_SHELL_DRIVER))

const CODE = '\ncode=$?\n'

/** The driver with main's own part after the command. An interrupt reaches the command only, never this part. */
const withThen = (driver: string, then: string): string => driver.replace(CODE, () => `\n${then} </dev/null 2>&1 3<&-${CODE}`)

function wireDriver({ slurmOff, then }: HpcShellDriverRun): string {
  if (then === undefined) {
    return slurmOff ? WIRE_DRIVER_SLURM_OFF : WIRE_DRIVER
  }

  return wire(withThen(slurmOff ? hpcSlurmOffDriver(HPC_SHELL_DRIVER) : HPC_SHELL_DRIVER, then))
}

const HEX = /^[0-9a-f]+$/
const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')

/**
 * The command line that runs one command of a chat's shell. Every word of it is a fixed one, a number, hex or
 * base64, so the login shell reads it the same whichever it is.
 */
export function hpcShellCommandLine(run: HpcShellDriverRun): string {
  const words = HEX.test(run.key) && HEX.test(run.token) && run.folder !== '' && run.command !== ''

  // An empty word would shift the ones after it.
  if (!words || !Number.isSafeInteger(run.cpuSeconds) || run.cpuSeconds < 0) {
    throw new Error('not a driver run')
  }

  return [
    `bash --noprofile --norc -c 'eval "$(echo ${wireDriver(run)} | base64 -d)"' athena`,
    run.key,
    run.token,
    String(run.cpuSeconds),
    run.nice ? '1' : '0',
    base64(run.folder),
    base64(run.command)
  ].join(' ')
}
