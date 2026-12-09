// F19 slice 13: the user's HPC cluster settings in Electron main. The rules a value must pass, the file they are
// saved to (readable by the user only, no secret, no user name), the one HPC user name shared with the local-models
// sign-in, Delete, and the guarded channels of feature row F19. The sign-ins here run against the stand-in login
// node on loopback (hpc-bridge.test-helper.ts); no real host is contacted. The connection test has its own file
// (hpc-cluster-connection.test.ts).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { HpcBridge } from './hpc-bridge'
import { BRIDGE_USER_FILE, readBridgeUser, writeBridgeUser } from './hpc-bridge-user'
import { keyLine, type LoginNode, newKeyPair, startLoginNode } from './hpc-bridge.test-helper'
import { HpcCluster, installAthenaHpcCluster } from './hpc-cluster'
import {
  checkHpcSettings,
  defaultProjectFolder,
  HPC_CLUSTER_CHANNELS,
  type HpcClusterSaveResult,
  type HpcClusterState,
  projectFolder
} from './hpc-cluster-types'
import { HpcSessions } from './hpc-sessions'
import { HPC_SETTINGS_FILE, readHpcSettingsFile } from './hpc-settings'
import { applyMainPolicies } from './main-policy'
import { installIpcPolicyGuard, setMainPolicySeams } from './policy-seams'
import type { DesktopVariant } from './variant'

const USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

let home: string
let athenaDir: string
let bridges: HpcBridge[]

const settingsFile = () => path.join(athenaDir, HPC_SETTINGS_FILE)

/** What the app signs in to the HPC with: the user name of every sign-in is here. */
const sessionsOf = (hostKeys = {}): HpcSessions =>
  new HpcSessions({ athenaDir, hostKeys, keyProvider: () => null, timings: { backoffMs: [20, 40] } })

/** The local-models bridge on those sessions. With the bundled config local models are off: it connects to nothing. */
function bridge(sessions: HpcSessions, config: Record<string, unknown> = bundled): HpcBridge {
  const made = new HpcBridge({
    athenaDir,
    sessions,
    snapshot: () => ({ config, variant: 'athena' }),
    timings: { applyDebounceMs: 10 }
  })

  bridges.push(made)

  return made
}

function cluster(sessions: HpcSessions = sessionsOf()) {
  const changes: HpcClusterState[] = []

  const made = new HpcCluster({
    athenaDir,
    onChange: state => changes.push(state),
    sessions,
    snapshot: () => ({ config: bundled })
  })

  return { bridge: bridge(sessions), changes, cluster: made, sessions }
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-cluster-'))
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
  bridges = []
})

afterEach(() => {
  for (const made of bridges) {
    made.stop()
  }

  setMainPolicySeams(null)
  rmSync(home, { force: true, recursive: true })
})

describe('what may be saved', () => {
  test('the project folder is proposed from the user name', () => {
    expect(defaultProjectFolder(USER)).toBe(FOLDER)
    expect(projectFolder(defaultProjectFolder(USER))).toEqual({ folder: FOLDER })
  })

  test.each([
    ['', 'required'],
    ['   ', 'required'],
    [undefined, 'required'],
    ['projects/mine', 'not_absolute'],
    ['~/projects', 'not_absolute'],
    ['/', 'root'],
    ['///', 'root'],
    ['/hpf', 'shared_parent'],
    ['/scratch/', 'shared_parent'],
    ['/home', 'shared_parent'],
    ['/hpf/largeprojects', 'shared_parent'],
    ['/hpf/largeprojects/tcagstor', 'shared_parent'],
    ['/hpf/largeprojects/tcagstor/users', 'shared_parent'],
    ['/hpf//largeprojects/tcagstor/users/', 'shared_parent'],
    [`${FOLDER}/../..`, 'invalid'],
    ['/hpf/./largeprojects', 'invalid'],
    ['/scratch/me\nrm -rf', 'invalid'],
    [`/${'a'.repeat(1100)}/b`, 'invalid']
  ])('the project folder %j is refused: %s', (folder, problem) => {
    expect(projectFolder(folder)).toEqual({ problem })
  })

  test.each([
    [FOLDER, FOLDER],
    [`${FOLDER}/`, FOLDER],
    [`  ${FOLDER}//run 1 `, `${FOLDER}/run 1`],
    ['/scratch/researcher1', '/scratch/researcher1'],
    ['/home/researcher1/work', '/home/researcher1/work'],
    ['/hpf/largeprojects/other/lab', '/hpf/largeprojects/other/lab']
  ])('the project folder %j is saved as %s', (folder, saved) => {
    expect(projectFolder(folder)).toEqual({ folder: saved })
  })

  test('every field is checked, and each problem is named', () => {
    expect(checkHpcSettings({ projectFolder: FOLDER, username: USER })).toEqual({
      settings: {
        account: null,
        partition: null,
        projectFolder: FOLDER,
        username: USER,
        writeFolders: []
      }
    })
    expect(
      checkHpcSettings({ account: ' tcag ', partition: 'gpu-a100', projectFolder: FOLDER, username: ` ${USER} ` })
    ).toEqual({
      settings: {
        account: 'tcag',
        partition: 'gpu-a100',
        projectFolder: FOLDER,
        username: USER,
        writeFolders: []
      }
    })
    expect(checkHpcSettings(null)).toEqual({ problems: { projectFolder: 'required', username: 'required' } })
    expect(
      checkHpcSettings({ account: 'a b', partition: '-p; id', projectFolder: '/hpf', username: 'no such user' })
    ).toEqual({
      problems: { account: 'invalid', partition: 'invalid', projectFolder: 'shared_parent', username: 'invalid' }
    })
    expect(checkHpcSettings({ account: 7, projectFolder: FOLDER, username: USER })).toEqual({
      problems: { account: 'invalid' }
    })
  })
})

describe('saving the settings', () => {
  test('the four fields are saved, and are there for the next launch', () => {
    const first = cluster()

    expect(first.cluster.state()).toEqual({
      host: 'slogin.ccm.sickkids.ca',
      saved: false,
      settings: { account: null, partition: null, projectFolder: null, username: null },
      signedIn: false
    })

    const saved = first.cluster.save({ account: 'tcag', partition: 'gpu', projectFolder: `${FOLDER}/`, username: USER })
    const settings = { account: 'tcag', partition: 'gpu', projectFolder: FOLDER, username: USER }

    expect(saved).toEqual({
      ok: true,
      state: { host: 'slogin.ccm.sickkids.ca', saved: true, settings, signedIn: false }
    })
    expect(first.changes).toEqual([(saved as Extract<HpcClusterSaveResult, { ok: true }>).state])
    // Another launch: a new bridge and a new cluster read the same folder.
    expect(cluster().cluster.state()).toMatchObject({ saved: true, settings })
  })

  test('the file is readable by the user only, holds no user name and no secret, and leaves no temporary file', () => {
    cluster().cluster.save({ account: 'tcag', projectFolder: FOLDER, username: USER })

    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ account: 'tcag', projectFolder: FOLDER, v: 1 })
    expect(readdirSync(athenaDir).sort()).toEqual([BRIDGE_USER_FILE, HPC_SETTINGS_FILE])

    if (process.platform !== 'win32') {
      expect(statSync(settingsFile()).mode & 0o777).toBe(0o600)
      expect(statSync(path.join(athenaDir, BRIDGE_USER_FILE)).mode & 0o777).toBe(0o600)
    }
  })

  test('a refused value saves nothing and names the reason', () => {
    const { changes, cluster: made } = cluster()

    for (const [folder, problem] of [
      ['work/here', 'not_absolute'],
      ['/', 'root'],
      ['/hpf/largeprojects/tcagstor/users', 'shared_parent'],
      ['/scratch', 'shared_parent']
    ]) {
      expect(made.save({ projectFolder: folder, username: USER })).toEqual({
        ok: false,
        problems: { projectFolder: problem }
      })
    }

    expect(existsSync(settingsFile())).toBe(false)
    expect(readBridgeUser(athenaDir)).toBeNull()
    expect(changes).toEqual([])
  })

  test('a change rewrites the file; what a later build added to it is kept, and an optional field left empty goes', () => {
    const { cluster: made } = cluster()
    made.save({ account: 'tcag', partition: 'gpu', projectFolder: FOLDER, username: USER })

    const later = {
      ...JSON.parse(readFileSync(settingsFile(), 'utf8')),
      loginNode: 'login5',
      trustLevel: 'ask'
    }

    writeFileSync(settingsFile(), JSON.stringify(later))
    made.save({ account: '', partition: 'cpu', projectFolder: '/scratch/researcher1/run', username: USER })

    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({
      loginNode: 'login5',
      partition: 'cpu',
      projectFolder: '/scratch/researcher1/run',
      trustLevel: 'ask',
      v: 1
    })
  })

  test('a file edited by hand to name a shared folder reads as not saved', () => {
    writeFileSync(settingsFile(), JSON.stringify({ account: 'tcag', projectFolder: '/hpf', v: 1 }))
    expect(readHpcSettingsFile(athenaDir)).toBeNull()

    writeFileSync(settingsFile(), 'not json')
    expect(cluster().cluster.state()).toMatchObject({ saved: false, settings: { projectFolder: null } })

    writeFileSync(settingsFile(), JSON.stringify({ account: 'a b', projectFolder: FOLDER, v: 1 }))
    expect(readHpcSettingsFile(athenaDir)).toEqual({
      account: null,
      partition: null,
      projectFolder: FOLDER,
      writeFolders: []
    })
  })

  test('a file saved with read folders (before slice 48) still reads; they are ignored, and the next save drops them', () => {
    const { cluster: made } = cluster()

    writeFileSync(
      settingsFile(),
      JSON.stringify({
        projectFolder: FOLDER,
        readFolders: ['/hpf/tools', 'not a path'],
        v: 1,
        writeFolders: ['/scratch/me']
      })
    )
    expect(readHpcSettingsFile(athenaDir)).toEqual({
      account: null,
      partition: null,
      projectFolder: FOLDER,
      writeFolders: ['/scratch/me']
    })
    expect(made.state()).toMatchObject({
      saved: true,
      settings: { projectFolder: FOLDER, writeFolders: '/scratch/me' }
    })
    expect(made.state().settings).not.toHaveProperty('readFolders')

    // A save from a window that still sends read folders: taken, and they are not kept.
    const fromAnOlderWindow = {
      projectFolder: FOLDER,
      readFolders: '/hpf/tools',
      username: USER,
      writeFolders: '/scratch/me'
    }

    expect(made.save(fromAnOlderWindow)).toMatchObject({ ok: true })
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({
      projectFolder: FOLDER,
      v: 1,
      writeFolders: ['/scratch/me']
    })
  })

  test('Delete removes the settings and forgets the user name', () => {
    const { bridge: held, changes, cluster: made } = cluster()
    made.save({ projectFolder: FOLDER, username: USER })

    expect(made.delete()).toMatchObject({
      saved: false,
      settings: { account: null, partition: null, projectFolder: null, username: null }
    })
    expect(readdirSync(athenaDir)).toEqual([])
    expect(held.status().username).toBeUndefined()
    expect(changes).toHaveLength(2)
    expect(changes[1]).toMatchObject({ saved: false, settings: { username: null } })
  })
})

describe('one HPC user name for the settings and the local-models sign-in', () => {
  let login: LoginNode

  const document = (): Record<string, unknown> => ({
    ...bundled,
    features: { ...(bundled.features as object), F05: 'on' },
    local_models: {
      enabled: true,
      login_host: '127.0.0.1',
      login_port: login.port,
      target_host: 'model-node.test',
      target_port: 9931
    }
  })

  beforeEach(async () => {
    login = await startLoginNode({
      account: { password: 'a password', username: 'signedin1' },
      authorizedKey: newKeyPair().public,
      route: () => null
    })
  })

  afterEach(() => login.close())

  test('a name saved in the settings is the one the sign-in dialog offers, at once and after a relaunch', () => {
    const { bridge: held, cluster: made } = cluster()
    made.save({ projectFolder: FOLDER, username: USER })

    expect(held.status().username).toBe(USER)
    expect(readBridgeUser(athenaDir)).toBe(USER)
    // After a relaunch: new sessions and a new bridge read the same folder.
    expect(bridge(sessionsOf()).status().username).toBe(USER)
  })

  test('a name the sign-in remembered is the one the settings show, before anything was saved here', () => {
    writeBridgeUser(athenaDir, 'signedin1')

    expect(cluster().cluster.state()).toMatchObject({ saved: false, settings: { username: 'signedin1' } })
  })

  /** The settings and a bridge with local models on, on the same sessions, as in the app. */
  function app() {
    const sessions = sessionsOf({ [`127.0.0.1:${login.port}`]: [keyLine(login.hostKey.public)] })
    const made = cluster(sessions)
    const held = bridge(sessions, document())
    held.reconcile()

    return { bridge: held, cluster: made.cluster }
  }

  test('a sign-in under another name replaces the saved one, and Forget there empties it here', async () => {
    const { bridge: held, cluster: made } = app()
    made.save({ projectFolder: FOLDER, username: USER })

    expect(await held.signIn({ password: 'a password', username: 'signedin1' })).toMatchObject({ state: 'connected' })
    expect(made.state()).toMatchObject({ saved: true, settings: { projectFolder: FOLDER, username: 'signedin1' } })

    held.forgetUser()
    expect(made.state()).toMatchObject({ saved: true, settings: { projectFolder: FOLDER, username: null } })
  })

  test('saving another name ends a sign-in made under the old one: its password is not sent for the new name', async () => {
    const { bridge: held, cluster: made } = app()
    await held.signIn({ password: 'a password', username: 'signedin1' })
    expect(login.passwords).toEqual(['a password'])

    made.save({ projectFolder: FOLDER, username: USER })
    await vi.waitFor(() => expect(held.status()).toMatchObject({ credential: 'none', state: 'no_key', username: USER }))
    expect(login.passwords).toEqual(['a password'])

    // The same name again changes nothing: a bridge that is signed in stays so.
    await held.signIn({ password: 'a password', username: 'signedin1' })
    made.save({ projectFolder: FOLDER, username: 'signedin1' })
    expect(held.status()).toMatchObject({ credential: 'password', state: 'connected', username: 'signedin1' })
  })
})

describe('the channels of feature row F19', () => {
  function install(features: Record<string, string>, variant: DesktopVariant = 'athena') {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const sent: unknown[][] = []

    const ipc = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener),
      on: () => ipc,
      removeHandler: (channel: string) => void handlers.delete(channel),
      removeListener: () => ipc
    }

    installIpcPolicyGuard(ipc as never, isPolicyIpcChannel)

    const source = new AthenaClientConfig({
      athenaDir,
      bundledDefault: {
        ...bundled,
        features: { ...(bundled.features as object), ...features },
        managed: { ...(bundled.managed as object), features: 'enforce' }
      },
      onChange: snapshot => applyMainPolicies(snapshot),
      variant
    })

    applyMainPolicies(source.snapshot())

    // One window of the app: the channels answer its main frame only.
    const mainFrame = { name: 'main frame' }
    const webContents = { isDestroyed: () => false, mainFrame, send: (...args: unknown[]) => sent.push(args) }
    const event = { sender: webContents, senderFrame: mainFrame }

    installAthenaHpcCluster({
      allWindows: () => [{ isDestroyed: () => false, webContents } as never],
      app: { on: () => {} },
      athenaDir,
      clientConfig: () => source,
      ipcMain: ipc as never,
      log: () => {},
      sessions: sessionsOf()
    })

    const invoke = (channel: string, payload?: unknown) => {
      const handler = handlers.get(channel)

      if (!handler) {
        throw new Error(`No handler registered for '${channel}'`)
      }

      return payload === undefined ? handler(event) : handler(event, payload)
    }

    return { handlers, invoke, sent, webContents }
  }

  test('with the row on (the default) the form reads, saves and deletes over IPC, and every window is told', () => {
    const app = install({})

    expect([...app.handlers.keys()].sort()).toEqual(
      Object.values(HPC_CLUSTER_CHANNELS)
        .filter(channel => channel !== HPC_CLUSTER_CHANNELS.changed)
        .sort()
    )
    expect(Object.values(HPC_CLUSTER_CHANNELS).every(isPolicyIpcChannel)).toBe(true)
    expect(app.invoke(HPC_CLUSTER_CHANNELS.status)).toMatchObject({ saved: false })
    expect(app.invoke(HPC_CLUSTER_CHANNELS.save, { projectFolder: '/', username: USER })).toEqual({
      ok: false,
      problems: { projectFolder: 'root' }
    })

    const saved = app.invoke(HPC_CLUSTER_CHANNELS.save, { projectFolder: FOLDER, username: USER })

    expect(saved).toMatchObject({
      ok: true,
      state: { saved: true, settings: { projectFolder: FOLDER, username: USER } }
    })
    expect(app.sent).toEqual([[HPC_CLUSTER_CHANNELS.changed, (saved as { state: unknown }).state]])
    expect(app.invoke(HPC_CLUSTER_CHANNELS.delete)).toMatchObject({ saved: false })
    expect(app.sent).toHaveLength(2)
    expect(existsSync(settingsFile())).toBe(false)
  })

  test('only the main frame of one of the app`s own windows is answered: a frame in the page and another sender are refused', () => {
    const app = install({})
    const { webContents } = app
    const channels = Object.values(HPC_CLUSTER_CHANNELS).filter(name => name !== HPC_CLUSTER_CHANNELS.changed)

    for (const event of [
      // A frame inside the window.
      { sender: webContents, senderFrame: { name: 'a frame in the page' } },
      // Another sender, which is none of the app's windows, from its own main frame and with this window's.
      { sender: { mainFrame: webContents.mainFrame }, senderFrame: webContents.mainFrame },
      { sender: { mainFrame: { name: 'theirs' } }, senderFrame: webContents.mainFrame },
      // No frame, no sender, no event.
      { sender: webContents },
      {},
      undefined
    ]) {
      for (const channel of channels) {
        expect(
          () => app.handlers.get(channel)!(event, { paused: true, projectFolder: FOLDER, username: USER }),
          `${channel} ${JSON.stringify(event)}`
        ).toThrow(/refused_by_policy: ipc/)
      }
    }

    // Nothing was saved, paused or sent, and the window's own main frame is still answered.
    expect([existsSync(settingsFile()), readBridgeUser(athenaDir)]).toEqual([false, null])
    expect(app.sent).toEqual([])
    expect(app.invoke(HPC_CLUSTER_CHANNELS.status)).toMatchObject({ saved: false })
    expect(app.invoke(HPC_CLUSTER_CHANNELS.status)).not.toHaveProperty('paused')
  })

  test('with the row off no channel is registered, and nothing is saved', () => {
    const app = install({ F19: 'off' })

    expect([...app.handlers.keys()]).toEqual([])
    expect(() => app.invoke(HPC_CLUSTER_CHANNELS.save, { projectFolder: FOLDER, username: USER })).toThrow(
      /No handler registered/
    )
    expect([existsSync(settingsFile()), readBridgeUser(athenaDir)]).toEqual([false, null])
  })

  test('in a stock build every call is refused', () => {
    const app = install({}, 'stock')

    for (const channel of Object.values(HPC_CLUSTER_CHANNELS).filter(name => name !== HPC_CLUSTER_CHANNELS.changed)) {
      expect(() => app.invoke(channel, { projectFolder: FOLDER, username: USER })).toThrow(/refused_by_policy: ipc/)
    }

    expect([existsSync(settingsFile()), readBridgeUser(athenaDir)]).toEqual([false, null])
  })
})
