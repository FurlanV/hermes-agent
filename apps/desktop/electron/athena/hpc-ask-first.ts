// Athena HPC cluster (F19 slice 24): the commands of `hpc_run` that ask the user first, and the `ask_first`
// operation of the local socket (hpc-socket.ts) that tells the plugin which they are.
//
// The agent's shell is free: a command the checker does not recognise runs with no card. A short list is
// destructive in a way the trash does not undo, so the user is asked before it runs:
//
// - `rm-recursive`: `rm` with `-r`, `-R` or `--recursive`;
// - `find-delete`: `find` with `-delete`;
// - `mv-bulk`: `mv` of more than one thing: two or more sources, or a source that is a pattern (`*`, `?`, `[`,
//   `{a,b}`);
// - `overwrite`: a redirection that empties its target before it writes (`>`, `>|`, `&>`), unless the target is
//   under `/dev/`. `>>` adds to a file and does not ask. The text does not say whether the file exists, so a
//   redirection to a new file asks too;
// - `write-outside`: a write the text shows going outside the write folders of the chat's session: the target of
//   a redirection (`>>` too), or what `cp`, `mv`, `rm`, `tee`, `ln`, `install`, `rsync`, `scp`, `truncate`,
//   `shred`, `unlink`, an editor, `sed -i`, `perl -i`, `dd of=`, `touch`, `mkdir` or `rmdir` is given to change,
//   when it is a path the text says in full (it starts with `/`, with no variable in it), outside every write
//   folder, and not under `/dev/`;
// - `admin:<program>`: a program the signed client config names in `hpc.ask_first_commands`
//   (hpc-cluster-config.ts), wherever one starts a part of a command line. The admin list only adds: nothing in a
//   config takes a kind off the list above.
//
// A command main refuses (hpc-deny-list.ts) is refused, not asked: the deny list is looked at first, so a program
// on both admin lists is refused.
//
// **Who decides, and who asks.** The lists and the matching are here, in main: the plugin holds neither. Before
// hermes runs an `hpc_run` call, the plugin's `pre_tool_call` hook asks main over the socket (`ask_first`) what
// the command is, and for a command of the list it answers hermes `approve`, which puts a card in front of the
// user (athena `athena_hpc/tools.py`). The card's rule key is `hpc:<kinds>`, the kinds of the command in order and
// joined by `+`, so "allow this session" on a card stops that kind of command, or that combination of kinds,
// asking again in that chat and no other.
//
// **What this is worth.** The card is hermes's, and main never hears of it. Main cannot tell a command the user
// accepted on a card from one that never had a card: `run` runs whatever is not on the deny list, and a request
// written straight to the socket runs with no card. Hermes itself runs the tool with no card under some settings
// (slice 06: `HERMES_YOLO_MODE`, which main takes out of the backend's environment in backend-approval-env.ts;
// `approvals.mode: off`; cron's approve mode). And the check reads text, with the reader of the deny list and its
// gaps: `$CMD -r dir`, a script, `xargs` fed from a file, `python -c "shutil.rmtree(…)"`, a relative path after
// `cd`, a file a program overwrites by itself. So the ask-first list guards against the model's mistakes. It is
// not a boundary: what must hold whatever a card did is the deny list and the folder checks of the file tool,
// which main enforces.
//
// The operation needs no sign-in and touches nothing on the cluster. A chat with no accepted session is answered
// `run`: its command will be answered `session_required` and nothing runs, so there is nothing to ask about.

import {
  HPC_MAX_DENIED_COMMANDS,
  HPC_PROGRAM_NAME,
  type HpcCommandWord,
  hpcWrittenWords,
  outsideWriteFolders,
  walkHpcCommand
} from './hpc-deny-list'
import { HPC_RUN_MAX_COMMAND_BYTES } from './hpc-run'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'

/** The most programs `hpc.ask_first_commands` may name (athena_schemas `HPC_MAX_ASK_FIRST_COMMANDS`). */
export const HPC_MAX_ASK_FIRST_COMMANDS = HPC_MAX_DENIED_COMMANDS

/** The kinds of command in the Desktop's code that ask first. An admin's program is `admin:<program>`. */
export const HPC_ASK_FIRST_KINDS = ['rm-recursive', 'find-delete', 'mv-bulk', 'overwrite', 'write-outside'] as const

export type HpcBuiltInAskKind = (typeof HPC_ASK_FIRST_KINDS)[number]

export type HpcAskKind = `admin:${string}` | HpcBuiltInAskKind

/** Programs that change the path they are given and are not on the deny list's table of writers. */
const MORE_WRITERS: readonly string[] = ['mkdir', 'rmdir', 'touch']

export interface HpcAskFirstOptions {
  /** `hpc.ask_first_commands` of the signed client config: more programs that ask first. */
  askFirst?: readonly string[]
  /**
   * The write folders of the chat's session: a write the text shows going outside them asks first. Null or left
   * out: there is no session to judge by, and that rule is off.
   */
  writeFolders?: null | readonly string[]
}

/** A file under `/dev/`: writing there (`/dev/null`, `/dev/stderr`) changes no file. */
const isDevice = (text: string): boolean => /^\/dev\//.test(text)

/** An option of a program, as opposed to a file it is given. */
const isOption = (word: HpcCommandWord): boolean => !word.quoted && word.text.startsWith('-') && word.text !== '-'

/** The arguments of a program that are not options; after `--` every one is a file. */
function files(args: readonly HpcCommandWord[]): HpcCommandWord[] {
  const end = args.findIndex(arg => !arg.quoted && arg.text === '--')
  const before = end < 0 ? args : args.slice(0, end)

  return [...before.filter(arg => !isOption(arg)), ...(end < 0 ? [] : args.slice(end + 1))]
}

/** The options of a program: its arguments that start with `-`, up to `--`. */
function options(args: readonly HpcCommandWord[]): string[] {
  const end = args.findIndex(arg => !arg.quoted && arg.text === '--')

  return (end < 0 ? args : args.slice(0, end)).filter(isOption).map(arg => arg.text)
}

/** Whether a word is a pattern a shell would turn into several names. */
const isPattern = (word: HpcCommandWord): boolean => !word.quoted && /[*?[]|\{[^}]*,[^}]*\}/.test(word.text)

/** Whether `rm` was told to go into folders. */
const rmRecursive = (args: readonly HpcCommandWord[]): boolean =>
  options(args).some(option => option === '--recursive' || (/^-[A-Za-z]+$/.test(option) && /[rR]/.test(option)))

/** Whether `mv` moves more than one thing. */
function mvBulk(args: readonly HpcCommandWord[]): boolean {
  const given = files(args)
  const said = options(args)
  // With `-t folder` every other file is a source; without it the last one is where they go.
  const targetNext = said.some(option => /^(-[A-Za-z]*t|--target-directory)$/.test(option))
  const targetInOption = said.some(option => option.startsWith('--target-directory='))
  const sources = targetNext ? given.slice(1) : targetInOption ? given : given.slice(0, -1)

  return sources.length > 1 || sources.some(isPattern)
}

/**
 * The kinds of ask-first command in `command`, each once, in the order of `HPC_ASK_FIRST_KINDS` and then the
 * admin's programs by name. Empty for a command that runs with no card. Pure: it reads the text.
 */
export function hpcAskFirstKinds(command: string, options: HpcAskFirstOptions = {}): HpcAskKind[] {
  // Only what is a program's name is taken from the admin's list, and never more than the schema allows.
  const admin = new Set(
    (options.askFirst ?? []).filter(name => HPC_PROGRAM_NAME.test(name)).slice(0, HPC_MAX_ASK_FIRST_COMMANDS)
  )

  const folders = options.writeFolders ?? null
  const found = new Set<HpcAskKind>()
  const outside = (text: string) => folders !== null && !isDevice(text) && outsideWriteFolders(text, folders)

  walkHpcCommand(command, {
    program: (name, args) => {
      if (admin.has(name)) {
        found.add(`admin:${name}`)
      }

      if (name === 'rm' && rmRecursive(args)) {
        found.add('rm-recursive')
      }

      if (name === 'find' && args.some(arg => !arg.quoted && arg.text === '-delete')) {
        found.add('find-delete')
      }

      if (name === 'mv' && mvBulk(args)) {
        found.add('mv-bulk')
      }

      const written = MORE_WRITERS.includes(name) ? files(args) : hpcWrittenWords(name, args)

      if (written.some(word => outside(word.text))) {
        found.add('write-outside')
      }
    },
    simple: simple => {
      if (simple.truncates.some(target => !isDevice(target.text))) {
        found.add('overwrite')
      }

      if (simple.writes.some(target => outside(target.text))) {
        found.add('write-outside')
      }
    }
  })

  const builtIn = HPC_ASK_FIRST_KINDS.filter(kind => found.has(kind))
  const named = [...found].filter(kind => kind.startsWith('admin:')).sort()

  return [...builtIn, ...(named as HpcAskKind[])]
}

/**
 * The `result` of an `ask_first` request:
 * - `ask`: the command is of these kinds, and the user is asked before it runs;
 * - `run`: nothing in it asks first (or the chat has no session, and nothing will run);
 * - `refused`: main will refuse it (`code`: the deny list's word). No card: `run` answers the refusal.
 */
export type HpcAskFirstResult =
  { code: string; status: 'refused' } | { kinds: HpcAskKind[]; status: 'ask' } | { status: 'run' }

export interface HpcAskFirstOpOptions {
  /** `hpc.ask_first_commands` as the signed client config says now: read for every request, so a sync takes effect. */
  askFirst: () => readonly string[]
  /**
   * Whether main refuses the command (hpc-deny-list.ts), asked without recording anything: the refusal is
   * recorded when `run` makes it.
   */
  refuses: (command: string, chat: null | string) => null | string
  /** The write folders of a chat's session, now; null when the chat has none. */
  writeFolders: (chat: null | string) => null | readonly string[]
}

const MAX_CHAT_LENGTH = 256
const DEADLINE_MS = 5000

/** The `ask_first` operation: `{ command, chat? }` → `HpcAskFirstResult`. */
export function hpcAskFirstOp(options: HpcAskFirstOpOptions): HpcSocketOp {
  return {
    deadlineMs: DEADLINE_MS,
    run: async args => {
      const { command } = args
      const chat = args.chat ?? null

      if (
        typeof command !== 'string' ||
        command.trim() === '' ||
        command.includes('\0') ||
        Buffer.byteLength(command) > HPC_RUN_MAX_COMMAND_BYTES ||
        !(chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) ||
        Object.keys(args).some(name => name !== 'command' && name !== 'chat')
      ) {
        throw new HpcSocketError('bad_request')
      }

      const named = typeof chat === 'string' && chat !== '' ? chat : null
      const code = options.refuses(command, named)

      if (code !== null) {
        return { code, status: 'refused' } satisfies HpcAskFirstResult
      }

      const folders = options.writeFolders(named)

      if (folders === null) {
        return { status: 'run' } satisfies HpcAskFirstResult
      }

      const kinds = hpcAskFirstKinds(command, { askFirst: options.askFirst(), writeFolders: folders })

      return (kinds.length > 0 ? { kinds, status: 'ask' } : { status: 'run' }) satisfies HpcAskFirstResult
    }
  }
}
