// F20 slice 08: the agent's sessions as the windows are shown them (`athena:hpc:view:sessions`, `:changed`), and the
// user's three acts on one (`:interrupt`, `:end`, `:edit`), from end to end: the socket in main as the plugin speaks
// it, an Athena window, and a login node that runs real commands in a throwaway home (hpc-shell.test-helper.ts).
// - The list names each chat with its session's values, where its shell stands, whether a dialog is open, and the
//   command it runs with its start time and its text, the HPC password taken out. Main sends it after each change.
// - `interrupt` stops the chat's command: the agent's `hpc_run` answers `interrupted` with `by: 'user'`.
// - `end` removes the session and the state of the chat's shell on the cluster: the chat's next request answers
//   `session_required` with `ended_by: 'user'`, once.
// - `edit` opens the session dialog with the session's values; Accept replaces the session, Decline leaves it.
// - A window names a chat, never a key. All three work while the agent's access is paused.
// - With row F19 or F20 off, or in a stock build, no channel answers and nothing is sent.
// - The chat's id is in no file.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionRequest } from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { hpcChatKey } from './hpc-run'
import { HPC_SAVED_SESSIONS_FILE } from './hpc-saved-sessions'
import { HPC_SCRUBBED } from './hpc-scrub'
import { realHomeTouched, SHELL_PASSWORD, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_ERRORS } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcViewChatOf } from './hpc-view-sessions'
import { HPC_VIEW_CHANNELS, type HpcViewSession } from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** Chat ids no other text of a test holds. */
const ONE = 'chat-one-7f3a9c51d2'
const TWO = 'chat-two-b84e06a7f9'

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

interface Setup {
  f19?: 'off'
  f20?: 'off'
  variant?: 'stock'
}

/** The socket as main installs it over the harness's cluster, set up and signed in, with rows F19 and F20 on. */
async function install(setup: Setup = {}) {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const rows = { f19: setup.f19 ?? 'on', f20: setup.f20 ?? 'on' }

  const config = () => ({
    ...bundled,
    features: { ...(bundled.features as object), F19: rows.f19, F20: rows.f20 },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config(),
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
    clientConfig: () => ({
      snapshot: () => ({
        ...source.snapshot(),
        config: config(),
        ...(setup.variant ? { variant: setup.variant } : {})
      })
    }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: line => h.log.push(line),
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))

  if (rows.f19 === 'on' && !setup.variant) {
    await vi.waitFor(() => expect(server.listening).toBe(true))
  }

  const pointer = () => readPointer(h.athenaDir)

  /** One request over the socket: what the operation answered, or the whole line when it was refused. */
  const call = async (op: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const line = (await request(pointer(), op, args)).result

    return line?.ok === true ? line.result : line
  }

  /** The lists main sent the window unasked. */
  const sentLists = () =>
    window.sent
      .filter(message => message.channel === HPC_VIEW_CHANNELS.changed)
      .map(message => message.payload as HpcViewSession[])

  return {
    call,
    edit: (payload: unknown) => window.invoke(HPC_VIEW_CHANNELS.edit, payload),
    end: (payload: unknown) => window.invoke(HPC_VIEW_CHANNELS.end, payload),
    h,
    interrupt: (payload: unknown) => window.invoke(HPC_VIEW_CHANNELS.interrupt, payload),
    list: () => window.invoke(HPC_VIEW_CHANNELS.sessions) as Promise<HpcViewSession[]>,
    pointer,
    rows,
    run: (command: string, chat: string = ONE, wait = 20) => call('run', { chat, command, wait_seconds: wait }),
    /** The last list main sent the window; undefined before the first. */
    sent: () => sentLists().at(-1),
    sentLists,
    window
  }
}

/** Every file under `folder`, with what it holds. */
function filesUnder(folder: string): { file: string; text: string }[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name)

    if (entry.isDirectory()) {
      return filesUnder(file)
    }

    return entry.isFile() && statSync(file).size < 4 * 1024 * 1024 ? [{ file, text: readFileSync(file, 'latin1') }] : []
  })
}

const of = (list: HpcViewSession[] | undefined, chat: null | string) => list?.find(entry => entry.chat === chat)

describe.skipIf(!posix)('The agent`s sessions for the windows', () => {
  test('the list names two chats with their values, and the command one runs with its start time', async () => {
    const { call, h, list, pointer, sent, window } = await install()

    expect(await list()).toEqual([])

    await acceptSession(pointer(), window, { account: 'lab_acct', chat: ONE, partition: 'short' })
    await acceptSession(pointer(), window, { chat: TWO, environment_setup: 'export READY=1' })

    const node = ((await call('status', { chat: ONE })) as { login_node: null | string }).login_node
    const before = Date.now()

    const asked = request(pointer(), 'run', {
      chat: TWO,
      command: `echo begun > ~/begun.txt; : ${SHELL_PASSWORD}; sleep 41.5`
    })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    const shown = await list()

    expect(shown).toHaveLength(2)
    expect(of(shown, ONE)).toEqual({
      chat: ONE,
      command: null,
      dialogOpen: false,
      environment: 'applied',
      node,
      values: {
        account: 'lab_acct',
        environmentSetup: '',
        partition: 'short',
        workingDirectory: h.project,
        writeFolders: expect.any(Array)
      }
    })

    const two = of(shown, TWO)!

    expect(two).toMatchObject({ chat: TWO, dialogOpen: false, environment: 'applied', node })
    expect(two.values).toMatchObject({ environmentSetup: 'export READY=1', workingDirectory: h.project })
    // The command's own text, the HPC password taken out, and when it started.
    expect(two.command!.text).toBe(`echo begun > ~/begun.txt; : ${HPC_SCRUBBED}; sleep 41.5`)
    expect(two.command!.startedAt).toBeGreaterThanOrEqual(before)
    expect(two.command!.startedAt).toBeLessThanOrEqual(Date.now())
    expect(JSON.stringify(shown)).not.toContain(SHELL_PASSWORD)

    // Main sent the same list to the window when the command started.
    await vi.waitFor(() => expect(of(sent(), TWO)?.command?.text).toContain('sleep 41.5'))
    expect(JSON.stringify(window.sent)).not.toContain(SHELL_PASSWORD)

    // A chat with only a proposal that waits is listed too.
    const proposed = request(pointer(), 'session', { chat: 'chat-three', working_directory: h.project })
    const waiting = await waitForRequest(window)

    await vi.waitFor(() =>
      expect(of(sent(), 'chat-three')).toEqual({
        chat: 'chat-three',
        command: null,
        dialogOpen: true,
        environment: null,
        node,
        values: null
      })
    )
    window.answer({ action: 'cancel', id: waiting.id })
    await proposed
    await vi.waitFor(() => expect(of(sent(), 'chat-three')).toBeUndefined())

    // And when the command ends, the list says so.
    expect(await call('run', { action: 'interrupt', chat: TWO })).toMatchObject({ status: 'interrupted' })
    await asked
    await vi.waitFor(() => expect(of(sent(), TWO)).toMatchObject({ command: null }))
  })

  test('interrupt stops the chat`s command, and the agent`s hpc_run answers interrupted with by: user', async () => {
    const { call, h, interrupt, pointer, run, sent, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })
    expect(interrupt({ chat: ONE })).toEqual({ failure: 'no_command', ok: false })

    const asked = run('echo begun > ~/begun.txt; sleep 43.25; echo after > ~/after.txt')

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    // Another chat's name stops nothing.
    expect(interrupt({ chat: TWO })).toEqual({ failure: 'no_command', ok: false })
    expect(interrupt({ chat: ONE })).toEqual({ ok: true })

    const answer = await asked

    expect(answer).toMatchObject({ by: 'user', shell: 'chat', status: 'interrupted' })
    expect(existsSync(path.join(h.clusterHome, 'after.txt'))).toBe(false)
    await vi.waitFor(() => expect(of(sent(), ONE)).toMatchObject({ command: null }))

    // The session is as it was, and the agent's own interrupt carries no `by`.
    const again = run('sleep 44.5')

    await vi.waitFor(() => expect(of(sent(), ONE)?.command?.text).toBe('sleep 44.5'))

    const own = await call('run', { action: 'interrupt', chat: ONE })

    expect(own).toMatchObject({ status: 'interrupted' })
    expect(own).not.toHaveProperty('by')
    await again
  })

  test('a command the user stopped while nobody waited says so when the agent reads how it ended', async () => {
    const { call, h, interrupt, pointer, run, sent, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })
    expect(await run('echo begun > ~/begun.txt; sleep 45.75', ONE, 0)).toMatchObject({ status: 'running' })
    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    expect(interrupt({ chat: ONE })).toEqual({ ok: true })
    await vi.waitFor(() => expect(of(sent(), ONE)).toMatchObject({ command: null }))

    expect(await call('run', { action: 'wait', chat: ONE })).toMatchObject({
      by: 'user',
      status: 'interrupted'
    })
  })

  test('end removes the session and the shell`s state; the next command answers session_required, ended_by: user', async () => {
    const { call, end, h, list, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })
    await acceptSession(pointer(), window, { chat: TWO })
    expect(await run('export KEPT=1; echo set')).toMatchObject({ status: 'done' })
    expect(existsSync(h.stateDir(ONE))).toBe(true)

    const asked = run('echo begun > ~/begun.txt; sleep 46.5')

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    expect(await end({ chat: ONE })).toEqual({ ok: true, shellReset: true })

    // The command that ran was stopped, and the agent is told who stopped it.
    expect(await asked).toMatchObject({ by: 'user', status: 'interrupted' })
    expect(existsSync(h.stateDir(ONE))).toBe(false)
    await vi.waitFor(() => expect(h.node.running()).toBe(0))

    // Only that chat's.
    const shown = await list()

    expect(shown.map(entry => entry.chat)).toEqual([TWO])
    expect(await end({ chat: ONE })).toEqual({ failure: 'no_session', ok: false })

    // Said once, to the chat whose session it was.
    expect(await run('echo no > ~/ran.txt', TWO)).toMatchObject({ status: 'done' })
    expect(await run('echo no > ~/ran-one.txt')).toEqual({ ended_by: 'user', status: 'session_required' })
    expect(await run('echo no > ~/ran-one.txt')).toEqual({ status: 'session_required' })
    expect(existsSync(path.join(h.clusterHome, 'ran-one.txt'))).toBe(false)
    expect(await call('status', { chat: ONE })).toMatchObject({ session: null })

    // A session accepted again starts afresh: nothing of the shell before is there.
    await acceptSession(pointer(), window, { chat: ONE })
    expect(await run('echo "kept=${KEPT:-none}"')).toMatchObject({ output: 'kept=none\n', status: 'done' })
  })

  test('the file tool is told too, and a session accepted meanwhile clears what was not told', async () => {
    const { call, end, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })
    expect(await end({ chat: ONE })).toEqual({ ok: true, shellReset: true })
    expect(await call('files', { action: 'list', chat: ONE, path: '.' })).toEqual({
      ended_by: 'user',
      status: 'session_required'
    })
    expect(await run('true')).toEqual({ status: 'session_required' })

    await acceptSession(pointer(), window, { chat: ONE })
    expect(await end({ chat: ONE })).toMatchObject({ ok: true })
    // The user asked the agent for a session again and accepted it: nothing is left to tell.
    await acceptSession(pointer(), window, { chat: ONE })
    expect(await run('true')).toMatchObject({ status: 'done' })
    expect(await end({ chat: ONE })).toMatchObject({ ok: true })
    await acceptSession(pointer(), window, { chat: ONE })
    expect(await end({ chat: TWO })).toEqual({ failure: 'no_session', ok: false })
    expect(await run('true')).toMatchObject({ status: 'done' })
  })

  test('edit opens the dialog with the session`s values; Accept replaces the session, Decline leaves it', async () => {
    const { edit, h, list, pointer, run, sent, window } = await install()
    const other = path.join(h.project, 'other')

    expect(edit({ chat: ONE })).toEqual({ failure: 'no_session', ok: false })

    await acceptSession(pointer(), window, { account: 'lab_acct', chat: ONE, environment_setup: 'export FIRST=1' })
    expect(await run(`mkdir -p ${other}; export CARRIED=1; pwd`)).toMatchObject({ output: `${h.project}\n` })

    const values = of(await list(), ONE)!.values!

    expect(edit({ chat: ONE })).toEqual({ ok: true })

    // The dialog is a request as any other, with the session as it is. No tool call waits on it.
    const [shown] = window.requests() as [HpcSessionRequest]

    expect(shown).toMatchObject({ edit: true, jobNotices: false, sameAsLast: false, values })
    await vi.waitFor(() => expect(of(sent(), ONE)).toMatchObject({ dialogOpen: true, values }))
    expect(edit({ chat: ONE })).toEqual({ failure: 'dialog_open', ok: false })

    // Decline: the session is as it was.
    expect(window.answer({ action: 'cancel', id: shown.id })).toEqual({ ok: true })
    expect(of(await list(), ONE)).toMatchObject({ dialogOpen: false, values })
    expect(await run('echo "$CARRIED"; pwd')).toMatchObject({ output: `1\n${h.project}\n`, status: 'done' })

    // Accept, with another working directory and setup: the session is replaced as an accepted proposal replaces
    // it. The shell is reset and starts in the new working directory.
    expect(edit({ chat: ONE })).toEqual({ ok: true })

    const [second] = window.requests() as [HpcSessionRequest]
    const changed = { ...second.values, environmentSetup: 'export SECOND=2', workingDirectory: other }

    expect(window.answer({ action: 'accept', id: second.id, jobNotices: true, values: changed })).toEqual({ ok: true })
    await vi.waitFor(async () =>
      expect(of(await list(), ONE)).toMatchObject({ dialogOpen: false, environment: 'applied', values: changed })
    )
    expect(await run('echo "carried=${CARRIED:-none} first=${FIRST:-none} second=$SECOND"; pwd')).toMatchObject({
      output: `carried=none first=none second=2\n${other}\n`,
      status: 'done'
    })

    // The box of the session is shown as it is now.
    expect(edit({ chat: ONE })).toEqual({ ok: true })
    expect(window.requests()[0]).toMatchObject({ edit: true, jobNotices: true, values: changed })
  })

  test('a window names a chat, never a key: a key and a malformed request are refused', async () => {
    const { edit, end, h, interrupt, list, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })

    const asked = run('echo begun > ~/begun.txt; sleep 47.25')

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    const key = hpcChatKey(h.athenaDir, ONE)
    const bad = { failure: 'bad_request', ok: false }

    for (const payload of [
      { key },
      { chat: ONE, key },
      { chat: ONE, force: true },
      { chat: '' },
      { chat: 7 },
      { chat: [ONE] },
      { chat: 'x'.repeat(257) },
      {},
      [ONE],
      ONE,
      null,
      undefined
    ]) {
      expect(interrupt(payload), JSON.stringify(payload)).toEqual(bad)
      expect(await end(payload), JSON.stringify(payload)).toEqual(bad)
      expect(edit(payload), JSON.stringify(payload)).toEqual(bad)
    }

    // The key sent as a chat's id names no chat main knows.
    expect(interrupt({ chat: key })).toEqual({ failure: 'no_command', ok: false })
    expect(await end({ chat: key })).toEqual({ failure: 'no_session', ok: false })
    expect(edit({ chat: key })).toEqual({ failure: 'no_session', ok: false })

    // Nothing was touched, and no list names the key.
    expect(window.requests()).toEqual([])
    expect(of(await list(), ONE)).toMatchObject({ command: { text: expect.stringContaining('sleep 47.25') } })
    expect(JSON.stringify(await list())).not.toContain(key)
    expect(JSON.stringify(window.sent)).not.toContain(key)

    expect(interrupt({ chat: ONE })).toEqual({ ok: true })
    await asked

    expect(hpcViewChatOf({ chat: null })).toEqual({ chat: null })
    expect(hpcViewChatOf({ chat: ONE })).toEqual({ chat: ONE })
  })

  test('the Profile`s shell, of requests with no chat id, is listed with chat null and takes the three acts', async () => {
    const { call, edit, end, interrupt, list, pointer, window } = await install()

    await acceptSession(pointer(), window, {})
    expect((await list()).map(entry => entry.chat)).toEqual([null])
    expect(interrupt({ chat: null })).toEqual({ failure: 'no_command', ok: false })
    expect(edit({ chat: null })).toEqual({ ok: true })
    window.answer({ action: 'cancel', id: window.requests()[0]!.id })
    expect(await end({ chat: null })).toEqual({ ok: true, shellReset: true })
    expect(await call('run', { command: 'true' })).toEqual({ ended_by: 'user', status: 'session_required' })
  })

  test('all three work while the agent`s access is paused', async () => {
    const { edit, end, h, interrupt, list, pointer, run, window } = await install()
    const other = path.join(h.project, 'other')
    const paused = { error: 'paused', message: HPC_SOCKET_ERRORS.paused, ok: false }

    await acceptSession(pointer(), window, { chat: ONE })
    await acceptSession(pointer(), window, { chat: TWO })
    expect(await run(`mkdir -p ${other}; export CARRIED=1`)).toMatchObject({ status: 'done' })
    expect(await run('export CARRIED=2', TWO)).toMatchObject({ status: 'done' })

    expect(h.cluster.setPaused({ paused: true })).toMatchObject({ paused: true })
    expect(await run('true')).toMatchObject(paused)

    // The list is still read, and no act is refused. The pause hung up every command: none is there to stop.
    expect((await list()).map(entry => entry.chat).sort()).toEqual([ONE, TWO])
    expect(interrupt({ chat: ONE })).toEqual({ failure: 'no_command', ok: false })

    // Edit: the dialog opens, and its answer is taken, while no proposal of the agent's would be.
    expect(edit({ chat: ONE })).toEqual({ ok: true })

    const [shown] = window.requests() as [HpcSessionRequest]
    const changed = { ...shown.values, workingDirectory: other }

    expect(window.answer({ action: 'accept', id: shown.id, values: changed })).toEqual({ ok: true })
    expect(of(await list(), ONE)).toMatchObject({ dialogOpen: false, values: changed })

    // End: the session goes and the state of its shell is removed from the cluster.
    expect(existsSync(h.stateDir(TWO))).toBe(true)
    expect(await end({ chat: TWO })).toEqual({ ok: true, shellReset: true })
    expect(existsSync(h.stateDir(TWO))).toBe(false)
    expect((await list()).map(entry => entry.chat)).toEqual([ONE])

    // A dialog the user opened is not closed by turning the switch.
    h.cluster.setPaused({ paused: false })
    expect(edit({ chat: ONE })).toEqual({ ok: true })
    h.cluster.setPaused({ paused: true })
    expect(window.requests()).toHaveLength(1)
    window.answer({ action: 'cancel', id: window.requests()[0]!.id })

    // Turned back: the replaced session starts its shell afresh in the new working directory.
    h.cluster.setPaused({ paused: false })
    expect(await run('echo "carried=${CARRIED:-none}"; pwd')).toMatchObject({
      output: `carried=none\n${other}\n`,
      status: 'done'
    })
    expect(await run('true', TWO)).toEqual({ ended_by: 'user', status: 'session_required' })
  })

  test('with row F20 off no channel answers and the windows are sent no list', async () => {
    const app = await install()
    const { h, pointer, rows, run, sentLists, window } = app

    await acceptSession(pointer(), window, { chat: ONE })
    await vi.waitFor(() => expect(sentLists().length).toBeGreaterThan(0))

    rows.f20 = 'off'

    const before = sentLists().length

    expect(await run('echo begun > ~/begun.txt')).toMatchObject({ status: 'done' })
    await acceptSession(pointer(), window, { chat: TWO })
    expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(sentLists()).toHaveLength(before)

    for (const channel of ['sessions', 'interrupt', 'end', 'edit'] as const) {
      expect(() => window.invoke(HPC_VIEW_CHANNELS[channel], { chat: ONE }), channel).toThrow(/athena:hpc:view:/)
    }

    // Nothing was done, and the agent's tools work as F19 left them.
    expect(window.requests()).toEqual([])
    expect(await run('true')).toMatchObject({ status: 'done' })

    rows.f20 = 'on'
    expect(await app.list()).toHaveLength(2)
  })

  test('only the main frame of an app window, in the Athena build, with row F19 on', async () => {
    for (const setup of [{ f19: 'off' }, { variant: 'stock' }] as Setup[]) {
      const { window } = await install(setup)

      for (const channel of ['sessions', 'interrupt', 'end', 'edit'] as const) {
        expect(
          () => window.invoke(HPC_VIEW_CHANNELS[channel], { chat: ONE }),
          `${channel} ${JSON.stringify(setup)}`
        ).toThrow(/athena:hpc:view:/)
      }
    }

    const { end, list, pointer, window } = await install()
    const { webContents } = window.allWindows()[0]!

    await acceptSession(pointer(), window, { chat: ONE })

    for (const event of [
      { sender: webContents, senderFrame: { name: 'a frame in the page' } },
      { sender: { mainFrame: webContents.mainFrame }, senderFrame: webContents.mainFrame },
      undefined
    ]) {
      for (const channel of ['sessions', 'interrupt', 'end', 'edit'] as const) {
        expect(() => window.handlers.get(HPC_VIEW_CHANNELS[channel])!(event, { chat: ONE })).toThrow()
      }
    }

    expect((await list()).map(entry => entry.chat)).toEqual([ONE])
    expect(await end({ chat: ONE })).toMatchObject({ ok: true })
  })

  test('the chat`s id is in no file, on this computer or on the cluster', async () => {
    const { edit, end, h, list, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: ONE })
    await acceptSession(pointer(), window, { chat: TWO })
    expect(await run('export A=1; echo hello')).toMatchObject({ status: 'done' })
    expect(await run('echo there', TWO)).toMatchObject({ status: 'done' })
    expect(edit({ chat: ONE })).toEqual({ ok: true })

    const [shown] = window.requests() as [HpcSessionRequest]

    expect(window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    await vi.waitFor(async () => expect(of(await list(), ONE)).toMatchObject({ environment: 'applied' }))
    expect(await end({ chat: TWO })).toMatchObject({ ok: true })

    // The sessions were saved for next time, by working directory.
    expect(existsSync(path.join(h.athenaDir, HPC_SAVED_SESSIONS_FILE))).toBe(true)

    // Main knows the chats.
    expect((await list()).map(entry => entry.chat)).toEqual([ONE])

    // The whole made-up computer: the Profile's Athena folder, and the user's home and project on the node.
    const files = filesUnder(h.home)

    expect(files.length).toBeGreaterThan(2)

    for (const chat of [ONE, TWO]) {
      expect(
        files.filter(({ text }) => text.includes(chat)).map(({ file }) => file),
        chat
      ).toEqual([])
    }

    // Nor in what main logged.
    expect(h.log.join('\n')).not.toContain(ONE)
    expect(h.log.join('\n')).not.toContain(TWO)
  })
})
