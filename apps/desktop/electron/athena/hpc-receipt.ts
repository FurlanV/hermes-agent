// Athena HPC cluster (F39 slice 02): the receipt of a submission, on the cluster. The answer of `sbatch` can be lost on
// its way: the connection drops, the laptop closes, the app is killed. So each submission has a token main made and
// wrote down before (project-runs.ts), and the command that submits leaves a receipt under that token in the user's home:
//
//   ~/.athena/runs/<token>/        made first. Making a folder works once, so one token submits at most one job
//                          begun   the job's tag: the folder can be written to
//                          id      the job's id, written as soon as `sbatch` said it
//                          none    nothing was submitted, and nothing will be under this token
//                          open    `sbatch` answered, and did not say whether the job is in the queue
//                          settled a folder, made by the first of two to decide: the command, that the job is there; or
//                                  the user, that nothing was submitted (`closeHpcReceipt`)
//                          late    the user was first, and `sbatch` got its job after that: the id, and what the
//                                  command did with it
//
// - **One command** (`hpcReceiptCommand`) makes the folder, runs `sbatch` and writes the id. It runs in a clean bash of
//   main's own (hpc-job-environment.ts); or in the chat's shell, as `sbatch` alone did, where Slurm's own programs were
//   not found: in a subshell with the `SBATCH_*` variables removed. The job gets the environment and the folder it
//   always got: the command keeps nothing in a variable before `sbatch` runs, and changes no umask for it.
//   The programs it uses are the system's (`command -p`), whatever functions the agent defined.
// - **The folder is there already:** nothing is submitted, and the id in it is the answer.
// - **The folder or a file in it cannot be made** (no room, no right to write): nothing is submitted, and the answer has
//   the system's words.
// - **A hang-up does not stop it.** Once it began it goes on when the connection drops, so the id is written; and what
//   became of the submission is written before a word of it is said.
// - **Only a refusal that is known** (`HPC_SBATCH_REFUSALS`) means that nothing was submitted. Slurm can take a job and
//   lose the connection before it says so: every other error of `sbatch`'s leaves it open.
// - **The script is the one main read.** The command reads it once, compares its SHA-256, and gives `sbatch` those same
//   bytes on its input, never the path: whoever changes the file meanwhile changes nothing. `sbatch` then has no name to
//   call the job by, so main says the script's own (hpc-job-commands.ts).
// - **The user said that nothing was submitted while `sbatch` still tried** (it tries for minutes by itself): the
//   command finds that when it has its job's id, cancels the job at once and writes down what it did.
// - **Looking** (`lookForHpcReceipts`) is main's own step. No folder means that nothing was submitted; the look then makes
//   the folder itself, with `none` in it. A submission that was still on its way finds it and submits nothing, so "not
//   submitted" stays true.
// - **Where it is** (`openHpcReceipts`) is the home the login gives, asked by main once for each connection: the chat's
//   shell may have another `HOME`, and the look must find the same folder.
// - **Old receipts** (90 days) are removed after a submission, once for each connection: only folders in
//   `~/.athena/runs` whose name is a token, only the files named above, and the folder only when it is then empty.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { shellQuote } from './hpc-exec'
import { marked, runScript } from './hpc-queue'

/** In the user's home on the cluster. */
export const HPC_RECEIPTS_ROOT = '.athena/runs'

/** A receipt is removed after this many days. */
export const HPC_RECEIPT_DAYS = 90

/** The name of a receipt: the token of its run. */
const TOKEN = /^[0-9a-f]{16}$/
const TOKEN_GLOB = '[0-9a-f]'.repeat(16)

/** The longest text of the system's that is passed on. */
const MAX_WORDS = 500

export interface HpcReceiptCommand {
  /** The full path of the receipts' folder, as `openHpcReceipts` answered it. */
  root: string
  /** `sbatch` and its arguments but the script, which it gets on its input; each word quoted. */
  sbatch: string
  /** The full path of `scancel` (default: by its name). */
  scancel?: string
  /** The script as main read it: another one is not submitted. */
  script: { path: string; sha256: string }
  /** The job's comment. */
  tag: string
  token: string
  /** Development only (project-run-dev.ts): how long to wait between `sbatch` and the writing of the id. */
  waitSeconds?: number
}

/**
 * What Slurm says when it did not take a job, a piece of each text (its `slurm_errno.c` and `sbatch.c`, 20 to 24). Never
 * one that may come after the controller took it: "Zero Bytes were transmitted or received", "Message receive failure",
 * "Unable to contact slurm controller (receive failure)", a time that ran out, "Unspecified error".
 */
export const HPC_SBATCH_REFUSALS: readonly string[] = Object.freeze([
  // Who, and where.
  'Invalid account',
  'nvalid partition name',
  'No partition specified',
  'ccess/permission denied',
  "User's group not permitted",
  'Access denied to requested',
  'Invalid user id',
  'Invalid group id',
  'Invalid qos',
  'Invalid wckey',
  'violates accounting/QOS policy',
  'Requested partition configuration not available',
  'Required partition not available',
  'Requested nodes not in this partition',
  'Requested reservation is invalid',
  // What it asks for.
  'More processors requested than permitted',
  'Requested node configuration is not available',
  'Requested nodes are busy',
  'Required node not available',
  'Invalid node name',
  'Invalid node count',
  'Node count specification invalid',
  'Job size specification',
  'CPU count specification invalid',
  'CPU count per node can not be satisfied',
  'Task count specification invalid',
  'Memory required by task is not available',
  'emory specification',
  'Requested time limit is invalid',
  'Invalid generic resource',
  'Invalid Trackable RESource',
  'Invalid job array specification',
  'Invalid feature specification',
  'Invalid license',
  'Licenses unavailable',
  'Job dependency problem',
  'dependency specification',
  'Immediate execution impossible',
  'Unable to create job record',
  'Pathname of a file, directory or other parameter too long',
  'Job script not specified',
  // `sbatch`'s own words, before it asks Slurm; and a controller that was not reached.
  'Unable to open file',
  'invalid option',
  'unrecognized option',
  'nvalid --',
  'nvalid time limit specification',
  'Invalid numeric value',
  'This does not look like a batch script',
  'Batch script is empty',
  'Batch script contains',
  'Unable to contact slurm controller (connect failure)'
])

/** The start of the command's last line; what it did follows. */
const answerMark = (token: string): string => `__ATHENA_RECEIPT_${token}__:`

/** The SHA-256 of what is on the input, whichever program the system has for it. */
const HASH = '{ command -p sha256sum || command -p shasum -a 256; } 2>/dev/null'

/**
 * The words of a `case` that ends with 0 when a script is still the one main read: its SHA-256 now, and the pattern of the
 * one it had. No answer, as for a file that is gone, is another script.
 */
export const hpcScriptSame = ({ path, sha256 }: HpcReceiptCommand['script']): string =>
  `case "$(${HASH} < ${shellQuote(path)})" in ${sha256}*)`

/**
 * The same, and `sbatch` gets the bytes that were compared. `read` is a word: the whole script and one letter more, as a
 * shell drops the last line ends of what it reads. The other two are for the numbered argument it was put in: not a
 * variable, which an agent's shell could export to the job.
 */
export const hpcScriptOnce = {
  into: (at: number, sbatch: string): string => `builtin printf '%s' "\${${at}%/}" | exec ${sbatch}`,
  read: (path: string): string => `"$(command -p cat -- ${shellQuote(path)} 2>/dev/null; builtin printf /)"`,
  same: (at: number, sha256: string): string => `case "$(builtin printf '%s' "\${${at}%/}" | ${HASH})" in ${sha256}*)`
}

const saysAnswer = (token: string, word: string): string => `builtin printf '\\n${answerMark(token)}%s\\n' "${word}"`

/** Says that nothing was submitted, for what runs before the command and cannot go on. The words come before it. */
export const hpcReceiptFailed = (token: string): string => saysAnswer(token, 'failed')

/** The command that submits a job once, for the chat's shell, or for main's own part of a command (F39 slice 05). */
export function hpcReceiptCommand(command: HpcReceiptCommand): string {
  const { root, sbatch, scancel = 'scancel', script, tag, token, waitSeconds = 0 } = command

  if (!TOKEN.test(token) || !root.startsWith('/') || !/^[0-9a-f]{64}$/.test(script.sha256)) {
    throw new Error('not a receipt')
  }

  const say = (word: string): string => saysAnswer(token, word)
  const write = (file: string, text: string): string => `{ builtin printf '%s' "${text}" >| "$2/${file}"; } 2>/dev/null`

  // $1 the receipts' folder, $2 this receipt, $3 the tag, $4 what making the folder said, then the script. Not
  // variables: the job would get one the agent's shell exports.
  return [
    '(unset $(compgen -A export SBATCH_)',
    `builtin trap '' HUP`,
    `builtin set -- ${shellQuote(root)} ${shellQuote(`${root}/${token}`)} ${shellQuote(tag)}`,
    `[ -d "$1" ] || (umask 077; command -p mkdir -p -- "$1") || { ${say('no_receipt')}; exit 1; }`,
    `builtin set -- "$1" "$2" "$3" "$(umask 077; command -p mkdir -- "$2" 2>&1 && builtin echo made)"`,
    'if [ "$4" != made ]; then',
    `  if [ -s "$2/id" ]; then ${say('again $(command -p cat -- "$2/id")')}; exit 0; fi`,
    `  if [ -e "$2/none" ]; then ${say('none')}; exit 1; fi`,
    `  if [ -d "$2" ]; then ${say('open')}; exit 1; fi`,
    `  builtin printf '%s\\n' "$4"; ${say('no_receipt')}; exit 1`,
    'fi',
    `if ! (umask 077; builtin printf '%s\\n' "$3" >| "$2/begun") || [ "$(command -p cat -- "$2/begun")" != "$3" ]; then`,
    `  command -p rm -f -- "$2/begun"; command -p rmdir -- "$2"; ${say('no_receipt')}; exit 1`,
    'fi',
    `builtin set -- "$1" "$2" "$3" ${hpcScriptOnce.read(script.path)}`,
    `${hpcScriptOnce.same(4, script.sha256)} ;; *) ${write('none', '')}; ${say('changed')}; exit 1 ;; esac`,
    `__athena_said=$({ ${hpcScriptOnce.into(4, sbatch)}; } 2>&1)`,
    '__athena_code=$?',
    ...(waitSeconds > 0 ? [`command -p sleep ${Math.round(waitSeconds)}`] : []),
    'umask 077',
    // The last line that is a job's id: `<id>` or `<id>;<cluster>`.
    `__athena_id=$(builtin printf '%s\\n' "$__athena_said" | command -p sed -n ` +
      `'s/^[[:space:]]*\\([0-9][0-9]*\\)\\(;[^[:space:]]*\\)*[[:space:]]*$/\\1/p' | command -p tail -n 1)`,
    'if [ "$__athena_code" = 0 ] && [ -n "$__athena_id" ]; then',
    `  { builtin printf '%s\\n' "$__athena_id" >| "$2/id.new"; } 2>/dev/null`,
    // Making a folder works once: whoever makes this one decides. It was there: the user said that nothing was submitted.
    `  if ! command -p mkdir -- "$2/settled" 2>/dev/null && [ -d "$2/settled" ]; then`,
    `    __athena_did=left; (exec ${shellQuote(scancel)} -- "$__athena_id") >/dev/null 2>&1 && __athena_did=cancelled`,
    `    ${write('late', '$__athena_id $__athena_did')}; command -p rm -f -- "$2/id.new"; ${say('none')}; exit 1`,
    '  fi',
    '  command -p mv -f -- "$2/id.new" "$2/id" 2>/dev/null',
    `  builtin printf '%s\\n' "$__athena_said"; ${say('id $__athena_id')}; exit 0`,
    'fi',
    '__athena_did=open',
    'case $__athena_code:$__athena_said in',
    // `sbatch` was stopped, said no id, or had tried before with no answer: the job may be there all the same.
    `  0:* | 12[89]:* | 1[3-9]?:* | 2??:* | *'temporarily unable'* | *'not responding'*) ;;`,
    // There is no `sbatch`.
    `  12[67]:*'exec: '*) __athena_did=none ;;`,
    // Slurm's last word is what counts, not what a warning said before it.
    `  *) case \${__athena_said##*'submission failed: '} in`,
    `    ${HPC_SBATCH_REFUSALS.map(words => `*${shellQuote(words)}*`).join('|')}) __athena_did=none ;;`,
    '  esac ;;',
    'esac',
    '{ : >| "$2/$__athena_did"; } 2>/dev/null',
    `builtin printf '%s\\n' "$__athena_said"`,
    `if [ "$__athena_did" = open ]; then ${say('open')}; exit 1; fi`,
    `${say('failed')}; exit "$__athena_code")`
  ].join('\n')
}

/**
 * What the command did: `id`, the job's id (`again`: an earlier command of this token submitted it); `failed`: `sbatch`
 * refused the job; `changed`: the script is not the one main read, and was not submitted; `no_receipt`: the receipt
 * could not be made; `none`: a look, or the user, said before that nothing was submitted (`sbatch` got its job all the
 * same: it was cancelled, and the look says so); `open`: the job may be in the queue, and its id is not known. Null: the
 * command did not say.
 */
export type HpcReceiptAnswer =
  | { did: 'changed' | 'failed' | 'no_receipt' | 'none' | 'open'; text: string }
  | { did: 'id'; id: string; text: string }
  | null

export function readHpcReceiptAnswer(output: string, token: string): HpcReceiptAnswer {
  const at = output.lastIndexOf(answerMark(token))

  if (at < 0) {
    return null
  }

  const text = output.slice(0, at)
  const [word = '', id = ''] = output.slice(at + answerMark(token).length).trim().split(/\s+/)

  if (word === 'id' || word === 'again') {
    return /^\d+$/.test(id) ? { did: 'id', id, text } : { did: 'open', text }
  }

  return word === 'changed' || word === 'failed' || word === 'no_receipt' || word === 'none' || word === 'open'
    ? { did: word, text }
    : null
}

const words = (lines: readonly string[]): string => lines.join('\n').trim().slice(0, MAX_WORDS)

/**
 * The full path of the receipts' folder, made when it is not there; or why there is none, in the system's words;
 * `unreachable`: the connection went.
 */
export async function openHpcReceipts(
  client: Client,
  timeoutMs: number
): Promise<'unreachable' | { refused: string } | { root: string }> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    'umask 077',
    `d=$HOME/${HPC_RECEIPTS_ROOT}`,
    `if m=$( { cd -- "$HOME" && mkdir -p -- "$d" && [ -w "$d" ] || echo "$d cannot be written to"; } 2>&1 ) && [ -z "$m" ]; then`,
    `  echo "${mark}:root:$d"`,
    `else printf '%s\\n' "$m" | sed 's/^/${mark}:said:/'; fi`
  ].join('\n')

  const result = await runScript(client, script, [], timeoutMs)

  if (result?.timedOut) {
    return { refused: 'The home folder did not answer in time.' }
  }

  const lines = result ? marked(result, mark) : []
  const root = lines.find(line => line.startsWith('root:'))?.slice(5)

  if (root?.startsWith('/')) {
    return { root }
  }

  const said = lines.filter(line => line.startsWith('said:')).map(line => line.slice(5))

  return said.length > 0 ? { refused: words(said) } : 'unreachable'
}

/** Remove the receipts of long ago, except those of `keep`. Whatever goes wrong with it is nobody's problem. */
export async function removeOldHpcReceipts(client: Client, keep: readonly string[], timeoutMs: number): Promise<void> {
  const script = [
    `cd -- "$HOME/${HPC_RECEIPTS_ROOT}" || exit 0`,
    `find . -mindepth 1 -maxdepth 1 -type d -name '${TOKEN_GLOB}' -mtime +${HPC_RECEIPT_DAYS} | while IFS= read -r p; do`,
    `  case " $* " in *" \${p#./} "*) continue ;; esac`,
    `  for f in begun id id.new late none open; do rm -f -- "$p/$f"; done`,
    `  [ ! -d "$p/settled" ] || rmdir -- "$p/settled"; rmdir -- "$p"`,
    'done'
  ].join('\n')

  await runScript(client, script, keep.filter(token => TOKEN.test(token)), timeoutMs)
}

/**
 * The user says that nothing was submitted for this token. `closed`: that is written down, and a command that still gets
 * a job cancels it; an id: the command was first, and that is its job; or why it could not be written, in the system's
 * words.
 */
export async function closeHpcReceipt(
  client: Client,
  token: string,
  timeoutMs: number
): Promise<'closed' | 'unreachable' | { id: string } | { refused: string }> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    'umask 077',
    '[ -n "$HOME" ] && cd -- "$HOME" || exit 0',
    `d=$HOME/${HPC_RECEIPTS_ROOT}/$1; mkdir -p -- "$d"`,
    `id() { for f; do [ ! -s "$d/$f" ] || { echo "${mark}:id:$(cat -- "$d/$f")"; exit 0; }; done; }`,
    `said() { printf '%s\\n' "$1" | sed 's/^/${mark}:said:/'; exit 0; }`,
    `[ ! -e "$d/none" ] || { echo ${mark}:closed; exit 0; }`,
    'id id',
    'if m=$(mkdir -- "$d/settled" 2>&1); then mine=1; elif [ -d "$d/settled" ]; then mine=; id id id.new; else said "$m"; fi',
    `if m=$( { : > "$d/none"; } 2>&1 ); then echo ${mark}:closed; else [ -z "$mine" ] || rmdir -- "$d/settled"; said "$m"; fi`
  ].join('\n')

  const result = TOKEN.test(token) ? await runScript(client, script, [token], timeoutMs) : null
  const lines = result && !result.timedOut ? marked(result, mark) : []
  const id = /^id:(\d+)$/.exec(lines[0] ?? '')?.[1]

  if (id) {
    return { id }
  }

  const refused = lines.filter(line => line.startsWith('said:')).map(line => line.slice(5))

  return lines[0] === 'closed' ? 'closed' : refused.length > 0 ? { refused: words(refused) } : 'unreachable'
}

/** How much longer a command that said nothing yet may be at it than one whose `sbatch` answered: it tries again itself. */
const AT_IT = 3

/**
 * What a receipt says: the job's id; `none`: nothing was submitted, now or later; `late`: the same, but `sbatch` got this
 * job after the user had said so, and the command cancelled it or could not; `open`: it has no id (`fresh`: it is so new
 * that the command, or Slurm, may still be at it); `absent`: there is none, and the look could not leave its own.
 */
export type HpcReceipt = { cancelled: boolean; late: string } | { id: string } | 'absent' | 'fresh' | 'none' | 'open'

/** Look for these receipts. `unreachable`: the connection went, or the home did not answer. */
export async function lookForHpcReceipts(
  client: Client,
  tokens: readonly string[],
  /** `freshSeconds`: how long after its answer `sbatch`'s job may still show; a command with none may be at it longer. */
  ask: { freshSeconds: number; timeoutMs: number }
): Promise<'unreachable' | ReadonlyMap<string, HpcReceipt>> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    'umask 077',
    // A home that is not there says nothing about its receipts.
    '[ -n "$HOME" ] && cd -- "$HOME" || exit 0',
    `d=$HOME/${HPC_RECEIPTS_ROOT}; mkdir -p -- "$d"; new=$1; long=$2; shift 2`,
    // How old a file is, by the cluster's clock: GNU's stat, else BSD's.
    'age() { echo $(($(date +%s) - $(stat -c %Y -- "$1" || stat -f %m -- "$1"))); }',
    'for t; do',
    `  if mkdir -- "$d/$t"; then : > "$d/$t/none"; echo ${mark}:$t:none`,
    `  elif [ -s "$d/$t/late" ]; then echo "${mark}:$t:late $(cat -- "$d/$t/late")"`,
    `  elif [ -s "$d/$t/id" ]; then echo "${mark}:$t:$(cat -- "$d/$t/id")"`,
    `  elif [ -e "$d/$t/none" ]; then echo ${mark}:$t:none`,
    // The command decided, and was stopped before it gave the id its name.
    `  elif [ -d "$d/$t/settled" ] && [ -s "$d/$t/id.new" ]; then echo "${mark}:$t:$(cat -- "$d/$t/id.new")"`,
    `  elif [ ! -d "$d/$t" ]; then echo ${mark}:$t:absent`,
    `  elif [ -e "$d/$t/open" ]; then [ "$(age "$d/$t/open")" -lt "$new" ] && echo ${mark}:$t:fresh || echo ${mark}:$t:open`,
    `  elif [ "$(age "$d/$t")" -lt "$long" ]; then echo ${mark}:$t:fresh`,
    `  else echo ${mark}:$t:open; fi`,
    'done'
  ].join('\n')

  const asked = tokens.filter(token => TOKEN.test(token))
  const fresh = [ask.freshSeconds, ask.freshSeconds * AT_IT].map(seconds => String(Math.round(seconds)))
  const result = await runScript(client, script, [...fresh, ...asked], ask.timeoutMs)
  const lines = result && !result.timedOut ? marked(result, mark) : []

  // An answer that stops half way is none.
  if (lines.length < asked.length) {
    return 'unreachable'
  }

  return new Map(
    lines.map((line): [string, HpcReceipt] => {
      const [token = '', word = ''] = line.split(':')
      const late = /^late (\d+) (cancelled|left)$/.exec(word)

      if (late) {
        return [token, { cancelled: late[2] === 'cancelled', late: late[1]! }]
      }

      return [token, /^\d+$/.test(word) ? { id: word } : word === 'absent' || word === 'fresh' || word === 'none' ? word : 'open']
    })
  )
}
