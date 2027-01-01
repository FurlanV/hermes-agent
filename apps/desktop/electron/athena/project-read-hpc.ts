// Athena's Project section (F39 slice 10): the files of a project's folder on the HPC, for a plan.
//
// One command on the login node for all files of a request, over the connection the cluster has: a step of its own that
// has the functions of the file script (hpc-files-node.ts), with the system's own programs only. It changes nothing.
//
// - A file is what its name leads to: every link is followed by the node. One that ends outside the folder, or in a
//   denied folder (`hpc.denied_paths`), is not opened, and main compares again where it was.
// - A file of 10 MB or less is known again by the SHA-256 of its content. A larger one is known by its size and time:
//   its content is never read for that, so a file of 80 GB costs what a small one does.
// - Of a file's text the first 256 KB come. The command stops by itself after 15 s, and main waits 20 s.
// - No path and no text is logged.

import { createHash } from 'node:crypto'

import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, projectFolder } from './hpc-cluster-types'
import { wholeText } from './hpc-files'
import { type HpcFilesAnswer, hpcFilesStep, hpcNodeScript, lineValue, pathValue } from './hpc-files-node'
import { SYSTEM_PATH } from './hpc-slurm-programs'
import type { ProjectFilesTrouble } from './project-file-types'
import {
  kindOf,
  mayBeAsked,
  PROJECT_READ_BYTES,
  type ProjectPrint,
  type ProjectRead,
  saidOf,
  stricter
} from './project-read-rules'

/** The largest file whose content is read for its fingerprint. */
export const PROJECT_HASHED_BYTES = 10 * 1024 * 1024

const LOOK_MS = 20_000
const SCRIPT_SECONDS = 15

/** Room for one file's text in base64, or for a few hundred files without. */
const MAX_ANSWER_BYTES = 1024 * 1024

const PEEK = hpcNodeScript(String.raw`
# $1 the folder, $2 the most bytes of a file's text, $3 the most bytes that are hashed, $4 after how many seconds to
# stop, $5 how many denied folders, then these, then files, each a path from the folder. One line for each file:
# "file:<number>:<word>", or "file:<number>:seen:<size>:<seconds>:<sha256>:<path>", then its text.
if stat -c %s / >/dev/null 2>&1; then facts() { stat -c %s:%Y -- "$1"; }; else facts() { stat -f %z:%m -- "$1"; }; fi
if command -v sha256sum >/dev/null 2>&1; then hash() { nice -n 19 sha256sum; }; else hash() { nice -n 19 shasum -a 256; }; fi
# $1 the number of the file, $2 its path, then the arguments that are left, with the denied folders after the files.
peek() {
  k=$1; a=$root/$2; shift 2
  r=$(phys "$a" follow) || { out "file:$k:unreadable"; return; }
  case $r in "$root"/?*) ;; *) out "file:$k:refused"; return ;; esac
  j=0
  for x; do
    j=$((j + 1)); [ "$j" -gt "$files" ] || continue
    case $r/ in "$x"/*) out "file:$k:refused"; return ;; esac
    case $a/ in "$x"/*) out "file:$k:refused"; return ;; esac
  done
  [ -e "$r" ] || { out "file:$k:missing"; return; }
  [ -f "$r" ] || { out "file:$k:not_a_file"; return; }
  [ -r "$r" ] || { out "file:$k:unreadable"; return; }
  f=$(facts "$r" 2>/dev/null) || { out "file:$k:unreadable"; return; }
  h=; [ "${'$'}{f%%:*}" -gt "$most" ] || h=$(hash < "$r" 2>/dev/null | cut -c1-64)
  out "file:$k:seen:$f:$h:$(e "$r")"
  [ "$head" = 0 ] || out "text:$k:$(head -c "$head" < "$r" 2>/dev/null | base64 | tr -d '\n')"
}
root=$(phys "$(d "$1")" follow) || { out unresolvable; exit 0; }
out "path:$(e "$root")"
head=$(d "$2"); most=$(d "$3"); ends=$(($(date +%s) + $(d "$4"))); n=$(d "$5"); shift 5
folders=0
while [ "$n" -gt 0 ]; do
  f=$(d "$1"); shift; n=$((n - 1)); g=$(phys "$f" follow) || g=
  for x in "$f" "$g"; do
    [ -n "$x" ] || continue
    case $root/ in "$x"/*) out denied; exit 0 ;; esac
    set -- "$@" "$x"; folders=$((folders + 1))
  done
done
[ -n "$root" ] && [ -d "$root" ] || { out missing; exit 0; }
files=$(($# - folders)); i=0
for one; do
  [ "$i" -lt "$files" ] || break
  [ "$(date +%s)" -lt "$ends" ] || break
  peek "$i" "$(d "$one")" "$@"
  i=$((i + 1))
done
out done
`)

const TROUBLES = { denied: 'refused', missing: 'missing', unresolvable: 'missing' } as const

const STATES = ['missing', 'not_a_file', 'refused', 'unreadable'] as const

export type HpcReads<T> = { files: T[] } | { trouble: ProjectFilesTrouble }

type Cluster = Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>

/** What the script said of one file, held to main's own rules again. */
function printOf(answer: HpcFilesAnswer, at: number, root: string, denied: readonly string[]): { real?: string } & ProjectPrint {
  const line = lineValue(answer, `file:${at}`)

  if (line === undefined) {
    return { state: 'late' }
  }

  const [, size, modified, hash, where] = /^seen:(\d+):(\d+):([0-9a-f]*):(.+)$/.exec(line) ?? []

  if (size === undefined) {
    return { state: STATES.find(state => state === line) ?? 'unreadable' }
  }

  const real = pathValue(where!)
  const below = real?.startsWith(`${root}/`) ? real.slice(root.length + 1) : null

  if (real === null || below === null || !mayBeAsked(below) || deniedFolderOf(real, denied)) {
    return { state: 'refused' }
  }

  const known = { modified: Number(modified), size: Number(size), state: 'seen' as const }

  return hash!.length === 64
    ? { ...known, fingerprint: hash!, method: 'sha256', real }
    : { ...known, fingerprint: `${size}:${modified}`, method: 'stat', real }
}

/** Run the step; `bytes`: how much of each file's text comes. */
async function peek(
  cluster: Cluster,
  folder: string,
  files: readonly string[],
  bytes: number,
  denied: readonly string[]
): Promise<{ answer: HpcFilesAnswer; root: string } | { trouble: ProjectFilesTrouble }> {
  const failure = await cluster.signInQuietly()
  const client = cluster.client

  if (failure || !client) {
    return { trouble: 'not_connected' }
  }

  const answer = await hpcFilesStep(
    client,
    'peek',
    [folder, ...[bytes, PROJECT_HASHED_BYTES, SCRIPT_SECONDS, denied.length].map(String), ...denied, ...files],
    { environment: { PATH: SYSTEM_PATH }, maxBytes: MAX_ANSWER_BYTES, script: PEEK, timeoutMs: LOOK_MS }
  )

  if ('failure' in answer) {
    return { trouble: answer.failure === 'timed_out' ? 'timed_out' : 'not_connected' }
  }

  const word = (['denied', 'missing', 'unresolvable'] as const).find(one => answer.lines.includes(one))
  const root = projectFolder(pathValue(lineValue(answer, 'path') ?? ''))

  if (word || 'problem' in root || deniedFolderOf(root.folder, denied)) {
    return { trouble: word ? TROUBLES[word] : 'refused' }
  }

  // Without the last line the connection went in the middle.
  return answer.lines.includes('done') ? { answer, root: root.folder } : { trouble: 'not_connected' }
}

/** What each of these files is now, with nothing of what is in it. Never rejects. */
export async function hpcPrints(
  cluster: Cluster,
  folder: string,
  files: readonly string[],
  denied: readonly string[]
): Promise<HpcReads<ProjectPrint>> {
  const said = await peek(cluster, folder, files, 0, denied)

  return 'trouble' in said
    ? said
    : {
        files: files.map((_file, at) => {
          const { real: _real, ...print } = printOf(said.answer, at, said.root, denied)

          return print
        })
      }
}

/** One file, with what may be read of it. Never rejects. */
export async function hpcRead(
  cluster: Cluster,
  folder: string,
  file: string,
  denied: readonly string[]
): Promise<HpcReads<ProjectRead>> {
  const said = await peek(cluster, folder, [file], kindOf(file) === 'other' ? 0 : PROJECT_READ_BYTES, denied)

  if ('trouble' in said) {
    return said
  }

  const { real, ...print } = printOf(said.answer, 0, said.root, denied)

  if (print.state !== 'seen' || real === undefined) {
    return { files: [print] }
  }

  const bytes = Buffer.from(lineValue(said.answer, 'text:0') ?? '', 'base64')
  const whole = bytes.length === print.size && bytes.length < PROJECT_READ_BYTES
  const scrubber = cluster.scrubber()
  const clean = Buffer.concat([scrubber.push(bytes), scrubber.end()])
  const text = wholeText(clean, false, !whole)?.text ?? null

  return {
    files: [
      {
        ...print,
        // Of the text that is given, not of what the file was a moment before.
        ...(whole && bytes.length > 0 ? { fingerprint: createHash('sha256').update(bytes).digest('hex') } : {}),
        ...saidOf(file, stricter(kindOf(file), kindOf(real)), text, whole)
      }
    ]
  }
}
