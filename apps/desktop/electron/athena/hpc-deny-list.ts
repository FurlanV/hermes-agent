// Athena HPC cluster (F19 slices 21, 22 and 25): the commands main refuses to run on the cluster for the agent.
//
// The agent's shell is free: a command the checker does not recognise runs. A short list is refused before
// anything is sent to the login node, because it reaches other people or the cluster itself:
//
// - `sudo` and `su` (`denied_program`);
// - `sbatch`, `srun` and `salloc` (`use_hpc_submit`, slice 27): a job is submitted with `hpc_submit`, which shows the
//   user what the job asks for first (hpc-jobs.ts). Main's own `sbatch` for an approved job is not checked here;
//   only the agent's commands and a session's environment setup are;
// - `snakemake`, and `nextflow run`, unless they only look (`use_hpc_submit`, slice 28): a workflow manager submits
//   jobs of its own, so a run is started with `hpc_submit`'s workflow form and its dialog. A dry run (`snakemake -n`,
//   `nextflow run -preview`), a listing, a lint, a graph, `--unlock`, `--version` and `--help` run, and so do the other
//   `nextflow` commands (`log`, `clean`, `pull`, `config`, …). Main's own start of an approved run is checked with
//   these two allowed (`HpcDenyOptions.workflow`);
// - another user named in `scancel`, `scontrol` or `squeue` (`other_user`): `-u`/`--user` with a name that is not
//   the signed-in user's, and for `scontrol` also `--uid` and a `user=`, `users=`, `userid=` or `uid=` argument.
//   The user's own name, `$USER`, `$LOGNAME`, `$(whoami)` and `$(id -un)` are the user. A name the text does not
//   say (another variable, a number) is not recognised, so it runs;
// - a write to a shell startup file, `HPC_SHELL_CONFIG_FILES` (`shell_config_write`): a redirection to one, and
//   the programs that change a file they are given (`tee`, `sed -i`, `perl -i`, `cp`, `mv`, `ln`, `install`,
//   `rsync`, `scp` to one, `rm`, `unlink`, `truncate`, `shred`, `dd of=`, and the editors). Reading one (`cat`,
//   `grep`, `source`, `cp` from one) runs;
// - `chmod`, `chown` or `setfacl` on a path outside the session's write folders (`outside_write_folders`, slice
//   22). Only a path the text says in full is judged: one that starts with `/`, with its `.` and `..` worked out
//   as text. A relative path is taken to be where the shell is, which main does not know: after `cd /elsewhere`,
//   `chmod 600 file` runs. So do `~/…`, `$HOME/…` and any path with a variable, and a path inside a write folder
//   that is a link to somewhere else. Before a session is accepted there are no folders to judge by (and nothing
//   runs anyway);
// - a command whose text names a folder the signed client config keeps the agent out of (`denied_path`, slice 25,
//   `hpc.denied_paths`): the folder, or a path under it, written out in a word of the command (an argument, the
//   program's own path, an assignment, an option's value), in the target of a redirection either way, or in a
//   here document or here string. Doubled `/` and `/./` are read as a shell reads them, and `..` is worked out in
//   a word that is a full path. It is the text that is judged, to read as much as to write. So these run: a
//   relative path after `cd` to the folder above, a path put together from a variable (`$D/patients`), a pattern
//   that finds the folder (`/hpf/pat*`), a link that leads there, a name that is encoded or read from a file, and
//   a command on a folder above (`ls -R /hpf`). And a command that only mentions the path (`echo "see
//   /hpf/patients"`) is refused. The file tool's check is on the resolved path and has none of these gaps
//   (hpc-files.ts).
//
// The list is here, in the Desktop's code, so changing it takes a build. An admin adds programs to it without one:
// `hpc.denied_commands` of the signed client config (hpc-cluster-config.ts), program names only, refused wherever
// one starts a part of a command line (`denied_by_admin`). The admin list only adds: nothing in a config is read
// as taking an entry off the list above.
//
// **What this is worth.** The check reads the command's text. It finds a program where a shell would start one:
// at the start, after `;`, `&&`, `||`, `|`, `&` and a new line, inside `$( )`, backticks, `( )`, `{ }` and
// `<( )`, after an assignment (`A=1 cmd`) and a shell keyword (`if`, `then`, `do`, `!`), behind the programs that
// only start another (`HPC_WRAPPER_PROGRAMS`: `env`, `nohup`, `time`, `nice`, `xargs`, `exec`, `command`,
// `builtin`, `timeout`, `stdbuf`, `setsid`, `ionice`), after `find -exec`, with a folder before it
// (`/usr/bin/sudo`), in quotes (`'sudo'`, `\sudo`), in the string of `bash -c`, `sh -c` and `eval`, and in a here
// document or here string given to a shell. It does not run anything, so it cannot follow a variable
// (`$CMD ls`), an alias or a function, a script written a moment ago, a command piped into a shell
// (`echo … | bash`), a command given to `ssh`, `srun`, `parallel`, `watch` or `tmux`, or a file a program opens by
// itself (`python -c 'open(".bashrc", "w")'`, `conda init`). It stops mistakes, the agent's own and those a text
// it read talked it into; it is not a sandbox, and the settings page says so.
//
// Pure: no I/O, no Electron. hpc-run.ts asks `hpcCommandCheck` for every command before it runs, and
// hpc-agent-session.ts for a session's environment setup.
//
// The reader is shared (slice 24): `walkHpcCommand` hands every program the reader finds, and every simple command
// with its redirections, to a visitor. hpc-ask-first.ts decides with it which commands ask the user first, so the
// two lists read a command the same way and miss the same things.

import type { HpcCommandCheck } from './hpc-run'

/** Refused whatever their arguments: they act as another user, or as the administrator. */
export const HPC_DENIED_PROGRAMS: readonly string[] = ['sudo', 'su']

/**
 * Refused whatever their arguments (slice 27): they ask the cluster for resources, which the user approves first in
 * the job dialog that `hpc_submit` opens.
 */
export const HPC_SUBMIT_PROGRAMS: readonly string[] = ['sbatch', 'srun', 'salloc']

/** Workflow managers, which submit jobs of their own (slice 28): a run goes through `hpc_submit` too. */
export const HPC_WORKFLOW_PROGRAMS: readonly string[] = ['snakemake', 'nextflow']

/** What `snakemake` may be given and only look: a dry run (`-n`, also in a cluster such as `-np`), a listing, a graph. */
const SNAKEMAKE_LOOKS =
  /^(-[A-Za-z]*n[A-Za-z]*|--dry-?run|--dry_run|--list|--list-rules|--list-target-rules|-l|--lint|--summary|-S|--detailed-summary|-D|--dag|--rulegraph|--filegraph|--unlock|--version|-v|--help|-h)$/

/** nextflow's commands: `run` and `kuberun` start a run, the others look or tidy. */
const NEXTFLOW_COMMANDS = new Set([
  'clean',
  'clone',
  'config',
  'console',
  'drop',
  'fs',
  'help',
  'info',
  'inspect',
  'kuberun',
  'lint',
  'list',
  'log',
  'node',
  'plugin',
  'pull',
  'run',
  'secrets',
  'self-update',
  'view'
])

/** Whether a workflow manager's words start a run: `snakemake` that does more than look, `nextflow run` with no `-preview`. */
function startsWorkflow(name: string, args: readonly Word[]): boolean {
  if (name === 'snakemake') {
    return !args.some(arg => SNAKEMAKE_LOOKS.test(arg.text))
  }

  // The first word that is one of nextflow's commands: an option's value (`-log x.log`) is not one.
  const sub = args.find(arg => NEXTFLOW_COMMANDS.has(arg.text))

  return (sub?.text === 'run' || sub?.text === 'kuberun') && !args.some(arg => arg.text === '-preview')
}

/** Refused when they name a user who is not the signed-in one. */
export const HPC_OWN_USER_PROGRAMS: readonly string[] = ['scancel', 'scontrol', 'squeue']

/** The shell startup files no command of the agent's writes to, in whatever folder. */
export const HPC_SHELL_CONFIG_FILES: readonly string[] = [
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.bash_logout',
  '.bash_aliases',
  '.profile',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.zlogout',
  '.cshrc',
  '.tcshrc',
  '.login',
  '.logout',
  '.kshrc'
]

/**
 * The programs that only start another one: the program after them is checked too. `valued` are their options that
 * take the next word, `positional` the words before the program that are theirs (the duration of `timeout`).
 */
export const HPC_WRAPPER_PROGRAMS: Readonly<Record<string, { positional?: number; valued: readonly string[] }>> = {
  builtin: { valued: [] },
  command: { valued: [] },
  env: { valued: ['-u', '-C'] },
  exec: { valued: ['-a'] },
  ionice: { valued: ['-c', '-n'] },
  nice: { valued: ['-n'] },
  nohup: { valued: [] },
  setsid: { valued: [] },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  time: { valued: ['-o', '-f'] },
  timeout: { positional: 1, valued: ['-s', '-k'] },
  xargs: { valued: ['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a'] }
}

/** A program name as `hpc.denied_commands` may hold one (athena_schemas `ProgramName`). */
export const HPC_PROGRAM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,63}$/

/** The most programs `hpc.denied_commands` may name (athena_schemas `HPC_MAX_DENIED_COMMANDS`). */
export const HPC_MAX_DENIED_COMMANDS = 64

/**
 * The rule a command was refused under:
 * - `denied_program`: `sudo` or `su`;
 * - `denied_by_admin`: a program of `hpc.denied_commands`;
 * - `other_user`: `scancel`, `scontrol` or `squeue` naming another user;
 * - `shell_config_write`: a write to a shell startup file;
 * - `outside_write_folders`: `chmod`, `chown` or `setfacl` on a path outside the session's write folders;
 * - `denied_path`: the command's text names a folder of `hpc.denied_paths`;
 * - `use_hpc_submit`: `sbatch`, `srun` or `salloc`, which go through `hpc_submit`.
 */
export type HpcRefusalCode =
  | 'denied_by_admin'
  | 'denied_path'
  | 'denied_program'
  | 'other_user'
  | 'outside_write_folders'
  | 'shell_config_write'
  | 'use_hpc_submit'

/** Refused on a path outside the session's write folders: they change who may reach a file. */
export const HPC_PERMISSION_PROGRAMS: readonly string[] = ['chmod', 'chown', 'setfacl']

export interface HpcCommandRefusal {
  code: HpcRefusalCode
  /** The program that was refused; null for a redirection of a command that names none. */
  program: null | string
  /**
   * What the rule is about, from the lists here or the admin's: the program again, the shell startup file, or the
   * denied folder as the config names it. Never an argument.
   */
  subject: string
}

export interface HpcDenyOptions {
  /** `hpc.denied_commands` of the signed client config: more programs to refuse. */
  denied?: readonly string[]
  /** `hpc.denied_paths` of the signed client config: a command that names one of these folders is refused. */
  deniedPaths?: readonly string[]
  /** The signed-in HPC user: the one `scancel`, `scontrol` and `squeue` may name. */
  username: null | string
  /**
   * Main's own start of a workflow run the user approved (slice 28): `snakemake` and `nextflow run` are let through.
   * `sbatch`, `srun` and `salloc` are not: a run that holds one goes to `hpc_submit`'s script form.
   */
  workflow?: boolean
  /**
   * The write folders of the chat's session (the working directory among them): `chmod`, `chown` and `setfacl`
   * are refused on a path outside them. Null or left out: there is no session to judge by, and the rule is off.
   */
  writeFolders?: null | readonly string[]
}

// ── Reading the command's text ──────────────────────────────────────────────

/** A word of a command, with its quotes taken off. What a shell would put in (`$X`, `$(…)`) is kept as written. */
export interface HpcCommandWord {
  /** Whether any part of it was quoted or escaped: a quoted `if` is a program's name, not a keyword. */
  quoted: boolean
  text: string
}

type Word = HpcCommandWord

/** One simple command: what a shell would start as one program. */
export interface HpcSimpleCommand {
  /** The bodies of the here documents it is given. */
  heredocs: string[]
  /** The files its redirections read from. */
  reads: Word[]
  /** The here strings it is given (`<<<`). */
  strings: string[]
  /** The files its redirections empty before they write (`>`, `>|`, `&>`): among `writes`. */
  truncates: Word[]
  words: Word[]
  /** The files its redirections write to. */
  writes: Word[]
}

type Simple = HpcSimpleCommand

/** What `walkHpcCommand` tells of a command as it reads it. */
export interface HpcCommandVisitor {
  /** A program the reader found where a shell would start one, with its arguments. Also the one behind a wrapper. */
  program?: (name: string, args: readonly HpcCommandWord[]) => void
  /** A simple command, with its redirections. */
  simple?: (simple: HpcSimpleCommand) => void
}

/** How deep a command inside a command is still read: `bash -c "bash -c '…'"`, `$( $( … ) )`. */
const MAX_DEPTH = 12

const REDIRECTIONS = ['<<<', '<<-', '<<', '<>', '<&', '>>', '>|', '>&', '<', '>'] as const

const WRITING = new Set<string>(['<>', '>', '>&', '>>', '>|', '&>', '&>>'])

const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t' || char === '\r'

/** The characters that end a word when they are not quoted. */
const ENDS_WORD = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>'])

const ARRAY_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=$/

/** The index of the `)` that closes a `(` opened just before `from`; the text's length when nothing closes it. */
function closingParen(text: string, from: number): number {
  let depth = 1

  for (let at = from; at < text.length; at++) {
    const char = text[at]

    if (char === '\\') {
      at++
    } else if (char === "'") {
      const end = text.indexOf("'", at + 1)
      at = end < 0 ? text.length : end
    } else if (char === '"') {
      for (at++; at < text.length && text[at] !== '"'; at++) {
        if (text[at] === '\\') {
          at++
        }
      }
    } else if (char === '(') {
      depth++
    } else if (char === ')') {
      depth--

      if (depth === 0) {
        return at
      }
    }
  }

  return text.length
}

/** The index of the `}` that closes a `${` opened just before `from`. */
function closingBrace(text: string, from: number): number {
  let depth = 1

  for (let at = from; at < text.length; at++) {
    const char = text[at]

    if (char === '\\') {
      at++
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--

      if (depth === 0) {
        return at
      }
    }
  }

  return text.length
}

/** The index of the backtick that closes one opened just before `from`. */
function closingBacktick(text: string, from: number): number {
  for (let at = from; at < text.length; at++) {
    if (text[at] === '\\') {
      at++
    } else if (text[at] === '`') {
      return at
    }
  }

  return text.length
}

const fresh = (): Simple => ({ heredocs: [], reads: [], strings: [], truncates: [], words: [], writes: [] })

/**
 * Read `text` as a shell would split it, and add every simple command in it to `out`: its own, and those of the
 * commands inside it (`$( )`, backticks, `<( )`). Not a shell: it knows quoting, the operators between commands,
 * redirections and here documents, and nothing of what a shell would put in.
 */
function scan(text: string, depth: number, out: Simple[]): void {
  let at = 0
  let current = fresh()
  /** The `(` that are open: a `)` beyond them closes a `case` pattern, which is no command. */
  let open = 0
  const heredocs: { delimiter: string; owner: Simple; tabs: boolean }[] = []

  const inside = (inner: string) => {
    if (depth < MAX_DEPTH) {
      scan(inner, depth + 1, out)
    }
  }

  const end = () => {
    if (current.words.length > 0 || current.writes.length > 0 || current.reads.length > 0) {
      out.push(current)
    }

    current = fresh()
  }

  /** A `$` at `at`: what follows it is copied as written, and a command inside it is read. */
  const dollar = (word: Word, quotedAlready: boolean): void => {
    const next = text[at + 1]

    if (next === '(') {
      const close = closingParen(text, at + 2)
      const inner = text.slice(at + 2, close)

      // `$(( … ))` is arithmetic.
      if (!inner.startsWith('(')) {
        inside(inner)
      }

      word.text += text.slice(at, close + 1)
      at = close + 1
    } else if (next === '{') {
      const close = closingBrace(text, at + 2)

      word.text += text.slice(at, close + 1)
      at = close + 1
    } else if (next === "'" && !quotedAlready) {
      // $'…': a quoted string with backslash escapes.
      word.quoted = true

      for (at += 2; at < text.length && text[at] !== "'"; at++) {
        if (text[at] === '\\' && at + 1 < text.length) {
          at++
        }

        word.text += text[at]
      }

      at++
    } else {
      word.text += '$'
      at++
    }
  }

  const backtick = (word: Word): void => {
    const close = closingBacktick(text, at + 1)

    inside(text.slice(at + 1, close).replace(/\\([`\\$])/g, '$1'))
    word.text += text.slice(at, close + 1)
    at = close + 1
  }

  /** The word that starts at `at`; null when none does. */
  const readWord = (): null | Word => {
    const word: Word = { quoted: false, text: '' }
    const start = at

    while (at < text.length) {
      const char = text[at]!

      if (char === '(' && ARRAY_ASSIGNMENT.test(word.text) && !word.quoted) {
        // `name=( … )`: an array's values are not commands.
        at = closingParen(text, at + 1) + 1
        word.text += '()'
      } else if (ENDS_WORD.has(char)) {
        break
      } else if (char === '\\') {
        // A backslash before a new line joins two lines; before anything else it quotes it.
        if (text[at + 1] !== '\n') {
          word.quoted = true
          word.text += text[at + 1] ?? ''
        }

        at += 2
      } else if (char === "'") {
        const close = text.indexOf("'", at + 1)
        const stop = close < 0 ? text.length : close

        word.quoted = true
        word.text += text.slice(at + 1, stop)
        at = stop + 1
      } else if (char === '"') {
        word.quoted = true
        at++

        while (at < text.length && text[at] !== '"') {
          const quoted = text[at]!

          if (quoted === '\\' && '"\\$`\n'.includes(text[at + 1] ?? ' ')) {
            word.text += text[at + 1] === '\n' ? '' : text[at + 1]
            at += 2
          } else if (quoted === '$') {
            dollar(word, true)
          } else if (quoted === '`') {
            backtick(word)
          } else {
            word.text += quoted
            at++
          }
        }

        at++
      } else if (char === '$') {
        dollar(word, false)
      } else if (char === '`') {
        backtick(word)
      } else {
        word.text += char
        at++
      }
    }

    return at > start ? word : null
  }

  const skipBlanks = () => {
    while (isBlank(text[at])) {
      at++
    }
  }

  /** A redirection whose operator was just read: its target is the next word. */
  const redirect = (operator: string): void => {
    skipBlanks()

    const target = readWord()

    if (!target) {
      return
    }

    if (operator === '<<' || operator === '<<-') {
      heredocs.push({ delimiter: target.text, owner: current, tabs: operator === '<<-' })
    } else if (operator === '<<<') {
      current.strings.push(target.text)
    } else if (WRITING.has(operator) && !(operator === '>&' && /^(\d+|-)$/.test(target.text))) {
      current.writes.push(target)

      if (operator !== '>>' && operator !== '&>>' && operator !== '<>') {
        current.truncates.push(target)
      }
    } else if (operator === '<') {
      current.reads.push(target)
    }
  }

  /** The bodies of the here documents that were opened on the line that just ended. */
  const readHeredocs = (): void => {
    for (const heredoc of heredocs.splice(0)) {
      const lines: string[] = []

      while (at < text.length) {
        const newline = text.indexOf('\n', at)
        const line = text.slice(at, newline < 0 ? text.length : newline)

        at = newline < 0 ? text.length : newline + 1

        if ((heredoc.tabs ? line.replace(/^\t+/, '') : line) === heredoc.delimiter) {
          break
        }

        lines.push(line)
      }

      heredoc.owner.heredocs.push(lines.join('\n'))
    }
  }

  while (at < text.length) {
    const char = text[at]!

    if (isBlank(char)) {
      at++
    } else if (char === '\n') {
      at++
      end()
      readHeredocs()
    } else if (char === '#') {
      // A comment, to the end of the line.
      const newline = text.indexOf('\n', at)

      at = newline < 0 ? text.length : newline
    } else if (char === ';' || char === '|') {
      // `;`, `;;`, `;&`, `|`, `||`, `|&`: what follows starts a command.
      while (text[at] === char || (at > 0 && text[at] === '&' && text[at - 1] === char)) {
        at++
      }

      end()
    } else if (char === '&') {
      if (text[at + 1] === '>') {
        const operator = text[at + 2] === '>' ? '&>>' : '&>'

        at += operator.length
        redirect(operator)
      } else {
        at += text[at + 1] === '&' ? 2 : 1
        end()
      }
    } else if (char === '(') {
      at++
      open++
      end()
    } else if (char === ')') {
      at++

      if (open > 0) {
        open--
        end()
      } else {
        // `pattern)` of a `case`: the words before it were never a command.
        current = fresh()
      }
    } else if ((char === '<' || char === '>') && text[at + 1] === '(') {
      // `<( … )` and `>( … )`: a command, and to the command around it a file name.
      const close = closingParen(text, at + 2)

      inside(text.slice(at + 2, close))
      current.words.push({ quoted: true, text: text.slice(at, close + 1) })
      at = close + 1
    } else if (char === '<' || char === '>') {
      const operator = REDIRECTIONS.find(candidate => text.startsWith(candidate, at))!

      at += operator.length
      redirect(operator)
    } else {
      const word = readWord()

      if (!word) {
        at++
      } else if (!word.quoted && /^\d+$/.test(word.text) && (text[at] === '<' || text[at] === '>')) {
        // `2>file`: the number names the redirection's stream.
      } else {
        current.words.push(word)
      }
    }
  }

  end()
  readHeredocs()
}

// ── The rules ───────────────────────────────────────────────────────────────

/** Words a shell reads before a command without their being one. */
const KEYWORDS = new Set([
  '!',
  '{',
  '}',
  'coproc',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'fi',
  'if',
  'then',
  'until',
  'while'
])

/** Words that open something whose next words are not a command (`for x in a b`, `case x in`). */
const NOT_A_COMMAND = new Set(['case', 'for', 'function', 'select'])

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/

const SHELLS = new Set(['bash', 'dash', 'ksh', 'sh', 'zsh'])

/** The programs that change the file they are given: which of their arguments are written to. */
const WRITERS: Readonly<Record<string, 'any' | 'last'>> = {
  cp: 'last',
  ed: 'any',
  emacs: 'any',
  ex: 'any',
  install: 'last',
  ln: 'last',
  mv: 'any',
  nano: 'any',
  nvim: 'any',
  rm: 'any',
  rsync: 'last',
  scp: 'last',
  shred: 'any',
  tee: 'any',
  truncate: 'any',
  unlink: 'any',
  vi: 'any',
  vim: 'any'
}

/** How a command line may say "the signed-in user" without the name. */
const SELF = new Set([
  '$USER',
  '${USER}',
  '$LOGNAME',
  '${LOGNAME}',
  '$(whoami)',
  '`whoami`',
  '$(id -un)',
  '`id -un`',
  '$(id -u -n)',
  '$(id --user --name)'
])

/** The last part of a path: the program's own name, the file's own name. */
const baseName = (text: string): string => text.slice(text.lastIndexOf('/') + 1)

/** The shell startup file a word names; null when it names none. */
function shellConfigFile(word: Word): null | string {
  const name = baseName(word.text.replace(/\/+$/, ''))

  return HPC_SHELL_CONFIG_FILES.includes(name) ? name : null
}

/** Whether a user the command names is someone else. A name the text does not say is not known to be. */
function otherUser(value: string, username: null | string): boolean {
  return value.split(',').some(name => {
    const given = name.trim()

    return given !== '' && given !== username && !SELF.has(given) && !/[$`]/.test(given) && !/^\d+$/.test(given)
  })
}

/** The users an option of `scancel`, `scontrol` or `squeue` names: `-u name`, `-uname`, `--user name`, `--user=name`. */
function namedUsers(args: readonly Word[], long: readonly string[]): string[] {
  const users: string[] = []

  args.forEach((arg, index) => {
    const text = arg.text
    const next = args[index + 1]?.text

    if (text === '-u' || long.includes(text)) {
      if (next !== undefined) {
        users.push(next)
      }
    } else if (/^-u./.test(text)) {
      users.push(text.slice(2))
    } else {
      const option = long.find(name => text.startsWith(`${name}=`))

      if (option) {
        users.push(text.slice(option.length + 1))
      }
    }
  })

  return users
}

interface Context {
  denied: ReadonlySet<string>
  deniedPaths: readonly string[]
  depth: number
  username: null | string
  /** Told of what the reader finds (`walkHpcCommand`). */
  visit?: HpcCommandVisitor
  /** Whether a workflow manager may start a run: main's own start of a run the user approved (slice 28). */
  workflow?: boolean
  writeFolders: null | readonly string[]
}

/** The options of `setfacl` that take the next word: an ACL, or a file of them. */
const SETFACL_VALUED = /^(-[A-Za-z]*[mxMX]|--modify|--remove|--modify-file|--remove-file|--set|--set-file)$/

/** The words of `chmod`, `chown` or `setfacl` that name what is changed. */
function permissionTargets(name: string, args: readonly Word[]): readonly Word[] {
  const targets: Word[] = []
  let options = true
  // `chmod` and `chown` say the mode or the owner first, unless they copy it from a file (`--reference`).
  let first = name !== 'setfacl' && !args.some(arg => !arg.quoted && arg.text.startsWith('--reference'))

  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!

    if (options && !arg.quoted && arg.text.startsWith('-') && arg.text !== '-') {
      if (name === 'chmod' && /^-[rwxXst]+(,.*)?$/.test(arg.text)) {
        // `chmod -x file`: a mode that takes permissions away, not an option.
        first = false
      } else if (arg.text === '--') {
        options = false
      } else if (name === 'setfacl' && SETFACL_VALUED.test(arg.text)) {
        at += 1
      }

      continue
    }

    if (first) {
      first = false

      continue
    }

    targets.push(arg)
  }

  return targets
}

/**
 * Whether a path the text says in full is outside every write folder. A path the text does not say in full
 * (relative, `~`, a variable, a command's output) is not known to be.
 */
export function outsideWriteFolders(text: string, folders: readonly string[]): boolean {
  if (!text.startsWith('/') || /[$`]/.test(text)) {
    return false
  }

  // Up to the first pattern character the text is the path; from there on it is whatever the pattern finds.
  const pattern = text.search(/[*?[{]/)
  const literal = pattern < 0 ? text : text.slice(0, text.lastIndexOf('/', pattern) + 1)
  const parts: string[] = []

  for (const part of literal.split('/')) {
    if (part === '..') {
      parts.pop()
    } else if (part !== '' && part !== '.') {
      parts.push(part)
    }
  }

  const path = `/${parts.join('/')}`
  const within = (inner: string, outer: string) => outer === '/' || inner === outer || inner.startsWith(`${outer}/`)

  // A pattern may also find something inside a write folder below where it starts: then it is not known to be out.
  return !folders.some(folder => within(path, folder) || (pattern >= 0 && within(folder, path)))
}

/** A full path with its `.` and `..` worked out as text, and doubled `/` taken as one. */
function tidyPath(text: string): string {
  const parts: string[] = []

  for (const part of text.split('/')) {
    if (part === '..') {
      parts.pop()
    } else if (part !== '' && part !== '.') {
      parts.push(part)
    }
  }

  return `/${parts.join('/')}`
}

/** What may stand before a denied folder in a word without the two being one longer path (`$D/…`, `~/…`, `x/…`). */
const BEFORE_PATH = /[A-Za-z0-9_.~/})*?\]-]/

/** What may stand after a denied folder in a word and make it another name (`/hpf/patients2`). */
const IN_NAME = /[A-Za-z0-9_.-]/

/**
 * The denied folder a piece of a command's text names: the folder itself or a path under it, written out. Null
 * when it names none, which is also the answer for a path the text does not say in full.
 */
function namedDeniedPath(text: string, denied: readonly string[]): null | string {
  if (denied.length === 0 || !text.includes('/')) {
    return null
  }

  // As a shell reads a path: `//` is `/`, and `/./` is nothing.
  const read = [text.replace(/\/(\.?\/)+/g, '/')]

  // A word that is a full path, said in full: its `..` are worked out too.
  if (text.startsWith('/') && text.includes('..') && !/[$`\s]/.test(text)) {
    read.push(tidyPath(text))
  }

  for (const candidate of read) {
    for (const folder of denied) {
      for (let at = candidate.indexOf(folder); at >= 0; at = candidate.indexOf(folder, at + 1)) {
        const before = candidate[at - 1]
        const after = candidate[at + folder.length]

        if ((before === undefined || !BEFORE_PATH.test(before)) && (after === undefined || !IN_NAME.test(after))) {
          return folder
        }
      }
    }
  }

  return null
}

/** The denied folder one simple command names, in a word, a redirection, a here document or a here string. */
function deniedPathOf(simple: Simple, denied: readonly string[]): null | string {
  if (denied.length === 0) {
    return null
  }

  const texts = [
    ...[...simple.words, ...simple.writes, ...simple.reads].map(word => word.text),
    ...simple.strings,
    ...simple.heredocs
  ]

  for (const text of texts) {
    const folder = namedDeniedPath(text, denied)

    if (folder) {
      return folder
    }
  }

  return null
}

/**
 * The arguments of a program that it writes to, for the programs that change a file they are given (`WRITERS`,
 * `sed -i`, `perl -i`, `dd of=`). Empty for any other program.
 */
export function hpcWrittenWords(name: string, args: readonly HpcCommandWord[]): readonly HpcCommandWord[] {
  const files = args.filter(arg => arg.quoted || !arg.text.startsWith('-'))

  if (name in WRITERS) {
    return WRITERS[name] === 'any' ? files : files.slice(-1)
  }

  if (name === 'sed' && args.some(arg => /^(-[A-Za-z]*i|--in-place)/.test(arg.text))) {
    return files
  }

  if (name === 'perl' && args.some(arg => /^-[A-Za-z0]*i/.test(arg.text))) {
    return files
  }

  if (name === 'dd') {
    return args.filter(arg => arg.text.startsWith('of=')).map(arg => ({ quoted: arg.quoted, text: arg.text.slice(3) }))
  }

  return []
}

/** What is wrong with one program and its arguments, by the rules; null when nothing is. */
function programRefusal(name: string, args: readonly Word[], context: Context): HpcCommandRefusal | null {
  if (HPC_DENIED_PROGRAMS.includes(name)) {
    return { code: 'denied_program', program: name, subject: name }
  }

  if (context.denied.has(name)) {
    return { code: 'denied_by_admin', program: name, subject: name }
  }

  if (HPC_SUBMIT_PROGRAMS.includes(name)) {
    return { code: 'use_hpc_submit', program: name, subject: name }
  }

  if (HPC_WORKFLOW_PROGRAMS.includes(name) && !context.workflow && startsWorkflow(name, args)) {
    return { code: 'use_hpc_submit', program: name, subject: name }
  }

  if (HPC_OWN_USER_PROGRAMS.includes(name)) {
    const users = namedUsers(args, name === 'scontrol' ? ['--uid', '--user'] : ['--user'])

    if (name === 'scontrol') {
      for (const arg of args) {
        const named = /^(?:user|users|userid|uid)=(.*)$/i.exec(arg.text)

        if (named) {
          users.push(named[1]!)
        }
      }
    }

    if (users.some(user => otherUser(user, context.username))) {
      return { code: 'other_user', program: name, subject: name }
    }
  }

  if (
    HPC_PERMISSION_PROGRAMS.includes(name) &&
    context.writeFolders &&
    permissionTargets(name, args).some(target => outsideWriteFolders(target.text, context.writeFolders!))
  ) {
    return { code: 'outside_write_folders', program: name, subject: name }
  }

  for (const file of hpcWrittenWords(name, args)) {
    const config = shellConfigFile(file)

    if (config) {
      return { code: 'shell_config_write', program: name, subject: config }
    }
  }

  return null
}

/** The words of a wrapper program that are its own: what is left starts the program it runs. */
function afterWrapper(name: string, args: readonly Word[]): readonly Word[] {
  const wrapper = HPC_WRAPPER_PROGRAMS[name]!
  let at = 0

  while (at < args.length && args[at]!.text.startsWith('-') && !args[at]!.quoted) {
    const option = args[at]!.text

    at += wrapper.valued.includes(option) ? 2 : 1

    if (option === '--') {
      break
    }
  }

  // `env A=1 program`: the assignments are skipped where the program is looked for (`wordsRefusal`).
  return args.slice(at + (wrapper.positional ?? 0))
}

/** The first refusal among the programs a simple command starts: its own, and the one behind each wrapper. */
function wordsRefusal(given: readonly Word[], simple: Simple | null, context: Context): HpcCommandRefusal | null {
  let words = given

  // Each turn takes at least one word off.
  while (words.length > 0) {
    const head = words[0]!

    if (!head.quoted && (KEYWORDS.has(head.text) || ASSIGNMENT.test(head.text))) {
      words = words.slice(1)

      continue
    }

    if (!head.quoted && NOT_A_COMMAND.has(head.text)) {
      return null
    }

    const name = baseName(head.text)
    const args = words.slice(1)

    context.visit?.program?.(name, args)

    // A walk applies no rule: it reads on to the end of the command.
    const refusal = context.visit ? null : programRefusal(name, args, context)

    if (refusal) {
      return refusal
    }

    if (name === 'command' && args.some(arg => /^-[A-Za-z]*[vV]/.test(arg.text))) {
      // `command -v sudo` asks where a program is. It starts none.
      return null
    }

    if (name in HPC_WRAPPER_PROGRAMS) {
      words = afterWrapper(name, args)

      continue
    }

    if (name === 'eval') {
      return textRefusal(args.map(arg => arg.text).join(' '), context)
    }

    if (SHELLS.has(name)) {
      const flag = args.findIndex(arg => !arg.quoted && /^-[A-Za-z]*c[A-Za-z]*$/.test(arg.text))
      const script = flag < 0 ? undefined : args[flag + 1]

      // `bash -c '…'` runs its string; without one a shell runs what it is given to read.
      const texts = script ? [script.text] : [...(simple?.heredocs ?? []), ...(simple?.strings ?? [])]

      for (const text of texts) {
        const inner = textRefusal(text, context)

        if (inner) {
          return inner
        }
      }

      return null
    }

    if (name === 'find') {
      // `find … -exec program … ;` starts the program for each file.
      for (let at = 0; at < args.length; at++) {
        if (/^-(exec|execdir|ok|okdir)$/.test(args[at]!.text)) {
          const stop = args.findIndex((arg, index) => index > at && (arg.text === ';' || arg.text === '+'))
          const inner = wordsRefusal(args.slice(at + 1, stop < 0 ? undefined : stop), null, context)

          if (inner) {
            return inner
          }
        }
      }
    }

    return null
  }

  return null
}

/** The first refusal in a command's text; null when the rules have nothing against it. */
function textRefusal(text: string, context: Context): HpcCommandRefusal | null {
  if (context.depth >= MAX_DEPTH) {
    return null
  }

  const inner = { ...context, depth: context.depth + 1 }
  const commands: Simple[] = []

  scan(text, 0, commands)

  for (const simple of commands) {
    context.visit?.simple?.(simple)

    const refusal = wordsRefusal(simple.words, simple, inner)

    if (refusal) {
      return refusal
    }

    if (context.visit) {
      continue
    }

    const first = simple.words.find(word => !ASSIGNMENT.test(word.text) && !KEYWORDS.has(word.text))
    const program = first ? baseName(first.text) : null

    for (const target of simple.writes) {
      const config = shellConfigFile(target)

      if (config) {
        return { code: 'shell_config_write', program, subject: config }
      }
    }

    const folder = deniedPathOf(simple, context.deniedPaths)

    if (folder) {
      return { code: 'denied_path', program, subject: folder }
    }
  }

  return null
}

/**
 * Whether main refuses to run `command` on the cluster, and under which rule; null when it runs. A text the reader
 * cannot make sense of runs: the rules are for what they recognise.
 */
export function checkHpcCommand(command: string, options: HpcDenyOptions): HpcCommandRefusal | null {
  // Only what is a program's name is taken from the admin's list, and never more than the schema allows.
  const denied = new Set(
    (options.denied ?? []).filter(name => HPC_PROGRAM_NAME.test(name)).slice(0, HPC_MAX_DENIED_COMMANDS)
  )

  try {
    return textRefusal(command, {
      denied,
      deniedPaths: options.deniedPaths ?? [],
      depth: 0,
      username: options.username,
      workflow: options.workflow === true,
      writeFolders: options.writeFolders ?? null
    })
  } catch {
    return null
  }
}

/**
 * Read `command` as the rules do and tell `visitor` of every program and every simple command in it: wherever a
 * shell would start a program (see the top of this file), with no rule applied. A text the reader cannot make
 * sense of tells of nothing. It reads text and misses what the rules miss.
 */
export function walkHpcCommand(command: string, visitor: HpcCommandVisitor): void {
  try {
    textRefusal(command, {
      denied: new Set(),
      deniedPaths: [],
      depth: 0,
      username: null,
      visit: visitor,
      writeFolders: null
    })
  } catch {
    // not a text the reader can read: nothing more is told
  }
}

const AGAIN = 'Asking again, or wording the command another way, will not help.'

/** What the agent is told of a refusal: one plain sentence on why, and that trying again is no use. */
export function hpcRefusalMessage(refusal: HpcCommandRefusal): string {
  switch (refusal.code) {
    case 'denied_by_admin':
      return `Athena did not run this: your lab's administrator does not allow "${refusal.subject}" on the HPC cluster through Athena. ${AGAIN}`

    case 'denied_path':
      return `Athena did not run this: it names "${refusal.subject}", a folder that your lab's administrator keeps Athena out of on the HPC cluster. ${AGAIN} Tell the user.`

    case 'denied_program':
      return `Athena did not run this: it never runs "${refusal.subject}" on the HPC cluster, because it acts as another user or as an administrator. ${AGAIN}`

    case 'other_user':
      return `Athena did not run this: "${refusal.subject}" named another user, and Athena only acts on the signed-in user's own jobs on the HPC cluster. ${AGAIN}`

    case 'outside_write_folders':
      return `Athena did not run this: "${refusal.subject}" named a path outside this session's write folders, and Athena only changes permissions inside them on the HPC cluster. ${AGAIN} The user can make this change themselves, or add the folder to the session.`

    case 'shell_config_write':
      return `Athena did not run this: it would change the shell startup file "${refusal.subject}", and Athena never changes those on the HPC cluster. ${AGAIN} The user can make this change themselves.`

    case 'use_hpc_submit':
      return HPC_WORKFLOW_PROGRAMS.includes(refusal.subject)
        ? `Athena did not run this: a "${refusal.subject}" run submits jobs of its own, and Athena starts one only with the hpc_submit tool, which shows the user what the run will ask for first. Call hpc_submit with this command and what the run will submit at most (max_jobs and the largest job's resources). A dry run runs here. ${AGAIN}`
        : `Athena did not run this: "${refusal.subject}" asks the cluster for resources, and Athena submits jobs only with the hpc_submit tool, which shows the user what the job asks for first. Write a job script and call hpc_submit with it and the resources it needs. ${AGAIN}`
  }
}

export interface HpcCommandCheckOptions {
  /** `hpc.denied_commands` as the signed client config says now: read for every command, so a sync takes effect. */
  denied: () => readonly string[]
  /** `hpc.denied_paths` as the signed client config says now, read the same way (default: none). */
  deniedPaths?: () => readonly string[]
  /** Told of each refusal: where it is recorded as a policy decision. */
  onRefused?: (refusal: HpcCommandRefusal) => void
  /** The HPC user name main is signed in under, now. */
  username: () => null | string
  /** Main's own start of a workflow run the user approved (slice 28): the workflow managers are let through. */
  workflow?: boolean
  /** The write folders of a chat's session, now; null when the chat has none (default: no chat has any). */
  writeFolders?: (chat: null | string) => null | readonly string[]
}

/** The check every command of `hpc_run` passes before it runs (`HpcRunOptions.check`). */
export function hpcCommandCheck(options: HpcCommandCheckOptions): HpcCommandCheck {
  return (command, chat) => {
    const refusal = checkHpcCommand(command, {
      denied: options.denied(),
      deniedPaths: options.deniedPaths?.() ?? [],
      username: options.username(),
      workflow: options.workflow,
      writeFolders: options.writeFolders?.(chat) ?? null
    })

    if (!refusal) {
      return { allow: true }
    }

    options.onRefused?.(refusal)

    return { allow: false, code: refusal.code, message: hpcRefusalMessage(refusal), program: refusal.program }
  }
}

/**
 * Whether a command starts a workflow run (slice 28): `snakemake` that does more than look, or `nextflow run`,
 * wherever a shell would start one. Read as the rules read: a run hidden in a script is not seen.
 */
export function hpcStartsWorkflow(command: string): boolean {
  let starts = false

  walkHpcCommand(command, {
    program: (name, args) => {
      starts ||= HPC_WORKFLOW_PROGRAMS.includes(name) && startsWorkflow(name, args)
    }
  })

  return starts
}

