// F19 slice 19: the session the user accepts before the agent acts on the cluster in a chat. Before one is
// accepted `run` answers that a session must be proposed; the proposal reaches the Athena window with the four
// values, filled from the saved settings; Cancel changes nothing; what the user changed is what takes effect and
// what the agent is told; a dialog nobody answers in time is answered `waiting` and can still be accepted; after
// Accept the chat's shell is in the working directory with the account, the partition and the environment setup in
// place, and `status` reports the session; and nothing on the socket can accept a session, only the window.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts); the window is a stand-in
// (hpc-agent-session.test-helper.ts).
// Slice 20: the session last accepted in a working directory is saved; a new chat that proposes nothing else is
// shown it as "the same as last time"; Edit, a difference or another working directory give the full dialog; an
// Accept replaces what is saved; and deleting the HPC settings removes the saved sessions.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import {
  HPC_AGENT_SESSION_TIMINGS,
  HpcAgentSessions,
  type HpcAgentSessionTimings,
  hpcSessionAttention,
  type HpcSessionResult,
  hpcSessionStartCommand
} from './hpc-agent-session'
import {
  checkHpcSessionValues,
  HPC_SESSION_CHANNELS,
  HPC_SESSION_MAX_SETUP_BYTES,
  type HpcSessionRequest
} from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { HPC_RUN_MAX_WAIT_SECONDS, hpcChatKey } from './hpc-run'
import { HPC_SAVED_SESSIONS_FILE, readHpcSavedSessions } from './hpc-saved-sessions'
import {
  realHomeTouched,
  SHELL_PASSWORD,
  SHELL_USER,
  type ShellHarness,
  type ShellHarnessOptions,
  startShellHarness
} from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_MAX_DEADLINE_MS, HpcSocketError } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcStatusOp, type HpcStatusResult } from './hpc-status'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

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

const never = () => new AbortController().signal

interface Launch {
  /** How often main asked for the user's eye. */
  attention: () => number
  h: ShellHarness
  log: string[]
  /** One `session` request, as the socket's operation answers it. */
  propose: (args?: Record<string, unknown>, signal?: AbortSignal) => Promise<HpcSessionResult>
  sessions: HpcAgentSessions
  /** The open requests as the window was last told them. */
  shown: () => HpcSessionRequest[]
  /** One `status` request of a chat. */
  status: (chat?: string) => Promise<HpcStatusResult>
  /** Wait until the window is shown a request. */
  untilShown: () => Promise<HpcSessionRequest>
  window: { open: boolean }
}

/** One launch of the app on a node that runs real commands, set up and signed in, with the real sessions. */
async function launch(
  options: { harness?: ShellHarnessOptions; timings?: Partial<HpcAgentSessionTimings> } = {}
): Promise<Launch> {
  const told: HpcSessionRequest[][] = []
  const log: string[] = []
  const window = { open: true }
  let attention = 0
  // The `run` operation of the harness asks the sessions made below.
  const later: { sessions?: HpcAgentSessions } = {}

  const h = await startShellHarness({
    ...options.harness,
    sessions: {
      accepted: key => later.sessions!.accepted(key),
      prepare: (key, client) => later.sessions!.prepare(key, client)
    }
  })

  open.push(h)
  h.setUp()

  const sessions = new HpcAgentSessions({
    athenaDir: h.athenaDir,
    attention: () => {
      attention += 1
    },
    cluster: h.cluster,
    hasWindow: () => window.open,
    log: line => log.push(line),
    onChange: requests => told.push(requests),
    shell: h.shell,
    timings: { applyWaitMs: 5000, setupMs: 5000, waitMs: 5000, ...options.timings }
  })

  later.sessions = sessions

  const op = sessions.op()
  const status = hpcStatusOp(h.cluster, { commandTimeoutMs: 3000, session: chat => sessions.report(chat) })
  const shown = () => told.at(-1) ?? []

  return {
    attention: () => attention,
    h,
    log,
    propose: (args = { chat: 'chat-1' }, signal = never()) => op.run(args, { signal }) as Promise<HpcSessionResult>,
    sessions,
    shown,
    status: (chat = 'chat-1') => status.run({ chat }, { signal: never() }) as Promise<HpcStatusResult>,
    untilShown: async () => {
      await vi.waitFor(() => expect(shown()).toHaveLength(1))

      return shown()[0]!
    },
    window
  }
}

/** Propose for a chat and press Accept on what is shown, with `changes` typed over it. */
async function accept(
  app: Launch,
  args: Record<string, unknown> = { chat: 'chat-1' },
  changes: Record<string, null | string> = {}
): Promise<HpcSessionResult> {
  const asked = app.propose(args)
  const shown = await app.untilShown()

  expect(app.sessions.answer({ action: 'accept', id: shown.id, values: { ...shown.values, ...changes } })).toEqual({
    ok: true
  })

  return asked
}

// What a proposal that names no folders is shown with (slice 22): the extra write folders of the settings, none here.
// No `/scratch` folder is added (F23: the cluster has none per user). A session has no read folders (slice 48).
const FOLDERS = { writeFolders: [] as string[] }
const WIRE_FOLDERS = { write_folders: FOLDERS.writeFolders }

/** A session as it is read back from the saved file: accepted with the folders the dialog showed. */
const saved = (values: object) => ({ foldersAccepted: true, values: { ...FOLDERS, ...values } })

const done = (output: string) => expect.objectContaining({ exit_code: 0, output, status: 'done' })

describe('the rules of a session`s values', () => {
  test('a session passes with the rules of the settings form, and is kept as checked', () => {
    expect(
      checkHpcSessionValues({
        account: ' lab_a ',
        environmentSetup: '  module load R/4.3\r\nexport X=1\n',
        partition: '',
        workingDirectory: '/hpf/projects//lab/run1/'
      })
    ).toEqual({
      values: {
        account: 'lab_a',
        environmentSetup: 'module load R/4.3\nexport X=1',
        partition: null,
        workingDirectory: '/hpf/projects/lab/run1',
        writeFolders: []
      }
    })
    expect(checkHpcSessionValues({ workingDirectory: '/hpf/projects/lab' })).toEqual({
      values: {
        account: null,
        environmentSetup: '',
        partition: null,
        workingDirectory: '/hpf/projects/lab',
        writeFolders: []
      }
    })
  })

  test('what is refused: a path that is not absolute or holds a control character, a name Slurm has not, a setup too long', () => {
    const problems = (input: unknown) => (checkHpcSessionValues(input) as { problems: unknown }).problems

    expect(problems({})).toEqual({ workingDirectory: 'required' })
    expect(problems({ workingDirectory: 'projects/lab' })).toEqual({ workingDirectory: 'not_absolute' })
    expect(problems({ workingDirectory: '/' })).toEqual({ workingDirectory: 'root' })
    expect(problems({ workingDirectory: '/hpf' })).toEqual({ workingDirectory: 'shared_parent' })
    expect(problems({ workingDirectory: '/hpf/a/../b' })).toEqual({ workingDirectory: 'invalid' })
    expect(problems({ workingDirectory: '/hpf/a\nb/c' })).toEqual({ workingDirectory: 'invalid' })
    expect(problems({ workingDirectory: `/hpf/${'a'.repeat(1100)}` })).toEqual({ workingDirectory: 'invalid' })
    expect(problems({ account: 'a b', partition: '-p; rm', workingDirectory: '/hpf/x/y' })).toEqual({
      account: 'invalid',
      partition: 'invalid'
    })
    expect(problems({ account: 7, workingDirectory: '/hpf/x/y' })).toEqual({ account: 'invalid' })
    expect(problems({ environmentSetup: 'echo \u0007', workingDirectory: '/hpf/x/y' })).toEqual({
      environmentSetup: 'invalid'
    })
    expect(problems({ environmentSetup: 'echo \0', workingDirectory: '/hpf/x/y' })).toEqual({
      environmentSetup: 'invalid'
    })
    expect(problems({ environmentSetup: ['module load R'], workingDirectory: '/hpf/x/y' })).toEqual({
      environmentSetup: 'invalid'
    })
    expect(
      problems({ environmentSetup: 'x'.repeat(HPC_SESSION_MAX_SETUP_BYTES + 1), workingDirectory: '/hpf/x/y' })
    ).toEqual({ environmentSetup: 'too_long' })
    expect(
      checkHpcSessionValues({ environmentSetup: 'x'.repeat(HPC_SESSION_MAX_SETUP_BYTES), workingDirectory: '/hpf/x/y' })
    ).toHaveProperty('values')
  })

  test('the command a shell is started with sets the account and the partition for sbatch, salloc and srun', () => {
    const values = {
      account: null,
      environmentSetup: '',
      partition: null,
      workingDirectory: '/hpf/x/y',
      writeFolders: []
    }

    expect(hpcSessionStartCommand(values)).toBe(':')
    expect(
      hpcSessionStartCommand({ ...values, account: 'lab_a', environmentSetup: 'module load R', partition: 'short' })
    ).toBe(
      [
        "export SBATCH_ACCOUNT='lab_a' SALLOC_ACCOUNT='lab_a' SLURM_ACCOUNT='lab_a'",
        "export SBATCH_PARTITION='short' SALLOC_PARTITION='short' SLURM_PARTITION='short'",
        'module load R'
      ].join('\n')
    )
  })

  test('the waits fit the socket`s limit for a request, which is under the 420 s of a tool call', () => {
    const { applyWaitMs, waitMs } = HPC_AGENT_SESSION_TIMINGS

    const sessions = new HpcAgentSessions({
      athenaDir: '/nowhere',
      cluster: {} as never,
      hasWindow: () => false,
      shell: {} as never
    })

    expect(waitMs).toBe(HPC_RUN_MAX_WAIT_SECONDS * 1000)
    expect(sessions.op().deadlineMs).toBeGreaterThan(waitMs + applyWaitMs)
    expect(sessions.op().deadlineMs).toBeLessThan(HPC_SOCKET_MAX_DEADLINE_MS)
  })

  test('asking for the user`s eye bounces or flashes, and never when a window is in front', () => {
    const made = (focused: boolean) => {
      const calls: string[] = []
      const listeners: (() => void)[] = []

      const win = {
        flashFrame: (on: boolean) => void calls.push(`flash:${on}`),
        isDestroyed: () => false,
        isFocused: () => focused,
        once: (_event: string, listener: () => void) => (listeners.push(listener), win)
      }

      const app = { dock: { bounce: (type?: string) => calls.push(`bounce:${type}`) } }

      return { app, calls, listeners, win: win as never }
    }

    const mac = made(false)

    hpcSessionAttention(mac.app, [mac.win], 'darwin')
    expect(mac.calls).toEqual(['bounce:informational'])

    const windows = made(false)

    hpcSessionAttention(windows.app, [windows.win], 'win32')
    expect(windows.calls).toEqual(['flash:true'])
    windows.listeners.forEach(listener => listener())
    expect(windows.calls).toEqual(['flash:true', 'flash:false'])

    const front = made(true)

    hpcSessionAttention(front.app, [front.win], 'darwin')
    hpcSessionAttention(front.app, [front.win], 'linux')
    hpcSessionAttention(front.app, [], 'linux')
    expect(front.calls).toEqual([])
  })
})

describe.skipIf(!posix)('a session, proposed and answered', () => {
  test('before a session is accepted, `run` answers that one must be proposed, and nothing runs', async () => {
    const app = await launch()

    expect(await app.h.run('echo ran > ~/ran.txt')).toEqual({ status: 'session_required' })
    expect(await app.h.run('echo ran > ~/ran.txt', null)).toEqual({ status: 'session_required' })
    expect(existsSync(path.join(app.h.clusterHome, 'ran.txt'))).toBe(false)
    expect(app.h.node.commands).toEqual([])
    // `status` works without one, and says there is none.
    expect(await app.status()).toMatchObject({
      connected: true,
      session: null,
      session_dialog_open: false,
      status: 'connected'
    })
    expect(app.shown()).toEqual([])
  })

  test('the window is shown the values, filled from the saved settings; Cancel changes nothing', async () => {
    const app = await launch()

    app.h.cluster.save({ account: 'lab_a', partition: 'short', projectFolder: app.h.project, username: SHELL_USER })

    const asked = app.propose({ chat: 'chat-1' })
    const shown = await app.untilShown()

    expect(shown).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      sameAsLast: false,
      values: {
        account: 'lab_a',
        environmentSetup: '',
        partition: 'short',
        workingDirectory: app.h.project,
        ...FOLDERS
      }
    })
    expect(app.attention()).toBe(1)
    expect(await app.status()).toMatchObject({ session: null, session_dialog_open: true })
    // Another chat has no dialog.
    expect(await app.status('chat-2')).toMatchObject({ session: null, session_dialog_open: false })

    expect(app.sessions.answer({ action: 'cancel', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'cancelled' })
    expect(app.shown()).toEqual([])
    expect(await app.status()).toMatchObject({ session: null, session_dialog_open: false })
    expect(await app.h.run('echo ran > ~/ran.txt')).toEqual({ status: 'session_required' })
    expect(existsSync(path.join(app.h.clusterHome, 'ran.txt'))).toBe(false)
    expect(app.h.node.commands.filter(line => line.startsWith('bash '))).toEqual([])
  })

  test('what the agent proposes is shown in place of the saved settings', async () => {
    const app = await launch()
    const work = path.join(app.h.project, 'run1')

    mkdirSync(work)
    app.h.cluster.save({ account: 'lab_a', partition: 'short', projectFolder: app.h.project, username: SHELL_USER })

    const asked = app.propose({
      account: 'lab_b',
      chat: 'chat-1',
      environment_setup: 'export FROM_SETUP=yes',
      // An empty value is a proposal too: no partition.
      partition: '',
      working_directory: `${work}/`
    })

    const shown = await app.untilShown()

    expect(shown.values).toEqual({
      account: 'lab_b',
      environmentSetup: 'export FROM_SETUP=yes',
      partition: null,
      workingDirectory: work,
      ...FOLDERS
    })
    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })
    expect(await asked).toEqual({
      changed: [],
      job_notices: false,
      environment: 'applied',
      session: {
        account: 'lab_b',
        environment_setup: 'export FROM_SETUP=yes',
        partition: null,
        working_directory: work,
        ...WIRE_FOLDERS
      },
      shell: 'chat',
      status: 'accepted'
    })
  })

  test('after Accept the shell is in the working directory with the account, the partition and the setup, and `status` reports the session', async () => {
    const app = await launch({
      harness: { profile: 'module() { export LOADED="$LOADED:$2"; }\nexport -f module\nexport FROM_PROFILE=1\n' }
    })

    const work = path.join(app.h.project, 'run1')

    mkdirSync(work)

    const session = {
      account: 'lab_a',
      environment_setup: 'module load R/4.3\nexport FROM_SETUP="set up"',
      partition: 'short',
      working_directory: work,
      ...WIRE_FOLDERS
    }

    expect(await accept(app, { chat: 'chat-1', ...session })).toEqual({
      changed: [],
      job_notices: false,
      environment: 'applied',
      session,
      shell: 'chat',
      status: 'accepted'
    })
    expect(await app.status()).toMatchObject({
      session: { ...session, environment: 'applied' },
      session_dialog_open: false,
      status: 'connected'
    })

    expect(await app.h.run('pwd; echo "$LOADED|$FROM_SETUP|$FROM_PROFILE"')).toEqual(done(`${work}\n:R/4.3|set up|1\n`))
    expect(
      await app.h.run(
        'echo "$SBATCH_ACCOUNT $SALLOC_ACCOUNT $SLURM_ACCOUNT $SBATCH_PARTITION $SALLOC_PARTITION $SLURM_PARTITION"'
      )
    ).toEqual(done('lab_a lab_a lab_a short short short\n'))
    // Exported: a job script the command starts sees them.
    expect(await app.h.run('bash -c \'echo "$SBATCH_ACCOUNT/$SLURM_PARTITION"\'')).toEqual(done('lab_a/short\n'))
    // The setup ran once: what a command changes is not set up again by the next.
    expect(await app.h.run('export FROM_SETUP=changed; cd /tmp')).toEqual(done(''))
    expect(await app.h.run('pwd; echo "$FROM_SETUP|$LOADED"')).toEqual(done('/tmp\nchanged|:R/4.3\n'))
    // Another chat has no session.
    expect(await app.h.run('pwd', 'chat-2')).toEqual({ status: 'session_required' })
    expect(await app.status('chat-2')).toMatchObject({ session: null })
  })

  test('values the user changed in the dialog are the ones that take effect, and the agent is told them', async () => {
    const app = await launch()
    const work = path.join(app.h.project, 'mine')

    mkdirSync(work)

    const result = await accept(
      app,
      { account: 'lab_a', chat: 'chat-1', environment_setup: 'export WHO=agent', partition: 'short' },
      { account: 'lab_b', environmentSetup: 'export WHO=user', partition: '', workingDirectory: work }
    )

    const session = {
      account: 'lab_b',
      environment_setup: 'export WHO=user',
      partition: null,
      working_directory: work,
      ...WIRE_FOLDERS
    }

    expect(result).toEqual({
      changed: ['working_directory', 'account', 'partition', 'environment_setup'],
      job_notices: false,
      environment: 'applied',
      session,
      shell: 'chat',
      status: 'accepted'
    })
    expect(await app.status()).toMatchObject({ session: { ...session, environment: 'applied' } })
    expect(await app.h.run('pwd; echo "$WHO|$SBATCH_ACCOUNT|${SBATCH_PARTITION-unset}"')).toEqual(
      done(`${work}\nuser|lab_b|unset\n`)
    )
  })

  test('"Let the agent go on when a job ends" is the window`s alone: off unless ticked there, and never from the agent', async () => {
    const app = await launch()

    // Not ticked: off.
    expect(await accept(app, { chat: 'chat-1' })).toMatchObject({ job_notices: false, status: 'accepted' })
    expect(app.sessions.jobNotices(hpcChatKey(app.h.athenaDir, 'chat-1'))).toBe(false)

    // Ticked in the window: on, for that chat only.
    const asked = app.propose({ chat: 'chat-2' })
    const shown = await app.untilShown()

    expect(app.sessions.answer({ action: 'accept', id: shown.id, jobNotices: true, values: shown.values })).toEqual({
      ok: true
    })
    expect(await asked).toMatchObject({ job_notices: true, status: 'accepted' })
    expect(app.sessions.jobNotices(hpcChatKey(app.h.athenaDir, 'chat-2'))).toBe(true)
    expect(app.sessions.jobNotices(hpcChatKey(app.h.athenaDir, 'chat-1'))).toBe(false)
    // Only `true` ticks it.
    expect(app.sessions.jobNotices(hpcChatKey(app.h.athenaDir, 'chat-3'))).toBe(false)

    // The agent cannot propose it.
    for (const name of ['job_notices', 'jobNotices']) {
      await expect(app.propose({ chat: 'chat-3', [name]: true })).rejects.toEqual(new HpcSocketError('bad_request'))
    }
  })

  test('a dialog nobody answers in the wait time is answered `waiting`; accepted later, `status` reports the session', async () => {
    const app = await launch({ timings: { waitMs: 300 } })
    const started = Date.now()

    expect(await app.propose({ chat: 'chat-1', environment_setup: 'export LATE=1' })).toEqual({ status: 'waiting' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(290)

    // The dialog is still there, and still nothing runs.
    const shown = app.shown()[0]!

    expect(await app.status()).toMatchObject({ session: null, session_dialog_open: true })
    expect(await app.h.run('echo no')).toEqual({ status: 'session_required' })

    expect(app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    await vi.waitFor(async () =>
      expect(await app.status()).toMatchObject({
        session: { environment: 'applied', environment_setup: 'export LATE=1', working_directory: app.h.project },
        session_dialog_open: false
      })
    )
    expect(await app.h.run('pwd; echo $LATE')).toEqual(done(`${app.h.project}\n1\n`))
  })

  test('a command right after a late Accept waits for the shell to be started from the session', async () => {
    const app = await launch({ timings: { waitMs: 100 } })

    expect(await app.propose({ chat: 'chat-1', environment_setup: 'sleep 0.5; export SLOW=ready' })).toEqual({
      status: 'waiting'
    })

    const shown = app.shown()[0]!

    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })
    expect(await app.status()).toMatchObject({ session: { environment: 'not_applied', reason: 'starting' } })
    expect(await app.h.run('echo $SLOW')).toEqual(done('ready\n'))
  })

  test('whoever asked leaving keeps the dialog open', async () => {
    const app = await launch()
    const leaving = new AbortController()
    const asked = app.propose({ chat: 'chat-1' }, leaving.signal)

    await app.untilShown()
    leaving.abort()
    await expect(asked).rejects.toEqual(new HpcSocketError('timeout'))
    expect(app.shown()).toHaveLength(1)
  })

  test('a second proposal for a chat whose dialog is open joins that dialog', async () => {
    const app = await launch()
    const first = app.propose({ chat: 'chat-1', environment_setup: 'export N=first' })
    const shown = await app.untilShown()
    const second = app.propose({ chat: 'chat-1', environment_setup: 'export N=second' })
    // Another chat gets a dialog of its own.
    const other = app.propose({ chat: 'chat-2' })

    await vi.waitFor(() => expect(app.shown()).toHaveLength(2))
    expect(app.shown()[0]).toEqual(shown)
    expect(app.attention()).toBe(2)

    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })

    const answers = await Promise.all([first, second])

    expect(answers[0]).toMatchObject({ session: { environment_setup: 'export N=first' }, status: 'accepted' })
    expect(answers[1]).toEqual(answers[0])
    expect(app.shown()).toHaveLength(1)
    app.sessions.answer({ action: 'cancel', id: app.shown()[0]!.id })
    expect(await other).toEqual({ status: 'cancelled' })
    expect(await app.h.run('echo $N')).toEqual(done('first\n'))
  })

  test('with no Athena window open the answer says so, and no dialog is kept', async () => {
    const app = await launch()

    app.window.open = false
    expect(await app.propose()).toEqual({ status: 'no_window' })
    expect(app.shown()).toEqual([])
    expect(app.attention()).toBe(0)
    expect(await app.status()).toMatchObject({ session: null, session_dialog_open: false })

    app.window.open = true
    expect(await accept(app)).toMatchObject({ status: 'accepted' })
  })

  test('a proposal main would refuse is answered with what is wrong, and no dialog opens', async () => {
    const app = await launch()

    expect(
      await app.propose({
        account: 'not an account',
        chat: 'chat-1',
        environment_setup: 'echo \u0001',
        partition: '--partition=x',
        working_directory: 'relative/path'
      })
    ).toEqual({
      problems: {
        account: 'invalid',
        environment_setup: 'invalid',
        partition: 'invalid',
        working_directory: 'not_absolute'
      },
      status: 'invalid'
    })
    expect(await app.propose({ chat: 'chat-1', working_directory: '/' })).toEqual({
      problems: { working_directory: 'root' },
      status: 'invalid'
    })
    expect(app.shown()).toEqual([])

    // Arguments that are not a proposal at all.
    for (const args of [
      { chat: 7 },
      { chat: 'x'.repeat(300) },
      { working_directory: 7 },
      { account: ['a'] },
      { environment_setup: 'x'.repeat(20_000) }
    ]) {
      await expect(app.propose(args)).rejects.toEqual(new HpcSocketError('bad_request'))
    }
  })

  test('what comes back from the window is checked again, and an answer must name an open request', async () => {
    const app = await launch()
    const asked = app.propose()
    const shown = await app.untilShown()

    expect(
      app.sessions.answer({
        action: 'accept',
        id: shown.id,
        values: { account: 'a b', environmentSetup: 'x\u0000', partition: 'ok', workingDirectory: '../up' }
      })
    ).toEqual({
      ok: false,
      problems: { account: 'invalid', environmentSetup: 'invalid', workingDirectory: 'not_absolute' }
    })
    // An Accept with no values is not one.
    expect(app.sessions.answer({ action: 'accept', id: shown.id })).toEqual({
      ok: false,
      problems: { workingDirectory: 'required' }
    })
    // The request is still open and nothing took effect.
    expect(app.shown()).toEqual([shown])
    expect(await app.h.run('echo no')).toEqual({ status: 'session_required' })

    for (const answer of [
      { action: 'accept', id: 'f'.repeat(32), values: shown.values },
      { action: 'accept', values: shown.values },
      { action: 'approve', id: shown.id, values: shown.values },
      { id: shown.id },
      null,
      'accept'
    ]) {
      expect(app.sessions.answer(answer)).toEqual({ ok: false, reason: 'gone' })
    }

    expect(app.shown()).toEqual([shown])
    expect(app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    expect(await asked).toMatchObject({ status: 'accepted' })
    // Answered once: the id is spent.
    expect(app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({
      ok: false,
      reason: 'gone'
    })
  })

  test('an environment setup that fails is reported with its output, and not passed over', async () => {
    const app = await launch()

    const result = await accept(app, {
      chat: 'chat-1',
      environment_setup: 'export BEFORE=1; echo "no such module: R/9"; false'
    })

    expect(result).toMatchObject({
      environment: 'failed',
      exit_code: 1,
      output: 'no such module: R/9\n',
      status: 'accepted'
    })
    expect(await app.status()).toMatchObject({
      session: { environment: 'failed', exit_code: 1, output: 'no such module: R/9\n' }
    })
    // The agent was told: its commands run, in the working directory, with what the setup did before it failed.
    expect(await app.h.run('pwd; echo $BEFORE')).toEqual(done(`${app.h.project}\n1\n`))
  })

  test('a setup that failed after the tool stopped waiting is told by the chat`s next command, once', async () => {
    const app = await launch({ timings: { waitMs: 100 } })

    expect(await app.propose({ chat: 'chat-1', environment_setup: 'echo broken >&2; exit 3' })).toEqual({
      status: 'waiting'
    })

    const shown = app.shown()[0]!

    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })
    expect(await app.h.run('echo ran > ~/ran.txt')).toEqual({
      exit_code: 3,
      output: 'broken\n',
      status: 'session_setup_failed'
    })
    expect(existsSync(path.join(app.h.clusterHome, 'ran.txt'))).toBe(false)
    expect(app.h.records.at(-1)).toMatchObject({ outcome: 'session_setup_failed' })
    expect(await app.h.run('pwd')).toEqual(done(`${app.h.project}\n`))
  })

  test('a setup that takes too long is stopped and reported as failed', async () => {
    const app = await launch({ timings: { setupMs: 300 } })
    const result = await accept(app, { chat: 'chat-1', environment_setup: 'echo begun; sleep 47.4242' })

    expect(result).toMatchObject({
      environment: 'failed',
      exit_code: null,
      output: expect.stringContaining('begun'),
      status: 'accepted'
    })
    await vi.waitFor(() => expect(app.h.node.running()).toBe(0))
    expect(await app.h.run('pwd')).toEqual(done(`${app.h.project}\n`))
  })

  test('a working directory that is not there: accepted, not started, and said by the next command until it is', async () => {
    const app = await launch()
    const work = path.join(app.h.project, 'not-yet')
    const result = await accept(app, { chat: 'chat-1', environment_setup: 'export SET=1', working_directory: work })

    expect(result).toMatchObject({ environment: 'not_applied', reason: 'start_folder_missing', status: 'accepted' })
    expect(await app.h.run('echo ran > ~/ran.txt')).toEqual({ status: 'start_folder_missing', working_directory: work })
    expect(existsSync(path.join(app.h.clusterHome, 'ran.txt'))).toBe(false)

    mkdirSync(work)
    expect(await app.h.run('pwd; echo $SET')).toEqual(done(`${work}\n1\n`))
    expect(await app.status()).toMatchObject({ session: { environment: 'applied' } })
  })

  test('a session accepted with the connection down is applied by the chat`s next command', async () => {
    const app = await launch({ timings: { waitMs: 100 } })

    expect(await app.propose({ chat: 'chat-1', environment_setup: 'export SET=1' })).toEqual({ status: 'waiting' })

    const shown = app.shown()[0]!

    // Signed out between the proposal and the Accept: the session is accepted all the same, and kept.
    app.h.cluster.signOut()
    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })
    expect(await app.status()).toMatchObject({
      session: { environment: 'not_applied', reason: 'not_signed_in' },
      status: 'not_signed_in'
    })
    expect(await app.h.run('echo no')).toEqual({ status: 'not_signed_in' })

    app.h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)
    expect(await app.h.run('echo $SET')).toEqual(done('1\n'))
  })

  test('a newly accepted session for a chat resets the chat`s shell to the new session', async () => {
    const app = await launch()
    const work = path.join(app.h.project, 'second')

    mkdirSync(work)
    await accept(app, { account: 'lab_a', chat: 'chat-1', environment_setup: 'export FIRST=1' })
    expect(await app.h.run('cd /tmp; export MINE=kept; echo "$FIRST $SBATCH_ACCOUNT"')).toEqual(done('1 lab_a\n'))

    expect(
      await accept(app, { account: '', chat: 'chat-1', environment_setup: 'export SECOND=2', working_directory: work })
    ).toMatchObject({ environment: 'applied', session: { account: null, working_directory: work } })
    expect(await app.h.run('pwd; echo "${FIRST-none} ${MINE-none} ${SBATCH_ACCOUNT-none} $SECOND"')).toEqual(
      done(`${work}\nnone none none 2\n`)
    )
  })

  test('a new session accepted while a command of the chat runs is applied once that command is over', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1', environment_setup: 'export N=1' })
    expect(await app.h.run('sleep 47.4242', 'chat-1', 0)).toMatchObject({ status: 'running' })
    expect(await accept(app, { chat: 'chat-1', environment_setup: 'export N=2' })).toMatchObject({
      environment: 'not_applied',
      reason: 'busy',
      status: 'accepted'
    })
    expect(await app.h.run('echo $N')).toEqual({ status: 'busy' })
    expect(await app.h.interrupt()).toMatchObject({ status: 'interrupted' })
    expect(await app.h.run('echo $N')).toEqual(done('2\n'))
  })

  test('a request with no chat id has the one session of the Profile', async () => {
    const app = await launch()

    expect(await accept(app, { environment_setup: 'export WHO=profile' })).toMatchObject({
      shell: 'profile',
      status: 'accepted'
    })
    expect(await app.h.run('echo $WHO', null)).toMatchObject({ output: 'profile\n', shell: 'profile' })
    expect(await app.h.run('echo $WHO', null)).toMatchObject({ output: 'profile\n' })
    // A chat with an id has its own, and none yet.
    expect(await app.h.run('echo $WHO', 'chat-1')).toEqual({ status: 'session_required' })
  })

  test('a cluster that is not set up, or not signed in, is said before any dialog', async () => {
    const app = await launch()

    app.h.cluster.signOut()
    expect(await app.propose()).toEqual({ status: 'not_signed_in' })
    app.h.cluster.delete()
    expect(await app.propose()).toEqual({ status: 'not_configured' })
    expect(app.shown()).toEqual([])
  })

  test('signing out keeps the session; deleting the settings closes the dialogs and drops the sessions', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1', environment_setup: 'export KEPT=1' })
    app.h.cluster.signOut()
    expect(await app.status()).toMatchObject({ session: { environment: 'applied' }, status: 'not_signed_in' })
    app.h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)
    expect(await app.h.run('echo $KEPT')).toEqual(done('1\n'))

    // As main installs it: the sessions are told when the settings are deleted.
    app.h.cluster.onReset(() => app.sessions.drop())

    const asked = app.propose({ chat: 'chat-2' })

    await app.untilShown()
    app.h.cluster.delete()
    expect(await asked).toEqual({ status: 'closed' })
    expect(app.shown()).toEqual([])

    app.h.setUp()
    expect(await app.status()).toMatchObject({ session: null, session_dialog_open: false })
    expect(await app.h.run('echo no')).toEqual({ status: 'session_required' })
  })

  test('a session accepted under one HPC user name is over when another is saved', async () => {
    const app = await launch()

    await accept(app)
    expect(app.sessions.accepted(hpcChatKey(app.h.athenaDir, 'chat-1'))).toBe(true)
    app.h.cluster.save({ projectFolder: app.h.project, username: 'someoneelse' })
    expect(await app.status()).toMatchObject({ session: null })
    expect(app.sessions.accepted(hpcChatKey(app.h.athenaDir, 'chat-1'))).toBe(false)
  })

  test('the HPC password is in no dialog, answer, log or saved file, and a value that holds it is refused', async () => {
    const MARKER = 'M4rk3r-p@ss w0rd é 7f3a9c'
    const app = await launch({ harness: { password: MARKER } })
    const answers: unknown[] = []

    // Signed in, so main holds the password to look for.
    expect(await app.status()).toMatchObject({ status: 'connected' })

    answers.push(await app.propose({ chat: 'chat-1', environment_setup: `export HPC_PASSWORD='${MARKER}'` }))
    expect(answers.at(-1)).toEqual({ problems: { environment_setup: 'invalid' }, status: 'invalid' })
    expect(app.shown()).toEqual([])

    const asked = app.propose({ chat: 'chat-1', environment_setup: 'cat ~/my-login.txt; false' })
    const shown = await app.untilShown()

    // Typed into the dialog: refused there too.
    expect(
      app.sessions.answer({
        action: 'accept',
        id: shown.id,
        values: { ...shown.values, environmentSetup: `echo ${MARKER}` }
      })
    ).toEqual({ ok: false, problems: { environmentSetup: 'invalid' } })

    // A setup that prints it and fails: its output goes to the agent with the password taken out.
    writeFileSync(path.join(app.h.clusterHome, 'my-login.txt'), `pass ${MARKER}\n`)
    app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })
    answers.push(await asked, await app.status())
    expect(answers.at(-2)).toMatchObject({ environment: 'failed', output: 'pass [removed by Athena]\n' })

    const forms = [MARKER, Buffer.from(MARKER).toString('base64'), Buffer.from(MARKER).toString('hex')]

    const clean = (what: string, text: string) => {
      for (const form of forms) {
        expect(text.includes(form), `${what} holds the password`).toBe(false)
      }
    }

    const filesUnder = (root: string): string[] =>
      (existsSync(root) ? readdirSync(root) : []).flatMap(name => {
        const file = path.join(root, name)

        return statSync(file).isDirectory() ? filesUnder(file) : statSync(file).isFile() ? [file] : []
      })

    clean('an answer', JSON.stringify(answers))
    clean('what the window was sent', JSON.stringify(app.shown()) + JSON.stringify(shown))
    clean('the log', [...app.log, ...app.h.log].join('\n'))
    clean('a command line on the login node', app.h.node.commands.join('\n'))

    for (const file of filesUnder(app.h.home).filter(file => path.basename(file) !== 'my-login.txt')) {
      clean(file, readFileSync(file).toString('utf8'))
    }

    // The log says that a session was proposed and accepted, and no value of it.
    expect(app.log.join('\n')).toMatch(/hpc session: proposed/)
    expect(app.log.join('\n')).toMatch(/hpc session: accepted/)
    expect(app.log.join('\n')).not.toMatch(/my-login|export/)
  })
})

describe.skipIf(!posix)('the session of a working directory, remembered', () => {
  const savedFile = (app: Launch) => path.join(app.h.athenaDir, HPC_SAVED_SESSIONS_FILE)

  test('a second chat in the same working directory is shown the same as last time, and Use applies the saved session', async () => {
    const app = await launch()

    const first = await accept(
      app,
      { chat: 'chat-1' },
      { account: 'lab_a', environmentSetup: 'export FROM=saved', partition: 'short' }
    )

    expect(first).toMatchObject({ status: 'accepted' })
    expect(readHpcSavedSessions(app.h.athenaDir)).toEqual([
      saved({
        account: 'lab_a',
        environmentSetup: 'export FROM=saved',
        partition: 'short',
        workingDirectory: app.h.project
      })
    ])

    // A new chat proposes nothing of its own (the settings hold no account): what was accepted last time is shown.
    const asked = app.propose({ chat: 'chat-2' })
    const shown = await app.untilShown()

    expect(shown).toEqual({
      id: expect.any(String),
      sameAsLast: true,
      values: {
        account: 'lab_a',
        environmentSetup: 'export FROM=saved',
        partition: 'short',
        workingDirectory: app.h.project,
        ...FOLDERS
      }
    })
    // Use: the window sends the values back as they are.
    expect(app.sessions.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    expect(await asked).toMatchObject({
      changed: [],
      environment: 'applied',
      session: { account: 'lab_a', environment_setup: 'export FROM=saved', partition: 'short' },
      status: 'accepted'
    })
    expect(await app.h.run('pwd; echo "$FROM $SBATCH_ACCOUNT $SLURM_PARTITION"', 'chat-2')).toEqual(
      done(`${app.h.project}\nsaved lab_a short\n`)
    )
    // Naming the working directory, and repeating what is saved, is still the same.
    const again = app.propose({ account: 'lab_a', chat: 'chat-3', working_directory: `${app.h.project}/` })

    expect((await app.untilShown()).sameAsLast).toBe(true)
    app.sessions.answer({ action: 'cancel', id: app.shown()[0]!.id })
    expect(await again).toEqual({ status: 'cancelled' })
  })

  test('Edit leads to the full values, and what is accepted replaces what was saved', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1' }, { account: 'lab_a', environmentSetup: 'export V=1' })

    // In a new chat the user presses Edit and changes the account: the answer carries the edited values.
    const result = await accept(app, { chat: 'chat-2' }, { account: 'lab_b' })

    expect(result).toMatchObject({ changed: ['account'], session: { account: 'lab_b' }, status: 'accepted' })
    expect(readHpcSavedSessions(app.h.athenaDir)).toEqual([
      saved({ account: 'lab_b', environmentSetup: 'export V=1', partition: null, workingDirectory: app.h.project })
    ])

    // The next chat is offered the replaced one.
    const asked = app.propose({ chat: 'chat-3' })

    expect(await app.untilShown()).toMatchObject({ sameAsLast: true, values: { account: 'lab_b' } })
    app.sessions.answer({ action: 'cancel', id: app.shown()[0]!.id })
    await asked
    // A cancel saves nothing.
    expect(readHpcSavedSessions(app.h.athenaDir)).toHaveLength(1)
  })

  test('a proposal that differs from the saved session in any value gets the full dialog', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1' }, { account: 'lab_a', environmentSetup: 'export V=1', partition: 'short' })

    let chat = 2

    for (const differing of [
      { account: 'lab_b' },
      { account: '' },
      { partition: 'long' },
      { environment_setup: 'export V=2' },
      { environment_setup: '' },
      // A change of folders is a changed session (slice 22). The session was accepted with none (F23: no `/scratch`).
      { write_folders: ['/hpf/projects/lab/figures'] },
      { write_folders: [...FOLDERS.writeFolders, '/hpf/projects/lab/results'] }
    ]) {
      const asked = app.propose({ chat: `chat-${(chat += 1)}`, ...differing })
      const shown = await app.untilShown()

      expect(shown.sameAsLast, JSON.stringify(differing)).toBe(false)
      // What the proposal left out is still what was accepted last time in this working directory.
      expect(shown.values.workingDirectory).toBe(app.h.project)
      expect(shown.values.partition).toBe('partition' in differing ? 'long' : 'short')
      app.sessions.answer({ action: 'cancel', id: shown.id })
      await asked
    }

    // A plugin from before slice 48 still sends read folders: they are no value of a session, so a proposal that
    // names only them is the same as last time, and they are not shown.
    const legacy = app.propose({ chat: `chat-${(chat += 1)}`, read_folders: ['/hpf/projects/lab/data'] })
    const shown = await app.untilShown()

    expect(shown.sameAsLast).toBe(true)
    expect(shown.values).not.toHaveProperty('readFolders')
    app.sessions.answer({ action: 'cancel', id: shown.id })
    await legacy
  })

  test('a different working directory gets the full dialog, and has a saved session of its own', async () => {
    const app = await launch()
    const other = path.join(app.h.project, 'other')

    mkdirSync(other)
    app.h.cluster.save({ account: 'from_form', projectFolder: app.h.project, username: SHELL_USER })
    await accept(app, { chat: 'chat-1' }, { account: 'lab_a', environmentSetup: 'export V=1' })

    const asked = app.propose({ chat: 'chat-2', working_directory: other })
    const shown = await app.untilShown()

    // Nothing was accepted there yet: the full dialog, filled from the settings form.
    expect(shown).toMatchObject({
      sameAsLast: false,
      values: { account: 'from_form', environmentSetup: '', workingDirectory: other }
    })
    app.sessions.answer({ action: 'accept', id: shown.id, values: { ...shown.values, partition: 'long' } })
    await asked

    // The newest first, one per working directory.
    expect(readHpcSavedSessions(app.h.athenaDir)).toEqual([
      saved({ account: 'from_form', environmentSetup: '', partition: 'long', workingDirectory: other }),
      saved({ account: 'lab_a', environmentSetup: 'export V=1', partition: null, workingDirectory: app.h.project })
    ])

    const there = app.propose({ chat: 'chat-3', working_directory: other })

    expect(await app.untilShown()).toMatchObject({ sameAsLast: true, values: { partition: 'long' } })
    app.sessions.answer({ action: 'cancel', id: app.shown()[0]!.id })
    await there
  })

  test('a chat that changes the session it has gets the full dialog, even with the saved values', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1' }, { environmentSetup: 'export V=1' })

    const asked = app.propose({ chat: 'chat-1' })
    const shown = await app.untilShown()

    expect(shown).toMatchObject({ sameAsLast: false, values: { environmentSetup: 'export V=1' } })
    app.sessions.answer({ action: 'cancel', id: shown.id })
    await asked
  })

  test('the saved file is the user`s alone and holds no user name, password or chat', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-secret-id' }, { account: 'lab_a', environmentSetup: 'module load R' })

    const text = readFileSync(savedFile(app), 'utf8')

    expect(statSync(savedFile(app)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(text)).toEqual({
      sessions: [{ account: 'lab_a', environmentSetup: 'module load R', workingDirectory: app.h.project, ...FOLDERS }],
      v: 2
    })

    // Only a session's own values, as the whole of the file above shows: no key for a user name, and nothing of
    // the sign-in or the chat. (The user's name is in the text only where the working directory holds it.)
    for (const absent of [SHELL_PASSWORD, 'chat-secret-id', 'username', 'password']) {
      expect(text.includes(absent), absent).toBe(false)
    }

    expect(readdirSync(app.h.athenaDir).filter(name => name.includes('.tmp'))).toEqual([])
  })

  test('deleting the HPC settings removes the saved sessions; signing out keeps them', async () => {
    const app = await launch()

    await accept(app, { chat: 'chat-1' }, { account: 'lab_a' })
    app.h.cluster.signOut()
    expect(existsSync(savedFile(app))).toBe(true)

    app.h.cluster.delete()
    expect(existsSync(savedFile(app))).toBe(false)
    expect(readHpcSavedSessions(app.h.athenaDir)).toEqual([])

    // Set up again: the next chat gets the full dialog, from the settings alone.
    app.h.setUp()

    const asked = app.propose({ chat: 'chat-2' })

    expect(await app.untilShown()).toMatchObject({ sameAsLast: false, values: { account: null } })
    app.sessions.answer({ action: 'cancel', id: app.shown()[0]!.id })
    await asked
  })
})

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path).
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

describe.skipIf(!posix)('`session` on the socket in main, and the window`s answer over IPC', () => {
  /** The socket and the session channels as main installs them, with feature row F19 as given. */
  function install(h: ShellHarness, feature: 'off' | 'on' = 'on', waitMs = 5000) {
    const document = (flag: 'off' | 'on') => ({
      ...bundled,
      features: { ...(bundled.features as object), F19: flag },
      hpc: { login_host: '127.0.0.1', login_port: h.node.port },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    })

    const current = { config: document(feature) }

    const source = new AthenaClientConfig({
      athenaDir: h.athenaDir,
      bundledDefault: current.config,
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    const quit: (() => void)[] = []
    const log: string[] = []
    const window = fakeAthenaWindow()
    let attention = 0

    applyMainPolicies(source.snapshot())

    const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
      allWindows: window.allWindows,
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir: h.athenaDir,
      attention: () => {
        attention += 1
      },
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), ...current }) }),
      cluster: h.cluster,
      ipcMain: window.ipcMain,
      log: line => log.push(line),
      sessionTimings: { waitMs },
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    const quitApp = () => quit.forEach(listener => listener())

    closers.push(quitApp)

    return {
      attention: () => attention,
      log,
      quit: quitApp,
      server,
      setFeature: (flag: 'off' | 'on') => {
        current.config = document(flag)
        applyMainPolicies({ ...source.snapshot(), ...current })
      },
      window
    }
  }

  async function ready(feature: 'off' | 'on' = 'on', waitMs = 5000) {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

    const app = install(h, feature, waitMs)

    if (feature === 'on') {
      await vi.waitFor(() => expect(app.server.listening).toBe(true))
    }

    const call = async (op: string, args: unknown = {}) =>
      (await request(readPointer(h.athenaDir), op, args)).result as Record<string, unknown>

    return { app, call, h }
  }

  test('proposed over the socket, shown in the window, accepted over IPC: the session takes effect', async () => {
    const { app, call, h } = await ready()
    const asked = call('session', { chat: 'chat-1', environment_setup: 'export VIA=socket' })
    const shown = await waitForRequest(app.window)

    expect(app.attention()).toBe(1)
    // A window that opened after the request asks for what is open.
    expect(app.window.invoke(HPC_SESSION_CHANNELS.pending)).toEqual([shown])
    expect(
      app.window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, account: 'lab_z' } })
    ).toEqual({ ok: true })
    expect(await asked).toEqual({
      id: expect.any(String),
      ok: true,
      result: {
        changed: ['account'],
        job_notices: false,
        environment: 'applied',
        session: {
          account: 'lab_z',
          environment_setup: 'export VIA=socket',
          partition: null,
          working_directory: h.project,
          ...WIRE_FOLDERS
        },
        shell: 'chat',
        status: 'accepted'
      },
      type: 'result'
    })
    expect(app.window.requests()).toEqual([])
    expect(await call('status', { chat: 'chat-1' })).toMatchObject({
      result: { session: { account: 'lab_z', environment: 'applied' }, session_dialog_open: false }
    })
    expect(await call('run', { chat: 'chat-1', command: 'pwd; echo "$VIA $SLURM_ACCOUNT"' })).toMatchObject({
      result: { output: `${h.project}\nsocket lab_z\n`, status: 'done' }
    })
  })

  test('a message on the socket that claims a session was accepted is refused; only the window accepts one', async () => {
    const { app, call, h } = await ready()
    const values = { account: null, environment_setup: '', partition: null, working_directory: h.project }

    // No argument of `session` says "accepted": a request that carries one is not read at all.
    for (const claim of [
      { accepted: true },
      { accept: true },
      { action: 'accept' },
      { status: 'accepted' },
      { answer: { action: 'accept' } },
      { id: 'f'.repeat(32), values }
    ]) {
      expect(await call('session', { chat: 'chat-1', ...values, ...claim })).toMatchObject({
        error: 'bad_request',
        ok: false
      })
    }

    // No operation accepts one, under any name.
    for (const op of ['session_accept', 'session:answer', 'accept', 'athena:hpc:session:answer', 'session_accepted']) {
      expect(await call(op, { chat: 'chat-1', ...values, accepted: true })).toMatchObject({
        error: 'unknown_op',
        ok: false
      })
    }

    // Nor do the other operations take the claim.
    expect(await call('status', { accepted: true, chat: 'chat-1', session: values })).toMatchObject({
      result: { session: null, session_dialog_open: false }
    })
    expect(await call('run', { accepted: true, chat: 'chat-1', command: 'echo no > ~/ran.txt' })).toMatchObject({
      result: { status: 'session_required' }
    })

    // With a dialog open: a second proposal that repeats its values does not answer it, and neither does knowing
    // the request's id.
    const asked = call('session', { chat: 'chat-1' })
    const shown = await waitForRequest(app.window)

    expect(await call('session', { chat: 'chat-1', id: shown.id })).toMatchObject({ error: 'bad_request' })
    expect(await call('session', { chat: 'chat-1', ...values, accepted: true })).toMatchObject({ error: 'bad_request' })
    expect(app.window.requests()).toEqual([shown])
    expect(await call('run', { chat: 'chat-1', command: 'echo no > ~/ran.txt' })).toMatchObject({
      result: { status: 'session_required' }
    })
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)

    // The window does.
    app.window.answer({ action: 'accept', id: shown.id, values: shown.values })
    expect(await asked).toMatchObject({ result: { status: 'accepted' } })
    expect(await call('run', { chat: 'chat-1', command: 'echo yes' })).toMatchObject({
      result: { output: 'yes\n', status: 'done' }
    })
  })

  test('an answer that does not come from the main frame of one of the app`s windows is refused', async () => {
    const { app, call } = await ready()
    const asked = call('session', { chat: 'chat-1' })
    const shown = await waitForRequest(app.window)
    const answer = { action: 'accept', id: shown.id, values: shown.values }
    const own = app.window.allWindows()[0]!.webContents

    for (const event of [
      undefined,
      {},
      // Another web contents (a webview, a preview pane): not one of the app's windows.
      { sender: { mainFrame: {} }, senderFrame: {} },
      // A frame inside the window that is not its main frame.
      { sender: own, senderFrame: { name: 'an iframe' } },
      { sender: own }
    ]) {
      expect(() => app.window.handlers.get(HPC_SESSION_CHANNELS.answer)!(event, answer)).toThrow(
        'refused_by_policy: ipc athena:hpc:session:answer'
      )
      expect(() => app.window.handlers.get(HPC_SESSION_CHANNELS.pending)!(event)).toThrow('refused_by_policy')
    }

    expect(app.window.requests()).toEqual([shown])
    expect(await call('run', { chat: 'chat-1', command: 'echo no' })).toMatchObject({
      result: { status: 'session_required' }
    })

    expect(app.window.answer({ action: 'cancel', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toMatchObject({ result: { status: 'cancelled' } })
  })

  test('with no window open the answer tells the agent so', async () => {
    const { app, call } = await ready()

    app.window.close()
    expect(await call('session', { chat: 'chat-1' })).toMatchObject({ ok: true, result: { status: 'no_window' } })
    expect(app.attention()).toBe(0)
  })

  test('row F19 going off closes the dialog and drops the sessions; its channels answer nothing while it is off', async () => {
    const { app, call, h } = await ready()

    expect(await acceptSession(readPointer(h.athenaDir), app.window, { chat: 'chat-1' })).toMatchObject({
      result: { status: 'accepted' }
    })

    const asked = request(readPointer(h.athenaDir), 'session', { chat: 'chat-2' })
    const shown = await waitForRequest(app.window)

    app.setFeature('off')
    // The socket is closed with the row: the waiting request gets no answer, and the window is told to close.
    expect((await asked).result).toBeNull()
    expect(app.window.requests()).toEqual([])
    expect(() => app.window.answer({ action: 'accept', id: shown.id, values: shown.values })).toThrow(
      'refused_by_policy'
    )

    app.setFeature('on')
    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    expect(app.window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({
      ok: false,
      reason: 'gone'
    })
    expect(await call('status', { chat: 'chat-1' })).toMatchObject({ result: { session: null } })
    expect(await call('run', { chat: 'chat-1', command: 'echo no' })).toMatchObject({
      result: { status: 'session_required' }
    })
  })

  test('deleting the HPC settings closes the dialog and drops the sessions', async () => {
    const { app, call, h } = await ready()

    await acceptSession(readPointer(h.athenaDir), app.window, { chat: 'chat-1' })

    const asked = call('session', { chat: 'chat-2' })

    await waitForRequest(app.window)
    h.cluster.delete()
    expect(await asked).toMatchObject({ ok: true, result: { status: 'closed' } })
    expect(app.window.requests()).toEqual([])

    h.setUp()
    expect(await call('run', { chat: 'chat-1', command: 'echo no' })).toMatchObject({
      result: { status: 'session_required' }
    })
  })

  test('the app quitting answers a request that waits for the dialog', async () => {
    const { app, h } = await ready()
    const asked = request(readPointer(h.athenaDir), 'session', { chat: 'chat-1' })

    await waitForRequest(app.window)
    app.quit()
    expect((await asked).result).toBeNull()
    expect(app.window.requests()).toEqual([])
  })

  // The `athena_hpc` plugin's own tools, run by athena's Python against the socket of this build, with the window
  // answering as a user would.
  describe.skipIf(!realPlugin)('with the real athena_hpc plugin', () => {
    /** A tool of the plugin as hermes would call it, in a Python that sees this test's Profile and nothing else. */
    const plugin = (
      h: ShellHarness,
      tool: 'hpc_run' | 'hpc_session' | 'hpc_status',
      args: unknown,
      chat: null | string = 'chat-1'
    ): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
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
              'chat = json.loads(sys.argv[4])',
              'print(getattr(tools, sys.argv[2])(json.loads(sys.argv[3]), session_id=chat, task_id="t1"))'
            ].join('; '),
            pluginSource,
            tool,
            JSON.stringify(args),
            JSON.stringify(chat)
          ],
          { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
          (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
        )
      })

    test('`hpc_session` proposes, the window accepts with a change, and the tools report and use the session', async () => {
      const { app, h } = await ready()

      expect(await plugin(h, 'hpc_run', { command: 'echo no > ~/ran.txt' })).toEqual({
        message: expect.stringContaining('Propose one with hpc_session first'),
        status: 'session_required'
      })
      expect(await plugin(h, 'hpc_status', {})).toMatchObject({
        message: expect.stringContaining('No session is accepted for this chat yet'),
        session: null,
        session_dialog_open: false,
        status: 'connected'
      })

      // Whatever the model adds to claim acceptance goes nowhere: the dialog still opens and still decides.
      const asked = plugin(h, 'hpc_session', {
        accepted: true,
        action: 'accept',
        environment_setup: 'export VIA=plugin',
        partition: 'short'
      })

      const shown = await waitForRequest(app.window)

      expect(shown.values).toEqual({
        account: null,
        environmentSetup: 'export VIA=plugin',
        partition: 'short',
        workingDirectory: h.project,
        ...FOLDERS
      })
      expect(await plugin(h, 'hpc_status', {})).toMatchObject({
        message: expect.stringContaining('waiting for the user in the Athena window'),
        session: null,
        session_dialog_open: true
      })
      app.window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, account: 'lab_z' } })

      const session = {
        account: 'lab_z',
        environment_setup: 'export VIA=plugin',
        partition: 'short',
        working_directory: h.project,
        ...WIRE_FOLDERS
      }

      expect(await asked).toEqual({
        changed: ['account'],
        environment: 'applied',
        message:
          `The user accepted the session in the Athena window. Working directory: ${h.project}. Slurm account: ` +
          'lab_z. Slurm partition: short. Environment setup: applied. hpc_files may write in the working directory, ' +
          "and read anywhere the user's account may. The user changed account in the " +
          'dialog: the values above are the ones in effect, not the ones proposed. Tell the user these settings once, ' +
          'in one short sentence, then go on with hpc_run.',
        session,
        shell: 'chat',
        status: 'accepted'
      })
      expect(await plugin(h, 'hpc_status', {})).toMatchObject({
        message: expect.stringContaining(`This chat's session: working directory: ${h.project}. Slurm account: lab_z.`),
        session: { ...session, environment: 'applied' },
        session_dialog_open: false
      })
      expect(
        await plugin(h, 'hpc_run', { command: 'pwd; echo "$VIA $SBATCH_ACCOUNT $SLURM_PARTITION"' })
      ).toMatchObject({
        output: `${h.project}\nplugin lab_z short\n`,
        status: 'done'
      })
      expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)

      // Another chat: cancelled in the window.
      const second = plugin(h, 'hpc_session', {}, 'chat-2')

      app.window.answer({ action: 'cancel', id: (await waitForRequest(app.window)).id })
      expect(await second).toEqual({
        message: expect.stringContaining('Do not propose again by yourself'),
        status: 'cancelled'
      })
      expect(await plugin(h, 'hpc_run', { command: 'echo no' }, 'chat-2')).toMatchObject({ status: 'session_required' })

      // A proposal the Desktop refuses, and one with no window to show it in.
      expect(await plugin(h, 'hpc_session', { working_directory: 'relative' }, 'chat-2')).toMatchObject({
        message: expect.stringContaining('working_directory (not_absolute)'),
        problems: { working_directory: 'not_absolute' },
        status: 'invalid'
      })
      app.window.close()
      expect(await plugin(h, 'hpc_session', {}, 'chat-2')).toEqual({
        message: expect.stringContaining('Tell the user to open the Athena window'),
        status: 'no_window'
      })
      expect(app.log.filter(line => line.includes('refused'))).toEqual([])
    })

    test('`hpc_session` unanswered says it waits in the Athena window; accepted later, `hpc_status` reports it', async () => {
      const { app, h } = await ready('on', 400)

      expect(await plugin(h, 'hpc_session', { environment_setup: 'echo "bad module" >&2; exit 4' })).toEqual({
        message: expect.stringContaining('waiting for the user in the Athena window'),
        status: 'waiting'
      })

      const shown = await waitForRequest(app.window)

      app.window.answer({ action: 'accept', id: shown.id, values: shown.values })
      // The setup failed after the tool stopped waiting: the chat's next command is told, once, and does not run.
      expect(await plugin(h, 'hpc_run', { command: 'echo ran > ~/ran.txt' })).toEqual({
        exit_code: 4,
        message: expect.stringContaining('Do not go on as if the setup were in place'),
        output: 'bad module\n',
        status: 'session_setup_failed'
      })
      expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
      expect(await plugin(h, 'hpc_status', {})).toMatchObject({
        message: expect.stringContaining('Its environment setup failed with exit code 4'),
        session: { environment: 'failed', exit_code: 4, output: 'bad module\n' }
      })
      expect(await plugin(h, 'hpc_run', { command: 'pwd' })).toMatchObject({ output: `${h.project}\n`, status: 'done' })
    })
  })
})
