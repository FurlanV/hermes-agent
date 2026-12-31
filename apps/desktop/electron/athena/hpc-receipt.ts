// Athena HPC cluster (F39 slice 02): the receipt of a submission, on the cluster. The answer of `sbatch` can be lost on
// its way: the connection drops, the laptop closes, the app is killed. So each submission has a token main made and
// wrote down before (project-runs.ts), and the command that submits leaves a receipt under that token in the user's home:
//
//   ~/.athena/runs/<token>/        made first. Making a folder works once, so one token submits at most one job
//                          begun   the job's tag: the folder can be written to
//                          id      the job's id, written as soon as `sbatch` said it
//                          none    nothing was submitted, and nothing will be under this token
//
// - **One command** (`hpcReceiptCommand`) makes the folder, runs `sbatch` and writes the id. It runs in the chat's shell,
//   as `sbatch` alone did, in a subshell with the `SBATCH_*` variables removed. The job gets the environment and the
//   folder it always got: the command keeps nothing in a variable before `sbatch` runs, and changes no umask for it.
//   The programs it uses are the system's (`command -p`), whatever functions the agent defined.
// - **The folder is there already:** nothing is submitted, and the id in it is the answer.
// - **The folder or a file in it cannot be made** (no room, no right to write): nothing is submitted, and the answer has
//   the system's words.
// - **A hang-up does not stop it.** Once it began it goes on when the connection drops, so the id is written.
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
  /** `sbatch` and its arguments, each word quoted. */
  sbatch: string
  /** The job's comment. */
  tag: string
  token: string
  /** Development only (project-run-dev.ts): how long to wait between `sbatch` and the writing of the id. */
  waitSeconds?: number
}

/** The start of the command's last line; what it did follows. */
const answerMark = (token: string): string => `__ATHENA_RECEIPT_${token}__:`

/** The command that submits a job once, for the chat's shell. */
export function hpcReceiptCommand({ root, sbatch, tag, token, waitSeconds = 0 }: HpcReceiptCommand): string {
  if (!TOKEN.test(token) || !root.startsWith('/')) {
    throw new Error('not a receipt')
  }

  const say = (word: string): string => `builtin printf '\\n${answerMark(token)}%s\\n' "${word}"`

  // $1 the receipts' folder, $2 this receipt, $3 the tag, $4 what making the folder said. Not variables: the job would
  // get one the agent's shell exports.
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
    `__athena_said=$(exec ${sbatch} 2>&1)`,
    '__athena_code=$?',
    ...(waitSeconds > 0 ? [`command -p sleep ${Math.round(waitSeconds)}`] : []),
    'umask 077',
    // The last line that is a job's id: `<id>` or `<id>;<cluster>`.
    `__athena_id=$(builtin printf '%s\\n' "$__athena_said" | command -p sed -n ` +
      `'s/^[[:space:]]*\\([0-9][0-9]*\\)\\(;[^[:space:]]*\\)*[[:space:]]*$/\\1/p' | command -p tail -n 1)`,
    'if [ "$__athena_code" = 0 ] && [ -n "$__athena_id" ]; then',
    `  { builtin printf '%s\\n' "$__athena_id" >| "$2/id.new" && command -p mv -f -- "$2/id.new" "$2/id"; } 2>/dev/null`,
    `  builtin printf '%s\\n' "$__athena_said"; ${say('id $__athena_id')}; exit 0`,
    'fi',
    `builtin printf '%s\\n' "$__athena_said"`,
    // `sbatch` that was stopped, or did not hear from Slurm in time, may have submitted the job all the same.
    'case $__athena_code:$__athena_said in',
    `  0:* | 12[89]:* | 1[3-9]?:* | 2??:* | *'timed out'*) ${say('open')}; exit 1 ;;`,
    'esac',
    '{ : >| "$2/none"; } 2>/dev/null',
    `${say('failed')}; exit "$__athena_code")`
  ].join('\n')
}

/**
 * What the command did: `id`, the job's id (`again`: an earlier command of this token submitted it); `failed`: `sbatch`
 * refused the job; `no_receipt`: the receipt could not be made; `none`: a look said before that nothing was submitted;
 * `open`: the job may be in the queue, and its id is not known. Null: the command did not say.
 */
export type HpcReceiptAnswer =
  | { did: 'failed' | 'no_receipt' | 'none' | 'open'; text: string }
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

  return word === 'failed' || word === 'no_receipt' || word === 'none' || word === 'open' ? { did: word, text } : null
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
    `  rm -f -- "$p/begun" "$p/id" "$p/id.new" "$p/none"; rmdir -- "$p"`,
    'done'
  ].join('\n')

  await runScript(client, script, keep.filter(token => TOKEN.test(token)), timeoutMs)
}

/**
 * What a receipt says: the job's id; `none`: nothing was submitted, now or later; `open`: it has no id (`fresh`: it is so
 * new that the command may still be at it); `absent`: there is none, and the look could not leave its own.
 */
export type HpcReceipt = { id: string } | 'absent' | 'fresh' | 'none' | 'open'

/** Look for these receipts. `unreachable`: the connection went, or the home did not answer. */
export async function lookForHpcReceipts(
  client: Client,
  tokens: readonly string[],
  ask: { freshSeconds: number; timeoutMs: number }
): Promise<'unreachable' | ReadonlyMap<string, HpcReceipt>> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    'umask 077',
    // A home that is not there says nothing about its receipts.
    '[ -n "$HOME" ] && cd -- "$HOME" || exit 0',
    `d=$HOME/${HPC_RECEIPTS_ROOT}; mkdir -p -- "$d"; new=$1; shift`,
    // How old a folder is, by the cluster's clock: GNU's stat, else BSD's.
    'age() { echo $(($(date +%s) - $(stat -c %Y -- "$1" || stat -f %m -- "$1"))); }',
    'for t; do',
    `  if mkdir -- "$d/$t"; then : > "$d/$t/none"; echo ${mark}:$t:none`,
    `  elif [ -s "$d/$t/id" ]; then echo "${mark}:$t:$(cat -- "$d/$t/id")"`,
    `  elif [ -e "$d/$t/none" ]; then echo ${mark}:$t:none`,
    `  elif [ ! -d "$d/$t" ]; then echo ${mark}:$t:absent`,
    `  elif [ "$(age "$d/$t")" -lt "$new" ]; then echo ${mark}:$t:fresh`,
    `  else echo ${mark}:$t:open; fi`,
    'done'
  ].join('\n')

  const asked = tokens.filter(token => TOKEN.test(token))
  const result = await runScript(client, script, [String(Math.round(ask.freshSeconds)), ...asked], ask.timeoutMs)
  const lines = result && !result.timedOut ? marked(result, mark) : []

  // An answer that stops half way is none.
  if (lines.length < asked.length) {
    return 'unreachable'
  }

  return new Map(
    lines.map(line => {
      const [token = '', word = ''] = line.split(':')

      return [token, /^\d+$/.test(word) ? { id: word } : word === 'absent' || word === 'fresh' || word === 'none' ? word : 'open']
    })
  )
}
