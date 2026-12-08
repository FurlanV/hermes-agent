// F19 slices 17 and 18: the agent's shell on the cluster. The `run` operation of the local socket and the shell under it,
// on a stand-in login node on loopback that runs each command with a real bash in a throwaway home
// (hpc-shell.test-helper.ts): what carries from one command to the next, what a command cannot break, how each
// way of not running is answered, what never comes back (the HPC password), and a command that takes long: told
// as still running, waited for again, or interrupted.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { hpcShellKey } from './hpc-run'
import { HPC_SCRUBBED } from './hpc-scrub'
import { HPC_SHELL_DRIVER, hpcShellCommandLine } from './hpc-shell-driver'
import {
  alive,
  realHomeTouched,
  SHELL_PASSWORD,
  type ShellHarness,
  type ShellHarnessOptions,
  startShellHarness,
  throwawayHome
} from './hpc-shell.test-helper'
import { HpcSocketError } from './hpc-socket-types'

// The node runs commands with a real bash, process groups and signals: there is none of that on Windows.
const posix = process.platform !== 'win32'
/** A command that would run for long. The odd number is how a stray one is told from anything else's. */
const LONG = 'sleep 47.4242'

let open: ShellHarness[] = []
let touchedBefore = false

/** A launch that is set up and can sign in. */
async function ready(options: ShellHarnessOptions = {}): Promise<ShellHarness> {
  const h = await startShellHarness(options)

  open.push(h)
  h.setUp()

  return h
}

const done = (output: string, exit_code = 0) => ({
  binary: false,
  dropped_bytes: 0,
  exit_code,
  output,
  shell: 'chat',
  status: 'done',
  truncated: false
})

const pidIn = (file: string): number => Number(readFileSync(file, 'utf8').trim())

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  // The driver writes under the home of the bash that runs it: never the real one.
  expect(realHomeTouched()).toBe(touchedBefore)
})

describe.skipIf(!posix)('the home of the node`s shell', () => {
  test('is refused unless it is a throwaway folder', () => {
    expect(() => throwawayHome(process.env.HOME ?? '/')).toThrow('not a throwaway home')
    expect(() => throwawayHome('/')).toThrow('not a throwaway home')
    expect(() => throwawayHome('/tmp')).toThrow('not a throwaway home')
  })
})

describe.skipIf(!posix)('the driver`s command line', () => {
  test('is made of fixed words, numbers, hex and base64 only', () => {
    const line = hpcShellCommandLine({
      command: `echo "it's"; echo $HOME \`id\` 'x' \\ | cat > /dev/null &`,
      cpuSeconds: 600,
      folder: `/hpf/a folder/with 'quotes' and $(things)`,
      key: 'ab12',
      nice: true,
      token: 'cd34'
    })

    const [, script, rest] = /^bash --noprofile --norc -c '([^']*)' (.*)$/.exec(line) ?? []

    expect(script).toMatch(/^eval "\$\(echo [A-Za-z0-9+/=]+ \| base64 -d\)"$/)
    expect(rest).toMatch(/^athena ab12 cd34 600 1 [A-Za-z0-9+/=]+ [A-Za-z0-9+/=]+$/)
  })

  test('refuses words that could be read as anything else', () => {
    const run = { command: 'true', cpuSeconds: 0, folder: '/x', key: 'ab', nice: false, token: 'cd' }

    for (const bad of [
      { key: 'a b' },
      { key: '$(id)' },
      { token: '' },
      { cpuSeconds: -1 },
      { cpuSeconds: 1.5 },
      { folder: '' }
    ]) {
      expect(() => hpcShellCommandLine({ ...run, ...bad })).toThrow('not a driver run')
    }
  })

  test('the driver is plain bash a template can hold, sent without its comments', () => {
    expect(HPC_SHELL_DRIVER).not.toContain('`')
    expect(HPC_SHELL_DRIVER).toContain('$HOME/.athena-hpc/state/$1')

    const sent = /echo ([A-Za-z0-9+/=]+) /.exec(
      hpcShellCommandLine({ command: 'true', cpuSeconds: 0, folder: '/x', key: 'ab', nice: false, token: 'cd' })
    )![1]!

    const script = Buffer.from(sent, 'base64').toString()

    expect(script.split('\n').some(line => line.trimStart().startsWith('#'))).toBe(false)
    expect(script).toContain('builtin eval "set --"$\'\\n\'"$6"')
  })
})

describe.skipIf(!posix)('what carries from one command to the next', () => {
  test('the directory, variables, a function, an alias and what a sourced file set', async () => {
    const h = await ready()

    // The stand-in for `module load`: a file that changes the PATH, sets a variable and defines a function.
    writeFileSync(
      path.join(h.clusterHome, 'module.sh'),
      'export LOADED_MODULE=R/4.3\nexport PATH="/opt/R/4.3/bin:$PATH"\nrscript() { echo "Rscript $*"; }\n'
    )
    mkdirSync(path.join(h.project, 'data', 'run 1'), { recursive: true })

    expect(
      await h.run(
        [
          'cd "data/run 1"',
          'export SAMPLE="NA12878 x"',
          'plain=5',
          'list=(a "b c")',
          'source ~/module.sh',
          'greet() { echo "hello $1"; }',
          "alias ll='echo listing'",
          "multi=$'two\\nlines'"
        ].join('\n')
      )
    ).toEqual(done(''))

    expect(
      await h.run(
        [
          'pwd',
          'echo "$SAMPLE|$plain|${list[1]}|$LOADED_MODULE|${PATH%%:*}"',
          'echo "$multi"',
          'greet you',
          'rscript x.R',
          'll',
          // An exported variable reaches a program the command starts; a plain one does not.
          `bash -c 'echo "child: $SAMPLE|\${plain-unset}"'`,
          'cd ..',
          'echo "args: $#"'
        ].join('\n')
      )
    ).toEqual(
      done(
        [
          path.join(h.project, 'data', 'run 1'),
          'NA12878 x|5|b c|R/4.3|/opt/R/4.3/bin',
          'two',
          'lines',
          'hello you',
          'Rscript x.R',
          'listing',
          'child: NA12878 x|unset',
          'args: 0',
          ''
        ].join('\n')
      )
    )

    // `cd -` goes back to where the command before last was.
    expect(await h.run('pwd; cd - >/dev/null; pwd; unset SAMPLE')).toEqual(
      done(`${path.join(h.project, 'data')}\n${path.join(h.project, 'data', 'run 1')}\n`)
    )
    expect(await h.run('echo "${SAMPLE-unset} $LOADED_MODULE"')).toEqual(done('unset R/4.3\n'))
  })

  test('a chat`s first command starts in the project folder, from what a login gives, without its noise', async () => {
    const h = await ready({
      profile:
        'echo "Welcome to the cluster"\nmodule() { export LOADED="$LOADED:$2"; echo "loaded $2"; }\nexport SLURM_CONF=/etc/slurm.conf\n'
    })

    expect(await h.run('pwd; module load R; echo "$SLURM_CONF"')).toEqual(
      done(`${h.project}\nloaded R\n/etc/slurm.conf\n`)
    )
    // The profile ran once: later commands start from the state, and the greeting is never output.
    expect(await h.run('module load gcc; echo "$LOADED"')).toEqual(done('loaded gcc\n:R:gcc\n'))
    // Another chat starts from a login of its own.
    expect(await h.run('pwd; echo "[$LOADED]"', 'chat-2')).toEqual(done(`${h.project}\n[]\n`))
  })

  test('a pipeline, a loop and the user`s own script run', async () => {
    const h = await ready()

    writeFileSync(path.join(h.project, 'count.sh'), '#!/bin/bash\nfor f in "$@"; do echo "file $f"; done\nexit 4\n')
    chmodSync(path.join(h.project, 'count.sh'), 0o755)

    expect(await h.run('printf "b\\na\\nc\\n" | sort | head -2 | tr a-z A-Z')).toEqual(done('A\nB\n'))
    expect(
      await h.run('for i in 1 2 3; do echo "n=$i"; done; n=0; while [ $n -lt 2 ]; do n=$((n + 1)); done; echo $n')
    ).toEqual(done('n=1\nn=2\nn=3\n2\n'))
    expect(await h.run('./count.sh one "two words"')).toEqual(done('file one\nfile two words\n', 4))
    expect(await h.run('echo to-stderr >&2; echo to-stdout; cat; echo "stdin was empty: $?"')).toEqual(
      done('to-stderr\nto-stdout\nstdin was empty: 0\n')
    )
  })

  test('two chats have two shells', async () => {
    const h = await ready()

    mkdirSync(path.join(h.project, 'a'))
    expect(await h.run('cd a; export WHO=first', 'chat-a')).toEqual(done(''))
    expect(await h.run('export WHO=second', 'chat-b')).toEqual(done(''))
    expect(await h.run('pwd; echo $WHO', 'chat-a')).toEqual(done(`${path.join(h.project, 'a')}\nfirst\n`))
    expect(await h.run('pwd; echo $WHO', 'chat-b')).toEqual(done(`${h.project}\nsecond\n`))
  })

  test('a request with no chat id uses the Profile`s one shell, and says so', async () => {
    const h = await ready()

    expect(await h.run('export WHO=nobody', null)).toEqual({ ...done(''), shell: 'profile' })
    expect(await h.run('echo $WHO', null)).toEqual({ ...done('nobody\n'), shell: 'profile' })
    expect(await h.run('echo ${WHO-unset}', 'chat-1')).toEqual(done('unset\n'))
    expect(readdirSync(path.join(h.clusterHome, '.athena-hpc', 'state')).sort()).toEqual(
      [hpcShellKey('chat', 'chat-1'), hpcShellKey('profile', h.athenaDir)].sort()
    )
  })

  test('the state is in the home, closed to others, under a name that is not the chat`s id', async () => {
    const h = await ready()

    expect(await h.run('export KEPT=1', 'session-2026-12-05-abcdef')).toEqual(done(''))

    const dir = h.stateDir('session-2026-12-05-abcdef')

    expect(path.dirname(dir)).toBe(path.join(h.clusterHome, '.athena-hpc', 'state'))
    expect(path.basename(dir)).toMatch(/^[0-9a-f]{32}$/)
    expect(readdirSync(dir)).toEqual(['state'])
    expect(statSync(path.join(dir, 'state')).mode & 0o777).toBe(0o600)

    for (const folder of [dir, path.dirname(dir), path.join(h.clusterHome, '.athena-hpc')]) {
      expect(statSync(folder).mode & 0o777, folder).toBe(0o700)
    }

    const state = readFileSync(path.join(dir, 'state'), 'utf8')

    expect(state).toContain('declare -x KEPT="1"')
    // Nothing of the driver's own, and nothing that belongs to one connection.
    expect(state).not.toMatch(/__athena|HOSTNAME|SSH_CONNECTION|BASH_VERSINFO|session-2026/)
    // The chat's id is on no command line either.
    expect(h.node.commands.join('\n')).not.toContain('session-2026')
  })
})

describe.skipIf(!posix)('what a command cannot break', () => {
  test('`exit`, `set -e` with a failing command and a syntax error keep the state', async () => {
    const h = await ready()

    expect(await h.run('export BEFORE=1; exit 3')).toEqual(done('', 3))
    expect(await h.run('echo "BEFORE=$BEFORE"; set -e; export E=1; false; echo not reached')).toEqual(
      done('BEFORE=1\n', 1)
    )
    // `set -e` is a shell option: it is not carried, so the failing command here ends nothing.
    expect(await h.run('echo "E=$E"; false; echo "still here"')).toEqual(done('E=1\nstill here\n'))

    const broken = await h.run('export NEVER=1\necho "unterminated')

    expect(broken).toMatchObject({ exit_code: 1, status: 'done' })
    expect((broken as { output: string }).output).toContain('unexpected EOF')
    expect(await h.run('echo "BEFORE=$BEFORE E=$E"; set -u; echo "$UNSET_VARIABLE"; echo no; exit 0')).toMatchObject({
      // 127 from bash 3.2, 1 from later ones.
      exit_code: expect.toSatisfy((code: number) => code > 0),
      output: expect.stringMatching(/^BEFORE=1 E=1\n.*UNSET_VARIABLE: unbound variable\n$/)
    })
    expect(await h.run('echo "BEFORE=$BEFORE"; exec true')).toEqual(done('BEFORE=1\n'))
    expect(await h.run('echo "BEFORE=$BEFORE"')).toEqual(done('BEFORE=1\n'))
  })

  test('a command with an EXIT trap of its own still saves, and its trap runs', async () => {
    const h = await ready()

    expect(await h.run('trap "echo cleaned up" EXIT; KEPT=yes')).toEqual(done('cleaned up\n'))
    expect(await h.run('echo $KEPT')).toEqual(done('yes\n'))
  })

  test('a broken PATH can be mended by the next command', async () => {
    const h = await ready()

    expect(await h.run('export PATH=/nowhere')).toEqual(done(''))
    expect(await h.run('ls >/dev/null 2>&1; echo "ls: $?"; export PATH=/usr/bin:/bin')).toEqual(done('ls: 127\n'))
    expect(await h.run('ls / >/dev/null; echo "ls: $?"')).toEqual(done('ls: 0\n'))
  })

  test('functions named like the shell`s own commands do not stop the state from being kept', async () => {
    const h = await ready()

    expect(await h.run('cd() { echo no; }; mv() { echo no; }; printf() { echo no; }; pwd() { echo no; }; X=1')).toEqual(
      done('')
    )
    expect(await h.run('echo "X=$X"; X=2')).toEqual(done('X=1\n'))
    expect(await h.run('echo "X=$X"')).toEqual(done('X=2\n'))
  })

  test('a command that leaves a background process returns when the command itself ends', async () => {
    const h = await ready()
    const started = Date.now()

    const result = await h.run(`${LONG} & echo $! > ~/bg.pid; echo started`)

    expect(result).toEqual(done('started\n'))
    expect(Date.now() - started).toBeLessThan(5000)

    const pid = pidIn(path.join(h.clusterHome, 'bg.pid'))

    // The process is still there, and the next command does not wait for it either.
    expect(alive(pid)).toBe(true)
    expect(await h.run('echo next')).toEqual(done('next\n'))
    process.kill(pid, 'SIGKILL')
  })

  test('a working directory that is gone is said, and the command runs in the home', async () => {
    const h = await ready()

    mkdirSync(path.join(h.project, 'gone'))
    expect(await h.run('cd gone; KEPT=1')).toEqual(done(''))
    rmSync(path.join(h.project, 'gone'), { recursive: true })
    expect(await h.run('pwd; echo $KEPT')).toEqual(
      done(
        `athena: the folder ${path.join(h.project, 'gone')} is gone; this command runs in the home folder\n` +
          `${realpathSync(h.clusterHome)}\n1\n`
      )
    )
  })
})

describe.skipIf(!posix)('what is passed on of the output', () => {
  test('the HPC password is taken out, also when it comes in pieces', async () => {
    const h = await ready()

    // The user's own file on the cluster holds the password: no command line does.
    writeFileSync(path.join(h.clusterHome, 'secret.txt'), `login: ${SHELL_PASSWORD}\n`)
    writeFileSync(path.join(h.clusterHome, 'half-1'), SHELL_PASSWORD.slice(0, 11))
    writeFileSync(path.join(h.clusterHome, 'half-2'), `${SHELL_PASSWORD.slice(11)}!\n`)

    expect(await h.run('cat ~/secret.txt; cat ~/secret.txt >&2')).toEqual(
      done(`login: ${HPC_SCRUBBED}\nlogin: ${HPC_SCRUBBED}\n`)
    )
    expect(await h.run('cat ~/half-1; sleep 0.3; cat ~/half-2')).toEqual(done(`${HPC_SCRUBBED}!\n`))
    // A start of it alone is passed on.
    expect(await h.run('cat ~/half-1')).toEqual(done(SHELL_PASSWORD.slice(0, 11)))
    expect(h.node.commands.join('\n')).not.toContain(Buffer.from(SHELL_PASSWORD).toString('base64').slice(0, 16))
  })

  test('very long output is cut to its start and its end, with a line that says so', async () => {
    const h = await ready({ limits: { headBytes: 200, tailBytes: 100 } })

    const result = (await h.run('echo START; head -c 3000000 /dev/zero | tr "\\0" x; echo; echo END')) as {
      output: string
    }

    expect(result).toMatchObject({ binary: false, dropped_bytes: 3_000_000 + 11 - 300, exit_code: 0, truncated: true })
    expect(result.output.startsWith('START\nxxxx')).toBe(true)
    expect(result.output.endsWith('xxxx\nEND\n')).toBe(true)
    expect(result.output).toContain(`\n[... ${3_000_000 + 11 - 300} bytes of output left out here ...]\n`)
    expect(result.output.length).toBeLessThan(400)
    // The next command's output is its own.
    expect(await h.run('echo after')).toEqual(done('after\n'))
  })

  test('binary output is not passed on, and the next command`s output is its own', async () => {
    const h = await ready()

    expect(await h.run('head -c 5000 /dev/urandom; printf "\\0\\0"; exit 2')).toEqual({
      binary: true,
      dropped_bytes: 5002,
      exit_code: 2,
      output: '',
      shell: 'chat',
      status: 'done',
      truncated: true
    })
    expect(await h.run('echo after')).toEqual(done('after\n'))
  })

  test('output that is not UTF-8 is shown with the bytes that are not replaced', async () => {
    const h = await ready()

    expect(await h.run('printf "caf\\351 \\303\\251\\n"')).toEqual(done('caf\ufffd é\n'))
  })
})

describe.skipIf(!posix)('when a command does not run, or not to its end', () => {
  test('before the settings are saved: not configured, and nothing is dialed', async () => {
    const h = await startShellHarness()

    open.push(h)
    expect(await h.run('echo no')).toEqual({ status: 'not_configured' })
    expect(h.node.connections).toBe(0)
  })

  test('set up with nothing to sign in with: not signed in, nothing is dialed and nobody is asked', async () => {
    const h = await ready()

    h.sessions.signIn.forgetPassword()
    expect(await h.run('echo no')).toEqual({ status: 'not_signed_in' })
    expect(h.node.connections).toBe(0)
    expect(h.node.commands).toEqual([])
  })

  test('a password the cluster does not take: not signed in', async () => {
    const h = await ready()

    h.sessions.signIn.enter('researcher1', 'not the password')
    expect(await h.run('echo no')).toEqual({ status: 'not_signed_in' })
    expect(h.node.commands).toEqual([])
  })

  test('a login host that is gone: unreachable', async () => {
    const h = await ready()

    await h.node.close()
    expect(await h.run('echo no')).toEqual({ status: 'unreachable' })
  })

  test('a project folder that does not exist is said, and nothing runs until it does', async () => {
    const h = await ready()

    rmSync(h.project, { recursive: true })
    expect(await h.run('echo ran > ~/ran.txt')).toEqual({
      status: 'start_folder_missing',
      working_directory: h.project
    })
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
    mkdirSync(h.project)
    expect(await h.run('pwd')).toEqual(done(`${h.project}\n`))
  })

  test('a home that cannot be written: the command did not start', async () => {
    const h = await ready()

    writeFileSync(path.join(h.clusterHome, '.athena-hpc'), 'a file where the folder should be')
    expect(await h.run('echo no')).toEqual({ status: 'failed_to_start' })
  })

  test('arguments that are not a command are refused', async () => {
    const h = await ready()
    const signal = new AbortController().signal

    for (const args of [
      {},
      { command: '' },
      { command: '  \n' },
      { command: 7 },
      { command: 'a\0b' },
      { chat: 'c' },
      { command: 'x'.repeat(70_000) },
      { chat: 5, command: 'true' },
      { chat: 'c'.repeat(300), command: 'true' },
      { action: 'stop', command: 'true' },
      { action: 7, command: 'true' },
      // `wait` and `interrupt` are about the command that is there: they name none.
      { action: 'wait', command: 'true' },
      { action: 'interrupt', command: '' },
      { command: 'true', wait_seconds: -1 },
      { command: 'true', wait_seconds: 301 },
      { command: 'true', wait_seconds: '5' },
      { action: 'wait', wait_seconds: Number.NaN }
    ]) {
      await expect(h.op.run(args, { signal })).rejects.toEqual(new HpcSocketError('bad_request'))
    }

    expect(h.node.connections).toBe(0)
    expect(h.records).toEqual([])
  })

  test('every command passes the check first: one it refuses is not run', async () => {
    const seen: [string, null | string][] = []

    const h = await ready({
      check: (command, chat) => {
        seen.push([command, chat])

        return command.includes('sudo')
          ? { allow: false, code: 'sudo', message: 'Athena does not run sudo on the cluster.' }
          : { allow: true }
      }
    })

    expect(await h.run('sudo rm -rf /')).toEqual({
      code: 'sudo',
      message: 'Athena does not run sudo on the cluster.',
      program: null,
      status: 'refused'
    })
    expect(h.node.connections).toBe(0)
    expect(await h.run('echo fine', null)).toMatchObject({ output: 'fine\n', status: 'done' })
    expect(seen).toEqual([
      ['sudo rm -rf /', 'chat-1'],
      ['echo fine', null]
    ])
    // What is told of each request: what was asked and how it went, never the output.
    expect(h.records).toEqual([
      { action: 'run', chat: 'chat-1', command: 'sudo rm -rf /', exitCode: null, outcome: 'refused:sudo' },
      { action: 'run', chat: null, command: 'echo fine', exitCode: 0, outcome: 'done' }
    ])
  })

  test('one command per chat at a time; other chats run beside it', async () => {
    const h = await ready()
    const first = h.run('echo $$ > ~/first.pid; sleep 0.6; echo first', 'chat-a')

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'first.pid'))).toBe(true))
    expect(await h.run('echo second', 'chat-a')).toEqual({ status: 'busy' })
    expect(await h.run('echo other', 'chat-b')).toEqual(done('other\n'))
    expect(await first).toEqual(done('first\n'))
    expect(await h.run('echo second', 'chat-a')).toEqual(done('second\n'))
  })

  test('a login host that allows no more sessions: too many at once', async () => {
    const h = await ready({ maxSessions: 2 })
    const held = ['chat-a', 'chat-b'].map(chat => h.run(`echo up > ~/${chat}.up; sleep 0.8; echo ${chat}`, chat))

    await vi.waitFor(() => expect(readdirSync(h.clusterHome).filter(name => name.endsWith('.up'))).toHaveLength(2))
    expect(await h.run('echo no', 'chat-c')).toEqual({ status: 'too_many' })
    expect(await Promise.all(held)).toEqual([done('chat-a\n'), done('chat-b\n')])
    expect(await h.run('echo yes', 'chat-c')).toEqual(done('yes\n'))
  })

  test('a connection that drops while a command runs: cut off, and the next call has the state from before', async () => {
    const h = await ready()

    expect(await h.run('cd /tmp; export KEPT=before')).toEqual(done(''))

    const cut = h.run(`echo $$ > ~/cut.pid; export KEPT=during; echo begun; ${LONG}; echo not reached`)

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'cut.pid'))).toBe(true))

    const pid = pidIn(path.join(h.clusterHome, 'cut.pid'))

    h.node.drop()
    expect(await cut).toEqual({ ...done('begun\n'), exit_code: null, status: 'cut_off' })
    // The login node hung the command up when its connection went.
    await vi.waitFor(() => expect(alive(pid)).toBe(false))
    // The next call signs in again by itself, and has the directory from before the cut command.
    expect(await h.run('pwd')).toEqual(done('/tmp\n'))
    expect(h.node.connections).toBe(2)
  })

  test('the app quitting hangs up every command that is running', async () => {
    const h = await ready()
    const one = h.run(`echo $$ > ~/one.pid; ${LONG}`, 'chat-a')
    const two = h.run(`echo $$ > ~/two.pid; ${LONG}`, 'chat-b', 0.3)

    expect(await two).toMatchObject({ status: 'running' })
    await vi.waitFor(() => expect(readdirSync(h.clusterHome).filter(name => name.endsWith('.pid'))).toHaveLength(2))
    h.shell.stop()
    expect(await one).toMatchObject({ exit_code: null, status: 'cut_off' })
    await vi.waitFor(() => {
      expect(alive(pidIn(path.join(h.clusterHome, 'one.pid')))).toBe(false)
      expect(alive(pidIn(path.join(h.clusterHome, 'two.pid')))).toBe(false)
    })
    expect(h.node.running()).toBe(0)
    // Nothing of them is left to ask about.
    expect(await h.wait('chat-b')).toEqual({ status: 'no_command' })
  })
})

describe.skipIf(!posix)('a command that takes long', () => {
  /** Short pauses between the steps of an interrupt. */
  const QUICK = { closeMs: 500, interruptMs: 300, killMs: 500, terminateMs: 300 }

  test('is told as still running with the output so far, and `wait` gives the rest and the exit code', async () => {
    const h = await ready()

    expect(await h.run('export BEFORE=1')).toEqual(done(''))

    const started = await h.run(
      'echo one; sleep 0.8; echo two; export DURING=1; sleep 0.8; echo three; exit 5',
      'chat-1',
      0.4
    )

    expect(started).toEqual({ ...done('one'), elapsed_seconds: expect.any(Number), exit_code: null, status: 'running' })
    // The shell is taken until the command ends.
    expect(await h.run('echo no')).toEqual({ status: 'busy' })
    // Only what came since the last answer; the line's end came with the next line.
    expect(await h.wait('chat-1', 0.8)).toEqual({
      ...done('\ntwo'),
      elapsed_seconds: expect.any(Number),
      exit_code: null,
      status: 'running'
    })
    expect(await h.wait('chat-1', 5)).toEqual(done('\nthree\n', 5))
    // How it ended is told once.
    expect(await h.wait('chat-1', 0)).toEqual({ status: 'no_command' })
    // The shell was not lost: it has what was there before, and what the long command set.
    expect(await h.run('echo "$BEFORE $DURING"')).toEqual(done('1 1\n'))
  })

  test('how a command ended is kept until it is asked for, and a wait of no time just looks', async () => {
    const h = await ready()

    expect(await h.run('sleep 0.5; echo finished; touch ~/ended; exit 9', 'chat-1', 0.1)).toMatchObject({
      output: '',
      status: 'running'
    })
    expect(await h.wait('chat-1', 0)).toMatchObject({ output: '', status: 'running' })
    // Until the command has ended, however long a busy computer takes over it, and its end has been read.
    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'ended'))).toBe(true), { timeout: 15_000 })
    await new Promise(resolve => setTimeout(resolve, 1000))
    // An interrupt that comes after the end changes nothing of it.
    expect(await h.interrupt()).toEqual(done('finished\n', 9))
    expect(await h.interrupt()).toEqual({ status: 'no_command' })
  })

  test('a result nobody asks for is dropped after a time, and by the chat`s next command', async () => {
    const h = await ready({ timings: { keepMs: 300 } })

    expect(await h.run('sleep 0.3; echo unread; touch ~/ended', 'chat-1', 0.1)).toMatchObject({ status: 'running' })
    // Once the command has ended, however long a busy computer takes over it, the time its result is kept passes.
    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'ended'))).toBe(true), { timeout: 15_000 })
    await new Promise(resolve => setTimeout(resolve, 1300))
    expect(await h.wait()).toEqual({ status: 'no_command' })

    expect(await h.run('sleep 0.2; echo unread-too', 'chat-1', 0.1)).toMatchObject({ status: 'running' })
    await vi.waitFor(async () => expect(await h.run('echo next')).toEqual(done('next\n')))
    expect(await h.wait()).toEqual({ status: 'no_command' })
  })

  test('with nothing running, `wait` and `interrupt` say so, signed in or not', async () => {
    const h = await startShellHarness()

    open.push(h)
    expect(await h.wait()).toEqual({ status: 'no_command' })
    expect(await h.interrupt()).toEqual({ status: 'no_command' })
    expect(await h.interrupt(null)).toEqual({ status: 'no_command' })
    expect(h.node.connections).toBe(0)
  })

  test('an interrupt stops a waiting command and leaves the shell usable, with its state', async () => {
    const h = await ready({ timings: QUICK })

    expect(await h.run('cd /tmp; export BEFORE=1')).toEqual(done(''))
    expect(
      await h.run(`echo $$ > ~/int.pid; export DURING=1; echo begun; ${LONG}; echo not reached`, 'chat-1', 0.3)
    ).toMatchObject({
      output: 'begun',
      status: 'running'
    })

    const stopped = await h.interrupt()

    // 130: ended by INT, as Ctrl-C ends it.
    expect(stopped).toMatchObject({ exit_code: 130, status: 'interrupted' })
    expect((stopped as { output: string }).output).not.toContain('not reached')
    await vi.waitFor(() => expect(alive(pidIn(path.join(h.clusterHome, 'int.pid')))).toBe(false))
    // The state from before, and what the command had set when it was stopped.
    expect(await h.run('pwd; echo "$BEFORE $DURING"')).toEqual(done('/tmp\n1 1\n'))
  })

  test('an interrupt stops a loop of the shell`s own, and every part of a pipeline', async () => {
    const h = await ready({ timings: QUICK })
    const part = (name: string) => `sh -c 'echo $$ > ~/${name}.pid; exec ${LONG}'`

    expect(await h.run('export BEFORE=1; while :; do :; done', 'chat-1', 0.3)).toMatchObject({ status: 'running' })
    expect(await h.interrupt()).toMatchObject({ exit_code: 130, status: 'interrupted' })

    expect(await h.run(`${part('p1')} | ${part('p2')} | (${part('p3')}) | cat`, 'chat-1', 0.3)).toMatchObject({
      status: 'running'
    })
    expect(await h.interrupt()).toMatchObject({ status: 'interrupted' })
    await vi.waitFor(() => {
      for (const name of ['p1', 'p2', 'p3']) {
        expect(alive(pidIn(path.join(h.clusterHome, `${name}.pid`))), name).toBe(false)
      }
    })
    await vi.waitFor(() => expect(h.node.running()).toBe(0))
    expect(await h.run('echo "$BEFORE"')).toEqual(done('1\n'))
  })

  test('like Ctrl-C, an interrupt leaves alone what the command had put in the background', async () => {
    const h = await ready({ timings: QUICK })

    expect(await h.run(`${LONG} & echo $! > ~/bg.pid; ${LONG}`, 'chat-1', 0.3)).toMatchObject({ status: 'running' })
    expect(await h.interrupt()).toMatchObject({ exit_code: 130, status: 'interrupted' })

    const pid = pidIn(path.join(h.clusterHome, 'bg.pid'))

    expect(alive(pid)).toBe(true)
    // The agent stops it as anyone would: by its process id.
    expect(await h.run(`kill ${pid}; echo killed`)).toEqual(done('killed\n'))
    await vi.waitFor(() => expect(alive(pid)).toBe(false))
  })

  test('a command that ignores INT is ended by TERM, and one that ignores both by KILL', async () => {
    const h = await ready({ timings: QUICK })

    expect(await h.run(`trap "" INT; echo deaf; ${LONG}`, 'chat-1', 0.3)).toMatchObject({ status: 'running' })
    // 143: ended by TERM.
    expect(await h.interrupt()).toMatchObject({ exit_code: 143, status: 'interrupted' })

    expect(await h.run(`trap "" INT TERM; echo deafer; ${LONG}`, 'chat-1', 0.3)).toMatchObject({ status: 'running' })
    // 137: ended by KILL. It saved nothing as it went, and the state from before is there.
    expect(await h.interrupt()).toMatchObject({ exit_code: 137, status: 'interrupted' })
    expect(await h.run('echo usable')).toEqual(done('usable\n'))
  })

  test('whoever asked leaving does not end the command: its output and its exit code are there for the next `wait`', async () => {
    const h = await ready()
    const leaving = new AbortController()

    const left = h.run(
      `echo $$ > ~/left.pid; echo begun; sleep 0.8; echo finished; exit 4`,
      'chat-1',
      20,
      leaving.signal
    )

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'left.pid'))).toBe(true))
    leaving.abort()
    // The request has no answer: there is nobody to hear one.
    await expect(left).rejects.toEqual(new HpcSocketError('timeout'))
    expect(alive(pidIn(path.join(h.clusterHome, 'left.pid')))).toBe(true)
    // Nothing of the output was used up by the request that left.
    expect(await h.wait('chat-1', 5)).toEqual(done('begun\nfinished\n', 4))
    expect(h.records.map(entry => [entry.action, entry.command === null, entry.outcome, entry.exitCode])).toEqual([
      ['run', false, 'left', null],
      ['wait', true, 'done', 4]
    ])
  })

  test('output that comes while nobody waits is kept to the same size, and never mixed into the next command`s', async () => {
    const h = await ready({ limits: { headBytes: 100, tailBytes: 50 }, timings: QUICK })

    expect(
      await h.run('sleep 0.3; head -c 2000000 /dev/zero | tr "\\0" z; echo; echo END; sleep 0.4; exit 6', 'chat-1', 0.1)
    ).toMatchObject({
      output: '',
      status: 'running'
    })

    const rest = (await h.wait('chat-1', 5)) as { output: string }

    expect(rest).toMatchObject({
      binary: false,
      dropped_bytes: 2_000_000 + 5 - 150,
      exit_code: 6,
      status: 'done',
      truncated: true
    })
    expect(rest.output.startsWith('zzzz')).toBe(true)
    expect(rest.output.endsWith('zzzz\nEND\n')).toBe(true)
    expect(rest.output.length).toBeLessThan(250)
    expect(await h.run('echo mine')).toEqual(done('mine\n'))

    // Binary output of a command that is then interrupted: said, not shown, and gone with the command.
    expect(await h.run(`head -c 4000 /dev/urandom; printf "\\0"; ${LONG}`, 'chat-1', 0.3)).toMatchObject({
      binary: true,
      output: '',
      status: 'running',
      truncated: true
    })
    expect(await h.interrupt()).toMatchObject({ binary: false, exit_code: 130, status: 'interrupted' })
    expect(await h.run('echo mine again')).toEqual(done('mine again\n'))
  })

  test('a connection that drops while nobody waits: the next `wait` says cut off, and the shell works again', async () => {
    const h = await ready()

    expect(await h.run('export BEFORE=1')).toEqual(done(''))
    expect(await h.run(`echo begun; ${LONG}`, 'chat-1', 0.3)).toMatchObject({ output: 'begun', status: 'running' })
    h.node.drop()
    await vi.waitFor(async () =>
      expect(await h.wait('chat-1', 0)).toMatchObject({ exit_code: null, status: 'cut_off' })
    )
    expect(await h.run('echo $BEFORE')).toEqual(done('1\n'))
  })

  test('the HPC password is taken out of output that is split over two answers', async () => {
    const h = await ready()

    writeFileSync(path.join(h.clusterHome, 'half-1'), SHELL_PASSWORD.slice(0, 11))
    writeFileSync(path.join(h.clusterHome, 'half-2'), `${SHELL_PASSWORD.slice(11)}!\n`)

    const first = (await h.run('printf "x "; cat ~/half-1; sleep 0.8; cat ~/half-2', 'chat-1', 0.3)) as {
      output: string
    }

    const second = (await h.wait('chat-1', 5)) as { output: string }

    // The start of it waits for what comes next, and is not told on its own.
    expect(first).toMatchObject({ output: 'x ', status: 'running' })
    expect(second).toMatchObject({ output: `${HPC_SCRUBBED}!\n`, status: 'done' })
  })
})

describe.skipIf(!posix)('the load on the login node', () => {
  test('with no limit set a command has none', async () => {
    const h = await ready()

    expect(await h.run('ulimit -S -t; ulimit -H -t; ps -o nice= -p $$ | tr -d " "')).toEqual(
      done('unlimited\nunlimited\n0\n')
    )
  })

  test('the CPU limit, with no core file, and the low priority reach the command and what it starts', async () => {
    const h = await ready({ cpuSeconds: 1, nice: true })

    expect(
      await h.run(
        'ulimit -S -t; ulimit -H -t; ulimit -S -c; ps -o nice= -p $$ | tr -d " "; bash -c "ps -o nice= -p \\$\\$" | tr -d " "; export KEPT=1'
      )
    ).toEqual(done('1\n6\n0\n19\n19\n'))
    // The command cannot lift the limit, and a computation is ended by the kernel.
    expect(
      await h.run('ulimit -H -t 600 2>/dev/null; ulimit -H -t; bash -c "while :; do :; done"; echo "ended: $?"')
    ).toEqual(expect.objectContaining({ exit_code: 0, output: expect.stringMatching(/^6\n[^]*ended: 152\n$/) }))
    // Waiting costs no CPU time, and the state is as the commands left it.
    expect(await h.run('sleep 1.2; echo $KEPT')).toEqual(done('1\n'))
  })
})

describe.skipIf(!posix)('old state', () => {
  test('folders no command touched for 30 days go, once per connection; the rest stay', async () => {
    const h = await ready()
    const root = path.join(h.clusterHome, '.athena-hpc', 'state')
    const old = new Date(Date.now() - 31 * 24 * 3600 * 1000)
    const recent = new Date(Date.now() - 29 * 24 * 3600 * 1000)

    for (const [name, when] of [
      ['old-chat', old],
      ['recent-chat', recent],
      [hpcShellKey('chat', 'chat-1'), old]
    ] as const) {
      mkdirSync(path.join(root, name), { recursive: true })
      writeFileSync(path.join(root, name, 'state'), 'declare -x FROM_BEFORE="1"\n')
      utimesSync(path.join(root, name), when, when)
    }

    // The chat that comes back after a long time keeps its state: its folder is not removed under it.
    expect(await h.run('echo $FROM_BEFORE')).toEqual(done('1\n'))
    await vi.waitFor(() => expect(existsSync(path.join(root, 'old-chat'))).toBe(false))
    expect(readdirSync(root).sort()).toEqual([hpcShellKey('chat', 'chat-1'), 'recent-chat'].sort())

    mkdirSync(path.join(root, 'old-again'))
    utimesSync(path.join(root, 'old-again'), old, old)
    expect(await h.run('echo again')).toEqual(done('again\n'))
    expect(h.node.commands.filter(command => command.includes('find'))).toHaveLength(1)
    expect(existsSync(path.join(root, 'old-again'))).toBe(true)
  })
})
