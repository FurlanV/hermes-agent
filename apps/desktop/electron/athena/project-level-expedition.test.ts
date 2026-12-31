// F39 slice 05: every way the agent has to write to Expedition, at every level of its chat's Athena project, over the
// socket and the windows as main installs them (expedition-socket.test-helper.ts), against the stand-in workbench.
// The cluster's half is project-level.test.ts.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_SUBMIT_CHANNELS, type ExpeditionSubmitRequest } from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { testCipher } from './hpc-cluster.test-helper'
import { PROJECTS_DB } from './project-chats'
import { forgetProjectRules, PROJECT_RULES_FILE } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-05aa'
const PYTHON = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5'

let home: string
let athenaDir: string
let standin: ExpeditionStandin
let certificates: StandinCertificates
let at: Places
let study: string
let quit: (() => void)[] = []

beforeEach(async () => {
  home = realpathSync(mkdtempSync('/tmp/aexl-'))
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
  certificates ??= newCertificates()
  standin = await startExpeditionStandin({ key: KEY, tls: certificates })
  at = hermesPlaces(athenaDir)
  study = at.folder('study')
  writeFileSync(path.join(study, 'a.txt'), 'hello')
  at.project('p_1', 'Pilot', [study])
  at.chat('chat-1', study)
  at.chat('chat-2', at.folder('other'))
  writeFileSync(path.join(at.folder('other'), 'a.txt'), 'hello')
})

afterEach(async () => {
  quit.splice(0).forEach(close => close())
  await standin.close()
  forgetProjectRules(athenaDir)
  rmSync(home, { force: true, recursive: true })
})

const level = (value: string) => {
  writeFileSync(path.join(athenaDir, PROJECT_RULES_FILE), JSON.stringify({ projects: { p_1: { level: value } }, v: 1 }))
  forgetProjectRules(athenaDir)
}

async function start(chat = 'chat-1', row = 'on') {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    cipher: testCipher(),
    config: { expedition: { level: 'full' } },
    features: { F28: 'on', F39: row },
    sessionTimings: { waitMs: 5000 },
    submitTimings: { waitMs: 5000 }
  })

  quit.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  const last = <T>(channel: string): T[] =>
    (app.sent.filter(([sent]) => sent === channel).at(-1)?.[1] as T[] | undefined) ?? []

  const jobs = () => last<ExpeditionSubmitRequest>(EXPEDITION_SUBMIT_CHANNELS.changed)
  const ask = async (op: string, args: object) => (await app.ask(op, { chat, ...args }))!.result as Record<string, unknown>

  const session = async () => {
    const answer = ask('session', { cpu: 4, gpu: 0, memory: 16, project_id: standin.projectList()[0]!.id })

    await vi.waitFor(() => expect(last(EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1))

    const [open] = last<ExpeditionSessionRequest>(EXPEDITION_SESSION_CHANNELS.changed)

    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open!.id, values: open!.values })
    expect(await answer).toMatchObject({ status: 'accepted' })

    return open!
  }

  const job = async () => {
    const asked = ask('submit', { cpu: 1, memory: 2, name: 'Report', reason: 'A small test.', runtime: PYTHON, script: 'scripts/hello.py' })

    await vi.waitFor(() => expect(jobs()).toHaveLength(1))

    return { asked, shown: jobs()[0]! }
  }

  const press = (shown: ExpeditionSubmitRequest, dontAskAgain = true) =>
    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'submit', dontAskAgain, id: shown.id, values: shown.values })

  return { app, ask, job, jobs, press, session }
}

/** What changed the workbench. */
const writes = () => standin.requests.filter(one => !['GET', 'HEAD'].includes(one.method) && !one.path.endsWith(':download'))

/** Every request of the agent's that writes, as the plugin sends it. */
const WRITES: [string, object][] = [
  ['files_write', { content: 'x', path: 'scripts/hello.py' }],
  ['files_ask', { action: 'write', path: 'scripts/hello.py' }],
  ['files_ask', { action: 'delete', path: 'scripts/hello.py' }],
  ['files_ask', { action: 'restore' }],
  ['files_delete', { path: 'scripts/hello.py' }],
  ['files_restore', { trash_path: '.athena/trash/x/hello.py' }],
  ['transfer', { direction: 'upload', local_path: 'a.txt', path: 'a.txt' }],
  ['transfer_ask', { direction: 'upload', local_path: 'a.txt', path: 'a.txt' }],
  ['submit', { cpu: 1, memory: 2, reason: 'A test.', script: 'scripts/hello.py' }]
]

describe.skipIf(!posix)('at "Only suggests"', () => {
  test('every write is refused, with no dialog and no card, and reading works', async () => {
    level('suggests')

    const { ask, jobs, session } = await start()

    expect(await session()).toMatchObject({ project: 'Pilot' })

    for (const [op, args] of WRITES) {
      const local = op.startsWith('transfer') ? { local_folder: study } : {}

      expect([op, await ask(op, { ...args, ...local })]).toEqual([op, { project: 'Pilot', status: 'project_level' }])
    }

    expect(jobs()).toEqual([])
    expect(writes()).toEqual([])
    expect(await ask('files_read', { path: 'scripts/hello.py' })).toMatchObject({ status: 'read' })
    expect(await ask('transfer', { direction: 'download', local_folder: study, local_path: 'b.py', path: 'scripts/hello.py' })).not.toMatchObject({
      status: 'project_level'
    })
  }, 30_000)

  test('a job the user approved is not made when the level went down while its dialog was open', async () => {
    const { job, press, session } = await start()

    await session()

    const { asked, shown } = await job()

    level('suggests')
    press(shown)
    expect(await asked).toEqual({ project: 'Pilot', status: 'project_level' })
    expect(writes()).toEqual([])
  }, 30_000)
})

describe.skipIf(!posix)('at "Prepares, then asks"', () => {
  test('each write has a card: the hook is told to ask also for a new file, a free place and a restore', async () => {
    const { ask, session } = await start()

    await session()
    expect(await ask('files_ask', { action: 'write', path: 'new.txt' })).toEqual({ project: 'Pilot', status: 'ask_project' })
    expect(await ask('files_ask', { action: 'restore' })).toEqual({ project: 'Pilot', status: 'ask_project' })
    expect(await ask('files_ask', { action: 'write', path: 'scripts/hello.py' })).toMatchObject({ status: 'ask' })
    expect(await ask('files_ask', { action: 'delete', path: 'nothing.txt' })).toEqual({ status: 'go' })

    const copy = { local_folder: study, local_path: 'a.txt', path: 'a.txt' }

    expect(await ask('transfer_ask', { ...copy, direction: 'upload' })).toEqual({ project: 'Pilot', status: 'ask_project' })
    expect(await ask('transfer_ask', { ...copy, direction: 'download', local_path: 'free.py', path: 'scripts/hello.py' })).toEqual({ status: 'go' })
  }, 30_000)

  test('a job`s dialog opens each time, with no "Do not ask again"', async () => {
    const { job, press, session } = await start()

    await session()

    for (let time = 0; time < 2; time += 1) {
      const { asked, shown } = await job()

      expect(shown.alwaysAsk).toBe(true)
      press(shown)
      expect(await asked).toMatchObject({ status: 'submitted' })
    }
  }, 30_000)

  test('a chat that moved to another project has no session, and a job whose dialog was open is not made', async () => {
    at.project('p_2', 'Second', [at.folder('second')])

    const { ask, job, press, session } = await start()

    await session()

    const { asked, shown } = await job()

    at.chat('chat-1', at.folder('second'))
    press(shown)
    expect((await asked).status).toBe('session_required')
    expect(await ask('files_read', { path: 'scripts/hello.py' })).toMatchObject({ status: 'session_required' })
    expect(writes()).toEqual([])
    expect(await session()).toMatchObject({ project: 'Second', projectBefore: 'Pilot' })
  }, 30_000)
})

describe.skipIf(!posix)('as before F39', () => {
  test.each([
    ['in a chat of no project', 'chat-2', 'on'],
    ['with no project at all', 'chat-1', 'on'],
    ['with row F39 off', 'chat-1', 'off']
  ])('%s', async (name, chat, row) => {
    const beside = name === 'in a chat of no project'

    if (name === 'with no project at all') {
      rmSync(path.join(home, 'hermes', PROJECTS_DB))
    } else {
      level('suggests')
    }

    const { ask, job, jobs, press, session } = await start(chat, row)
    const open = await session()

    expect(open).not.toHaveProperty('project')
    expect(open).not.toHaveProperty('projectUnknown')
    expect(await ask('files_ask', { action: 'write', path: 'new.txt' })).toEqual({ status: 'go' })
    expect(await ask('files_write', { content: 'x', path: 'new.txt' })).toMatchObject({ status: 'written' })

    const { asked, shown } = await job()

    // Where there is a project each job is asked about, in every chat: a request can name any of them.
    expect(shown.alwaysAsk).toBe(beside || undefined)
    expect('chat' in shown).toBe(row === 'on')
    press(shown)
    expect(await asked).toMatchObject({ status: 'submitted' })

    if (beside) {
      const again = await job()

      press(again.shown)
      expect(await again.asked).toMatchObject({ status: 'submitted' })
    } else {
      // "Do not ask again" covers the same job.
      expect(await ask('submit', { cpu: 1, memory: 2, name: 'Report', reason: 'A small test.', runtime: PYTHON, script: 'scripts/hello.py' })).toMatchObject({
        status: 'submitted'
      })
    }

    expect(jobs()).toEqual([])
  }, 30_000)
})
