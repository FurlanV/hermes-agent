// F39 slice 04: a session proposed in a chat of a project, over the socket and the window's channels in main as they are
// installed. The plugin gives the project's folder on the cluster and its name; the dialog names the project as main itself
// knows it (slice 05), and says that the folder is the project's when the plugin named the same one. The name permits
// nothing: the session is still the user's to accept. With row F39 off it is not shown.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { realHomeTouched, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import { hermesPlaces } from './project-rules.test-helper'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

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
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

async function start(row: 'off' | 'on') {
  const h = await startShellHarness()
  const window = fakeAthenaWindow()
  const quit: (() => void)[] = []

  closers.push(() => h.close())
  h.setUp()

  const at = hermesPlaces(h.athenaDir)

  at.project('p_1', 'Pilot study', [at.folder('pilot')])
  at.chat('chat-1', at.folder('pilot'))
  at.chat('chat-2', at.folder('other'))

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on', F39: row },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config })
  const snapshot = () => ({ ...source.snapshot(), config })

  applyMainPolicies(snapshot())

  const server = installAthenaHpcSocket({
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig: () => ({ snapshot }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: line => h.log.push(line),
    modelAllowed: everyModel,
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  return { h, propose: (args: object) => request(readPointer(h.athenaDir), 'session', { chat: 'chat-1', ...args }), window }
}

test.skipIf(process.platform === 'win32')('the dialog names the project, and nothing is accepted by it', async () => {
  const { h, propose, window } = await start('on')
  const asked = propose({ project: '  Pilot study ', working_directory: `${h.project}/pilot` })
  const shown = await waitForRequest(window)

  expect(shown).toMatchObject({ project: 'Pilot study', projectFolder: true, values: { workingDirectory: `${h.project}/pilot`, writeFolders: [] } })
  window.answer({ action: 'cancel', id: shown.id })

  const result = (await asked).result?.result as Record<string, unknown>

  expect(result.status).toBe('cancelled')
  expect((await propose({ project: 7 })).result).toMatchObject({ error: 'bad_request', ok: false })
  expect((await propose({ project: 'x'.repeat(300) })).result).toMatchObject({ error: 'bad_request', ok: false })

  // In a chat of no project the name is nothing.
  const plain = propose({ chat: 'chat-2', project: 'Pilot study' })

  expect(await waitForRequest(window)).not.toHaveProperty('project')
  window.answer({ action: 'cancel', id: (await waitForRequest(window)).id })
  await plain
}, 30_000)

test.skipIf(process.platform === 'win32')('with row F39 off it is not named', async () => {
  const { propose, window } = await start('off')
  const asked = propose({ project: 'Pilot study' })
  const shown = await waitForRequest(window)

  expect(shown).not.toHaveProperty('project')
  window.answer({ action: 'cancel', id: shown.id })
  await asked
}, 30_000)
