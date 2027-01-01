// Athena HPC cluster (F19 slices 22, 23 and 38): the script that does the file tool's work on the login node, and
// the command line that runs it.
//
// The agent's file tool (hpc-files.ts) and the trash of the settings page (hpc-trash.ts) never hand a path to a
// shell to make sense of. Each step is one `exec` (hpc-exec.ts) of this one script, a plain `sh` script, told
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
//   it gets here). With `nofollow` the last name is kept as it is: a delete moves a link, not what it points at.
// - The steps that change something are given the physical path main checked, and the path as it was asked for:
//   they resolve it again and do nothing when the answer is no longer the same (`changed`). They then work on the
//   physical path. This narrows the time in which a link put in place between main's check and the step could
//   send the step elsewhere; it does not close it (hpc-files.ts says what is left).
// - The trash of a folder is `<folder>/.athena/trash` only while that really is inside the folder (`trashof`): with a
//   link in place of `.athena` or of the trash, a delete does nothing, and the trash is neither listed nor emptied.
// - The two steps of the file transfer (slice 38, hpc-transfer.ts) carry a file's bytes as they are, not as base64:
//   `put` reads them on its input, and `get` writes them to its output after the line `<mark>:raw`, exactly as
//   many as the line `<mark>:size:<n>` said. `put` writes to a file beside the target and moves it into place
//   only when all the bytes arrived, so a transfer that is cut off leaves no half file under the target's name.
// - Nothing here is a credential, and the script is given none.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { hpcExec, shellQuote } from './hpc-exec'

/** The folder in a write folder where Athena keeps its own things on the cluster. */
export const HPC_ATHENA_FOLDER = '.athena'

/** In the Athena folder: the trash of the file tool's deletes, one dated folder per delete. */
export const HPC_TRASH_FOLDER = 'trash'

/** In a delete's folder of the trash: the path the item was deleted from, so a restore can put it back. */
export const HPC_TRASH_ORIGIN_FILE = '.athena-origin'

/** The most items of the trash one listing names. */
export const HPC_TRASH_MAX_ITEMS = 200

/** The script, as it is read. `hpcFilesCommandLine` sends it without its comment lines. */
export const HPC_FILES_SCRIPT = String.raw`
# The Athena HPC file script: one step of the file tool on the login node.
#
#   $1 mark   starts every line of the answer
#   $2 step   resolve | look | tree | found | list | read | write | put | get | delete | origin | restore | trash | size | empty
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
# The trash of the folder $1, as a physical path, when it really is inside the folder: with a link in place of
# ".athena" or of the trash, there is none.
trashof() {
  base=$(phys "$1" follow) || return 1
  [ -n "$base" ] || return 1
  [ "$(phys "$1/.athena/trash" follow)" = "$base/.athena/trash" ] || return 1
  printf '%s' "$base/.athena/trash"
}
# The device a file is on: GNU stat, else BSD stat.
if stat -c %d / >/dev/null 2>&1; then dev() { stat -c %d -- "$1" 2>/dev/null; }; else dev() { stat -f %d -- "$1" 2>/dev/null; }; fi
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
look | tree)
  # $1 path as typed ("~": the home), $2 the most names, $3 how many denied folders, then these, then other folders
  # ("look") or commits ("tree"): what the folder is. A path that is a denied folder, or in one, is not looked at. Reads names, and
  # changes nothing.
  p=$(d "$1"); max=$(d "$2"); n=$(d "$3"); shift 3; denied=0
  case $p in '~') p=$HOME ;; '~/'*) p=$HOME/$(printf %s "$p" | cut -c3-) ;; esac
  r=$(phys "$p" follow) || { if [ -d "$p" ]; then out unreadable; else out unresolvable; fi; exit 0; }
  [ -n "$r" ] || r=/
  out "asked:$(e "$p")"; out "path:$(e "$r")"
  while [ "$n" -gt 0 ]; do
    f=$(d "$1"); shift; n=$((n - 1)); g=$(phys "$f" follow) || g=
    for x in "$f" "$g"; do
      [ -n "$x" ] || continue
      case $r/ in "$x"/*) out denied; exit 0 ;; esac
      case $p/ in "$x"/*) out denied; exit 0 ;; esac
      [ "$S" = look ] || { set -- "$@" "$x"; denied=$((denied + 1)); }
    done
  done
  out "kind:$(kind "$r")"
  [ -d "$r" ] || exit 0
  { [ -r "$r" ] && [ -x "$r" ]; } || { out unreadable; exit 0; }
  [ -w "$r" ] && out writable
  [ "$S" = tree ] || for f; do out "other:$(e "$(phys "$(d "$f")" follow)")"; done
  if [ -e "$r/.git" ]; then
    # Only questions that run nothing of the repository's. A repository of a colleague's is one too.
    # Each ends in time where "timeout" is there, and none fetches.
    limit=; command -v timeout >/dev/null 2>&1 && limit='timeout 5'
    g() {
      GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1 \
        $limit git -c 'safe.directory=*' -C "$r" "$@" 2>/dev/null </dev/null
    }
    o=origin; g config --get remote.origin.url >/dev/null || o=$(g remote | head -n 1)
    out "git:$(e "$(g symbolic-ref --short -q HEAD)"):$(e "$(g rev-parse -q --verify HEAD)"):$(e "$(g config --get "remote.$o.url")")"
    if [ "$S" = tree ]; then
      # When its last commit was made, and how it stands beside each commit asked: "<it has more>:<it lacks>", or
      # nothing when it does not have that commit.
      out "commit:$(g rev-list -1 --timestamp HEAD | cut -d ' ' -f 1)"
      [ "$(g rev-parse --is-shallow-repository)" = false ] || out shallow
      left=$(($# - denied))
      for f; do
        [ "$left" -gt 0 ] || break
        left=$((left - 1)); c=$(d "$f")
        case $c in '' | *[!0-9a-f]*) continue ;; esac
        g cat-file -e "$c^{commit}"
        case $? in
        0) out "beside:$c:$(g rev-list --left-right --count "HEAD...$c" | tr '\t' :)" ;;
        124) ;;
        *) out "beside:$c:" ;;
        esac
      done
    fi
  fi
  if [ "$S" = tree ]; then
    # The program that reads the names is the input (project-files.ts).
    command -v perl >/dev/null 2>&1 || { out unsupported; exit 0; }
    out payload
    nice -n 19 perl - "$r" "$max" "$(($# - denied))" "$@" 2>/dev/null | base64
    out end
    out done
    exit 0
  fi
  out payload
  LC_ALL=C ls -f -1 -p -- "$r" 2>/dev/null | head -n "$((max + 2))" | base64
  out end
  out done
  ;;
found)
  # $1 the most bytes of a file whose lines are counted, $2... paths: each that is a file, by its number, with where it
  # really is, its size, when it was written and its lines (none for a file with a zero byte). Reads, and changes nothing.
  max=$(d "$1"); shift; n=0
  for f; do
    r=$(phys "$(d "$f")" follow) || r=
    if [ -n "$r" ] && [ -f "$r" ] && [ -r "$r" ]; then
      size=$(wc -c < "$r" | tr -d ' '); lines=
      when=$(stat -c %Y -- "$r" 2>/dev/null || stat -f %m -- "$r" 2>/dev/null)
      if [ "$size" -le "$max" ] && [ "$(tr -d '\000' < "$r" | wc -c | tr -d ' ')" = "$size" ]; then
        # The last line has no end in some files.
        lines=$(awk 'END { print NR }' "$r")
      fi
      out "found:$n:$(e "$r"):$size:$when:$lines"
    fi
    n=$((n + 1))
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
put)
  # $1 physical path, $2 path as asked, $3 "1" to replace a file that is there, $4 how many bytes come. The bytes
  # are the input. They go to a file beside the target first, which takes the target's place once it is whole.
  r=$(d "$1"); same "$r" "$(d "$2")" follow || exit 0
  [ -d "$r" ] && { out folder; exit 0; }
  ex=0; there "$r" && ex=1
  if [ "$ex" = 1 ]; then
    [ "$(d "$3")" = 1 ] || { out exists; exit 0; }
    { [ -f "$r" ] && [ ! -L "$r" ]; } || { out notfile; exit 0; }
  fi
  mkdir -p -- "$(dirname -- "$r")" 2>/dev/null || { out failed; exit 0; }
  t=$r.athena-part.$$
  set -C
  if (cat > "$t") 2>/dev/null && [ "$(wc -c < "$t" 2>/dev/null | tr -d ' ')" = "$(d "$4")" ]; then
    if [ "$ex" = 1 ]; then
      if mv -f -- "$t" "$r" 2>/dev/null; then out written:1; exit 0; fi
    else
      # Never over something that was put there in the meantime: -n leaves it, and the part is removed.
      mv -n -- "$t" "$r" 2>/dev/null
      if there "$t"; then rm -f -- "$t"; out exists; exit 0; fi
      out written:0; exit 0
    fi
  fi
  rm -f -- "$t" 2>/dev/null
  out failed
  ;;
get)
  # $1 physical path, $2 path as asked, $3 the most bytes sent. After the line "raw" come the file's bytes, as
  # many as the line "size" said, and nothing else.
  r=$(d "$1"); same "$r" "$(d "$2")" follow || exit 0
  there "$r" || { out missing; exit 0; }
  [ -d "$r" ] && { out folder; exit 0; }
  [ -f "$r" ] || { out notfile; exit 0; }
  [ -r "$r" ] || { out unreadable; exit 0; }
  size=$(wc -c < "$r" 2>/dev/null | tr -d ' ') || size=
  [ -n "$size" ] || { out unreadable; exit 0; }
  out "size:$size"
  [ "$size" -le "$(d "$3")" ] || { out toolarge; exit 0; }
  out raw
  head -c "$size" < "$r"
  ;;
delete)
  # $1 physical path (the last name not followed), $2 path as asked, $3 the write folder it is in, $4 the delete's
  # folder name in the trash.
  r=$(d "$1"); same "$r" "$(d "$2")" nofollow || exit 0
  there "$r" || { out missing; exit 0; }
  tr=$(trashof "$(d "$3")") || { out failed; exit 0; }
  t=$tr/$(d "$4")
  mkdir -p -- "$t" 2>/dev/null || { out failed; exit 0; }
  [ "$(phys "$t" follow)" = "$t" ] || { out failed; exit 0; }
  a=$(dev "$(dirname -- "$r")"); b=$(dev "$t"); c=$a; name=$(basename -- "$r")
  if [ -d "$r" ] && [ ! -L "$r" ]; then c=$(dev "$r"); fi
  # Only a move inside one file system: it is instant, and nothing is copied.
  if [ -z "$a" ] || [ "$a" != "$b" ] || [ "$a" != "$c" ]; then rmdir -- "$t" 2>/dev/null; out otherfs; exit 0; fi
  if printf '%s\n' "$r" > "$t/.athena-origin" && mv -- "$r" "$t/$name" 2>/dev/null; then
    out "trashed:$(e "$t/$name")"
  else
    rm -f -- "$t/.athena-origin"; rmdir -- "$t" 2>/dev/null
    out failed
  fi
  ;;
origin)
  # $1 physical path of an item in the trash, $2 path as asked: where it was deleted from.
  t=$(d "$1"); same "$t" "$(d "$2")" nofollow || exit 0
  there "$t" || { out missing; exit 0; }
  out "origin:$(e "$(head -c 4097 "$(dirname -- "$t")/.athena-origin" 2>/dev/null)")"
  ;;
restore)
  # $1 physical path of the item in the trash, $2 that path as asked, $3 physical path to put it back at, $4 that
  # path as the trash recorded it.
  t=$(d "$1"); same "$t" "$(d "$2")" nofollow || exit 0
  o=$(d "$3"); same "$o" "$(d "$4")" nofollow || exit 0
  there "$t" || { out missing; exit 0; }
  there "$o" && { out exists; exit 0; }
  mkdir -p -- "$(dirname -- "$o")" 2>/dev/null || { out failed; exit 0; }
  # Never over something: -n leaves what is there, and the item then stays in the trash.
  mv -n -- "$t" "$o" 2>/dev/null
  if there "$t"; then
    if there "$o"; then out exists; else out failed; fi
    exit 0
  fi
  s=$(dirname -- "$t"); rm -f -- "$s/.athena-origin"; rmdir -- "$s" 2>/dev/null
  out restored
  ;;
trash)
  # $1 the most items named, $2... folders: what is in the trash of each, and its size. An item is named with
  # where it was deleted from, what it is and its own size.
  max=$(d "$1"); shift; n=0
  for f; do
    tr=$(trashof "$(d "$f")") || continue
    [ -d "$tr" ] || continue
    kb=$(du -sk -- "$tr" 2>/dev/null | cut -f1); [ -n "$kb" ] || kb=0
    out "size:$kb"
    for s in "$tr"/*; do
      # A delete's folder is a real folder: a link in its place is not looked into.
      { [ -d "$s" ] && [ ! -L "$s" ]; } || continue
      for i in "$s"/* "$s"/.[!.]* "$s"/..?*; do
        there "$i" || continue
        [ "$(basename -- "$i")" = .athena-origin ] && continue
        n=$((n + 1))
        if [ "$n" -gt "$max" ]; then out more; break 3; fi
        out "item:$(e "$i"):$(e "$(head -c 4097 "$s/.athena-origin" 2>/dev/null)"):$(kind "$i"):$(du -sk -- "$i" 2>/dev/null | cut -f1)"
      done
    done
  done
  out done
  ;;
size | empty)
  # $1... folders: the size of the trash of each, after it was emptied when that is the step.
  for f; do
    tr=$(trashof "$(d "$f")") || continue
    [ -d "$tr" ] || continue
    [ "$S" = empty ] && rm -rf -- "$tr" 2>/dev/null
    # What is still there after an empty could not be removed.
    kb=0
    if [ -d "$tr" ]; then kb=$(du -sk -- "$tr" 2>/dev/null | cut -f1); [ -n "$kb" ] || kb=0; fi
    out "size:$kb"
  done
  out done
  ;;
esac
`

export type HpcFilesStep =
  | 'delete'
  | 'empty'
  | 'found'
  | 'get'
  | 'list'
  | 'look'
  | 'origin'
  | 'put'
  | 'read'
  | 'resolve'
  | 'restore'
  | 'size'
  | 'trash'
  | 'tree'
  | 'write'

const wire = (script: string): string =>
  Buffer.from(
    script
      .split('\n')
      .filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
      .join('\n')
  ).toString('base64')

const WIRE_SCRIPT = wire(HPC_FILES_SCRIPT)

/** A script of other steps (`case $S in …`) that has the functions of this one, to be run by `hpcFilesStep`. */
export const hpcNodeScript = (steps: string): string =>
  wire(`${HPC_FILES_SCRIPT.slice(0, HPC_FILES_SCRIPT.indexOf('\ncase $S in\n'))}\n${steps}`)

/** One argument of the script: `b` and base64, so an empty one does not shift the ones after it. */
const word = (value: string): string => `b${Buffer.from(value, 'utf8').toString('base64')}`

/** The command line of one step. Every word of it is fixed, hex or base64. */
export function hpcFilesCommandLine(
  mark: string,
  step: string,
  args: readonly string[],
  script: string = WIRE_SCRIPT,
  environment?: Readonly<Record<string, string>>
): string {
  if (!/^[0-9a-f]+$/.test(mark)) {
    throw new Error('not a mark')
  }

  // With an environment of our own nothing the account's start files set reaches the step.
  const own = environment
    ? ['/usr/bin/env -i HOME="$HOME"', ...Object.entries(environment).map(([name, value]) => `${name}=${shellQuote(value)}`)]
    : []

  return [...own, `${environment ? '/bin/sh' : 'sh'} -c 'eval "$(echo ${script} | base64 -d)"' athena`, mark, step, ...args.map(word)].join(' ')
}

export interface HpcFilesStepOptions {
  /** The whole environment of the step besides the home (`findHpcPrograms`). Left out: that of the account's shell. */
  environment?: Readonly<Record<string, string>>
  /** What the step reads on its input: the content of a file to write. */
  input?: Buffer
  /** How much of the step's answer is kept, in bytes. */
  maxBytes?: number
  /** Other steps than the file tool's (`hpcNodeScript`). */
  script?: string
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
export async function hpcFilesStep<Script extends string | undefined = undefined>(
  client: Client,
  step: Script extends string ? string : HpcFilesStep,
  args: readonly string[],
  options: HpcFilesStepOptions & { script?: Script }
): Promise<{ failure: HpcFilesFailure } | HpcFilesAnswer> {
  const mark = randomBytes(8).toString('hex')

  try {
    const result = await hpcExec(client, hpcFilesCommandLine(mark, step, args, options.script, options.environment), {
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
