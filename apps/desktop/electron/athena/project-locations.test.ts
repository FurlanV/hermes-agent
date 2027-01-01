// F39 slice 04: what main says of a project's folder on the HPC and of the projects on Expedition.
// - The folder: the window's channel in main as it is installed, over a login node that runs real commands in a
//   throwaway home (hpc-shell.test-helper.ts). There, not there, no rights, a link, a repository and none; under a denied
//   folder nothing is read, by whatever way the path gets there; and nothing on the node changes.
// - Expedition: the channel over the stand-in workbench (expedition-standin.ts).
// - With row F39 off, or the row of the place, no channel answers.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { type ExpeditionStandin, newCertificates, startExpeditionStandin } from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { installAthenaExpeditionView } from './expedition-view'
import { installExpeditionForTest } from './expedition.test-helper'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { testCipher } from './hpc-cluster.test-helper'
import { realHomeTouched, SHELL_USER, startShellHarness } from './hpc-shell.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import {
  PROJECT_LOCATION_CHANNELS,
  PROJECT_LOCATION_MAX_NAMES,
  type ProjectExpeditionListResult,
  type ProjectLocationCheckResult
} from './project-location-types'
import { installHpcLocationCheck, withoutCredentials } from './project-locations'

const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>
const { check: CHECK, expedition: EXPEDITION } = PROJECT_LOCATION_CHANNELS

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

/** The check as main installs it, over a login node, with a lab folder there that has one project in it. */
async function cluster(setup: { denied?: string[]; signedIn?: boolean } = {}) {
  const h = await startShellHarness({ profile: 'echo "Welcome to the cluster"\n' })
  const window = fakeAthenaWindow()
  const lab = path.join(h.home, 'cluster', 'lab')
  const denied = setup.denied ?? []
  let features: Record<string, string> = { F19: 'on', F39: 'on' }

  closers.push(() => h.close())
  mkdirSync(path.join(lab, 'pilot', 'src'), { recursive: true })
  writeFileSync(path.join(lab, 'pilot', 'align.sh'), '')

  if (setup.signedIn === false) {
    h.cluster.save({ projectFolder: h.project, username: SHELL_USER })
  } else {
    h.setUp()
  }

  const config = () => ({
    ...bundled,
    features: { ...(bundled.features as object), ...features },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config() })

  installHpcLocationCheck({
    allWindows: window.allWindows,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config: config() }) }),
    cluster: h.cluster,
    deniedPaths: () => denied.map(folder => folder.replace('LAB', lab)),
    ipcMain: window.ipcMain
  })

  return {
    check: (at: string, others: string[] = []) =>
      window.invoke(CHECK, { others, path: at }) as Promise<ProjectLocationCheckResult>,
    h,
    lab,
    rows: (next: Record<string, string>) => {
      features = { ...features, ...next }
    },
    window
  }
}

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { stdio: 'pipe' })

/** Everything under a folder, to see that nothing changed. */
const tree = (folder: string) => readdirSync(folder, { recursive: true }).map(String).sort()

describe.skipIf(!posix)('a folder on the cluster', () => {
  test('it is there: whether it can be written, what is in it, and its repository', async () => {
    const { check, h, lab } = await cluster()
    const pilot = path.join(lab, 'pilot')

    expect(await check(`  ${pilot}/ `)).toEqual({
      git: null,
      names: ['align.sh', 'src/'],
      path: pilot,
      sameAs: null,
      status: 'ok',
      writable: true
    })

    git(pilot, 'init', '-b', 'trunk')
    git(pilot, 'commit', '--allow-empty', '-m', 'first')
    git(pilot, 'remote', 'add', 'origin', 'https://ana:secret@git.example.org/lab/pilot.git')

    const before = tree(h.home)
    const repository = await check(pilot)

    expect(repository).toMatchObject({
      git: { branch: 'trunk', head: expect.stringMatching(/^[0-9a-f]{40}$/), remote: 'https://git.example.org/lab/pilot.git' },
      status: 'ok'
    })
    expect(JSON.stringify(repository)).not.toContain('secret')
    // A folder in a repository is not the repository.
    expect(await check(path.join(pilot, 'src'))).toMatchObject({ git: null, status: 'ok' })
    expect(tree(h.home)).toEqual(before)
  }, 60_000)

  test('a git that says nothing still leaves a repository', async () => {
    const { check, lab } = await cluster()

    mkdirSync(path.join(lab, 'pilot', '.git'))
    expect(await check(path.join(lab, 'pilot'))).toMatchObject({ git: { branch: '', head: '', remote: '' } })
  }, 60_000)

  test('the home, a link, and the same folder by two ways', async () => {
    const { check, h, lab } = await cluster()
    const link = path.join(h.clusterHome, 'pilot')

    symlinkSync(path.join(lab, 'pilot'), link)
    expect(await check('~/pilot')).toMatchObject({ path: expect.stringMatching(/^\/.*\/pilot$/), status: 'ok' })
    expect(await check('~')).toMatchObject({ path: expect.stringMatching(/^\/.*\/researcher1$/), status: 'ok' })
    expect(await check('~/pilot', [h.project, path.join(lab, 'pilot')])).toMatchObject({ sameAs: path.join(lab, 'pilot') })
    expect(await check('~/pilot', [h.project, '/no/where'])).toMatchObject({ sameAs: null })
  }, 60_000)

  test('not there, not a folder, no rights', async () => {
    const { check, lab } = await cluster()

    chmodSync(path.join(lab, 'pilot', 'src'), 0o000)
    closers.push(() => chmodSync(path.join(lab, 'pilot', 'src'), 0o700))
    mkdirSync(path.join(lab, 'data'))
    chmodSync(path.join(lab, 'data'), 0o500)

    expect(await check(path.join(lab, 'gone', 'far'))).toEqual({ status: 'not_found' })
    expect(await check(path.join(lab, 'pilot', 'align.sh'))).toEqual({ status: 'not_a_folder' })
    expect(await check(path.join(lab, 'data'))).toMatchObject({ status: 'ok', writable: false })

    if (process.getuid?.() !== 0) {
      expect((await check(path.join(lab, 'pilot', 'src'))).status).toBe('unreadable')
    }

    symlinkSync('loop', path.join(lab, 'loop'))
    expect(await check(path.join(lab, 'loop'))).toEqual({ status: 'unresolvable' })
  }, 60_000)

  test('a path Athena does not use is refused, also when a link leads to it', async () => {
    const { check, lab } = await cluster()

    for (const [at, problem] of Object.entries({
      '': 'required',
      '/': 'root',
      '/hpf': 'shared_parent',
      '/lab/../etc': 'invalid',
      '~/../other': 'invalid',
      'lab/pilot': 'not_absolute',
      '~ana/pilot': 'not_absolute'
    })) {
      expect(await check(at), at).toEqual({ problem, status: 'refused' })
    }

    symlinkSync('/', path.join(lab, 'top'))
    expect(await check(path.join(lab, 'top'))).toEqual({ problem: 'root', status: 'refused' })
  }, 60_000)

  test('nothing is read in a denied folder, by whatever way the path gets there', async () => {
    const { check, h, lab } = await cluster({ denied: ['LAB/patients', 'LAB/alias'] })
    const kept = path.join(lab, 'patients')

    mkdirSync(path.join(kept, 'one'), { recursive: true })
    symlinkSync(kept, path.join(h.clusterHome, 'shortcut'))
    symlinkSync(path.join(lab, 'pilot'), path.join(lab, 'alias'))

    for (const at of [kept, path.join(kept, 'one'), path.join(kept, 'gone'), '~/shortcut/one', path.join(lab, 'pilot')]) {
      expect(await check(at), at).toEqual({ problem: 'denied_path', status: 'refused' })
    }

    // A folder above it may be the project's: only what is under the denied one is kept out.
    expect(await check(lab)).toMatchObject({ status: 'ok' })
  }, 60_000)

  test('the names are cut at the cap', async () => {
    const { check, lab } = await cluster()

    for (let number = 0; number < PROJECT_LOCATION_MAX_NAMES + 20; number += 1) {
      writeFileSync(path.join(lab, 'pilot', `${number}.txt`), '')
    }

    const answer = await check(path.join(lab, 'pilot'))

    expect(answer.status === 'ok' && answer.names).toHaveLength(PROJECT_LOCATION_MAX_NAMES)
  }, 60_000)

  test('not signed in, a request that is none, and the rows', async () => {
    const { check, lab, rows, window } = await cluster({ signedIn: false })

    expect(await check(path.join(lab, 'pilot'))).toEqual({ reason: 'not_signed_in', status: 'not_connected' })

    for (const payload of [null, {}, { path: 7 }, { others: 'x', path: lab }, { others: Array(40).fill('/a/b'), path: lab }]) {
      expect(await window.invoke(CHECK, payload)).toEqual({ status: 'bad_request' })
    }

    for (const off of [{ F19: 'off' }, { F19: 'on', F39: 'off' }]) {
      rows(off)
      expect(() => check(lab)).toThrow(CHECK)
    }

    expect(existsSync(lab)).toBe(true)
  }, 60_000)
})

test('an address is kept without its name and password', () => {
  for (const [given, clean] of Object.entries({
    '': '',
    '/srv/git/a.git': '/srv/git/a.git',
    'git@git.example.org:lab/a.git': 'git@git.example.org:lab/a.git',
    'https://ana:p@ss@git.example.org/lab/a.git': 'https://git.example.org/lab/a.git',
    'https://token@git.example.org:8443/a?private_token=x#y': 'https://git.example.org:8443/a',
    'ssh://git:secret@git.example.org/a.git': 'ssh://git@git.example.org/a.git'
  })) {
    expect(withoutCredentials(given)).toBe(clean)
  }
})

describe('the projects on Expedition', () => {
  const KEY = 'fake-expedition-key-for-tests-0000-not-real-20aa'

  async function workbench(features: Record<string, string>) {
    const home = mkdtempSync('/tmp/aloc-')
    const athenaDir = path.join(home, 'hermes', 'athena')
    const certificates = newCertificates()
    const standin: ExpeditionStandin = await startExpeditionStandin({ key: KEY, tls: certificates })

    closers.push(
      () => rmSync(home, { force: true, recursive: true }),
      () => standin.close()
    )

    const app = installExpeditionForTest({
      athenaDir,
      cipher: testCipher(),
      features,
      install: { workbench: { baseUrl: standin.url, ca: certificates.ca } }
    })

    applyMainPolicies(app.clientConfig.snapshot())
    installAthenaExpeditionView({
      allWindows: app.allWindows,
      athenaDir,
      clientConfig: () => app.clientConfig,
      expedition: app.expedition,
      ipcMain: app.ipcMain,
      log: () => {},
      overview: { forget: () => {}, read: () => Promise.reject(new Error('not asked')) }
    })

    return { app, list: (payload?: unknown) => app.invoke(EXPEDITION, payload) as Promise<ProjectExpeditionListResult> }
  }

  test.skipIf(!posix)('are listed once there is a key, by a part of their name', async () => {
    const { app, list } = await workbench({ F28: 'on', F39: 'on' })

    expect(await list()).toEqual({ status: 'no_key' })
    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    const all = await list({ search: '' })

    expect(all).toMatchObject({ status: 'listed', truncated: false })

    const [first] = all.status === 'listed' ? all.projects : []

    expect(await list({ search: first!.name })).toMatchObject({ projects: [{ id: first!.id }], status: 'listed' })
    expect(await list({ search: 7 })).toEqual({ status: 'bad_request' })
    expect(await list({ search: 'a\nb' })).toEqual({ status: 'bad_request' })
  })

  test.skipIf(!posix)('are not answered with a row off', async () => {
    for (const features of [{ F28: 'on', F39: 'off' }, { F28: 'off', F39: 'on' }]) {
      const { list } = await workbench(features)

      expect(() => list()).toThrow(EXPEDITION)
    }
  })
})
