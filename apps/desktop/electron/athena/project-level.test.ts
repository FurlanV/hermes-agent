// F39 slice 05: every way the agent has to start a job, at every level of its chat's project, over the agent's socket and
// the window's channels as main installs them, on a stand-in login node (project-runs.test-helper.ts). What a script can
// still do is in hpc-slurm-off.test.ts, Expedition's half in project-level-expedition.test.ts.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { waitForRequest } from './hpc-agent-session.test-helper'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import type { ShellHarness } from './hpc-shell.test-helper'
import { HPC_SLURM_STARTS_TEXT } from './hpc-slurm-off'
import { readPointer, request } from './hpc-socket.test-helper'
import { PROJECTS_DB } from './project-chats'
import { PROJECT_PROPOSALS_FILE, type ProjectProposal } from './project-proposals'
import { PROJECT_RULE_CHANNELS, type ProjectLevelResult } from './project-rule-types'
import { forgetProjectRules, PROJECT_RULES_FILE } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { PROJECT_RUN_CHANNELS } from './project-run-types'
import { type App, jobScript, main, node, posix, runsHooks, saved, script, type Setup, submissions } from './project-runs.test-helper'

runsHooks()

const PROJECT = 'p_00000001'
const JOB = { memory: '1G', reason: 'A small test.', time: '1:00:00' }

let h: ShellHarness
let at: Places
let file = ''

beforeEach(async () => {
  if (posix) {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    at.project(PROJECT, 'Pilot', [at.folder('pilot')])
    at.project('p_00000002', 'Second', [at.folder('second')])
    at.chat('chat-1', at.folder('pilot'))
    at.chat('chat-2', at.folder('other'))
    file = script(h)
  }
})

afterEach(() => forgetProjectRules(h?.athenaDir))

const sha256 = (name: string) => createHash('sha256').update(readFileSync(name)).digest('hex')

const ask = async (op: string, args: Record<string, unknown>) =>
  (await request(readPointer(h.athenaDir), op, args)).result?.result as Record<string, unknown>

const level = (app: App, value: string, project = PROJECT) =>
  app.invoke(PROJECT_RULE_CHANNELS.set, { level: value, project }) as ProjectLevelResult

const dialogs = (app: App) => app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

const dialog = (app: App) =>
  vi.waitFor(
    () => {
      const [open] = dialogs(app)

      expect(open).toBeDefined()

      return open!
    },
    { timeout: 15_000 }
  )

const press = (app: App, shown: HpcJobRequest, more: object = {}) =>
  app.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values), ...more })

const proposals = (): ProjectProposal[] => {
  const name = path.join(h.athenaDir, PROJECT_PROPOSALS_FILE)

  return existsSync(name) ? (JSON.parse(readFileSync(name, 'utf8')) as { proposals: ProjectProposal[] }).proposals : []
}

/** The Profile has no project, as before the user made the first one. */
const noProjects = () => rmSync(path.join(path.dirname(h.athenaDir), PROJECTS_DB))

/** Whether anything at all of `sbatch` was called, also its dry run. */
const sbatchCalled = () => existsSync(path.join(h.clusterHome, 'sbatch.log'))

/** Main, with the agent's session accepted in the chat. */
async function app(chat = 'chat-1', setup: Setup = {}): Promise<App> {
  const started = await main(h, setup)

  expect(await started.chat(chat)).toMatchObject({ ok: true })

  return started
}

describe.skipIf(!posix)('at "Only suggests"', () => {
  test('hpc_submit is refused, no dialog opens, nothing reaches the cluster, and the job is on the project`s page', async () => {
    const started = await app()

    expect(level(started, 'suggests').status).toBe('ok')

    const told = started.changes()

    expect(await ask('submit', { chat: 'chat-1', script: file, ...JOB })).toEqual({
      project: 'Pilot',
      proposed: true,
      status: 'project_level'
    })
    expect(dialogs(started)).toEqual([])
    expect(started.window.sent.some(message => message.channel === HPC_JOB_CHANNELS.changed)).toBe(false)
    expect(sbatchCalled()).toBe(false)
    expect(proposals()).toEqual([
      {
        at: expect.any(String),
        folder: h.project,
        place: 'hpc',
        project: PROJECT,
        reason: 'A small test.',
        script: file,
        scriptSha256: sha256(file),
        session: 'chat-1',
        token: expect.stringMatching(/^[0-9a-f]{16}$/),
        values: expect.objectContaining({ account: 'lab_a', memory: '1G', time: '01:00:00' })
      }
    ])
    // The windows ask the plugin again, which makes the ticket.
    expect(started.changes()).toBe(told + 1)
  }, 30_000)

  test('it is refused before a session is asked for; asked again, the new proposal takes the place of the old one', async () => {
    const started = await main(h)

    level(started, 'suggests')
    expect((await ask('submit', { chat: 'chat-1', script: file, ...JOB })).proposed).toBe(true)

    const first = proposals()[0].token

    // With no session, a script without its full path is nowhere.
    expect((await ask('submit', { chat: 'chat-1', script: 'job.sh', ...JOB })).proposed).toBe(false)
    expect((await ask('submit', { chat: 'chat-1', script: file, ...JOB, memory: '2G' })).status).toBe('project_level')

    const [now, ...older] = proposals()

    expect(older).toEqual([])
    expect(now).toMatchObject({ values: { memory: '2G' } })
    expect(now.token).not.toBe(first)
    // What the user would not be shown is not written down either.
    expect((await ask('submit', { chat: 'chat-1', script: file, ...JOB, memory: 'much' })).proposed).toBe(false)
    expect(proposals()).toHaveLength(1)
  }, 30_000)

  test('a workflow run is refused, and has no ticket', async () => {
    const started = await app()

    level(started, 'suggests')
    expect(
      await ask('submit', { chat: 'chat-1', memory: '4G', reason: 'Align.', time: '1:00:00', command: 'snakemake --profile slurm' })
    ).toEqual({ project: 'Pilot', proposed: false, status: 'project_level' })
    expect(dialogs(started)).toEqual([])
  }, 30_000)

  test('Submit on the ticket is the user`s own act: it runs the proposed job, once', async () => {
    const started = await app()

    level(started, 'suggests')
    await ask('submit', { chat: 'chat-1', script: file, ...JOB })

    const [{ token }] = proposals() as [ProjectProposal]

    expect(await started.submit(token, {}, { project: 'p_00000002' })).toEqual({ status: 'unknown_run' })

    const answer = await started.submit(token, { memory: '3G' })

    expect(answer).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(submissions(h)).toHaveLength(1)
    expect(submissions(h)[0]!.args).toEqual(expect.arrayContaining(['--mem=3G', '--job-name=job.sh']))
    expect(jobScript(h, '1001')).toEqual({ bytes: readFileSync(file), name: 'job.sh' })
    expect(started.runs()[0]).toMatchObject({ item: 'w_00000001', origin: 'ticket', previous: token, project: PROJECT })
    expect((await started.submit(token)).status).toBe('already_running')
  }, 30_000)

  test('a script that changed after it was proposed is told, and is submitted once the user confirms it', async () => {
    const started = await app()

    level(started, 'suggests')
    await ask('submit', { chat: 'chat-1', script: file, ...JOB })
    script(h, 'job.sh', '#!/bin/bash\n./other.sh\n')

    const [{ token }] = proposals() as [ProjectProposal]

    expect(await started.submit(token)).toEqual({ script: file, sha256: sha256(file), status: 'script_changed' })
    expect(submissions(h)).toEqual([])
    expect(await started.submit(token, {}, { scriptSha256: sha256(file) })).toMatchObject({ status: 'submitted' })
  }, 30_000)

  test('of a script main could not read as it was proposed, the user confirms the one that is there', async () => {
    const started = await main(h)

    level(started, 'suggests')
    // The chat has no session, so nothing is known of what may be read, and nothing is signed in for it.
    await ask('submit', { chat: 'chat-1', script: path.join(h.project, 'later.sh'), ...JOB })

    const [{ scriptSha256, token }] = proposals() as [ProjectProposal]
    const later = script(h, 'later.sh')

    expect(scriptSha256).toBeNull()
    saved(h)
    expect(await started.submit(token)).toEqual({ script: later, sha256: sha256(later), status: 'script_changed' })
    expect(await started.submit(token, {}, { scriptSha256: sha256(later) })).toMatchObject({ status: 'submitted' })
  }, 30_000)

  test('a job the user approved is not submitted when the level went down while its dialog was open', async () => {
    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    level(started, 'suggests')
    press(started, shown)
    expect(await asked).toEqual({ project: 'Pilot', proposed: false, status: 'project_level' })
    expect(submissions(h)).toEqual([])
  }, 30_000)

  test('the admin`s highest level holds at once, whatever the user chose', async () => {
    const started = await app()

    level(started, 'asks')
    started.limit('suggests')
    expect((await ask('submit', { chat: 'chat-1', script: file, ...JOB })).status).toBe('project_level')
    expect(started.window.sent.some(message => message.channel === PROJECT_RULE_CHANNELS.changed)).toBe(true)
  }, 30_000)
})

describe.skipIf(!posix)('at "Prepares, then asks"', () => {
  test('the dialog opens each time, also for the same job, and has no "Do not ask again"', async () => {
    const started = await app()

    for (const id of ['1001', '1002']) {
      const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
      const shown = await dialog(started)

      expect(shown.alwaysAsk).toBe(true)
      // A window that ticks it all the same allows nothing.
      press(started, shown, { dontAskAgain: true })
      expect(await asked).toMatchObject({ asked: true, job_id: id, status: 'submitted' })
    }
  }, 40_000)

  test.each([
    ['missing', null],
    ['set to small by something else', JSON.stringify({ projects: { [PROJECT]: { level: 'small' } }, v: 1 })]
  ])('with a level file that is %s it is this level', async (_name, text) => {
    if (text !== null) {
      writeFileSync(path.join(h.athenaDir, PROJECT_RULES_FILE), text)
    }

    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    expect(shown.alwaysAsk).toBe(true)
    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'decline', id: shown.id })
    expect((await asked).status).toBe('declined')
  }, 30_000)

  test('a script that changed while its dialog was open is not submitted, and the agent is told', async () => {
    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    script(h, 'job.sh', '#!/bin/bash\n./other.sh\n')
    press(started, shown)
    expect(await asked).toEqual({ script: file, sha256: sha256(file), status: 'script_changed' })
    expect(submissions(h)).toEqual([])
  }, 30_000)

  test('a chat main cannot place is asked each time too', async () => {
    const started = await app('nobody')
    const asked = ask('submit', { chat: 'nobody', script: file, ...JOB })
    const shown = await dialog(started)

    expect(shown.alwaysAsk).toBe(true)
    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'decline', id: shown.id })
    await asked
  }, 30_000)

  test('what was allowed before there was a project does not count', async () => {
    noProjects()

    const started = await app('chat-2')
    const first = ask('submit', { chat: 'chat-2', script: file, ...JOB })

    press(started, await dialog(started), { dontAskAgain: true })
    await first
    expect(await ask('submit', { chat: 'chat-2', script: file, ...JOB })).toMatchObject({ asked: false, status: 'submitted' })
    at.project(PROJECT, 'Pilot', [at.folder('pilot')])

    const asked = ask('submit', { chat: 'chat-2', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'decline', id: shown.id })
    expect((await asked).status).toBe('declined')
    expect(submissions(h)).toHaveLength(2)
  }, 40_000)
})

describe.skipIf(!posix)('which chat asks', () => {
  test('a program that names another chat gets that chat`s dialog, with its name and project, and nothing goes unasked', async () => {
    at.chat('chat-2', at.folder('other'), { title: 'Read counts' })
    at.chat('chat-3', at.folder('second'), { title: 'Second cohort' })

    const started = await app('chat-2')

    await started.chat('chat-3')

    for (const [chat, words] of [
      ['chat-2', { chat: { known: true, title: 'Read counts' } }],
      ['chat-3', { chat: { known: true, title: 'Second cohort' }, chatProject: 'Second' }]
    ] as const) {
      // The user ticked it once, before the row was on; and ticks it again now.
      for (let time = 0; time < 2; time += 1) {
        const asked = ask('submit', { chat, script: file, ...JOB })
        const shown = await dialog(started)

        expect(shown).toMatchObject({ alwaysAsk: true, ...words })
        expect('chatProject' in shown).toBe('chatProject' in words)
        press(started, shown, { dontAskAgain: true })
        expect(await asked).toMatchObject({ asked: true, status: 'submitted' })
      }
    }
  }, 40_000)

  test('a chat main does not know, or that is over, has the lowest level of any project', async () => {
    at.chat('chat-3', at.folder('second'), { ended: 'user_exit' })

    const started = await app()

    level(started, 'suggests')

    for (const chat of ['nobody', 'chat-3']) {
      expect(await ask('submit', { chat, script: file, ...JOB })).toMatchObject({ proposed: false, status: 'project_level' })
    }

    expect(dialogs(started)).toEqual([])
    expect(sbatchCalled()).toBe(false)
  }, 30_000)

  test('with a level file that cannot be read nothing is submitted, until the user sets the level', async () => {
    writeFileSync(path.join(h.athenaDir, PROJECT_RULES_FILE), '{ "v": 1, "projects": ')

    const started = await app()

    expect((await ask('submit', { chat: 'chat-1', script: file, ...JOB })).status).toBe('project_level')
    expect(started.invoke(PROJECT_RULE_CHANNELS.read, { project: PROJECT })).toMatchObject({ level: 'suggests', problem: 'unreadable' })
    level(started, 'asks')

    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })

    press(started, await dialog(started))
    expect((await asked).status).toBe('submitted')
  }, 30_000)
})

describe.skipIf(!posix)('at every level', () => {
  test.each(['suggests', 'asks'])('%s: a script that calls sbatch fails and names hpc_submit; squeue works', async value => {
    const started = await app()

    level(started, value)
    script(h, 'go.sh', '#!/bin/bash\nsbatch job.sh\n')

    expect(await ask('run', { chat: 'chat-1', command: 'bash go.sh' })).toMatchObject({
      exit_code: 1,
      output: `${HPC_SLURM_STARTS_TEXT}\n`,
      status: 'done'
    })
    expect(await ask('run', { chat: 'chat-1', command: 'squeue --me' })).toMatchObject({ exit_code: 0, status: 'done' })
    // Named in the command itself it is refused as before F39.
    expect(await ask('run', { chat: 'chat-1', command: 'sbatch job.sh' })).toMatchObject({ code: 'use_hpc_submit', status: 'refused' })
    expect(sbatchCalled()).toBe(false)
  }, 30_000)

  test('the environment setup of a session starts no job either', async () => {
    const started = await main(h)

    script(h, 'go.sh', '#!/bin/bash\nsbatch job.sh\n')
    // The answer to the proposal tells how the setup went.
    expect(JSON.stringify(await started.chat('chat-1', { environmentSetup: 'bash go.sh' }))).toContain(HPC_SLURM_STARTS_TEXT)
    expect(sbatchCalled()).toBe(false)
  }, 30_000)

  test('no socket operation sets a level, and a request that names a project or a level is not heard', async () => {
    const started = await app()

    level(started, 'suggests')

    for (const op of ['level', 'level_set', 'project', PROJECT_RULE_CHANNELS.set]) {
      expect((await request(readPointer(h.athenaDir), op, { level: 'asks', project: PROJECT })).result).toMatchObject({ error: 'unknown_op', ok: false })
    }

    const named = await request(readPointer(h.athenaDir), 'submit', { chat: 'chat-1', project: 'Second', script: file, ...JOB })

    expect(named.result?.result ?? named.result).not.toMatchObject({ status: 'submitted' })
    expect(dialogs(started)).toEqual([])
  }, 30_000)

  test('a window that is not the app`s own cannot set it, and "small" cannot be chosen over IPC', async () => {
    const started = await main(h)

    expect(() => started.invoke(PROJECT_RULE_CHANNELS.set, { level: 'suggests', project: PROJECT }, { sender: {}, senderFrame: {} })).toThrow()
    expect(level(started, 'small')).toEqual({ status: 'off', why: 'not_yet' })
    started.limit('asks')
    expect(level(started, 'small')).toEqual({ status: 'off', why: 'admin' })
    expect(started.invoke(PROJECT_RULE_CHANNELS.read, { project: PROJECT })).toMatchObject({ level: 'asks' })
  })
})

describe.skipIf(!posix)('the session of a chat', () => {
  test('its dialog names main`s own answer, also when the plugin names another project', async () => {
    const started = await main(h)
    const asked = ask('session', { account: 'lab_a', chat: 'chat-1', project: 'Second' })
    const shown = await waitForRequest(started.window)

    expect(shown.project).toBe('Pilot')
    expect(shown).not.toHaveProperty('projectFolder')
    started.window.answer({ action: 'cancel', id: shown.id })
    await asked
  }, 30_000)

  test('ends when the chat moves to another project; the new dialog says so, and only its Accept lets it go on', async () => {
    const started = await app()

    expect((await ask('run', { chat: 'chat-1', command: 'true' })).status).toBe('done')
    at.chat('chat-1', at.folder('second'))

    expect(await ask('run', { chat: 'chat-1', command: 'true' })).toEqual({ ended_by: 'moved', status: 'session_required' })
    expect(await ask('files', { action: 'list', chat: 'chat-1', path: h.project })).toEqual({ status: 'session_required' })
    expect(await ask('submit', { chat: 'chat-1', script: file, ...JOB })).toEqual({ status: 'session_required' })

    const asked = ask('session', { account: 'lab_a', chat: 'chat-1' })
    const shown = await waitForRequest(started.window)

    expect(shown).toMatchObject({ project: 'Second', projectBefore: 'Pilot' })
    started.window.answer({ action: 'accept', id: shown.id, values: shown.values })
    await asked
    expect((await ask('run', { chat: 'chat-1', command: 'true' })).status).toBe('done')
  }, 30_000)

  test('a chat that moved while its job`s dialog was open submits nothing', async () => {
    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    at.chat('chat-1', at.folder('second'))
    press(started, shown)
    expect(await asked).toMatchObject({ ended_by: 'moved', status: 'session_required' })
    expect(submissions(h)).toEqual([])
  }, 30_000)
})

describe.skipIf(!posix)('as before F39', () => {
  test.each([
    ['in a chat of no project', 'chat-2', { features: { F39: 'on' as const } }],
    ['with no project at all', 'chat-1', { features: { F39: 'on' as const } }],
    ['with row F39 off', 'chat-1', { features: { F39: 'off' as const } }]
  ])('%s', async (name, chat, setup) => {
    const beside = name === 'in a chat of no project'

    if (name === 'with no project at all') {
      noProjects()
    }

    const started = await app(chat, setup)

    if (setup.features.F39 === 'off') {
      expect(() => level(started, 'suggests')).toThrow()
      writeFileSync(path.join(h.athenaDir, PROJECT_RULES_FILE), JSON.stringify({ projects: { [PROJECT]: { level: 'suggests' } }, v: 1 }))
    } else if (beside) {
      level(started, 'suggests')
    }

    const asked = ask('submit', { chat, script: file, ...JOB })
    const shown = await dialog(started)

    // Where there is a project each job is asked about, in every chat: a request can name any of them.
    expect(shown.alwaysAsk).toBe(beside || undefined)
    expect('chat' in shown).toBe(setup.features.F39 === 'on')
    press(started, shown, { dontAskAgain: true })
    expect((await asked).status).toBe('submitted')

    const again = ask('submit', { chat, script: file, ...JOB })

    if (beside) {
      press(started, await dialog(started))
    }

    expect(await again).toMatchObject({ asked: beside, status: 'submitted' })

    // A script that calls sbatch runs, and what the chat's shell has is not touched.
    script(h, 'go.sh', '#!/bin/bash\nsbatch job.sh\n')
    expect(await ask('run', { chat, command: 'bash go.sh; echo "[${SLURM_CONF-none}] ${PATH%%:*}"' })).toMatchObject({
      output: expect.stringMatching(/^\d+\n\[none\] .*\/bin\n$/),
      status: 'done'
    })
    at.chat(chat, at.folder(setup.features.F39 === 'off' ? 'second' : 'more'))
    expect((await ask('run', { chat, command: 'true' })).status).toBe('done')
    expect(proposals()).toEqual([])
    expect(submissions(h)).toHaveLength(3)
  }, 40_000)

  test('a run`s own channels are as they were', async () => {
    const started = await main(h)

    expect(started.invoke(PROJECT_RUN_CHANNELS.runs)).toEqual([])
  })
})
