// F39 slice 06: a project's Overview. What changed, what only the user can do in the time they have, each with its
// answer, Undo for each answer, and what goes on meanwhile. The plugin's order, news and undo are tested in the plugin.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { notifyProjectsChanged } from '@/store/live-sync'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { backlogTicket } from './backlog-fixture'
import { DAY_TEXT, UNDO_TEXT } from './day-words'
import { $projectWork } from './store'
import { TICKET_TEXT } from './words'
import {
  asked,
  asksToMove,
  connectionIs,
  fakeAthena,
  type FakeAthena,
  lastRun,
  NEW_TOKEN,
  noFix,
  outOfMemory,
  PROJECT,
  proposed,
  question,
  refusedBy,
  renderProject,
  settle,
  setUpProject,
  toCheck,
  twoFixes,
  working
} from './work-fixture'
import type { WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const startSession = vi.fn()

vi.mock('@/store/projects', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  requestStartWorkSession: (path: string) => startSession(path)
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on' } as const

let restore = () => {}

let tidy = () => {}

const you = () => screen.findByTestId('athena-you')
const rows = async () => within(await you()).queryAllByTestId('athena-you-row')
const row = async (title: string) => (await rows()).find(({ textContent }) => textContent?.includes(title))!
const total = () => screen.getByTestId('athena-you-total').textContent
const meanwhile = () => screen.getByTestId('athena-meanwhile')
const doing = () => within(meanwhile()).queryAllByTestId('athena-doing').map(({ textContent }) => textContent)
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }))

/** Two tickets that wait for the question. */
const behind = (): WorkItem[] =>
  ['Read the table', 'Compare the sites'].map((title, at) =>
    backlogTicket({
      group: 'blocked',
      id: `w_behind_${at}`,
      title,
      waits_for: [{ id: `l_${at}`, item_id: 'w_question', ref: null, text: 'Where should the table come from?' }]
    })
  )

const asking = (): WorkItem =>
  question({ unblocks: behind().map(({ id, title }) => ({ item_id: id, ref: null, title })) })

/** The visit before was yesterday. */
function seenBefore(fake: FakeAthena, seenAt: null | number = Math.floor(Date.now() / 1000) - 86_400): void {
  const answer = fake.request.getMockImplementation()!

  fake.request.mockImplementation(async (method, params) =>
    method.endsWith('.visit') ? { now: Math.floor(Date.now() / 1000), seen_at: seenAt } : answer(method, params)
  )
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = setUpProject()
  restore = applyFoldersConfig(ON)
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

describe('what changed', () => {
  test('is the first line: when the user left, and what the plugin says happened since', async () => {
    const fake = fakeAthena(activeGateway, [toCheck()])
    fake.news = ['plot.sh finished, and its result waits for you.']
    seenBefore(fake)
    renderProject()

    const news = await screen.findByTestId('athena-news')
    expect(news.textContent).toMatch(/^Since you left yesterday at .*plot\.sh finished, and its result waits for you\.$/)
    // The tickets are asked for with the visit, in one call.
    expect(asked(fake, 'work.get')).toEqual([
      expect.objectContaining({ opened: expect.any(Number), since: expect.any(Number) })
    ])
  })

  test('nothing: it says so, with what still runs', async () => {
    const item = working()
    const fake = fakeAthena(activeGateway, [{ ...item, runs: [{ ...item.runs[0]!, state: 'running' }] }])
    seenBefore(fake)
    renderProject()

    expect((await screen.findByTestId('athena-news')).textContent).toContain('Nothing changed. count.sh still runs.')
  })

  test('a first visit with nothing to tell has no such line', async () => {
    fakeAthena(activeGateway, [question()])
    renderProject()
    await you()

    expect(screen.queryByTestId('athena-news')).toBeNull()
  })
})

test('a page that is looked at again after a night starts a new visit, and asks for the news of it', async () => {
  const fake = fakeAthena(activeGateway, [question()])
  seenBefore(fake)
  renderProject()
  await you()
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })

  try {
    fireEvent.blur(window)
    vi.setSystemTime(Date.now() + 10 * 3_600_000)
    fake.news = ['align.sh finished, and its result waits for you.']
    fireEvent.focus(window)

    expect(await screen.findByText(fake.news[0]!)).toBeTruthy()
    const [first, ...later] = asked(fake, 'work.get') as { opened: number }[]
    expect(later.at(-1)!.opened - first!.opened).toBeGreaterThanOrEqual(10 * 3600)
  } finally {
    vi.useRealTimers()
  }
})

describe('the time the user has', () => {
  test('a longer time adds rows and takes none away, and the sum is over the list', async () => {
    fakeAthena(activeGateway, [
      question(),
      outOfMemory(),
      { ...toCheck(), minutes: 15 },
      backlogTicket({ doer: 'user', id: 'w_long', minutes: 60, title: 'Read the first chapter' }),
      backlogTicket({ doer: 'user', id: 'w_longest', minutes: 300, title: 'Write the report' })
    ])
    renderProject()

    expect(await rows()).toHaveLength(3)
    expect(total()).toBe('About 22 min')
    expect((await you()).textContent).toContain('2 more take longer.')

    const titles = async () => (await rows()).map(element => within(element).getByRole('heading').textContent)
    const short = await titles()

    press('2 hours')
    expect(await titles()).toEqual([...short, 'Read the first chapter'])
    expect(total()).toBe('About 1 h 22 min')

    press('The day')
    expect(await titles()).toEqual([...short, 'Read the first chapter', 'Write the report'])
    expect((await you()).textContent).not.toContain('longer')
    expect(screen.getByRole('button', { name: 'The day' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('group', { name: DAY_TEXT.howLong })).toBeTruthy()
  })

  test('nothing that fits: it says how long the shortest takes', async () => {
    fakeAthena(activeGateway, [backlogTicket({ doer: 'user', minutes: 45 })])
    renderProject()

    expect((await you()).textContent).toContain('Nothing fits in 30 minutes. The shortest takes about 45 min.')
    expect(await rows()).toHaveLength(0)
  })
})

describe('a row', () => {
  test('says how long it takes, why it is there, and opens its ticket', async () => {
    fakeAthena(activeGateway, [asking(), noFix(), toCheck()])
    renderProject()

    const decide = await row('Where should')
    expect(decide.textContent).toContain('about 5 min')
    expect(decide.textContent).toContain('Read the table and Compare the sites wait for it.')

    // Code knows no fix: the ticket has what happened.
    const stopped = await row('report.sh')
    expect(stopped.textContent).toContain('Failed with exit code 1 after 1 min.')
    expect(within(stopped).getAllByRole('button')).toHaveLength(1)

    press('Check the result: plot.sh')
    expect(await screen.findByTestId('athena-ticket')).toBeTruthy()
  })

  test('takes the focus back when its ticket is left', async () => {
    fakeAthena(activeGateway, [question(), toCheck()])
    renderProject()
    await rows()

    press('Check the result: plot.sh')
    fireEvent.click(await screen.findByRole('button', { name: /^Back to/ }))
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(screen.getByRole('button', { name: 'Check the result: plot.sh' }))
    )
  })
})

describe('an answer', () => {
  test('is one line with Undo, the sum goes down, what waited appears on the right, and Undo takes all of it back', async () => {
    const fake = fakeAthena(activeGateway, [asking(), toCheck(), ...behind()])
    renderProject()
    await rows()
    expect(total()).toBe('About 15 min')
    expect(doing()).toEqual([])
    // The message box has taken the focus of the page that opens.
    await settle()

    screen.getByRole('button', { name: 'Keep a copy' }).focus()
    press('Keep a copy')
    // At once, before the plugin answered.
    expect((await row('Where should')).textContent).toContain('Decided: Keep a copy')
    expect(total()).toBe('About 10 min')

    await waitFor(() => expect(doing()).toHaveLength(2))
    expect(doing()[0]).toContain('Read the tableUnblocked: ')
    expect(asked(fake, 'ask.answer')).toEqual([expect.objectContaining({ answer: '1', ask_id: 'a_question', rev: 1 })])

    const undo = screen.getByRole('button', { name: UNDO_TEXT.undoOf('Where should the table come from?') })
    // It takes the focus once the answer is there, which is after the row on the right.
    await waitFor(() => expect(globalThis.document.activeElement).toBe(undo))

    fireEvent.click(undo)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep a copy' })).toBeTruthy())
    await waitFor(() => expect(doing()).toEqual([]))
    expect(total()).toBe('About 15 min')
    // Nothing was asked: the undo stays inside Athena.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    expect((await row('Where should')).contains(globalThis.document.activeElement)).toBe(true)
  })

  test('that is refused is taken back, with why', async () => {
    const fake = fakeAthena(activeGateway, [question()])
    const answer = fake.request.getMockImplementation()!
    renderProject()
    await rows()

    let refuse = () => {}

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('ask.answer')) {
        await new Promise<void>(resolve => {
          refuse = resolve
        })

        throw refusedBy('not_allowed: This was answered already.')
      }

      return answer(method, params)
    })
    press('Ask each time')
    expect((await row('Where should')).textContent).toContain('Decided: Ask each time')
    await waitFor(() => expect(asked(fake, 'ask.answer')).toHaveLength(1))
    refuse()

    expect((await screen.findByRole('alert')).textContent).toBe('This was answered already.')
    expect(screen.getByRole('button', { name: 'Ask each time' })).toBeTruthy()
    expect(total()).toBe('About 5 min')
  })

  test('in another window shows in this one', async () => {
    const fake = fakeAthena(activeGateway, [asking(), ...behind()])
    renderProject()
    await rows()

    // The other window: the same plugin, and the change of its database is told to both.
    await fake.request('plugin.athena_projects.ask.answer', { answer: '2', ask_id: 'a_question', rev: 1 })
    act(() => notifyProjectsChanged())

    await waitFor(async () => expect((await row('Where should')).textContent).toContain('Decided: Ask each time'))
    expect(doing()).toHaveLength(2)
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeTruthy()
  })

  test('on which something rests says why it cannot be undone', async () => {
    const fake = fakeAthena(activeGateway, [question()])
    renderProject()
    await rows()
    press('Keep a copy')
    await screen.findByText(DAY_TEXT.allDone)

    const why = 'Read the table went on after this, and it rests on this one.'
    fake.items = fake.items.map(item => ({ ...item, rev: item.rev + 1, undo: { ...item.undo!, refused: why } }))
    act(() => notifyProjectsChanged())

    expect(await screen.findByText(why)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })
})

// F39 slice 05: where Athena only suggests.
describe('a project that takes only suggestions', () => {
  test('a job Athena proposes is a row that opens its ticket, where the Submit is', async () => {
    const fake = fakeAthena(activeGateway, [proposed()])
    renderProject()
    expect((await row('Start fit.sh?')).textContent).toContain('Fits the model of the first batch.')

    press('Look at the job: fit.sh')
    expect(await screen.findByRole('heading', { name: TICKET_TEXT.proposed })).toBeTruthy()
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test('the end of a job asks whether its ticket moves, with the answers in the row', async () => {
    const fake = fakeAthena(activeGateway, [asksToMove()])
    renderProject()
    expect((await row('count.sh')).textContent).toContain('The job ended. Move this ticket to Needs you?')

    press('Move to Needs you')
    await waitFor(() =>
      expect(asked(fake, 'ask.answer')).toEqual([expect.objectContaining({ answer: 'move', ask_id: 'a_move' })])
    )
    await settle()
  })
})

describe('an answer that starts a job', () => {
  const rerun = async (item = outOfMemory()): Promise<FakeAthena> => {
    const fake = fakeAthena(activeGateway, [item])
    renderProject()
    await rows()
    press('Rerun with 2 GB')
    await waitFor(() => expect(doing()[0]).toContain('Queued on HPC with 2 GB.'))

    return fake
  }

  /** The job, as Slurm says it is now. */
  const jobIs = (fake: FakeAthena, job: 'ended' | 'running') => {
    fake.items = fake.items.map(item => ({
      ...item,
      rev: item.rev + 1,
      runs: item.runs.map(run => (run.token === NEW_TOKEN ? { ...run, state: job } : run)),
      undo: { ...item.undo!, job }
    }))
    act(() => notifyProjectsChanged())
  }

  test('says the most it may take before, and is submitted with the values of its fix', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    renderProject()
    expect((await row('Rerun align.sh')).textContent).toContain('Worst case for the rerun: 2 GB, 4 CPUs, no GPU, for 2 hours')

    press('Rerun with 2 GB')
    await waitFor(async () => expect((await row('align.sh')).textContent).toContain('Decided: rerun with 2 GB'))
    expect(fake.projects.submit).toHaveBeenCalledTimes(1)
    expect(fake.projects.submit.mock.calls[0]![0]).toEqual({
      item: 'w_memory',
      previous: outOfMemory().runs[0]!.token,
      project: PROJECT,
      values: outOfMemory().fixes[0]!.values
    })
  })

  test('its script changed: the row says so, and the second press submits that very script', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    fake.projects.submit.mockResolvedValueOnce({ script: '/hpf/lab/align.sh', sha256: 'a'.repeat(64), status: 'script_changed' })
    renderProject()
    await rows()
    press('Rerun with 2 GB')
    expect((await screen.findByRole('alert')).textContent).toContain('/hpf/lab/align.sh changed since the last run')

    press('Rerun with 2 GB, with the changed script')
    await waitFor(() => expect(fake.projects.submit).toHaveBeenCalledTimes(2))
    expect(fake.projects.submit.mock.calls[0]![0]).not.toHaveProperty('scriptSha256')
    expect(fake.projects.submit.mock.calls[1]![0]).toMatchObject({ scriptSha256: 'a'.repeat(64) })
  })

  test('two ways to fix it are two buttons, each with its worst case', async () => {
    fakeAthena(activeGateway, [twoFixes()])
    renderProject()

    const text = (await row('match.sh')).textContent
    expect(text).toContain('Rerun with 128 GB: 11 tasks')
    expect(text).toContain('Rerun with 16 hours: 11 tasks')
    expect(screen.getByRole('button', { name: 'Rerun with 16 hours' })).toBeTruthy()
  })

  test('that main refuses says why, and nothing is said to be decided', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    fake.projects.submit.mockResolvedValue({ reason: 'not_signed_in', status: 'not_connected' })
    connectionIs({ state: 'not_connected' })
    renderProject()
    await rows()
    press('Rerun with 2 GB')

    expect((await screen.findByRole('alert')).textContent).toContain('nothing was submitted')
    expect((await you()).textContent).not.toContain('Decided')
    expect(screen.getByRole('button', { name: 'Rerun with 2 GB' })).toHaveProperty('disabled', false)

    act(() => connectionIs({ state: 'connected' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('nobody knows whether it was submitted: there is no rerun', async () => {
    fakeAthena(activeGateway, [lastRun('unknown')])
    renderProject()

    expect((await row('align.sh')).textContent).toContain('Not known whether this was submitted.')
    expect(screen.queryByRole('button', { name: /^Rerun/ })).toBeNull()
  })

  test.each([
    ['waits', undefined, 'has not started'],
    ['runs', 'running' as const, 'runs now']
  ])('and %s: Undo asks, cancels the job, and waits for what Slurm says', async (_name, job, words) => {
    const fake = await rerun()

    if (job) {
      jobIs(fake, job)
      await waitFor(() => expect(doing()[0]).toContain('Running on HPC.'))
    }

    press(/^Undo/)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(words)
    expect(fake.projects.cancel).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: UNDO_TEXT.confirm.waiting }))
    await waitFor(() => expect(doing()[0]).toContain('is being cancelled'))
    expect(fake.projects.cancel).toHaveBeenCalledWith({ token: NEW_TOKEN })
    expect(asked(fake, 'event.undo')).toEqual([expect.objectContaining({ event_id: 1, job_cancelled: true })])
    // Not claimed before Slurm says so: the ticket still follows its job.
    expect($projectWork.get()[PROJECT]![0]!.status).toBe('working')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('and cannot be cancelled: the answer stays, and the dialog says why', async () => {
    const fake = await rerun()
    fake.projects.cancel.mockResolvedValue({ status: 'slurm_unavailable' })
    press(/^Undo/)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: UNDO_TEXT.confirm.waiting }))

    await waitFor(() => expect(dialog.textContent).toContain('Slurm did not answer. Try again in a moment.'))
    expect(asked(fake, 'event.undo')).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: UNDO_TEXT.keep }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await you()).textContent).toContain('Decided: rerun with 2 GB')
  })

  test('and has ended: Undo says what it still does, and cancels nothing', async () => {
    const fake = await rerun()
    jobIs(fake, 'ended')
    await waitFor(() => expect($projectWork.get()[PROJECT]![0]!.undo!.job).toBe('ended'))
    press(/^Undo/)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('there is nothing to cancel')
    expect(dialog.textContent).toContain('marked as not used')

    fireEvent.click(within(dialog).getByRole('button', { name: UNDO_TEXT.confirm.ended }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rerun with 2 GB' })).toBeTruthy())
    expect(fake.projects.cancel).not.toHaveBeenCalled()

    press('See what happened: align.sh')
    expect(await screen.findByRole('heading', { name: UNDO_TEXT.notUsedTitle })).toBeTruthy()
  })

  test('and ends while the user is asked: the dialog says so, and what an undo still does', async () => {
    const fake = await rerun()
    fake.projects.cancel.mockImplementation(async () => {
      fake.items = fake.items.map(item => ({
        ...item,
        rev: item.rev + 1,
        runs: item.runs.map(run => (run.token === NEW_TOKEN ? { ...run, state: 'ended' } : run)),
        undo: { ...item.undo!, job: 'ended' }
      }))

      return { state: 'COMPLETED', status: 'already_ended' }
    })
    press(/^Undo/)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: UNDO_TEXT.confirm.waiting }))

    await waitFor(() => expect(dialog.textContent).toContain('The job has already ended'))
    expect(dialog.textContent).toContain('there is nothing to cancel')
    expect(asked(fake, 'event.undo')).toEqual([])
    expect(within(dialog).getByRole('button', { name: UNDO_TEXT.confirm.ended })).toBeTruthy()
  })
})

describe('the page', () => {
  test('nothing to do: it says so and offers a new chat', async () => {
    fakeAthena(activeGateway, [])
    renderProject()

    expect((await you()).textContent).toContain(DAY_TEXT.nothing)
    expect(screen.queryByTestId('athena-day-time')).toBeNull()
    expect(meanwhile().textContent).toContain(DAY_TEXT.nothingRuns)
    press(DAY_TEXT.newChat)
    await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1))
  })

  test('the tickets could not be read: it says why, and the message box is there', async () => {
    const fake = fakeAthena(activeGateway, [question()])
    const answer = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('work.get')) {
        throw new Error('the disk is full')
      }

      return answer(method, params)
    })
    renderProject()

    expect((await screen.findByRole('alert')).textContent).toContain('the disk is full')
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy()

    fake.request.mockImplementation(answer)
    press(DAY_TEXT.tryAgain)
    expect(await rows()).toHaveLength(1)
  })

  test('without the plugin it is the page it was', async () => {
    fakeAthena(activeGateway, [question()], { plugin: false })
    renderProject()
    await settle()

    expect(screen.queryByTestId('athena-you')).toBeNull()
    expect(screen.queryByTestId('athena-meanwhile')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy()
  })
})
