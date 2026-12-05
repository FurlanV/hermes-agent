// Athena HPC cluster (F19 slice 22): the script that does the file tool's work on the login node, and the command
// line that runs it.
//
// The agent's file tool (hpc-files.ts) never hands a path to a shell to make sense of. Each step is one `exec` (hpc-exec.ts) of this one script, a plain `sh` script, told
// which step to do and given its arguments:
//
// - The script and every argument travel as base64, so no quoting rule of the user's login shell (bash, zsh or
//   tcsh) can change what runs, as for the shell's driver (hpc-shell-driver.ts). `sh` is named, so the login shell
//   need not be one.
// - Every line the script answers with starts with a random mark made for the run (`<mark>:<word>[:<value>]`), so
//   what the login shell's profile prints is not read as an answer. A value that is a path is base64. Bytes (a
//   file's content, a listing) come as base64 lines between `<mark>:payload` and `<mark>:end`.
// - A path is resolved by the node (`phys`): every link in it is followed and the answer is the physical path, with
//   what does not exist yet below the deepest existing folder kept as written (main refuses `..` in a path before
//   it gets here). With `nofollow` the last name is kept as it is.
// - The steps that change something are given the physical path main checked, and the path as it was asked for:
//   they resolve it again and do nothing when the answer is no longer the same (`changed`). They then work on the
//   physical path. This narrows the time in which a link put in place between main's check and the step could
//   send the step elsewhere; it does not close it (hpc-files.ts says what is left).
// - Nothing here is a credential, and the script is given none.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { hpcExec } from './hpc-exec'

/** The folder in a write folder where Athena keeps its own things on the cluster. */
export const HPC_ATHENA_FOLDER = '.athena'

/** The script, as it is read. `hpcFilesCommandLine` sends it without its comment lines. */
export const HPC_FILES_SCRIPT = String.raw`
# The Athena HPC file script: one step of the file tool on the login node.
#
#   $1 mark   starts every line of the answer
#   $2 step   resolve | list | read | write
#   $3...     the step's arguments, each "b" and then base64
M=$1; S=$2; shift 2
d() { printf %s "$1" | cut -c2- | base64 -d; }
e() { printf %s "$1" | base64 | tr -d '\n'; }
out() { printf '%s:%s\n' "$M" "$1"; }
there() { [ -e "$1" ] || [ -L "$1" ]; }
# The physical path of $1: every link followed, and with "nofollow" as $2 all but the last name. What does not
# exist below the deepest existing folder is kept as written.
phys() {
  p=$1; rest=; n=0
  if [ "$2" = nofollow ]; then
    rest=/$(basename -- "$p"); p=$(dirname -- "$p")
  fi
  while :; do
    if [ -d "$p" ]; then
      q=$(cd -P -- "$p" 2>/dev/null && pwd -P) || return 1
      [ "$q" = / ] && q=
      printf '%s%s' "$q" "$rest"
      return 0
    fi
    if [ -L "$p" ]; then
      n=$((n + 1)); [ "$n" -le 40 ] || return 1
      t=$(readlink -- "$p") || return 1
      case $t in /*) p=$t ;; *) p=$(dirname -- "$p")/$t ;; esac
      continue
    fi
    b=$(basename -- "$p")
    case $b in '' | / | . | ..) return 1 ;; esac
    rest=/$b$rest; p=$(dirname -- "$p")
  done
}
kind() {
  if [ -L "$1" ]; then echo link; elif [ -d "$1" ]; then echo folder; elif [ -f "$1" ]; then echo file
  elif [ -e "$1" ]; then echo other; else echo missing; fi
}
# The step works on the path main checked, $1, only while the path as asked, $2, still resolves to it ($3: mode).
same() {
  now=$(phys "$2" "$3") || now=
  [ "$now" = "$1" ] && return 0
  out changed
  return 1
}
case $S in
resolve)
  # $1 mode, $2 path, $3... the session's folders: where each really is.
  mode=$(d "$1"); p=$(d "$2"); shift 2
  if r=$(phys "$p" "$mode"); then
    [ -n "$r" ] || r=/
    out "path:$(e "$r")"; out "kind:$(kind "$r")"
  else
    out unresolvable
  fi
  for f; do
    if r=$(phys "$(d "$f")" follow) && [ -n "$r" ]; then out "folder:$(e "$r")"; else out folder:; fi
  done
  out done
  ;;
list)
  # $1 physical path, $2 path as asked, $3 the most bytes of listing.
  r=$(d "$1"); same "$r" "$(d "$2")" follow || exit 0
  there "$r" || { out missing; exit 0; }
  out payload
  if [ -d "$r" ]; then LC_ALL=C ls -lA -- "$r" 2>&1; else LC_ALL=C ls -ld -- "$r" 2>&1; fi | head -c "$(d "$3")" | base64
  out end
  ;;
read)
  # $1 physical path, $2 path as asked, $3 the byte to start at, $4 the most bytes.
  r=$(d "$1"); same "$r" "$(d "$2")" follow || exit 0
  there "$r" || { out missing; exit 0; }
  [ -d "$r" ] && { out folder; exit 0; }
  [ -f "$r" ] || { out notfile; exit 0; }
  size=$(wc -c < "$r" 2>/dev/null | tr -d ' ') || size=
  [ -n "$size" ] || { out unreadable; exit 0; }
  out "size:$size"
  out payload
  tail -c "+$(($(d "$3") + 1))" -- "$r" 2>/dev/null | head -c "$(d "$4")" | base64
  out end
  ;;
write)
  # $1 physical path, $2 path as asked, $3 "1" to replace a file that is there. The content is the input.
  r=$(d "$1"); same "$r" "$(d "$2")" follow || exit 0
  [ -d "$r" ] && { out folder; exit 0; }
  ex=0; there "$r" && ex=1
  if [ "$ex" = 1 ]; then
    [ "$(d "$3")" = 1 ] || { out exists; exit 0; }
    { [ -f "$r" ] && [ ! -L "$r" ]; } || { out notfile; exit 0; }
  fi
  mkdir -p -- "$(dirname -- "$r")" 2>/dev/null || { out failed; exit 0; }
  # A new file is made with noclobber: a file, or a link, put there in the meantime is not written through.
  [ "$ex" = 1 ] || set -C
  if (cat > "$r") 2>/dev/null; then out "written:$ex"; else out failed; fi
  ;;
esac
`

export type HpcFilesStep = 'list' | 'read' | 'resolve' | 'write'

const WIRE_SCRIPT = Buffer.from(
  HPC_FILES_SCRIPT.split('\n')
    .filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .join('\n')
).toString('base64')

/** One argument of the script: `b` and base64, so an empty one does not shift the ones after it. */
const word = (value: string): string => `b${Buffer.from(value, 'utf8').toString('base64')}`

/** The command line of one step. Every word of it is fixed, hex or base64. */
export function hpcFilesCommandLine(mark: string, step: HpcFilesStep, args: readonly string[]): string {
  if (!/^[0-9a-f]+$/.test(mark)) {
    throw new Error('not a mark')
  }

  return [`sh -c 'eval "$(echo ${WIRE_SCRIPT} | base64 -d)"' athena`, mark, step, ...args.map(word)].join(' ')
}

export interface HpcFilesStepOptions {
  /** What the step reads on its input: the content of a file to write. */
  input?: Buffer
  /** How much of the step's answer is kept, in bytes. */
  maxBytes?: number
  /** How long the step may take. */
  timeoutMs: number
}

/** A step's answer: its lines without the mark, in order, and the bytes of its payload (null: it sent none). */
export interface HpcFilesAnswer {
  lines: string[]
  payload: Buffer | null
}

/** Why a step gave no answer: the connection went, or the step ran out of time. */
export type HpcFilesFailure = 'connection_lost' | 'timed_out'

/** A value of an answer line that is a path (base64); null when it is not one. */
export function pathValue(value: string): null | string {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return null
  }

  const text = Buffer.from(value, 'base64').toString('utf8')

  return text.includes('�') ? null : text
}

/** The value of the first answer line that starts with `word:`; undefined when there is none. */
export const lineValue = (answer: HpcFilesAnswer, name: string): string | undefined =>
  answer.lines.find(line => line.startsWith(`${name}:`))?.slice(name.length + 1)

/** Run one step of the script on the login node. Never rejects. */
export async function hpcFilesStep(
  client: Client,
  step: HpcFilesStep,
  args: readonly string[],
  options: HpcFilesStepOptions
): Promise<{ failure: HpcFilesFailure } | HpcFilesAnswer> {
  const mark = randomBytes(8).toString('hex')

  try {
    const result = await hpcExec(client, hpcFilesCommandLine(mark, step, args), {
      input: options.input,
      maxBytes: options.maxBytes,
      timeoutMs: options.timeoutMs
    })

    if (result.timedOut) {
      return { failure: 'timed_out' }
    }

    const lines: string[] = []
    const payload: string[] = []
    let reading = false
    let sent = false

    for (const line of result.stdout.split('\n')) {
      if (line.startsWith(`${mark}:`)) {
        const text = line.slice(mark.length + 1)

        if (text === 'payload') {
          reading = true
          sent = true
        } else if (text === 'end') {
          reading = false
        } else {
          lines.push(text)
        }
      } else if (reading) {
        payload.push(line.trim())
      }
    }

    // No line of ours at all: the script did not run to an answer (the connection went, or `sh` is not there).
    if (lines.length === 0 && !sent) {
      return { failure: 'connection_lost' }
    }

    return { lines, payload: sent ? Buffer.from(payload.join(''), 'base64') : null }
  } catch {
    return { failure: 'connection_lost' }
  }
}
