// Athena's Project section (F39 slice 13): the user's own git on the HPC, for Pull (project-git.ts). Each question to git is
// one command on the login node, over the connection the cluster has, with the words and the answer in base64. Where
// `timeout` is there, git also ends by itself. What it answers comes back once it ended, so a lost connection does not stop
// git while it writes files: it finishes.
//
// Git and the shell around it run as Slurm's programs do (hpc-slurm-programs.ts): git is the system's own, by its full
// path, and what the account's start files set does not reach it. The agent writes to that account. The user's own
// `~/.gitconfig` and `~/.ssh` count, as they do for them in a terminal.

import type { Client } from 'ssh2'

import { hpcFilesStep, hpcNodeScript, lineValue, pathValue } from './hpc-files-node'
import { findHpcPrograms, type HpcOwnPrograms, type HpcSlurmTrust } from './hpc-slurm-programs'
import { type GitHost, type GitRun, PINS, QUIET } from './project-git'
import type { AtPath } from './project-git-put-back'

const STEPS = String.raw`
# What is at the path $1 of the copy, in $k, with its folder in $p. Each of its folders has to be a real one: no link is
# followed. Only words of the shell, because there can be many files.
at() {
  p=; r=$1; k=blocked
  case /$1/ in *//* | */./* | */../* | */.[Gg][Ii][Tt]/*) return ;; esac
  while :; do
    case $r in */*) ;; *) break ;; esac
    p=$p${'$'}{r%%/*}; r=${'$'}{r#*/}
    [ -L "./$p" ] && return
    [ -d "./$p" ] || { [ -e "./$p" ] || k=nothing; return; }
    p=$p/
  done
  if [ -L "./$1" ]; then k=link; elif [ -d "./$1" ]; then k=folder; elif [ -f "./$1" ]; then k=file
  elif [ -e "./$1" ]; then k=other; else k=nothing; fi
}
case $S in
git)
  # $1 the folder, $2 git, $3 seconds, $4 how many settings of the environment, these, then git's words.
  cd -- "$(d "$1")" 2>/dev/null || { out missing; exit 0; }
  g=$(d "$2"); t=$(d "$3"); n=$(d "$4"); shift 4
  while [ "$n" -gt 0 ]; do export "$(d "$1")"; shift; n=$((n - 1)); done
  k=$#
  while [ "$k" -gt 0 ]; do set -- "$@" "$(d "$1")"; shift; k=$((k - 1)); done
  if command -v timeout >/dev/null 2>&1; then set -- timeout -k 10 "$t" "$g" "$@"; else set -- "$g" "$@"; fi
  w=$(mktemp -d) || { out failed; exit 0; }
  trap 'rm -rf -- "$w"' EXIT
  "$@" >"$w/o" 2>"$w/e" </dev/null; c=$?
  out payload; base64 < "$w/o"; out end
  out "said:$(tail -c 8192 "$w/e" | base64 | tr -d '\n')"
  out "code:$c"
  ;;
temp)
  t=$TMPDIR; [ -d "$t" ] || t=/tmp
  t=$(mktemp -d "$t/athena-git-XXXXXXXX") && out "temp:$(e "$t")"
  out done
  ;;
drop)
  t=$(d "$1")
  case $t in */athena-git-????????) [ -d "$t" ] && [ ! -L "$t" ] && [ -O "$t" ] && rm -rf -- "$t" ;; esac
  out done
  ;;
carry)
  [ -f "$(d "$1")" ] && cp -- "$(d "$1")" "$(d "$2")" 2>/dev/null && out carried
  out done
  ;;
there)
  cd -- "$(d "$1")" 2>/dev/null && there "$(d "$2")" && out there
  out done
  ;;
free)
  out "free:$(df -Pk -- "$(d "$1")" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  out done
  ;;
look)
  # $1 the folder. The input: names, one on each line, and the answers are in their order.
  cd -- "$(d "$1")" 2>/dev/null || exit 0
  while IFS= read -r f; do
    at "$f"
    if [ "$k" = link ]; then out "at:link:$(e "$(readlink -- "./$f")")"; else out "at:$k"; fi
  done
  out done
  ;;
remove | removeempty)
  # $1 the folder. The input: names, one on each line. It is done in the folder of each, once that is the one it was.
  cd -- "$(d "$1")" 2>/dev/null || exit 0
  top=$(pwd -P)
  while IFS= read -r f; do
    at "$f"
    case $S:$k in remove:file | remove:link | removeempty:folder) ;; *) continue ;; esac
    (
      cd -P -- "./$p" 2>/dev/null && [ "$(pwd -P)/" = "$top/$p" ] || exit
      if [ "$S" = remove ]; then rm -f -- "./$r"; else rmdir -- "./$r"; fi
    ) 2>/dev/null
  done
  out done
  ;;
begins)
  # $1 the folder, $2 git, $3 a file, $4 the version it may be the beginning of, $5... settings of the environment.
  cd -- "$(d "$1")" 2>/dev/null || exit 0
  g=$(d "$2"); f=$(d "$3"); v=$(d "$4"); shift 4
  for x; do export "$(d "$x")"; done
  at "$f"; [ "$k" = file ] || exit 0
  n=$(wc -c < "./$f" | tr -d ' ')
  "$g" ${PINS.map(pin => `'${pin}'`).join(' ')} cat-file --filters "--path=$f" "$v" 2>/dev/null </dev/null | head -c "$n" | cmp -s - "./$f" && out begins
  out done
  ;;
unlock)
  cd -- "$(d "$1")" 2>/dev/null || exit 0
  f=$(d "$2")
  case $f in */index.lock) [ -f "$f" ] && [ ! -L "$f" ] && rm -f -- "$f" ;; esac
  out done
  ;;
esac
`

const SCRIPT = hpcNodeScript(STEPS)

const ASK_MS = 30_000

/** How long a look at all files of a repository may take, or taking them back. */
const EACH_MS = 5 * 60_000

/** Room for the names of all files of a repository. */
const MAX_ANSWER_BYTES = 64 * 1024 * 1024

/** What `timeout` answers for a program it stopped. */
const STOPPED = [124, 137]

/** What git gets of the system's profile: some clusters reach the internet through a proxy only. */
const VARIABLES = ['PATH', 'LD_LIBRARY_PATH', 'http_proxy', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY']

const settings = (more: Readonly<Record<string, string>>): string[] =>
  Object.entries({ ...QUIET, ...more }).map(([name, value]) => `${name}=${value}`)

/** What the step `look` says of one path. */
function placeAt(said: string): AtPath {
  if (said.startsWith('link:')) {
    const link = pathValue(said.slice('link:'.length))

    return link === null ? 'other' : { link }
  }

  return (['blocked', 'file', 'folder', 'nothing'] as const).find(word => word === said) ?? 'other'
}

const known = new WeakMap<Client, Promise<HpcOwnPrograms | null>>()

/** Git's place on the cluster, found once for each connection. */
async function ownGit(client: Client, trust?: HpcSlurmTrust): Promise<HpcOwnPrograms | null> {
  const asked = known.get(client) ?? findHpcPrograms(client, ['git'], VARIABLES, trust)

  known.set(client, asked)

  const found = await asked

  if (!found) {
    known.delete(client)
  }

  return found
}

/**
 * The copy of a repository in a folder of the cluster. `folder`: where it really is, as the login node said. A word: the
 * cluster did not answer, or has no git that others cannot change.
 */
export async function gitOnHpc(client: Client, folder: string, trust?: HpcSlurmTrust): Promise<'no_git' | 'not_connected' | GitHost> {
  const own = await ownGit(client, trust)
  const git = own?.programs.git

  if (!own || !git) {
    return own ? 'no_git' : 'not_connected'
  }

  const step = (name: string, args: readonly string[], timeoutMs = ASK_MS, input?: Buffer) =>
    hpcFilesStep(client, name, args, { environment: own.environment, input, maxBytes: MAX_ANSWER_BYTES, script: SCRIPT, timeoutMs })

  const said = async (name: string, args: readonly string[]): Promise<string[]> => {
    const answer = await step(name, args)

    return 'failure' in answer ? [] : answer.lines
  }

  /** A step that has a list of names as its input: there can be too many for a command line. */
  const each = async (name: string, files: readonly string[]): Promise<null | string[]> => {
    const answer = await step(name, [folder], EACH_MS, Buffer.from(files.map(file => `${file}\n`).join('')))

    return 'failure' in answer || !answer.lines.includes('done') ? null : answer.lines
  }

  return {
    begins: async (file, version) =>
      (await said('begins', [folder, git, file, version, ...settings({ GIT_LFS_SKIP_SMUDGE: '1' })])).includes('begins'),
    carry: async (from, to) => (await said('carry', [from, to])).includes('carried'),
    drop: async own => void (await said('drop', [own])),
    folder,
    free: async () => {
      const kilobytes = (await said('free', [folder])).map(line => /^free:(\d+)$/.exec(line)?.[1]).find(Boolean)

      return kilobytes === undefined ? null : Number(kilobytes) * 1024
    },
    isThere: async file => (await said('there', [folder, file])).includes('there'),
    look: async files => {
      const found = (await each('look', files))?.filter(line => line.startsWith('at:')).map(line => placeAt(line.slice('at:'.length)))

      return found?.length === files.length ? found : null
    },
    remove: async files => void (await each('remove', files)),
    removeEmpty: async folders => void (await each('removeempty', folders)),
    run: async (args, { env = {}, timeoutMs = ASK_MS } = {}): Promise<GitRun> => {
      const set = settings(env)
      const seconds = String(Math.ceil(timeoutMs / 1000))
      // Git ends first where it can, and has the time to clear up.
      const answer = await step('git', [folder, git, seconds, String(set.length), ...set, ...args], timeoutMs + 15_000)
      const none = { code: null, stderr: '', stdout: '' }

      if ('failure' in answer) {
        // Git ends by itself before this. One that did not may still be at work.
        return { ...none, stopped: 'connection_lost' }
      }

      const code = Number(lineValue(answer, 'code') ?? NaN)

      if (!Number.isSafeInteger(code)) {
        // The answer was cut short, or the folder is gone.
        return { ...none, stopped: answer.lines.length > 0 ? null : 'connection_lost' }
      }

      return {
        code,
        stderr: Buffer.from(lineValue(answer, 'said') ?? '', 'base64').toString('utf8'),
        stdout: answer.payload?.toString('utf8') ?? '',
        stopped: STOPPED.includes(code) ? 'timed_out' : null
      }
    },
    temp: async () => {
      const line = (await said('temp', [])).find(one => one.startsWith('temp:'))

      return (line && pathValue(line.slice('temp:'.length))) || null
    },
    unlock: async lock => void (await said('unlock', [folder, lock]))
  }
}
