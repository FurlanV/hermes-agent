// F39 slice 12: what main lists of a project's folder on the HPC and of a project on Expedition.
// - The folder: the window's channel in main as it is installed, over a login node that runs real commands in a
//   throwaway home (hpc-shell.test-helper.ts): what is listed and where it stops, any name a disk can hold, a denied
//   folder in it, 30,000 files with one command, and where its repository stands beside another copy.
// - Not again within five minutes, and one look at a time.
// - Expedition: the channel over the stand-in workbench (expedition-standin.ts).
// - With row F39e off, or F39, or the row of the place, no channel answers.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { newCertificates, startExpeditionStandin } from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { installAthenaExpeditionView } from './expedition-view'
import { installExpeditionForTest } from './expedition.test-helper'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { testCipher } from './hpc-cluster.test-helper'
import * as execModule from './hpc-exec'
import { realHomeTouched, SHELL_USER, startShellHarness } from './hpc-shell.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import {
  PROJECT_FILE_CHANNELS,
  PROJECT_FILES_AGAIN_MS,
  PROJECT_FILES_MAX_NAMES,
  type ProjectFilesAsk,
  type ProjectFilesResult
} from './project-file-types'
import { installHpcProjectFiles, projectFilesTurn } from './project-files'

const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>
const { expedition: EXPEDITION, hpc: HPC } = PROJECT_FILE_CHANNELS

let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  vi.restoreAllMocks()

  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** The listing as main installs it, over a login node, with a project folder there. */
async function cluster(setup: { denied?: string[]; signedIn?: boolean } = {}) {
  const h = await startShellHarness({ profile: 'echo "Welcome to the cluster"\n' })
  const window = fakeAthenaWindow()
  const lab = path.join(h.home, 'cluster', 'lab')
  const study = path.join(lab, 'study')
  let features: Record<string, string> = { F19: 'on', F39: 'on', F39e: 'on' }
  let now = 1_000_000

  closers.push(() => h.close())
  mkdirSync(study, { recursive: true })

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

  installHpcProjectFiles({
    allWindows: window.allWindows,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config: config() }) }),
    cluster: h.cluster,
    deniedPaths: () => (setup.denied ?? []).map(folder => folder.replace('LAB', lab)),
    ipcMain: window.ipcMain,
    now: () => now
  })

  const list = (ask: Partial<ProjectFilesAsk> = {}) =>
    window.invoke(HPC, { again: true, path: study, ...ask }) as Promise<ProjectFilesResult>

  return {
    h,
    lab,
    list,
    listed: async (ask: Partial<ProjectFilesAsk> = {}) => {
      const answer = await list(ask)

      if (answer.status !== 'listed') {
        throw new Error(JSON.stringify(answer))
      }

      return answer
    },
    put: (file: string, content = '') => {
      mkdirSync(path.dirname(path.join(study, file)), { recursive: true })
      writeFileSync(path.join(study, file), content)
    },
    rows: (next: Record<string, string>) => {
      features = { ...features, ...next }
    },
    study,
    wait: (ms: number) => {
      now += ms
    },
    window
  }
}

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], {
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()

describe.skipIf(!posix)('a folder on the cluster', () => {
  test('names, sizes and dates, four levels down, nearest the top first', async () => {
    const { listed, put, study } = await cluster()

    put('fit.py', 'four')
    put('a/b/c/d/deep.txt')
    put('tool/.git/HEAD')
    put('tool/run.R')
    utimesSync(path.join(study, 'fit.py'), 1_700_000_000, 1_700_000_000)

    const answer = await listed()

    expect(answer).toMatchObject({ git: null, more: '' })
    expect(answer.files.map(file => [file.path, file.kind, file.more])).toEqual([
      ['a', 'folder', false],
      ['fit.py', 'file', false],
      ['tool', 'repository', false],
      ['a/b', 'folder', false],
      ['tool/run.R', 'file', false],
      ['a/b/c', 'folder', false],
      ['a/b/c/d', 'folder', true]
    ])
    expect(answer.files[1]).toEqual({
      exact: true,
      kind: 'file',
      modified: 1_700_000_000,
      more: false,
      path: 'fit.py',
      size: 4
    })
  }, 60_000)

  test('hidden and remade folders are not entered, and a link is not followed', async () => {
    const { lab, listed, put, study } = await cluster()

    for (const file of ['.cache/x', '.env', 'node_modules/p/i.js', '__pycache__/m.pyc', '._fit.py', '.DS_Store']) {
      put(file)
    }

    mkdirSync(path.join(lab, 'other'))
    writeFileSync(path.join(lab, 'other', 'x.csv'), '')
    symlinkSync(path.join(lab, 'other'), path.join(study, 'out'))

    expect((await listed()).files.map(file => [file.path, file.kind, file.size])).toEqual([
      ['.env', 'file', 0],
      ['out', 'link', null]
    ])
  }, 60_000)

  test('any name a disk can hold, and no name is run', async () => {
    const { h, listed, put } = await cluster()
    const names = ['two\nlines', "it's", '"x" $(touch ran) `touch ran`;', '-rf', 'ünï', ' ', 'a:b\\c\td']
    const before = readdirSync(h.home).sort()

    names.forEach(name => put(name))
    expect((await listed()).files.map(file => file.path).sort()).toEqual([...names].sort())
    expect(readdirSync(h.home).sort()).toEqual(before)
  }, 60_000)

  test('a name that is not UTF-8 is written out and says so', async () => {
    const { listed } = await cluster()

    // macOS keeps no such name, so the login node's answer is written out here.
    vi.spyOn(execModule, 'hpcExec').mockImplementation(async (_client, command) => {
      const mark = /athena ([0-9a-f]+)/.exec(command)![1]
      const to = (text: string) => Buffer.from(text, 'latin1').toString('base64')
      const place = to('/hpf/lab/study')

      return {
        code: 0,
        stderr: '',
        stdout: [
          `${mark}:asked:${place}`,
          `${mark}:path:${place}`,
          `${mark}:kind:folder`,
          `${mark}:payload`,
          to('\0f/0/7/5/caf\xe9 \xc3\xa9.csv\0d/1/0/5/x\0'),
          `${mark}:end`,
          `${mark}:done`
        ].join('\n'),
        timedOut: false
      }
    })

    expect((await listed()).files).toEqual([
      { exact: false, kind: 'file', modified: 5, more: false, path: 'caf\\xE9 é.csv', size: 7 },
      { exact: true, kind: 'folder', modified: 5, more: true, path: 'x', size: null }
    ])
  }, 60_000)

  test('30,000 files: the first part, with one command, and the folder is left as it was', async () => {
    const { list, listed, put, study } = await cluster()
    const ran = vi.spyOn(execModule, 'hpcExec')

    put('b/x.txt')
    mkdirSync(path.join(study, 'reads'))

    for (let number = 0; number < 30_000; number += 1) {
      writeFileSync(path.join(study, 'reads', `sample-${number}.bam`), '')
    }

    const answer = await listed()

    expect(answer.more).toBe('names')
    expect(answer.files).toHaveLength(PROJECT_FILES_MAX_NAMES)
    expect(answer.files.find(file => file.path === 'b')).toMatchObject({ more: false })
    expect(answer.files.find(file => file.path === 'reads')).toMatchObject({ more: true })
    expect(ran).toHaveBeenCalledTimes(1)
    expect(await list({ again: false })).toEqual({ status: 'recent' })
    expect(ran).toHaveBeenCalledTimes(1)
    expect(readdirSync(path.join(study, 'reads'))).toHaveLength(30_000)
  }, 120_000)

  test('a denied folder is not entered, and one the path is in is refused', async () => {
    const { h, lab, list, listed, put, study } = await cluster({ denied: ['LAB/study/patients', 'LAB/alias', 'LAB/kept'] })

    put('patients/one.csv')
    put('open/two.csv')
    put('real/three.csv')
    symlinkSync(path.join(study, 'real'), path.join(lab, 'alias'))
    mkdirSync(path.join(lab, 'kept', 'in'), { recursive: true })
    symlinkSync(path.join(lab, 'kept'), path.join(h.clusterHome, 'way'))

    expect((await listed()).files.map(file => file.path)).toEqual(['open', 'open/two.csv'])

    for (const at of [path.join(study, 'patients'), path.join(lab, 'kept', 'in'), path.join(h.clusterHome, 'way')]) {
      expect(await list({ path: at }), at).toEqual({ status: 'trouble', trouble: 'refused' })
    }
  }, 60_000)

  test('where the repository stands beside another copy, with nothing fetched', async () => {
    const { h, listed, put, study } = await cluster()
    const other = path.join(h.home, 'other')

    git(study, 'init', '-q', '-b', 'main')
    git(study, 'remote', 'add', 'origin', 'https://ana:secret@git.example.org/lab/study.git')
    git(study, 'commit', '-q', '--allow-empty', '-m', 'first')
    execFileSync('git', ['clone', '-q', study, other])

    const first = git(study, 'rev-parse', 'HEAD')

    // A commit on the cluster: the copy that has only the first one is 1 behind.
    git(study, 'commit', '-q', '--allow-empty', '-m', 'second')
    git(other, 'commit', '-q', '--allow-empty', '-m', 'elsewhere')

    const lacks = git(other, 'rev-parse', 'HEAD')

    put('fit.py')

    const answer = await listed({ commits: [first, lacks] })

    expect(answer.git).toEqual({
      beside: { [first]: [1, 0], [lacks]: null },
      branch: 'main',
      committed_at: expect.any(Number),
      head: git(study, 'rev-parse', 'HEAD'),
      remote: 'https://git.example.org/lab/study.git',
      shallow: false
    })
    expect(answer.files.map(file => file.path)).toEqual(['fit.py'])

    git(study, 'checkout', '-q', '--detach')
    expect((await listed()).git).toMatchObject({ beside: {}, branch: '', head: expect.stringMatching(/^[0-9a-f]{40}$/) })
  }, 60_000)

  test('no git, no perl, no rights, not there, and a folder that is a file', async () => {
    const { h, lab, list, listed, put, study } = await cluster()

    put('fit.py')
    mkdirSync(path.join(study, '.git'))
    expect((await listed()).git).toMatchObject({ branch: '', head: '' })

    expect(await list({ path: path.join(lab, 'gone') })).toEqual({ status: 'trouble', trouble: 'missing' })
    expect(await list({ path: path.join(study, 'fit.py') })).toEqual({ status: 'trouble', trouble: 'missing' })

    if (process.getuid?.() !== 0) {
      chmodSync(study, 0o000)
      closers.push(() => chmodSync(study, 0o700))
      expect(await list()).toEqual({ status: 'trouble', trouble: 'unreadable' })
      chmodSync(study, 0o700)
    }

    // A login node without `perl`: only the tools the script needs are on its path.
    const bin = path.join(h.home, 'few')

    mkdirSync(bin)

    for (const tool of ['base64', 'basename', 'cut', 'dirname', 'head', 'readlink', 'stat', 'tr']) {
      symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), path.join(bin, tool))
    }

    const run = execModule.hpcExec

    vi.spyOn(execModule, 'hpcExec').mockImplementation((client, command, options) =>
      run(client, command.replace(/^sh /, `env PATH=${bin} /bin/sh `), options)
    )
    expect(await list()).toEqual({ status: 'trouble', trouble: 'unsupported' })
  }, 60_000)

  test('a login node that is slow, or not signed in', async () => {
    const { list } = await cluster()

    vi.spyOn(execModule, 'hpcExec').mockResolvedValue({ code: null, stderr: '', stdout: '', timedOut: true })
    expect(await list()).toEqual({ status: 'trouble', trouble: 'timed_out' })
    // It ran there, so it is not asked again at once.
    expect(await list({ again: false })).toEqual({ status: 'recent' })

    const other = await cluster({ signedIn: false })

    expect(await other.list({ again: false })).toEqual({ status: 'trouble', trouble: 'not_connected' })
    expect(await other.list({ again: false })).toEqual({ status: 'trouble', trouble: 'not_connected' })
  }, 60_000)

  test('a request that is none, and the rows', async () => {
    const { list, rows, study, window } = await cluster()

    for (const payload of [
      null,
      {},
      { path: 7 },
      { path: '~/study' },
      { path: '/' },
      { path: `${study}/../x` },
      { commits: ['HEAD'], path: study },
      { commits: Array(30).fill('a'.repeat(40)), path: study },
      { again: 'yes', path: study }
    ]) {
      expect(await window.invoke(HPC, payload)).toEqual({ status: 'bad_request' })
    }

    for (const off of [{ F19: 'off' }, { F19: 'on', F39: 'off' }, { F39: 'on', F39e: 'off' }]) {
      rows(off)
      expect(() => list()).toThrow(HPC)
    }
  }, 60_000)
})

test('a place is listed again after five minutes or when the user asks, and one look runs at a time', async () => {
  let running = 0
  let most = 0
  let now = 0

  const look = vi.fn(async (): Promise<ProjectFilesResult> => {
    most = Math.max(most, (running += 1))
    await new Promise(resolve => setTimeout(resolve, 5))
    running -= 1

    return { files: [], git: null, more: '', status: 'listed' }
  })

  const list = projectFilesTurn(look, () => true, () => now)
  const [first, second, other] = await Promise.all([list({ path: '/a' }), list({ path: '/a' }), list({ path: '/b' })])

  expect([first.status, second.status, other.status, most]).toEqual(['listed', 'recent', 'listed', 1])
  now = PROJECT_FILES_AGAIN_MS - 1
  expect(await list({ path: '/a' })).toEqual({ status: 'recent' })
  expect((await list({ again: true, path: '/a' })).status).toBe('listed')
  now += PROJECT_FILES_AGAIN_MS
  expect((await list({ path: '/a' })).status).toBe('listed')
  expect(look).toHaveBeenCalledTimes(4)
})

describe.skipIf(!posix)('a project on Expedition', () => {
  const KEY = 'fake-expedition-key-for-tests-0000-not-real-20ab'

  async function workbench(features: Record<string, string>, files: Record<string, string> = {}) {
    const home = mkdtempSync('/tmp/afil-')
    const athenaDir = path.join(home, 'hermes', 'athena')
    const certificates = newCertificates()

    const standin = await startExpeditionStandin({
      key: KEY,
      projects: [{ files, id: 'study-0001', name: 'Study' }],
      tls: certificates
    })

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

    return {
      app,
      list: (at = 'study-0001') =>
        app.invoke(EXPEDITION, { again: true, path: at }) as Promise<ProjectFilesResult>
    }
  }

  const ON = { F28: 'on', F39: 'on', F39e: 'on' }

  test('its files, without what Athena keeps there', async () => {
    const { app, list } = await workbench(ON, {
      '.athena/trash/x': 'x',
      '.cache/y': 'y',
      'a/b/c/d/deep.txt': 'x',
      'map.pdf': 'four'
    })

    expect(await list()).toEqual({ status: 'trouble', trouble: 'signed_out' })
    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    const answer = await list()

    expect(answer).toMatchObject({ git: null, more: '', status: 'listed' })
    expect(answer.status === 'listed' && answer.files.map(file => [file.path, file.kind, file.size, file.more])).toEqual([
      ['a', 'folder', null, false],
      ['map.pdf', 'file', 4, false],
      ['a/b', 'folder', null, false],
      ['a/b/c', 'folder', null, false],
      ['a/b/c/d', 'folder', null, true]
    ])
    expect(await list('gone-0001')).toEqual({ status: 'trouble', trouble: 'missing' })
    expect(await list('../x')).toEqual({ status: 'bad_request' })
  })

  test('many folders: the first part, one call each', async () => {
    const files = Object.fromEntries(Array.from({ length: 80 }, (_, at) => [`f${at}/x.txt`, 'x']))
    const { app, list } = await workbench(ON, files)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    const answer = await list()

    expect(answer).toMatchObject({ more: 'time', status: 'listed' })
    expect(answer.status === 'listed' && answer.files.filter(file => file.more)).toHaveLength(80 - 59)
  }, 60_000)

  test('is not answered with a row off', async () => {
    for (const off of ['F28', 'F39', 'F39e']) {
      const { list } = await workbench({ ...ON, [off]: 'off' })

      expect(() => list()).toThrow(EXPEDITION)
    }
  })
})
