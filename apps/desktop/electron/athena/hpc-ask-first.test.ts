// F19 slice 24: the commands of `hpc_run` that ask the user first. The kinds as a table of command lines (what
// asks, what runs with no card, and what the text check is known to miss); the admin's list as main reads it; and
// the `ask_first` operation behind the local socket in main, on a login node that runs real commands: `rm -r` in
// the working directory asks, a write the text shows going outside the write folders asks, an ordinary command
// does not, a program the signed client config names asks once the config says so, with no restart, and a program
// on both admin lists is refused. Then the real `athena_hpc` plugin's hook, when an athena checkout is there: the
// card it answers hermes, and that the command runs when the tool is then called. The card itself is hermes's and
// is not run here; main never learns whether one was shown, and the last test says so.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { HPC_ASK_FIRST_KINDS, HPC_MAX_ASK_FIRST_COMMANDS, hpcAskFirstKinds, type HpcAskKind } from './hpc-ask-first'
import { hpcAskFirstCommands } from './hpc-cluster-config'
import { walkHpcCommand } from './hpc-deny-list'
import { realHomeTouched, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_ERRORS } from './hpc-socket-types'
import { everyModel, PLUGIN_MODEL_ALLOWED, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

const WRITE = ['/hpf/projects/lab/run1', '/scratch/vfurlan']

const kinds = (command: string, askFirst: readonly string[] = []) =>
  hpcAskFirstKinds(command, { askFirst, writeFolders: WRITE })

const ASKS: [command: string, ...kinds: HpcAskKind[]][] = [
  // rm that goes into folders
  ['rm -r old', 'rm-recursive'],
  ['rm -rf old', 'rm-recursive'],
  ['rm -fr old', 'rm-recursive'],
  ['rm -R old', 'rm-recursive'],
  ['rm -fRv old', 'rm-recursive'],
  ['rm --recursive old', 'rm-recursive'],
  ['rm -f --recursive -- old', 'rm-recursive'],
  ['rm -r *', 'rm-recursive'],
  ['/bin/rm -rf old', 'rm-recursive'],
  ['cd results && rm -rf old', 'rm-recursive'],
  ['ls; rm -r old', 'rm-recursive'],
  ['test -d old && rm -r old || true', 'rm-recursive'],
  ['for d in a b; do rm -r "$d"; done', 'rm-recursive'],
  ['if [ -d old ]; then rm -rf old; fi', 'rm-recursive'],
  ['(cd results; rm -r old)', 'rm-recursive'],
  ['echo $(rm -rf old)', 'rm-recursive'],
  ['nohup rm -rf old &', 'rm-recursive'],
  ['env LANG=C rm -r old', 'rm-recursive'],
  ['time rm -r old', 'rm-recursive'],
  ['ls | xargs rm -rf', 'rm-recursive'],
  ['find . -name "*.tmp" -exec rm -rf {} +', 'rm-recursive'],
  ['bash -c "rm -rf old"', 'rm-recursive'],
  ["sh -c 'cd x && rm -r y'", 'rm-recursive'],
  ['eval "rm -r old"', 'rm-recursive'],
  ['bash <<EOF\nrm -rf old\nEOF', 'rm-recursive'],
  ['"rm" -r old', 'rm-recursive'],
  // find that deletes
  ['find . -name "*.tmp" -delete', 'find-delete'],
  ['find /scratch/vfurlan/tmp -type f -mtime +30 -delete', 'find-delete'],
  ['cd logs && find . -delete', 'find-delete'],
  // mv of more than one thing
  ['mv a b dest/', 'mv-bulk'],
  ['mv *.txt dest/', 'mv-bulk'],
  ['mv results/* archive/', 'mv-bulk'],
  ['mv run?.log old/', 'mv-bulk'],
  ['mv run[12].log old/', 'mv-bulk'],
  ['mv {a,b}.txt dest/', 'mv-bulk'],
  ['mv -t dest a b', 'mv-bulk'],
  ['mv --target-directory=dest a b', 'mv-bulk'],
  ['mv -f -- a b dest', 'mv-bulk'],
  // a redirection that empties its target
  ['echo hi > out.txt', 'overwrite'],
  ['sort data.csv >sorted.csv', 'overwrite'],
  ['make >| build.log', 'overwrite'],
  ['make &> build.log', 'overwrite'],
  ['cmd > "$OUT"', 'overwrite'],
  ['> empty.txt', 'overwrite'],
  ['cat a b > c 2>&1', 'overwrite'],
  ['cmd 2> errors.log', 'overwrite'],
  ['echo x | tee log > /hpf/projects/lab/run1/copy', 'overwrite'],
  // a write the text shows going outside the write folders
  ['echo x >> /home/bob/notes.txt', 'write-outside'],
  ['cp result.csv /hpf/projects/other/', 'write-outside'],
  ['mv result.csv /tmp/result.csv', 'write-outside'],
  ['rm /hpf/projects/other/file', 'write-outside'],
  ['touch /etc/motd', 'write-outside'],
  ['mkdir -p /hpf/projects/other/new', 'write-outside'],
  ['tee /tmp/log < input', 'write-outside'],
  ['sed -i s/a/b/ /hpf/tools/config', 'write-outside'],
  ['dd if=a of=/tmp/b', 'write-outside'],
  ['ln -s target /home/bob/link', 'write-outside'],
  ['rsync -a results/ /hpf/projects/other/results/', 'write-outside'],
  ['cp a /hpf/projects/lab/run1/../run2/a', 'write-outside'],
  // more than one kind, in the order of the list
  ['echo x > /tmp/out', 'overwrite', 'write-outside'],
  ['rm -rf /tmp/build', 'rm-recursive', 'write-outside'],
  ['rm -r old; find . -delete; mv a b c; echo > f', 'rm-recursive', 'find-delete', 'mv-bulk', 'overwrite'],
  ['mv *.log /tmp/', 'mv-bulk', 'write-outside']
]

const RUNS = [
  'ls -la',
  'squeue -u $USER',
  'sbatch job.sh',
  'module load R && Rscript analyse.R',
  'cd results && ls',
  // rm of files, find that only looks, mv of one thing
  'rm old.txt',
  'rm -f a.txt b.txt',
  'rm -i old.txt',
  'rm -- -r',
  'rmdir empty',
  'find . -name "*.tmp"',
  'find . -name "*.tmp" -print',
  'find . -name -delete.txt',
  'mv a b',
  'mv -f a b',
  'mv -v old.txt new.txt',
  'mv "my *.txt" dest',
  // adding to a file, and writing where nothing is lost
  'echo hi >> out.txt',
  'make &>> build.log',
  'cmd > /dev/null',
  'cmd > /dev/null 2>&1',
  'cmd 2> /dev/null',
  'cmd >&2',
  'cmd 2>&1 | tee -a log',
  'echo error >/dev/stderr',
  'diff <(sort a) <(sort b)',
  'cat < input.txt',
  // a write inside the write folders
  'cp a /hpf/projects/lab/run1/b',
  'touch /scratch/vfurlan/x',
  'mkdir -p /hpf/projects/lab/run1/out',
  'echo x >> /scratch/vfurlan/log',
  // reading outside them
  'cat /etc/passwd',
  'cp /hpf/tools/template.sh .',
  'ls /home/bob',
  // the words, not the commands
  'echo rm -r old',
  'echo "find . -delete"',
  'grep -r "rm -rf" .',
  'man rm',
  '# rm -rf old\nls',
  'git commit -m "mv a b c"'
]

// The check reads text with the deny list's reader, and misses what that misses.
const MISSED = [
  // a program the text does not name
  'CMD="rm -rf"; $CMD old',
  'alias wipe="rm -rf"; wipe old',
  'echo "rm -rf old" | bash',
  'bash cleanup.sh',
  'ssh login2 rm -rf old',
  'srun rm -rf old',
  'tmux new -d "rm -rf old"',
  'python -c "import shutil; shutil.rmtree(\'old\')"',
  'perl -e "unlink glob(\'*\')"',
  'git clean -fdx',
  'rsync -a --delete empty/ old/',
  'find . -exec rm {} +',
  'find . -name "*.tmp" | xargs rm',
  // a bulk move the text does not show
  'mv $FILES dest/',
  'mv $(ls) dest/',
  'ls | xargs -I{} mv {} dest/',
  // an overwrite without a redirection
  'cp new.txt old.txt',
  'tee out.txt < input',
  'dd if=a of=b',
  'sort -o data.csv data.csv',
  'sed -i s/a/b/ data.csv',
  // a write outside the write folders that is not said in full
  'cd /home/bob && touch x',
  'touch ~/x',
  'touch $HOME/x',
  'touch ../../other/x',
  'cp a "$OTHER/a"',
  "python -c \"open('/home/bob/x', 'w')\"",
  'tar xf a.tar -C /home/bob'
]

describe('the kinds of command that ask first', () => {
  test.each(ASKS)('asks for %j', (command, ...expected) => {
    expect(kinds(command)).toEqual(expected)
  })

  test.each(RUNS)('runs %j with no card', command => {
    expect(kinds(command)).toEqual([])
  })

  test.each(MISSED)('does not see through %j: it reads text', command => {
    expect(kinds(command)).toEqual([])
  })

  test('the list in the Desktop`s code', () => {
    expect([...HPC_ASK_FIRST_KINDS]).toEqual(['rm-recursive', 'find-delete', 'mv-bulk', 'overwrite', 'write-outside'])
  })

  test('with no session there are no folders to judge by: only that rule is off', () => {
    expect(hpcAskFirstKinds('touch /etc/motd')).toEqual([])
    expect(hpcAskFirstKinds('touch /etc/motd', { writeFolders: null })).toEqual([])
    expect(hpcAskFirstKinds('rm -r /etc/x')).toEqual(['rm-recursive'])
    expect(hpcAskFirstKinds('rm -r /etc/x', { writeFolders: ['/hpf/p'] })).toEqual(['rm-recursive', 'write-outside'])
  })

  test('a program the admin listed asks wherever it starts a part of a command line, and only adds', () => {
    const admin = ['sbcast', 'scontrol']

    expect(kinds('sbcast a b', admin)).toEqual(['admin:sbcast'])
    expect(kinds('ls && /usr/bin/scontrol show job 5', admin)).toEqual(['admin:scontrol'])
    expect(kinds('nohup sbcast a b &', admin)).toEqual(['admin:sbcast'])
    expect(kinds('bash -c "scontrol update job 5"; sbcast a b', admin)).toEqual(['admin:sbcast', 'admin:scontrol'])
    expect(kinds('rm -r old; sbcast a b', admin)).toEqual(['rm-recursive', 'admin:sbcast'])
    expect(kinds('echo sbcast', admin)).toEqual([])
    expect(kinds('sbcast a b')).toEqual([])
    // No value of the admin's list takes a built-in kind off, and one that is no program name is not read.
    expect(kinds('rm -r old', ['rm', '!rm-recursive', '-rm-recursive', 'rm -r'])).toEqual(['rm-recursive', 'admin:rm'])
    expect(kinds('rm -r old', ['!rm-recursive', 'rm -r', ''])).toEqual(['rm-recursive'])
  })

  test('the reader is the deny list`s: it tells of every program and every simple command', () => {
    const programs: string[] = []
    let simples = 0

    walkHpcCommand('sudo ls; scancel -u bob | tee ~/.bashrc; echo $(su -c id) > f', {
      program: name => programs.push(name),
      simple: () => (simples += 1)
    })

    // No rule stops the walk: what the deny list would refuse is read through to the end.
    expect(programs).toEqual(['sudo', 'scancel', 'tee', 'su', 'echo'])
    expect(simples).toBe(5)
  })
})

describe('the admin`s list as main reads it', () => {
  const snapshotOf = (hpc: unknown) => ({ config: { ...bundled, hpc } })

  test('program names, each once, and nothing that is not one', () => {
    expect(
      hpcAskFirstCommands(snapshotOf({ ask_first_commands: ['sbcast', 'rm -r', '/bin/x', 'sbcast', 5, 'g++', ''] }))
    ).toEqual(['sbcast', 'g++'])

    for (const snapshot of [null, { config: {} }, snapshotOf({}), snapshotOf({ ask_first_commands: 'sbcast' })]) {
      expect(hpcAskFirstCommands(snapshot)).toEqual([])
    }

    expect(hpcAskFirstCommands({ config: bundled })).toEqual([])

    const many = Array.from({ length: HPC_MAX_ASK_FIRST_COMMANDS + 5 }, (_, at) => `p${at}`)

    expect(hpcAskFirstCommands(snapshotOf({ ask_first_commands: many }))).toHaveLength(HPC_MAX_ASK_FIRST_COMMANDS)
  })
})

// ── Behind the socket ───────────────────────────────────────────────────────

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** The socket as main installs it over the harness's cluster. `hpc` is the config's section, which a test changes. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const hpc: Record<string, unknown> = { login_host: '127.0.0.1', login_port: h.node.port }

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on' },
    hpc,
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const quit: (() => void)[] = []
  const window = fakeAthenaWindow()

  applyMainPolicies(source.snapshot())

  const server = installAthenaHpcSocket({
    modelAllowed: everyModel,
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    // Each call reads the config as it is now: what a config sync brings.
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config: { ...config, hpc: { ...hpc } } }) }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  const pointer = () => readPointer(h.athenaDir)

  const result = async (op: string, args: Record<string, unknown>) =>
    ((await request(pointer(), op, args)).result as { result: Record<string, unknown> }).result

  return {
    ask: (command: string, chat = 'chat-1') => result('ask_first', { chat, command }),
    h,
    hpc,
    pointer,
    run: (command: string, chat = 'chat-1') => result('run', { chat, command }),
    window
  }
}

describe.skipIf(!posix)('`ask_first` on the socket in main', () => {
  test('`rm -r` in the working directory asks, a write outside the write folders asks, an ordinary command does not', async () => {
    const { ask, h, pointer, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1', write_folders: [] })

    const sent = h.node.commands.length

    expect(await ask('rm -r old-results')).toEqual({ kinds: ['rm-recursive'], status: 'ask' })
    expect(await ask(`cd ${h.project} && rm -rf old-results`)).toEqual({ kinds: ['rm-recursive'], status: 'ask' })
    expect(await ask('find . -name "*.tmp" -delete')).toEqual({ kinds: ['find-delete'], status: 'ask' })
    expect(await ask('mv *.log old/')).toEqual({ kinds: ['mv-bulk'], status: 'ask' })
    expect(await ask('echo hi > notes.txt')).toEqual({ kinds: ['overwrite'], status: 'ask' })
    // Outside the session's write folders (here: the working directory alone), by a path the text says in full.
    expect(await ask(`cp results.csv ${h.clusterHome}/results.csv`)).toEqual({
      kinds: ['write-outside'],
      status: 'ask'
    })
    expect(await ask(`cp results.csv ${h.project}/copy.csv`)).toEqual({ status: 'run' })

    for (const command of ['ls -la', 'squeue', 'echo hi >> notes.txt', 'rm notes.txt', 'mv a b', 'sacct -j 1']) {
      expect(await ask(command), command).toEqual({ status: 'run' })
    }

    // A job goes through hpc_submit (slice 27): refused, so no card is shown for it.
    expect(await ask('sbatch job.sh')).toEqual({ code: 'use_hpc_submit', status: 'refused' })

    // Asking is answered from what main holds: nothing was sent to the login node.
    expect(h.node.commands.length).toBe(sent)
  })

  test('a program of `hpc.ask_first_commands` asks once the config names it, with no restart; on both lists it is refused', async () => {
    const { ask, hpc, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    expect(await ask('sbcast data.bin /tmp/data.bin')).toEqual({ status: 'run' })

    // The config sync brings the list.
    hpc.ask_first_commands = ['sbcast', 'scontrol']
    expect(await ask('sbcast data.bin data2.bin')).toEqual({ kinds: ['admin:sbcast'], status: 'ask' })
    expect(await ask('ls; scontrol show job 5')).toEqual({ kinds: ['admin:scontrol'], status: 'ask' })
    expect(await ask('rm -r x; sbcast a b')).toEqual({ kinds: ['rm-recursive', 'admin:sbcast'], status: 'ask' })
    expect(await ask('ls')).toEqual({ status: 'run' })

    // On both admin lists: refused, not asked. `run` is what refuses, and what records it.
    hpc.denied_commands = ['sbcast']
    expect(await ask('sbcast data.bin data2.bin')).toEqual({ code: 'denied_by_admin', status: 'refused' })
    expect(await run('sbcast data.bin data2.bin')).toMatchObject({ code: 'denied_by_admin', status: 'refused' })
    expect(await ask('scontrol show job 5')).toEqual({ kinds: ['admin:scontrol'], status: 'ask' })

    // And a config that names none again asks for neither. No config takes a built-in kind off.
    delete hpc.ask_first_commands
    delete hpc.denied_commands
    expect(await ask('sbcast data.bin data2.bin')).toEqual({ status: 'run' })
    hpc.ask_first_commands = []
    expect(await ask('rm -r old')).toEqual({ kinds: ['rm-recursive'], status: 'ask' })
  })

  test('a command main refuses is not asked about, and a chat with no session is not asked about anything', async () => {
    const { ask, h, pointer, window } = await install()

    // No session: the command will be answered `session_required`, so there is nothing to ask.
    expect(await ask('rm -rf old')).toEqual({ status: 'run' })
    expect(await ask('sudo rm -rf old')).toEqual({ code: 'denied_program', status: 'refused' })

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    expect(await ask('rm -rf old')).toEqual({ kinds: ['rm-recursive'], status: 'ask' })
    expect(await ask('sudo rm -rf old')).toEqual({ code: 'denied_program', status: 'refused' })
    expect(await ask('rm -rf old > ~/.bashrc')).toEqual({ code: 'shell_config_write', status: 'refused' })
    // The session is one chat's: another chat has none.
    expect(await ask('rm -rf old', 'chat-2')).toEqual({ status: 'run' })
    expect(h.node.commands.filter(command => command.includes('old'))).toEqual([])
  })

  test('arguments that are not a command are not read, and a paused cluster answers `paused`', async () => {
    const { h, pointer } = await install()

    for (const args of [
      {},
      { command: '' },
      { command: 7 },
      { chat: 'chat-1' },
      { chat: 7, command: 'ls' },
      { command: 'ls', accepted: true },
      { command: 'ls\0rm' }
    ]) {
      expect((await request(pointer(), 'ask_first', args)).result, JSON.stringify(args)).toMatchObject({
        error: 'bad_request',
        ok: false
      })
    }

    h.cluster.setPaused({ paused: true })
    expect((await request(pointer(), 'ask_first', { command: 'rm -r x' })).result).toMatchObject({
      error: 'paused',
      message: HPC_SOCKET_ERRORS.paused,
      ok: false
    })
  })

  // The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path).
  const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
  const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
  const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
  const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

  describe.skipIf(!realPlugin)('with the real athena_hpc plugin', () => {
    /** Call something of the plugin's `tools` module in its own interpreter, as hermes would. */
    const python = (h: ShellHarness, code: string, args: Record<string, unknown>, chat = 'chat-1') =>
      new Promise<unknown>((resolve, reject) => {
        execFile(
          athenaPython,
          [
            '-I',
            '-B',
            '-c',
            [
              'import json, sys',
              'sys.path.insert(0, sys.argv[1])',
              'from athena_hpc import tools',
              ...PLUGIN_MODEL_ALLOWED,
              'args, chat = json.loads(sys.argv[2]), json.loads(sys.argv[3])',
              `print(json.dumps(${code}))`
            ].join('; '),
            pluginSource,
            JSON.stringify(args),
            JSON.stringify(chat)
          ],
          { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
          (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout)))
        )
      })

    const hook = (h: ShellHarness, args: Record<string, unknown>, chat = 'chat-1') =>
      python(h, 'tools.pre_tool_call(api_request_id="r1", tool_name="hpc_run", args=args, session_id=chat)', args, chat) as Promise<null | {
        action: string
        message: string
        rule_key: string
      }>

    const tool = (h: ShellHarness, args: Record<string, unknown>, chat = 'chat-1') =>
      python(h, 'json.loads(tools.hpc_run(args, session_id=chat))', args, chat) as Promise<Record<string, unknown>>

    test('the hook answers hermes a card for `rm -r`, with the command and why; on Run the command runs', async () => {
      const { h, pointer, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })
      mkdirSync(path.join(h.project, 'old-results'))
      writeFileSync(path.join(h.project, 'old-results', 'a.txt'), 'a')

      const command = 'rm -r old-results'
      const card = await hook(h, { command })

      expect(card).toEqual({
        action: 'approve',
        message: expect.stringContaining(`Run this command on the HPC cluster?\n\n${command}\n\n`),
        rule_key: 'hpc:rm-recursive'
      })
      expect(card!.message).toMatch(/deletes folders and everything in them/)
      expect(card!.message).not.toMatch(/hermes/i)

      // Until hermes calls the tool (the user pressed Run) nothing has run: the hook only asked main a question.
      expect(existsSync(path.join(h.project, 'old-results'))).toBe(true)

      // Run: hermes calls the tool, and main runs the command.
      expect(await tool(h, { command })).toMatchObject({ exit_code: 0, status: 'done' })
      expect(existsSync(path.join(h.project, 'old-results'))).toBe(false)
    })

    test('an ordinary command, a refused one, and a call that starts no command get no card', async () => {
      const { h, pointer, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })

      expect(await hook(h, { command: 'ls -la' })).toBeNull()
      expect(await hook(h, { command: 'sudo rm -rf /' })).toBeNull()
      expect(await tool(h, { command: 'sudo rm -rf /' })).toMatchObject({ code: 'denied_program', status: 'refused' })
      expect(await hook(h, { action: 'wait' })).toBeNull()
      // Another chat has no session: no card, and its command is answered that it needs one.
      expect(await hook(h, { command: 'rm -r x' }, 'chat-2')).toBeNull()
      expect(await tool(h, { command: 'rm -r x' }, 'chat-2')).toMatchObject({ status: 'session_required' })
    })

    test('each kind has its own rule key, so "allow this session" covers that kind only; the admin`s program has its own', async () => {
      const { h, hpc, pointer, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })
      hpc.ask_first_commands = ['sbcast']

      const keys: Record<string, string> = {}

      for (const command of [
        'rm -rf a',
        'rm -r b/c',
        'find . -delete',
        'mv *.log old/',
        'echo x > f',
        'touch /etc/x',
        'sbcast a b',
        'rm -r a > log'
      ]) {
        keys[command] = (await hook(h, { command }))!.rule_key
      }

      expect(keys).toEqual({
        'echo x > f': 'hpc:overwrite',
        'find . -delete': 'hpc:find-delete',
        'mv *.log old/': 'hpc:mv-bulk',
        'rm -r a > log': 'hpc:overwrite+rm-recursive',
        'rm -r b/c': 'hpc:rm-recursive',
        'rm -rf a': 'hpc:rm-recursive',
        'sbcast a b': 'hpc:admin:sbcast',
        'touch /etc/x': 'hpc:write-outside'
      })
    })

    test('while cluster access is paused the hook shows no card, and the tool says it is paused', async () => {
      const { h, pointer, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })
      h.cluster.setPaused({ paused: true })

      expect(await hook(h, { command: 'rm -r x' })).toBeNull()
      expect(await tool(h, { command: 'rm -r x' })).toMatchObject({ status: 'paused' })
    })
  })

  test('main cannot tell whether a card was shown: a command of the list written straight to the socket runs', async () => {
    const { h, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    mkdirSync(path.join(h.project, 'old-results'))

    // No `ask_first`, no card, no plugin: this is why the ask-first list is a guard against the model's mistakes
    // and not a boundary. What must hold whatever a card did is the deny list and the file tool's folders.
    expect(await run('rm -r old-results')).toMatchObject({ exit_code: 0, status: 'done' })
    expect(existsSync(path.join(h.project, 'old-results'))).toBe(false)
  })
})
