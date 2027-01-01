// Athena's Project section (F39 slice 13): moving a file or a folder of a project from one of its folders on the HPC to
// another, as out of the scratch space, which the cluster clears. The user asked for it in a dialog that names both places.
//
// - **Nothing passes through this computer.** On one file system it is a rename. Between two, a program of ours copies it on
//   the login node, at the lowest priority and apart from the connection: it goes on when the laptop is closed. What it is
//   doing is in `~/.athena/moves/<id>` there, where `list` reads it.
// - **The size is checked before and after.** The size of each file is listed before the copy, in the copy and once more in
//   the original. When the three are the same and nothing in the original was written meanwhile, the copy gets its name,
//   while nothing has it. Until then it has a hidden name beside its place, and it is removed when anything goes wrong.
// - **The original goes to the trash** of its folder (`.athena/trash`, the one the file tool's deletes go to), only once the
//   copy has its name. Where the trash cannot take it by a rename, it stays where it is, and the page says so.
// - A folder of the admin's list (`hpc.denied_paths`) is moved neither itself nor with a folder it is in.
// - No name and no path is logged.

import { createHash } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { hpcResolve, hpcTrashStamp } from './hpc-files'
import { HPC_ATHENA_FOLDER, type HpcFilesAnswer, hpcFilesStep, hpcNodeScript, pathValue } from './hpc-files-node'
import type { MoveProblem, MoveResult, MovesResult, ProjectMove } from './project-bring-types'
import { isRelative } from './project-here'
import { isId, placeOf, projectPlaces } from './project-places'
import { looksSecret } from './project-secret-names'

const STEP_MS = 60_000

/** The program says this often that it runs, and after how long without it, it was cut off. */
const BEAT_SECONDS = 20
const SILENT_MINUTES = 3

const SCRIPT = hpcNodeScript(String.raw`
W=$HOME/.athena/moves
# The size of each file it is given: "sizes" with its name, "counts" alone. GNU stat, else BSD stat.
if stat -c %s / >/dev/null 2>&1; then
  sizes() { find . -type f -exec stat -c '%s %n' -- {} +; }; counts() { find . -type f -exec stat -c %s -- {} +; }
else
  sizes() { find . -type f -exec stat -f '%z %N' -- {} +; }; counts() { find . -type f -exec stat -f %z -- {} +; }
fi
# What is in $1, one line for each file with its size, as one number.
listed() {
  if [ -d "$1" ]; then
    (cd -P -- "$1" 2>/dev/null && sizes && find . ! -type f -print) > "$D/list" 2>/dev/null || return 1
    LC_ALL=C sort "$D/list" | cksum
  else
    wc -c < "$1" 2>/dev/null | tr -d ' ' | cksum
  fi
}
bytes() {
  if [ -d "$1" ]; then (cd -P -- "$1" && counts) | awk '{ n += $1 } END { printf "%.0f", n }'; else wc -c < "$1" | tr -d ' '; fi
}
number() { ls -di -- "$1" 2>/dev/null | awk '{ print $1; exit }'; }
say() { printf '%s\n' "$1" > "$D/state.new" && mv -f -- "$D/state.new" "$D/state"; }
# Give $1 the name $2, while nothing has it. A folder that comes to be there in that moment would take $1 into it where mv
# has no -T: the number of the file says where it went, and it is brought back.
named() {
  there "$2" && return 1
  n=$(number "$1"); [ -n "$n" ] || return 1
  mv -n -T -- "$1" "$2" 2>/dev/null || { mv --version >/dev/null 2>&1 || mv -n -- "$1" "$2" 2>/dev/null; }
  [ "$(number "$2")" = "$n" ] && return 0
  x=$2/$(basename -- "$1")
  [ "$(number "$x")" = "$n" ] && ! there "$1" && mv -n -- "$x" "$1" 2>/dev/null
  return 1
}
stop() { rm -rf -- "$P" "$B"; say "stopped:$1"; exit 0; }
trash() {
  # $1 what was moved, $2 its place's folder, $3 the name of a delete's folder.
  tr=$(trashof "$2") || return 1
  t=$tr/$3
  mkdir -p -- "$t" 2>/dev/null && [ "$(phys "$t" follow)" = "$t" ] || return 1
  a=$(dev "$1"); b=$(dev "$t")
  if [ -n "$a" ] && [ "$a" = "$b" ] && printf '%s\n' "$1" > "$t/.athena-origin" && mv -- "$1" "$t/$(basename -- "$1")" 2>/dev/null; then return 0; fi
  rm -f -- "$t/.athena-origin"; rmdir -- "$t" 2>/dev/null
  return 1
}
case $S in
move)
  # $1 id, $2 physical path, $3 that path as asked, $4 physical path to move it to, $5 that one as asked, $6 the folder of
  # its place, $7 the name of a delete's folder, $8... denied folders. The input is this script.
  i=$(d "$1"); r=$(d "$2"); same "$r" "$(d "$3")" nofollow || exit 0
  o=$(d "$4"); same "$o" "$(d "$5")" nofollow || exit 0
  f=$(d "$6"); n=$(d "$7"); shift 7
  there "$r" || { out missing; exit 0; }
  there "$o" && { out exists; exit 0; }
  [ -L "$r" ] && { out refused; exit 0; }
  [ -O "$r" ] || { out notyours; exit 0; }
  for x; do x=$(d "$x"); for y in "$x" "$(phys "$x" follow)"; do case $y in "$r" | "$r"/*) out refused; exit 0 ;; esac; done; done
  { [ -w "$(dirname -- "$r")" ] && [ -w "$(dirname -- "$o")" ]; } || { out failed; exit 0; }
  D=$W/$i; umask 077
  # What is cleared below is ours, and not where a link leads.
  [ -L "$D" ] && { out failed; exit 0; }
  mkdir -p -- "$D" 2>/dev/null || { out failed; exit 0; }
  if [ -f "$D/state" ] && [ "$(cat "$D/state")" = moving ] && [ -n "$(find "$D/beat" -mmin -${SILENT_MINUTES} 2>/dev/null)" ]; then out started; exit 0; fi
  rm -f -- "$D/"*
  printf '%s' "$r" > "$D/from"; printf '%s' "$o" > "$D/to"; date +%s > "$D/at"
  c=$(dev "$r"); if [ -n "$c" ] && [ "$c" = "$(dev "$(dirname -- "$r")")" ] && [ "$c" = "$(dev "$(dirname -- "$o")")" ]; then
    if named "$r" "$o"; then say moved; out moved; elif there "$o" && there "$r"; then rm -rf -- "$D"; out exists; else rm -rf -- "$D"; out failed; fi
    exit 0
  fi
  cat > "$D/program" && say moving && : > "$D/beat" || { rm -rf -- "$D"; out failed; exit 0; }
  set -m
  nohup nice -n 19 sh "$D/program" 0 go "$i" "$f" "$n" </dev/null >/dev/null 2>&1 &
  out started
  ;;
go)
  # The program itself. $1 id, $2 the folder of its place, $3 the name of a delete's folder.
  D=$W/$1; f=$2; n=$3; r=$(cat "$D/from"); o=$(cat "$D/to"); q=$(dirname -- "$o")
  P=$q/.athena-part-$1; B=$(dirname -- "$r")/.athena-part-$1.begin; C=$$
  (while kill -0 "$C" 2>/dev/null; do : > "$D/beat"; [ -e "$P" ] && du -sk -- "$P" 2>/dev/null | cut -f1 > "$D/done"; sleep ${BEAT_SECONDS}; done) &
  rm -rf -- "$P" "$B"
  : > "$B" || stop failed
  before=$(listed "$r") || stop failed
  z=$(bytes "$r"); printf '%s' "$z" > "$D/size"
  k=$(df -Pk -- "$q" 2>/dev/null | awk 'NR == 2 { print $4 }')
  [ -n "$k" ] && [ "$k" -lt "$((z / 1024 + 1024))" ] && stop full
  if ! cp -RPp -- "$r" "$P" 2> "$D/words"; then
    grep -qi 'no space left\|quota' "$D/words" && stop full
    # Rights that cannot be kept are no matter: the sizes are compared.
    grep -qiv 'preserv\|chown\|chgrp\|chmod\|acl\|attribute' "$D/words" && stop failed
  fi
  copy=$(listed "$P") || stop failed
  after=$(listed "$r") || stop failed
  { [ "$before" = "$after" ] && [ -z "$(find "$r" -newer "$B" 2>/dev/null | head -n 1)" ]; } || stop changed
  [ "$copy" = "$before" ] || stop different
  named "$P" "$o" || stop exists
  rm -f -- "$B"
  if trash "$r" "$f" "$n"; then say moved:trash; else say moved:kept; fi
  ;;
moves)
  # Each move there is: "<id>:<state>:<seconds>:<size>:<kilobytes so far>:<from>:<to>". One that no longer runs is told, and
  # what it had written is removed.
  for D in "$W"/*; do
    [ -f "$D/state" ] && [ ! -L "$D" ] || continue
    s=$(cat "$D/state"); r=$(cat "$D/from"); o=$(cat "$D/to"); i=$(basename -- "$D")
    if [ "$s" = moving ] && [ -z "$(find "$D/beat" -mmin -${SILENT_MINUTES} 2>/dev/null)" ]; then
      rm -rf -- "$(dirname -- "$o")/.athena-part-$i" "$(dirname -- "$r")/.athena-part-$i.begin"
      say stopped:cutoff; s=stopped:cutoff
    fi
    [ "$s" = moving ] || [ -n "$(find "$D/state" -mtime -30 2>/dev/null)" ] || { rm -rf -- "$D"; continue; }
    out "move:$i:$(printf %s "$s" | tr : /):$(cat "$D/at"):$(cat "$D/size" 2>/dev/null):$(cat "$D/done" 2>/dev/null):$(e "$r"):$(e "$o")"
  done
  out done
  ;;
esac
`)

const WORDS: Readonly<Record<string, MoveProblem>> = {
  changed: 'changed',
  cutoff: 'cut_off',
  different: 'different',
  exists: 'exists',
  failed: 'failed',
  full: 'disk_full',
  missing: 'missing',
  notyours: 'not_yours',
  refused: 'refused'
}

/** One line of the step `moves`. */
function moveOf(line: string): null | ProjectMove {
  const [, id, state = '', at, size, kilobytes, from, to] = line.split(':')
  const [word, more = ''] = state.split('/')
  const places = [pathValue(from ?? ''), pathValue(to ?? '')]

  if (!id || !places[0] || !places[1] || !['moved', 'moving', 'stopped'].includes(word!)) {
    return null
  }

  return {
    at: new Date(Number(at) * 1000).toISOString(),
    done: kilobytes ? Number(kilobytes) * 1024 : null,
    from: places[0],
    id,
    original: word === 'moved' ? (more === 'trash' || more === 'kept' ? more : null) : null,
    problem: word === 'stopped' ? (WORDS[more] ?? 'failed') : null,
    size: size ? Number(size) : null,
    state: word as ProjectMove['state'],
    to: places[1]
  }
}

export interface ProjectMovesOptions {
  /** `$HERMES_HOME`. */
  hermesHome: string
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths: () => readonly string[]
  log?: (line: string) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** A place's folder as it really is on the cluster, and as the project names it. */
type Named = readonly (readonly [real: null | string, named: string])[]

/** A move with its paths as the project's places have them, so that the page finds the row they are of. */
function asNamed(move: ProjectMove, places: Named): ProjectMove {
  const named = (at: string): string => {
    const [real, name] = places
      .filter(([folder]) => folder !== null && insideFolder(at, folder))
      .sort((a, b) => b[0]!.length - a[0]!.length)[0] ?? [at, at]

    return `${name.replace(/\/$/, '')}${at.slice(real!.length)}`
  }

  return { ...move, from: named(move.from), to: named(move.to) }
}

export class ProjectMoves {
  constructor(private readonly options: ProjectMovesOptions) {}

  private async client(): Promise<Client | null> {
    const failure = await this.options.cluster.signInQuietly()

    return failure ? null : this.options.cluster.client
  }

  private step(client: Client, name: string, args: readonly string[], input?: Buffer) {
    return hpcFilesStep(client, name, args, { input, script: SCRIPT, timeoutMs: STEP_MS })
  }

  private async read(client: Client): Promise<null | ProjectMove[]> {
    const answer = await this.step(client, 'moves', [])

    return 'failure' in answer || !answer.lines.includes('done')
      ? null
      : answer.lines.filter(line => line.startsWith('move:')).flatMap(line => moveOf(line) ?? [])
  }

  /** The user said yes to a move. Answers once it runs, or is done. */
  async move(input: unknown): Promise<MoveResult> {
    const { from, project, to } = isRecord(input) ? input : {}
    const { location, path: file } = isRecord(from) ? from : {}
    const home = this.options.hermesHome
    const source = isRelative(file) ? placeOf(home, project, location) : null
    const target = source && placeOf(home, project, to)

    if (!source || !target || source.place.place !== 'hpc' || target.place.place !== 'hpc' || source.place.id === target.place.id) {
      return { status: 'bad_request' }
    }

    const asked = `${source.place.path.replace(/\/$/, '')}/${file as string}`
    const next = `${target.place.path.replace(/\/$/, '')}/${asked.split('/').pop()!}`
    const no = (why: MoveProblem): MoveResult => ({ status: 'problem', why })

    if (looksSecret(asked)) {
      return no('refused')
    }

    const client = await this.client()

    if (!client) {
      return no('not_connected')
    }

    const denied = this.options.deniedPaths()
    const folders = { workingDirectory: source.place.path, write: [source.place.path, target.place.path] }
    const here = await hpcResolve(client, 'nofollow', asked, folders, STEP_MS, denied)
    const there = await hpcResolve(client, 'nofollow', next, folders, STEP_MS, denied)

    if ('failure' in here || 'failure' in there) {
      return no('not_connected')
    }

    const [home1, home2] = here.placed

    if (!here.path || !there.path || !home1 || !home2) {
      return no('missing')
    }

    const isAthena = (at: string, root: string) => insideFolder(at, `${root}/${HPC_ATHENA_FOLDER}`)

    if (
      !insideFolder(here.path, home1) ||
      here.path === home1 ||
      !insideFolder(there.path, home2) ||
      // A folder is not moved into itself.
      insideFolder(there.path, here.path) ||
      isAthena(here.path, home1) ||
      isAthena(there.path, home2) ||
      [here.path, there.path].some(at => deniedFolderOf(at, here.denied))
    ) {
      return no('refused')
    }

    const id = createHash('sha256').update(here.path).digest('hex').slice(0, 16)

    const answer = await this.step(
      client,
      'move',
      [id, here.path, asked, there.path, next, home1, hpcTrashStamp(new Date()), ...here.denied],
      Buffer.from(SCRIPT, 'base64')
    )

    return this.started(client, answer, id, [
      [home1, source.place.path],
      [home2, target.place.path]
    ])
  }

  private async started(client: Client, answer: { failure: string } | HpcFilesAnswer, id: string, places: Named): Promise<MoveResult> {
    if ('failure' in answer) {
      return { status: 'problem', why: 'not_connected' }
    }

    if (answer.lines.includes('started') || answer.lines.includes('moved')) {
      const move = (await this.read(client))?.find(one => one.id === id)

      this.options.log?.('[athena] project files: a move on the HPC began')

      return move ? { move: asNamed(move, places), status: 'started' } : { status: 'problem', why: 'not_connected' }
    }

    return { status: 'problem', why: answer.lines.map(line => WORDS[line]).find(Boolean) ?? 'failed' }
  }

  /** The moves from and to the folders of a project. */
  async list(input: unknown): Promise<MovesResult> {
    const project = isRecord(input) && isId(input.project) ? projectPlaces(this.options.hermesHome, input.project) : null

    if (!project) {
      return { status: 'bad_request' }
    }

    const places = project.places.filter(place => place.place === 'hpc').map(place => place.path)
    const client = places.length > 0 ? await this.client() : null

    if (!client) {
      return places.length > 0 ? { status: 'not_connected' } : { moves: [], status: 'ok' }
    }

    const folders = { workingDirectory: places[0]!, write: places }
    const real = await hpcResolve(client, 'follow', places[0]!, folders, STEP_MS)
    const moves = await this.read(client)

    if ('failure' in real || !moves) {
      return { status: 'not_connected' }
    }

    const named = places.map((path, n) => [real.placed[n] ?? null, path] as const)

    return {
      moves: moves
        .filter(move => [move.from, move.to].every(at => real.write.some(root => insideFolder(at, root))))
        .map(move => asNamed(move, named)),
      status: 'ok'
    }
  }
}
