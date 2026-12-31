// F39 slice 05: main asks the user itself before the agent cancels a job in a chat of a project, over the agent's socket
// and the windows' channels as main installs them, on a stand-in login node (project-runs.test-helper.ts). The questions
// before a write to Expedition are in project-level-expedition.test.ts, on the same store of questions (project-asks.ts).
import { realpathSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { PROJECT_ASK_CHANNELS, type ProjectAsk } from './project-ask-types'
import { ProjectAsks } from './project-asks'
import { PROJECT_RULE_CHANNELS } from './project-rule-types'
import { forgetProjectRules } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { type App, kept, main, node, posix, runsHooks, script, type Setup, slurmCalls, stopped } from './project-runs.test-helper'

runsHooks()

const PROJECT = 'p_00000001'

let h: ShellHarness
let at: Places

beforeEach(async () => {
  if (posix) {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    at.project(PROJECT, 'Pilot', [at.folder('pilot')])
    at.chat('chat-1', at.folder('pilot'), { title: 'Count reads' })
    at.chat('chat-2', at.folder('other'))
  }
})

afterEach(() => forgetProjectRules(h?.athenaDir))

const ask = async (op: string, args: Record<string, unknown>) =>
  (await request(readPointer(h.athenaDir), op, args)).result?.result as Record<string, unknown>

const open = (app: App) => app.invoke(PROJECT_ASK_CHANNELS.pending) as ProjectAsk[]

const question = (app: App) =>
  vi.waitFor(
    () => {
      const [shown] = open(app)

      expect(shown).toBeDefined()

      return shown!
    },
    { timeout: 15_000 }
  )

const answer = (app: App, shown: ProjectAsk, yes: unknown) =>
  app.invoke(PROJECT_ASK_CHANNELS.answer, { id: shown.id, yes })

/** A job in the queue, of the chat `session`. */
async function withJob(session: null | string, setup: Setup = {}): Promise<{ app: App; job: string }> {
  const file = script(h)
  const app = await main(h, setup)

  await app.chat('chat-1')

  const job = await app.chatJob('chat-1', file)

  // Whose it is, as main wrote it down.
  kept(h, job, { ended: undefined, session, told: false })

  return { app, job }
}

describe.skipIf(!posix)('the agent cancels a job', () => {
  test.each(['suggests', 'asks'])('at %s the user is asked first, in main`s own dialog, each time', async level => {
    const { app, job } = await withJob('chat-1')

    app.invoke(PROJECT_RULE_CHANNELS.set, { level, project: PROJECT })
    // The plugin's hook shows no card of its own.
    expect(await ask('cancel_ask', { chat: 'chat-1', job_id: job })).toEqual({ athena: true, desktop_asks: true })

    for (const yes of [false, true]) {
      const asked = ask('cancel', { chat: 'chat-1', job_id: job })
      const shown = await question(app)

      expect(shown).toEqual({
        chat: { known: true, title: 'Count reads' },
        chatProject: 'Pilot',
        from: path.join(realpathSync(h.project), 'job.sh'),
        id: shown.id,
        kind: 'cancel_job',
        subject: job
      })
      expect(slurmCalls(h, 'scancel')).toEqual([])
      expect(answer(app, shown, yes)).toEqual({ ok: true })
      expect((await asked).status).toBe(yes ? 'cancelled' : 'declined')
      expect(open(app)).toEqual([])
    }

    expect(slurmCalls(h, 'scancel')).toHaveLength(1)
  }, 30_000)

  test('a chat of no project cancels its own job as before, and is asked about one of a project`s chat or ticket', async () => {
    const { app, job } = await withJob('chat-1')

    expect(await ask('cancel_ask', { chat: 'chat-2', job_id: job })).toEqual({ athena: true, desktop_asks: true })

    const asked = ask('cancel', { chat: 'chat-2', job_id: job })
    const shown = await question(app)

    expect(shown).toMatchObject({ chat: { known: true, title: null }, kind: 'cancel_job' })
    expect(shown).not.toHaveProperty('chatProject')
    answer(app, shown, false)
    expect((await asked).status).toBe('declined')

    // The same job as one of its own.
    kept(h, job, { ended: undefined, session: 'chat-2', told: false })
    expect(await ask('cancel_ask', { chat: 'chat-2', job_id: job })).toEqual({ athena: true })
    expect((await ask('cancel', { chat: 'chat-2', job_id: job })).status).toBe('cancelled')
  }, 30_000)

  test('nobody answers, the agent leaves, no window, the row goes off: nothing is cancelled', async () => {
    const { app, job } = await withJob('chat-1', { askWaitMs: 300 })

    expect((await ask('cancel', { chat: 'chat-1', job_id: job })).status).toBe('timed_out')
    expect(open(app)).toEqual([])

    const asked = ask('cancel', { chat: 'chat-1', job_id: job })

    await question(app)
    app.rows({ F39: 'off' })
    expect((await asked).status).toBe('closed')
    expect(slurmCalls(h, 'scancel')).toEqual([])
    expect(() => open(app)).toThrow()

    // With the row off it is as before F39.
    expect(await ask('cancel_ask', { chat: 'chat-1', job_id: job })).toEqual({ athena: true })
    expect((await ask('cancel', { chat: 'chat-1', job_id: job })).status).toBe('cancelled')
  }, 30_000)

  test('no socket operation answers a question, and only a window of the app does, with a yes and nothing else', async () => {
    const { app, job } = await withJob('chat-1')
    const asked = ask('cancel', { chat: 'chat-1', job_id: job })
    const shown = await question(app)

    for (const op of ['ask_answer', 'answer', PROJECT_ASK_CHANNELS.answer]) {
      expect((await request(readPointer(h.athenaDir), op, { id: shown.id, yes: true })).result).toMatchObject({ error: 'unknown_op' })
    }

    expect(() => app.invoke(PROJECT_ASK_CHANNELS.answer, { id: shown.id, yes: true }, { sender: {}, senderFrame: {} })).toThrow()
    expect(answer(app, shown, 'yes')).toEqual({ ok: false, reason: 'gone' })
    expect(answer(app, { ...shown, id: 'other' }, true)).toEqual({ ok: false, reason: 'gone' })
    expect(open(app)).toHaveLength(1)
    answer(app, shown, false)
    expect((await asked).status).toBe('declined')
  }, 30_000)

  test('a job of a ticket is asked about in a chat of no project too', async () => {
    const { app, h: ticket, token } = await stopped()
    const places = hermesPlaces(ticket.athenaDir)

    places.project(PROJECT, 'Pilot', [places.folder('pilot')])
    places.chat('chat-2', places.folder('other'))

    expect(await app.submit(token)).toMatchObject({ status: 'submitted' })

    const id = app.runs().find(run => run.origin === 'ticket')!.jobId!
    const said = await request(readPointer(ticket.athenaDir), 'cancel_ask', { chat: 'chat-2', job_id: id })

    expect(said.result?.result).toEqual({ athena: true, desktop_asks: true })
    forgetProjectRules(ticket.athenaDir)
  }, 30_000)
})

describe('the store of the questions', () => {
  const asks = (live = 1) => {
    const store = new ProjectAsks()
    const sent: unknown[] = []
    const window = { isDestroyed: () => false, webContents: { send: (_channel: string, value: unknown) => sent.push(value) } }

    store.showIn({ live: () => Array.from({ length: live }, () => window as never) })

    return { sent, store }
  }

  const QUESTION = { kind: 'write', name: 'Study', subject: 'a.txt' } as const
  const never = () => new AbortController().signal

  test('with no window nothing is asked, and there is an end to how many are', async () => {
    expect(await asks(0).store.ask(QUESTION, {}, 1000, never())).toBe('no_window')

    const { store } = asks()
    const waiting = Array.from({ length: 8 }, () => store.ask(QUESTION, {}, 1000, never()))

    expect(await store.ask(QUESTION, {}, 1000, never())).toBe('too_many_dialogs')
    store.closeAll()
    expect(await Promise.all(waiting)).toEqual(Array(8).fill('closed'))
  })

  test('the agent that leaves closes its question', async () => {
    const { sent, store } = asks()
    const calling = new AbortController()
    const asked = store.ask(QUESTION, {}, 1000, calling.signal)

    expect(store.pending()).toHaveLength(1)
    calling.abort()
    expect(await asked).toBe('closed')
    expect(sent.at(-1)).toEqual([])
  })

  test('a text cannot hide what it says behind characters nobody sees', async () => {
    const { store } = asks()

    void store.ask({ ...QUESTION, from: 'a\nb', subject: 'safe\u202Etxt.sh\u0000' }, {}, 1000, never())
    expect(store.pending()[0]).toMatchObject({ from: 'a\uFFFDb', subject: 'safe\uFFFDtxt.sh\uFFFD' })
    void store.ask({ ...QUESTION, begins: 'one\n\ttwo\u202E', name: 'a'.repeat(300), subject: `a.txt${' '.repeat(3)}\u2003.sh` }, {}, 1000, never())
    expect(store.pending()[1]).toMatchObject({ begins: 'one\n    two\uFFFD', subject: 'a.txt\u2423\u2423\u2423\uFFFD.sh' })
    expect(store.pending()[1]!.name).toHaveLength(100)
    store.closeAll()
  })

  test('it leaves the call its time within what the socket allows', () => {
    const { store } = asks()

    expect(store.waitMs(60_000)).toBe(240_000)
    expect(store.waitMs(150_000)).toBe(210_000)
    expect(store.waitMs(345_000)).toBe(120_000)
  })
})
