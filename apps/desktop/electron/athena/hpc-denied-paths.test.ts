// F19 slices 25 and 48: the folders the signed client config keeps the agent out of (`hpc.denied_paths`), from end
// to end. The list as main reads it; the settings form and the session dialog, which take no such folder and no
// folder inside one, and say why; `hpc_files`, which refuses a path under one whatever the session says, also
// through a link, and to a read or a listing too now that those go anywhere else the account may (slice 48); `hpc_run`, which refuses a command whose text names one, and records it; an empty list, which changes
// nothing; and a list that changes under a running app, which takes effect at the next request. The requests are
// written straight to the socket: the checks are main's. The login node runs real commands in a throwaway home
// (hpc-shell.test-helper.ts). What the text check of `hpc_run` misses is in hpc-deny-list.test.ts.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { HpcCluster } from './hpc-cluster'
import { hpcDeniedPaths } from './hpc-cluster-config'
import {
  checkHpcSettings,
  deniedFolderOf,
  deniedPath,
  HPC_MAX_DENIED_PATH_LENGTH,
  HPC_MAX_DENIED_PATHS
} from './hpc-cluster-types'
import { hpcRefusalMessage } from './hpc-deny-list'
import { HPC_FILES_REFUSALS } from './hpc-files'
import { realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { POLICY_DECISIONS_FILE } from './policy-decisions'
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

const snapshotOf = (hpc: unknown) => ({ config: { ...bundled, hpc } })

describe('the list as main reads it', () => {
  test('full paths, each once, and nothing that is not one', () => {
    expect(hpcDeniedPaths(snapshotOf({ denied_paths: ['/hpf/patients', '/hpf/lab x/raw', '/hpf/patients'] }))).toEqual([
      '/hpf/patients',
      '/hpf/lab x/raw'
    ])

    const dropped = [
      'hpf/patients',
      '/',
      '',
      '/hpf/patients/',
      '/hpf//patients',
      '/hpf/./patients',
      '/hpf/../patients',
      '/hpf/pat\nients',
      '~/patients',
      `/${'a'.repeat(HPC_MAX_DENIED_PATH_LENGTH)}`,
      5,
      null,
      ['/hpf/patients']
    ]

    expect(hpcDeniedPaths(snapshotOf({ denied_paths: [...dropped, '/hpf/kept'] }))).toEqual(['/hpf/kept'])
    expect(dropped.map(deniedPath)).toEqual(dropped.map(() => null))
    expect(deniedPath(`/${'a'.repeat(HPC_MAX_DENIED_PATH_LENGTH - 1)}`)).not.toBeNull()
  })

  test('no snapshot, no section, no list and a value that is not a list read as none; the bundled default names none', () => {
    for (const snapshot of [
      null,
      { config: {} },
      snapshotOf({}),
      snapshotOf({ denied_paths: '/hpf/patients' }),
      snapshotOf({ denied_paths: { 0: '/hpf/patients' } }),
      snapshotOf('nonsense'),
      { config: bundled }
    ]) {
      expect(hpcDeniedPaths(snapshot)).toEqual([])
    }
  })

  test('never more than the schema allows', () => {
    const many = Array.from({ length: HPC_MAX_DENIED_PATHS + 8 }, (_, at) => `/d/${at}`)

    expect(hpcDeniedPaths(snapshotOf({ denied_paths: many }))).toEqual(many.slice(0, HPC_MAX_DENIED_PATHS))
  })

  test('a folder is denied when it is one of them or inside one; a folder above, or beside, is not', () => {
    const denied = ['/hpf/patients', '/hpf/lab/raw']

    expect(deniedFolderOf('/hpf/patients', denied)).toBe('/hpf/patients')
    expect(deniedFolderOf('/hpf/patients/2026/a.csv', denied)).toBe('/hpf/patients')
    expect(deniedFolderOf('/hpf/lab/raw/x', denied)).toBe('/hpf/lab/raw')
    expect(deniedFolderOf('/hpf/lab', denied)).toBeNull()
    expect(deniedFolderOf('/hpf/patients2', denied)).toBeNull()
    expect(deniedFolderOf('/hpf', denied)).toBeNull()
    expect(deniedFolderOf('/hpf/patients', [])).toBeNull()
  })
})

describe('the settings form', () => {
  const form = { projectFolder: '/hpf/projects/me', username: 'vfurlan' }
  const denied = ['/hpf/patients']

  test('a denied folder, and a folder inside one, is refused in each of the two fields, with the reason', () => {
    expect(checkHpcSettings({ ...form, projectFolder: '/hpf/patients' }, denied)).toEqual({
      problems: { projectFolder: 'denied_path' }
    })
    expect(checkHpcSettings({ ...form, projectFolder: '/hpf/patients/mine' }, denied)).toEqual({
      problems: { projectFolder: 'denied_path' }
    })
    expect(checkHpcSettings({ ...form, writeFolders: '/scratch/me\n/hpf/patients/2026' }, denied)).toEqual({
      problems: { writeFolders: 'denied_path' }
    })
    // Read folders an older Desktop saved are no setting any more (slice 48): ignored, not refused.
    expect(checkHpcSettings({ ...form, readFolders: ['/hpf/patients'] }, denied)).toEqual({
      settings: {
        account: null,
        partition: null,
        projectFolder: form.projectFolder,
        username: 'vfurlan',
        writeFolders: []
      }
    })
  })

  test('a folder above a denied one, and one beside it, is taken; with the list empty nothing changes', () => {
    const lists = { writeFolders: ['/hpf/patients2', '/hpf/lab', '/scratch/me'] }

    expect(checkHpcSettings({ ...form, ...lists }, denied)).toMatchObject({ settings: lists })
    expect(checkHpcSettings({ ...form, writeFolders: ['/hpf/patients'] }, [])).toMatchObject({
      settings: { writeFolders: ['/hpf/patients'] }
    })
    expect(checkHpcSettings({ ...form, writeFolders: ['/hpf/patients'] })).toMatchObject({
      settings: { writeFolders: ['/hpf/patients'] }
    })
    // The other rules come first: a folder that is no folder is said to be that.
    expect(checkHpcSettings({ ...form, writeFolders: ['hpf/patients'] }, denied)).toEqual({
      problems: { writeFolders: 'not_absolute' }
    })
  })

  test('main saves nothing that names one, and takes the list as the config has it at that moment', async () => {
    const h = await startShellHarness()

    open.push(h)

    let list: string[] = ['/hpf/patients']

    const cluster = new HpcCluster({
      athenaDir: h.athenaDir,
      sessions: h.sessions,
      snapshot: () => snapshotOf({ denied_paths: list, login_host: '127.0.0.1', login_port: h.node.port })
    })

    closers.push(() => cluster.stop())

    const settings = { projectFolder: h.project, username: SHELL_USER, writeFolders: '/hpf/patients/2026' }

    expect(cluster.save(settings)).toEqual({ ok: false, problems: { writeFolders: 'denied_path' } })
    expect(cluster.state().saved).toBe(false)

    // After a config sync that no longer names it, the same form is saved.
    list = []
    expect(cluster.save(settings)).toMatchObject({
      ok: true,
      state: { settings: { writeFolders: '/hpf/patients/2026' } }
    })

    // And one that names it again refuses the next save; what was saved before stays as it is.
    list = ['/hpf/patients']
    expect(cluster.save({ ...settings, account: 'lab' })).toEqual({
      ok: false,
      problems: { writeFolders: 'denied_path' }
    })
    expect(cluster.state().settings.account).toBeNull()
  })
})

/** The socket as main installs it over the harness's cluster. `hpc` is the config's section, which a test changes. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  // A lab folder with a public file, and inside it the folder the lab denies.
  const lab = path.join(h.home, 'cluster', 'lab')
  const patients = path.join(lab, 'patients')

  mkdirSync(patients, { recursive: true })
  writeFileSync(path.join(lab, 'readme.txt'), 'public\n')
  writeFileSync(path.join(patients, 'cases.csv'), 'id,diagnosis\n1,secret\n')
  // A link in the working directory that leads into the denied folder.
  symlinkSync(patients, path.join(h.project, 'shortcut'))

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

  const ask = async (op: string, args: Record<string, unknown>, chat = 'chat-1') =>
    ((await request(pointer(), op, { chat, ...args })).result as { result: Record<string, unknown> }).result

  const decisions = (): Record<string, unknown>[] => {
    const file = path.join(h.athenaDir, POLICY_DECISIONS_FILE)

    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
  }

  return {
    decisions,
    files: (args: Record<string, unknown>) => ask('files', args),
    h,
    hpc,
    lab,
    patients,
    pointer,
    run: (command: string) => ask('run', { command }),
    window
  }
}

const fileRefusal = { code: 'denied_path', message: HPC_FILES_REFUSALS.denied_path, status: 'refused' }

describe.skipIf(!posix)('denied folders on the socket in main', () => {
  test('the session dialog takes no denied folder and no folder inside one, from the agent or from the user, and says why', async () => {
    const { h, hpc, lab, patients, pointer, window } = await install()

    hpc.denied_paths = [patients]

    // From the agent: refused by name, and nothing is shown to the user.
    for (const [field, value] of [
      ['working_directory', path.join(patients, 'mine')],
      ['write_folders', [patients]],
      ['write_folders', [path.join(patients, '2026')]]
    ] as const) {
      expect((await request(pointer(), 'session', { chat: 'chat-1', [field]: value })).result).toMatchObject({
        ok: true,
        result: { problems: { [field]: 'denied_path' }, status: 'invalid' }
      })
    }

    expect(window.requests()).toEqual([])

    // From the user: the folder above is fine, the denied one typed into the dialog is refused and the dialog stays.
    const asked = request(pointer(), 'session', { chat: 'chat-1', write_folders: [lab] })
    const shown = await waitForRequest(window)

    expect(shown.values.writeFolders).toEqual([lab])
    expect(
      window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, writeFolders: `${patients}/out` } })
    ).toEqual({ ok: false, problems: { writeFolders: 'denied_path' } })
    expect(
      window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, workingDirectory: patients } })
    ).toEqual({ ok: false, problems: { workingDirectory: 'denied_path' } })
    expect(window.requests().map(open => open.id)).toEqual([shown.id])

    expect(window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    expect((await asked).result).toMatchObject({ ok: true, result: { status: 'accepted' } })
    expect(h.node.commands.length).toBeGreaterThan(0)
  })

  test('`hpc_files` refuses a path under a denied folder whatever the session says, also through a link, and records it', async () => {
    const { decisions, files, hpc, lab, patients, pointer, window } = await install()

    // The denied folder is inside a folder of the session: the session says the agent may read and write there.
    await acceptSession(pointer(), window, { chat: 'chat-1', write_folders: [lab] })

    hpc.denied_paths = [patients]

    for (const args of [
      { action: 'read', path: path.join(patients, 'cases.csv') },
      { action: 'list', path: patients },
      { action: 'list', path: path.join(patients, 'no-such-folder') },
      { action: 'write', content: 'x', path: path.join(patients, 'new.txt') },
      { action: 'write', content: 'x', overwrite: true, path: path.join(patients, 'cases.csv') },
      { action: 'delete', path: path.join(patients, 'cases.csv') },
      { action: 'delete', path: patients },
      // Through the link in the working directory, by a relative path.
      { action: 'read', path: 'shortcut/cases.csv' },
      { action: 'list', path: 'shortcut' },
      { action: 'write', content: 'x', path: 'shortcut/new.txt' }
    ]) {
      expect(await files(args), JSON.stringify(args)).toEqual(fileRefusal)
    }

    // Nothing was changed, and what is beside the denied folder still works.
    expect(readFileSync(path.join(patients, 'cases.csv'), 'utf8')).toBe('id,diagnosis\n1,secret\n')
    expect(existsSync(path.join(patients, 'new.txt'))).toBe(false)
    expect(await files({ action: 'read', path: path.join(lab, 'readme.txt') })).toMatchObject({
      content: 'public\n',
      status: 'read'
    })
    expect(await files({ action: 'write', content: 'ok', path: path.join(lab, 'notes.txt') })).toMatchObject({
      status: 'written'
    })

    // A policy decision each: the tool, the rule and the action. Never the path.
    expect(decisions().map(line => [line.id, line.target])).toEqual([
      ['hpc_files', 'denied_path:read'],
      ['hpc_files', 'denied_path:list'],
      ['hpc_files', 'denied_path:write'],
      ['hpc_files', 'denied_path:delete']
    ])
    expect(JSON.stringify(decisions())).not.toMatch(/patients|cases/)
    expect(HPC_FILES_REFUSALS.denied_path).toMatch(/administrator/)
    expect(HPC_FILES_REFUSALS.denied_path).not.toMatch(/hermes|patients/i)
  })

  test('a denied folder that is named through a link is denied where it really is', async () => {
    const { files, h, hpc, lab, patients, pointer, window } = await install()

    // A session with no folder but the working directory: the agent reads anywhere the account may (slice 48).
    await acceptSession(pointer(), window, { chat: 'chat-1', write_folders: [] })

    // The config names the folder by another way in: a link beside the cluster's folders.
    const alias = path.join(h.home, 'cluster', 'alias')

    symlinkSync(patients, alias)
    hpc.denied_paths = [alias]

    expect(await files({ action: 'read', path: path.join(patients, 'cases.csv') })).toEqual(fileRefusal)
    expect(await files({ action: 'list', path: patients })).toEqual(fileRefusal)
    expect(await files({ action: 'list', path: alias })).toEqual(fileRefusal)
    // Beside it, outside every folder of the session, a read is done.
    expect(await files({ action: 'read', path: path.join(lab, 'readme.txt') })).toMatchObject({ status: 'read' })
  })

  test('`hpc_run` refuses a command that names a denied folder, sends nothing, and records it', async () => {
    const { decisions, h, hpc, patients, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    hpc.denied_paths = [patients]

    const sent = h.node.commands.length

    for (const command of [
      `cat ${patients}/cases.csv`,
      `ls ${patients}`,
      `echo started > ~/ran.txt; wc -l < ${patients}/cases.csv`,
      `cp ${patients}/cases.csv ~/copy.csv`
    ]) {
      expect(await run(command), command).toEqual({
        code: 'denied_path',
        message: hpcRefusalMessage({ code: 'denied_path', program: null, subject: patients }),
        program: expect.any(String),
        status: 'refused'
      })
    }

    expect(h.node.commands.length).toBe(sent)
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
    expect(existsSync(path.join(h.clusterHome, 'copy.csv'))).toBe(false)

    // One line: the same decision is written once in ten minutes. The folder is the config's own word.
    expect(decisions()).toEqual([
      expect.objectContaining({ action: 'refused', id: 'hpc_run', surface: 'hpc', target: `denied_path:${patients}` })
    ])
    expect(JSON.stringify(decisions())).not.toMatch(/cases|copy/)

    // A command that names nothing denied runs.
    expect(await run('echo fine')).toMatchObject({ exit_code: 0, output: 'fine\n', status: 'done' })
  })

  test('a session`s environment setup that names a denied folder is not a valid value', async () => {
    const { hpc, patients, pointer, window } = await install()

    hpc.denied_paths = [patients]

    expect(
      (await request(pointer(), 'session', { chat: 'chat-1', environment_setup: `export DATA=${patients}` })).result
    ).toMatchObject({ ok: true, result: { problems: { environment_setup: 'not_allowed' }, status: 'invalid' } })
    expect(window.requests()).toEqual([])
  })

  test('with the list empty nothing changes, and a change to the list takes effect at the next request', async () => {
    const { decisions, files, hpc, lab, patients, pointer, run, window } = await install()
    const file = path.join(patients, 'cases.csv')

    // No list: the folder is like any other. It can be a session's folder, be read, and be named in a command.
    await acceptSession(pointer(), window, { chat: 'chat-1', write_folders: [patients] })
    expect(await files({ action: 'read', path: file })).toMatchObject({ status: 'read' })
    expect(await files({ action: 'read', path: 'shortcut/cases.csv' })).toMatchObject({ status: 'read' })
    expect(await files({ action: 'write', content: 'x', path: path.join(patients, 'new.txt') })).toMatchObject({
      status: 'written'
    })
    expect(await run(`wc -l < ${file}`)).toMatchObject({ exit_code: 0, status: 'done' })
    expect(decisions()).toEqual([])

    // An empty list is no list.
    hpc.denied_paths = []
    expect(await files({ action: 'read', path: file })).toMatchObject({ status: 'read' })

    // The config sync brings the folder: the session accepted before does not stand against it.
    hpc.denied_paths = [patients]
    expect(await files({ action: 'read', path: file })).toEqual(fileRefusal)
    expect(await files({ action: 'write', content: 'y', path: path.join(patients, 'more.txt') })).toEqual(fileRefusal)
    expect(await run(`wc -l < ${file}`)).toMatchObject({ code: 'denied_path', status: 'refused' })
    expect(existsSync(path.join(patients, 'more.txt'))).toBe(false)

    // And the next one takes it away again.
    delete hpc.denied_paths
    expect(await files({ action: 'read', path: file })).toMatchObject({ status: 'read' })
    expect(await run(`wc -l < ${file}`)).toMatchObject({ exit_code: 0, status: 'done' })
  })
})
