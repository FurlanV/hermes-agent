// F39 slice 22: a job that was not started from here, as the window asks about it. The question on the Overview, in the
// Inbox, in "Needs you" and on its ticket; both answers and what each of them asks for; a cancel that Slurm refused;
// nothing that says "cancelled" before Slurm does; and why the project asks before each job again.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom, cleanStores } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { HPC_JOBS } from '../managed/hpc-jobs-section'

import { BOARD_TAB, projectPagePath } from './address'
import { fakeBoard } from './board-fixture'
import { MOVE_ASKS } from './board-words'
import { COMPUTE_TAB } from './compute'
import { FOREIGN_TEXT, foreignWords, sizeWords } from './foreign-words'
import { InboxPage } from './inbox'
import { readItem } from './store'
import { $workSummary } from './summary'
import {
  asked,
  fakeAthena,
  type FakeAthena,
  foreignJob,
  notFromHere,
  PROJECT,
  refusedBy,
  renderProject,
  settle,
  setUpProject,
  ticket
} from './work-fixture'
import type { ForeignJob, WorkItem } from './work-types'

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

const { activeGateway } = await import('@/store/gateway')

const TABS = { F19: 'on', F20: 'on', F28: 'on', F37: 'on', F39: 'on', F39f: 'on', F39g: 'on' } as const
const QUESTION = 'This job was not started from here'
const TOKEN = foreignJob().token

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = setUpProject()
  restore = applyFoldersConfig(TABS)
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  cleanStores($workSummary)
  vi.clearAllMocks()
})

async function open(items: WorkItem[] = [notFromHere()], item?: string, at?: string): Promise<FakeAthena> {
  const fake = fakeAthena(activeGateway, items)
  renderProject(item, at)
  await settle()

  return fake
}

const button = (label: string) => screen.getByRole('button', { name: `${label}: sweep.sh` })
const noButton = (label: string) => screen.queryByRole('button', { name: `${label}: sweep.sh` })
const row = () => screen.getByTestId('athena-you-row')
const part = () => screen.getByTestId('athena-ticket-foreign')
const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: HPC_JOBS.cancelConfirm }))

/** Main's next look, as the plugin reads it. */
async function slurmSays(fake: FakeAthena, job: Partial<ForeignJob>, over: Partial<WorkItem> = {}): Promise<void> {
  fake.items = fake.items.map(item => ({
    ...item,
    ...over,
    foreign_job: { ...item.foreign_job!, ...job },
    rev: item.rev + 1
  }))
  await act(async () => fake.mainChanged())
  await settle()
}

describe('on the Overview', () => {
  test('the question says the name, the size, since when and the folder', async () => {
    await open()

    expect(within(row()).getByRole('heading').textContent).toBe(QUESTION)
    expect(row().textContent).toContain('sweep.sh, job 4711, runs now.')
    expect(row().textContent).toContain('It asks for 4 CPUs, 16 GB, up to 6 hours.')
    expect(row().textContent).toMatch(/It was submitted (today|yesterday) at .*, in \/hpf\/projects\/lab\/cohort\/run 2/)
    expect(row().textContent).toContain('about 1 min')
  })

  test('“I started it” is the plugin’s answer, asks main for nothing, and can be undone', async () => {
    const fake = await open()

    fireEvent.click(button(FOREIGN_TEXT.mine))
    await settle()

    expect(asked(fake, 'ask.answer')).toMatchObject([{ answer: 'mine', ask_id: 'a_foreign', rev: 1 }])
    expect(fake.projects.cancelForeign).not.toHaveBeenCalled()
    expect(row().textContent).toContain('Decided: I started it')
    expect(screen.getByRole('button', { name: 'Undo: sweep.sh' })).toBeTruthy()
  })

  test('an answer the plugin refused is taken back, and says why', async () => {
    const fake = await open()
    const answer = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('ask.answer')) {
        throw refusedBy('not_allowed: Not now.')
      }

      return answer(method, params)
    })

    fireEvent.click(button(FOREIGN_TEXT.mine))
    await settle()

    expect(within(row()).getByRole('alert').textContent).toBe('Not now.')
    expect(button(FOREIGN_TEXT.mine)).toBeTruthy()
  })

  test('“Cancel it” asks first, and says what it means for the project', async () => {
    const fake = await open()

    fireEvent.click(button(FOREIGN_TEXT.cancel))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Cancel job 4711?')
    expect(dialog.textContent).toContain(FOREIGN_TEXT.confirm.running)
    expect(dialog.textContent).toContain(FOREIGN_TEXT.thenAsks)
    expect(dialog.textContent).not.toContain(FOREIGN_TEXT.array)

    fireEvent.click(within(dialog).getByRole('button', { name: HPC_JOBS.cancelKeep }))
    expect(fake.projects.cancelForeign).not.toHaveBeenCalled()
  })

  test('“Cancel it” is main’s to do, and the plugin is asked for no answer', async () => {
    const fake = await open()

    fireEvent.click(button(FOREIGN_TEXT.cancel))
    confirm()
    await settle()

    expect(fake.projects.cancelForeign).toHaveBeenCalledExactlyOnceWith({ token: TOKEN })
    expect(asked(fake, 'ask.answer')).toEqual([])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(row().textContent).toContain('Decided: Cancel it')
    expect(row().textContent).toContain('cannot be taken back')
    // What goes on: the job is there until Slurm says that it ended.
    expect(screen.getByTestId('athena-doing').textContent).toContain(FOREIGN_TEXT.cancelling)
  })

  test('a cancel that Slurm refused leaves the question, and the dialog says why', async () => {
    const fake = await open()
    fake.projects.cancelForeign.mockResolvedValue({ message: 'Access denied', status: 'failed' })

    fireEvent.click(button(FOREIGN_TEXT.cancel))
    confirm()

    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Slurm did not cancel the job: Access denied'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: HPC_JOBS.cancelKeep }))
    expect(button(FOREIGN_TEXT.cancel)).toBeTruthy()
  })

  test('a job that ended before the answer has nothing to cancel, and is still asked about', async () => {
    const fake = await open([notFromHere({ end_state: 'COMPLETED', state: 'ended' })])
    fake.projects.cancelForeign.mockResolvedValue({ state: 'COMPLETED', status: 'already_ended' })

    expect(noButton(FOREIGN_TEXT.cancel)).toBeNull()
    expect(row().textContent).toContain('job 4711, has ended. It asked for')
    fireEvent.click(button(FOREIGN_TEXT.notMine))
    await settle()

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fake.projects.cancelForeign).toHaveBeenCalledExactlyOnceWith({ token: TOKEN })
  })

  test('what main could not answer is said beside the buttons', async () => {
    const fake = await open([notFromHere({ state: 'ended' })])
    fake.projects.cancelForeign.mockRejectedValue(new Error('gone'))

    fireEvent.click(button(FOREIGN_TEXT.notMine))
    await settle()

    expect(within(row()).getByRole('alert').textContent).toContain('did not get an answer')
  })
})

describe('on its ticket', () => {
  test('are the facts of the job and both answers', async () => {
    await open([notFromHere({ tasks: 12 })], 'w_foreign')

    expect(within(part()).getByRole('heading').textContent).toBe(QUESTION)
    expect(part().textContent).toContain('sweep.sh, 4711')
    expect(part().textContent).toContain('/hpf/projects/lab/cohort/run 2')
    expect(part().textContent).toContain('12 tasks, each 4 CPUs, 16 GB, up to 6 hours')
    expect(part().textContent).toContain('StateRunning')
    fireEvent.click(button(FOREIGN_TEXT.cancel))
    expect(screen.getByRole('dialog').textContent).toContain(FOREIGN_TEXT.array)
  })

  test('nothing says “cancelled” before Slurm does', async () => {
    const fake = await open(undefined, 'w_foreign')

    fireEvent.click(button(FOREIGN_TEXT.cancel))
    confirm()
    await settle()

    expect(screen.getByTestId('athena-ticket-state').textContent).toBe('Working, the job is being cancelled')
    expect(within(part()).getByRole('status').textContent).toBe(FOREIGN_TEXT.cancelling)
    expect(part().textContent).toContain('StateRunning')
    expect(noButton(FOREIGN_TEXT.cancel)).toBeNull()
    expect(document.activeElement).not.toBe(document.body)

    await slurmSays(fake, { end_state: 'CANCELLED', state: 'ended' }, { done_at: 1, status: 'done' })
    expect(screen.getByTestId('athena-ticket-state').textContent).toBe('Done')
    expect(within(part()).getByRole('status').textContent).toBe('Slurm says that the job has ended: Cancelled.')
  })

  test('“I started it” closes it, with its Undo, and the facts stay', async () => {
    await open(undefined, 'w_foreign')

    fireEvent.click(button(FOREIGN_TEXT.mine))
    await settle()

    expect(screen.getByTestId('athena-ticket-undo').textContent).toContain('Decided: I started it')
    expect(within(part()).getByRole('heading').textContent).toBe(FOREIGN_TEXT.theJob)
    expect(noButton(FOREIGN_TEXT.mine)).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
  })

  test('one that had ended when it was cancelled says so', async () => {
    await open([notFromHere({ cancel: 'over', end_state: 'COMPLETED', state: 'ended' }, { ask: null, status: 'done' })], 'w_foreign')

    expect(within(part()).getByRole('status').textContent).toBe(FOREIGN_TEXT.over)
  })
})

describe('elsewhere', () => {
  test('the Inbox has the same row with the same answers', async () => {
    const fake = fakeAthena(activeGateway, [notFromHere()])
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <I18nProvider configClient={null} initialLocale="en">
            <InboxPage />
          </I18nProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    await waitFor(() => expect(row().textContent).toContain(QUESTION))

    fireEvent.click(button(FOREIGN_TEXT.cancel))
    confirm()
    await waitFor(() => expect(row().textContent).toContain('Decided: Cancel it'))
    expect(fake.projects.cancelForeign).toHaveBeenCalledExactlyOnceWith({ token: TOKEN })
  })

  test('“Needs you” of a page without tabs opens the ticket', async () => {
    restore()
    restore = applyFoldersConfig({ F19: 'on', F20: 'on', F37: 'off', F39: 'on' })
    await open()

    expect(screen.getByTestId('athena-needs-you-item').textContent).toContain(QUESTION)
    fireEvent.click(button('Answer'))
    await settle()
    expect(part()).toBeTruthy()
  })

  test('the board has the question, a way to answer it, and no other column before that', async () => {
    const fake = fakeBoard(activeGateway, [notFromHere()])
    renderProject(undefined, projectPagePath(PROJECT, BOARD_TAB))
    await settle()

    const card = screen.getByTestId('athena-board-ticket')
    expect(card.textContent).toContain(`${QUESTION}.`)
    expect(within(card).getByRole('link', { name: 'Decide: sweep.sh' }).getAttribute('href')).toContain('item=w_foreign')

    fireEvent.pointerDown(within(card).getByRole('button', { name: /^More for/ }), { button: 0 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done this week' }))
    expect(screen.getByRole('dialog').textContent).toContain(MOVE_ASKS.asks.text)
    expect(asked(fake, 'item.move')).toEqual([])
  })

  test('Compute says whose turn it is, and after a cancel why Athena asks before each job again', async () => {
    const fake = await open(undefined, undefined, projectPagePath(PROJECT, COMPUTE_TAB))
    const cells = () => [...screen.getByTestId('athena-project-job').children].map(({ textContent }) => textContent)

    expect(cells()).toEqual(['sweep.shNot started from here, job 4711', 'HPC', 'Running', '6 hours', 'You say what it is'])
    expect(screen.queryByTestId('athena-project-level-back')).toBeNull()

    await act(async () => void (await fake.projects.cancelForeign({ token: TOKEN })))
    await act(async () => {
      fake.mainChanged()
      fake.levelChanged()
    })
    await settle()

    expect(cells().slice(2)).toEqual(['Running', '6 hours', 'Slurm ends it, as you asked'])
    expect(screen.getByRole('button', { name: 'Prepares, then asks' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('athena-project-level-back').textContent).toBe(
      'Athena asks before each job here since today: job 4711 was not started from here, and not by you.'
    )
  })
})

describe('the words', () => {
  test('of a size leave out what Slurm does not say', () => {
    expect(sizeWords(foreignJob({ cpus: '1', memory: '1500M', time_limit: '1-12:00:00' }))).toBe('1 CPU, 1.5 GB, up to 1 day 12 h')
    expect(sizeWords(foreignJob({ cpus: null, memory: '0', time_limit: 'UNLIMITED' }))).toBe('no time limit known')
    expect(sizeWords(foreignJob({ memory: 'N/A' }))).toBe('4 CPUs, N/A, up to 6 hours')
  })

  test('of a job without a name, and one whose time of submission is not known', () => {
    const words = foreignWords(foreignJob({ name: '', seen_at: 1_798_624_860, submitted_at: null }), new Date(1_798_624_860_000))

    expect(words[0]).toBe('Job 4711 runs now.')
    expect(words[2]).toMatch(/^Athena first saw it today at .*, in \/hpf/)
  })

  test('a folder’s name cannot turn the text around it', () => {
    expect(foreignWords(foreignJob({ folder: '/hpf/a\u202Eb\nc' })).at(-1)).toMatch(/in \/hpf\/a\uFFFDb\uFFFDc$/)
  })
})

test('a gateway without this field shows its tickets as before', () => {
  const { foreign_job: _none, ...older } = ticket({})

  expect(readItem(older as WorkItem).foreign_job).toBeNull()
})
