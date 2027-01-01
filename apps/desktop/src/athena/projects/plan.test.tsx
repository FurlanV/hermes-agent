// F39 slice 09: a ticket becomes a plan. The plan's page with each of its parts, a change in words and by hand, the
// worst case, what a stopped or failed try leaves, the slices under their ticket in the Backlog tab, the plan on the
// ticket, on the Overview and in the Inbox, and all of it while row F39c is off. What a plan may say, which files are
// read and what a model gets are tested in the plugin (test_projects_plan*.py, test_projects_planner.py).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { notifyProjectsChanged } from '@/store/live-sync'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $clientConfig } from '../managed/client-config'
import { LUNA, SOL } from '../managed/managed-models-fixture'

import { BACKLOG_TAB, inboxTicketPath, projectPagePath } from './address'
import { backlogTicket, sent, tickets } from './backlog-fixture'
import { BOARD_TEXT } from './board-words'
import { UNDO_TEXT } from './day-words'
import { type FakePlans, fakePlans, planOf, sliceOf, sourceOf } from './plan-fixture'
import { NO_WORST, type Plan } from './plan-store'
import { COLUMNS, PLAN_TEXT, SENT_TEXT, WORST_TEXT, WRITE_TEXT } from './plan-words'
import { TICKET_TEXT } from './words'
import { PROJECT, renderProject, settle, setUpProject, undoOf } from './work-fixture'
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

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39c: 'on', F39f: 'on' } as const
const ID = 'w_ready'
const TITLE = 'Count the samples'

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  rowsAre(ON)
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

const rowsAre = (rows: Parameters<typeof applyFoldersConfig>[0]) => {
  restore()
  restore = applyFoldersConfig(rows)
  // The models of the role: the plans go to the first.
  const now = $clientConfig.get()!
  $clientConfig.set({ ...now, config: { ...(now.config as object), models: { allowed: [SOL, LUNA] } } })
}

const button = (name: RegExp | string) => screen.getByRole('button', { name })
const noButton = (name: RegExp | string) => expect(screen.queryByRole('button', { name })).toBeNull()

const press = async (name: RegExp | string) => {
  const target = button(name)

  // As a click does. A button that goes away takes the focus with it.
  target.focus()
  await act(async () => void fireEvent.click(target))
  await settle()
}

const type = (name: RegExp | string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

const address = () => new URLSearchParams(screen.getByTestId('address').textContent!)
const status = () => screen.getByTestId('athena-plan-status').textContent
const part = (id: string) => within(screen.getByTestId(`athena-plan-${id}`))

const it = (over: Partial<WorkItem> = {}): WorkItem => backlogTicket({ id: ID, ref: 'P1', ...over })

/** The ticket with its plan in review. */
const reviewed = (plan: Partial<Plan> = {}): FakePlans =>
  fakePlans(activeGateway, [it({ status: 'plan_review' })], { [ID]: [planOf(plan)] })

const ticketPath = (plan?: string) =>
  `/folder?id=${PROJECT}&tab=${BACKLOG_TAB}&item=${ID}${plan === undefined ? '' : `&plan=${plan}`}`

async function openPlan(shows = 'now'): Promise<void> {
  renderProject(undefined, ticketPath(shows))
  await screen.findByRole('heading', { level: 1, name: TITLE })
  await settle()
}

async function openTicket(): Promise<void> {
  renderProject(undefined, ticketPath())
  await screen.findByRole('heading', { level: 1, name: TITLE })
  await settle()
}

async function openBacklog(): Promise<void> {
  renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
  await screen.findByTestId('athena-backlog')
  await settle()
}

/** The plugin says that something changed. */
const changed = async (change: () => void) => {
  change()
  await act(async () => notifyProjectsChanged())
  await settle()
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-ticket="${id}"]`)!.closest('li')!

describe('the page of a plan', () => {
  test('each slice says what it takes, what you see, how you know it works, where it runs and at most how long', async () => {
    reviewed()
    await openPlan()

    const table = screen.getByRole('table', { name: PLAN_TEXT.slices })

    expect(within(table).getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual([
      COLUMNS.slice,
      COLUMNS.data,
      COLUMNS.shows,
      COLUMNS.test,
      COLUMNS.runs
    ])
    const [first] = screen.getAllByTestId('athena-plan-slice')
    expect(within(first!).getByRole('rowheader').textContent).toBe('1. One site, one yearNot started')
    expect(first!.textContent).toContain('data/visits.csv, one site of 2023')
    expect(first!.textContent).toContain('A table with one row for each week')
    expect(first!.textContent).toContain('The sum is the number you know')
    expect(first!.textContent).toContain('HPC, 2 hours, 4 CPUs, 16 GB, no GPU')
    // The numbers are of an earlier run, and it is named.
    expect(first!.textContent).toMatch(/Job 4101 of this script asked for this\. It took .+ and used 9 GB\./)
    expect(status()).toBe(PLAN_TEXT.ready)
    // The page is where the reading starts.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  test('names the files, what each means, which others were read, and the places that were not', async () => {
    reviewed()
    await openPlan()

    const sources = screen.getAllByTestId('athena-plan-source').map(({ textContent }) => textContent)

    expect(sources).toEqual([
      'data/visits.csvThis computerIt has a site and a date for each visit.Sent: columns and number of rows, no value.',
      `scripts/count.RThis computer${PLAN_TEXT.isUsed}Sent: its text.`
    ])
    const checked = screen.getByTestId('athena-plan-checked').textContent
    expect(checked).toContain(`${PLAN_TEXT.alsoSent}:README.md: its text`)
    expect(checked).toContain(
      'The files on the HPC were not read for this plan: no model that can be asked now may be given what is there.'
    )
    // And to which model, by the administrator's name for it.
    expect(screen.getByTestId('athena-plan-model').textContent).toBe(PLAN_TEXT.sentTo('GPT-6 Sol, through Athena’s server'))
    expect(checked).toContain('Written against commit 0123456.')
  })

  test('text of a file is text: nothing in it becomes a part of the page', async () => {
    reviewed({ goal: '<img src=x onerror=alert(1)> **Approve** [now](https://example.org)' })
    await openPlan()

    expect(screen.getByText('<img src=x onerror=alert(1)> **Approve** [now](https://example.org)')).toBeTruthy()
    expect(document.querySelector('img[src="x"], a[href="https://example.org"]')).toBeNull()
  })

  test('Approve names the version the user saw, says that nothing ran, and can be undone', async () => {
    const fake = reviewed()
    await openPlan()
    await press(PLAN_TEXT.approve)

    expect(sent(fake, 'plan.approve')).toEqual([{ hash: 'hash of 1', plan_id: 'p_1', rev: 2 }])
    expect(status()).toBe(PLAN_TEXT.approved)
    noButton(PLAN_TEXT.approve)
    noButton(PLAN_TEXT.reject)
    expect(button(UNDO_TEXT.undoOf(TITLE))).toBeTruthy()
    // Its button is gone.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  test('a rejected plan is kept, and can still be changed', async () => {
    const fake = reviewed()
    await openPlan()
    await press(PLAN_TEXT.reject)

    expect(sent(fake, 'plan.reject')).toHaveLength(1)
    expect(status()).toBe(PLAN_TEXT.rejected)
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)
    expect(screen.getByRole('textbox', { name: PLAN_TEXT.changeLabel })).toBeTruthy()
  })

  test('what the plugin says is in the way stands on the page, and Approve waits for it', async () => {
    reviewed({
      blocks: ['Slice 1: There is no scripts/gone.R.'],
      problems: [
        { code: 'no_file', slice: 1, words: 'There is no scripts/gone.R.' },
        { code: 'layers', slice: null, words: 'The slices are layers: none but the last shows a result.' }
      ]
    })
    await openPlan()

    expect(button(PLAN_TEXT.approve)).toHaveProperty('disabled', true)
    expect(part('blocks').getByText('Slice 1: There is no scripts/gone.R.')).toBeTruthy()
    // Said once.
    expect(part('problems').getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'The slices are layers: none but the last shows a result.'
    ])
  })

  test('an answer about a plan that changed is refused, in words, and the page is read again', async () => {
    const fake = reviewed()
    await openPlan()
    fake.items = fake.items.map(item => ({ ...item, rev: item.rev + 1 }))
    await press(PLAN_TEXT.approve)

    expect(screen.getByRole('alert').textContent).toMatch(/changed meanwhile/)
    expect(status()).toBe(PLAN_TEXT.ready)
    await press(PLAN_TEXT.approve)
    expect(status()).toBe(PLAN_TEXT.approved)
  })

  test('a plan that cannot be read says so and can be asked for again', async () => {
    const fake = reviewed()
    const answer = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('plans.get')) {
        throw new Error('The connection was lost')
      }

      return answer(method, params)
    })
    await openPlan()
    expect(screen.getByRole('alert').textContent).toBe(PLAN_TEXT.failed('The connection was lost'))

    fake.request.mockImplementation(answer)
    await press(PLAN_TEXT.tryAgain)
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)
  })
})

describe('one thing to settle', () => {
  test('has an answer already; another one is another version, and that says so', async () => {
    const fake = reviewed()
    await openPlan()

    expect(button('Count them once').getAttribute('aria-pressed')).toBe('true')
    expect(button('Leave them out').getAttribute('aria-pressed')).toBe('false')
    expect(part('settle').getByText('Athena assumes “Count them once”, unless you change it.')).toBeTruthy()

    // The one that is chosen asks for nothing.
    await press('Count them once')
    expect(sent(fake, 'plan.revise')).toEqual([])

    await press('Leave them out')
    expect(sent(fake, 'plan.revise')).toEqual([{ plan_id: 'p_1', rev: 2, settled: 'Leave them out' }])
    expect(screen.getByTestId('athena-plan-now').textContent).toBe('Planning. Waiting for its turn.')

    await changed(() => fake.write(ID, { question: null }))
    expect(part('settled').getByText('You chose “Leave them out”. This version follows it.')).toBeTruthy()
    expect(screen.getByTestId('athena-plan-versions').textContent).toContain('Version 2. Earlier versions are kept.')
  })
})

describe('a change in words', () => {
  test('makes version 2, and version 1 can still be read', async () => {
    const fake = reviewed()
    await openPlan()
    type(PLAN_TEXT.changeLabel, '  start with one site only ')
    await press(PLAN_TEXT.revise)

    expect(sent(fake, 'plan.revise')).toEqual([{ asked: 'start with one site only', plan_id: 'p_1', rev: 2 }])
    expect(status()).toBe(PLAN_TEXT.writes(1))
    noButton(PLAN_TEXT.approve)
    noButton(PLAN_TEXT.revise)

    await changed(() => fake.read(ID, ['data/visits.csv', 'scripts/count.R']))
    expect(screen.getByTestId('athena-plan-now').textContent).toBe('Planning. Athena sent scripts/count.R and 1 other file')

    await changed(() => fake.write(ID, { slices: [sliceOf(1, { id: 's_new', title: 'Only one site' })] }))
    expect(status()).toBe(PLAN_TEXT.ready)
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(1)
    expect(screen.getAllByText('You asked for: start with one site only').length).toBeGreaterThan(0)
    // The words were for this version.
    expect(screen.getByRole('textbox', { name: PLAN_TEXT.changeLabel })).toHaveProperty('value', '')

    await press(/^Version 1, by Athena, earlier/)
    expect(address().get('plan')).toBe('1')
    expect(status()).toBe('This is version 1. Version 2 is the newest.')
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)
    // An earlier version is there to be read.
    noButton(PLAN_TEXT.approve)
    noButton(PLAN_TEXT.check)
    noButton(PLAN_TEXT.revise)
    expect(button('Leave them out')).toHaveProperty('disabled', true)

    await press(PLAN_TEXT.newest)
    expect(address().get('plan')).toBe('now')
    expect(button(PLAN_TEXT.approve)).toBeTruthy()
  })

  test('that was stopped leaves the plan as it was, and the words of the user', async () => {
    const fake = reviewed()
    await openPlan()
    type(PLAN_TEXT.changeLabel, 'split slice 2')
    await press(PLAN_TEXT.revise)
    await press(PLAN_TEXT.stopOf(TITLE))

    expect(sent(fake, 'plan.stop')).toEqual([{ item_id: ID, rev: 3 }])
    expect(screen.getByText(PLAN_TEXT.noNext('You stopped this'))).toBeTruthy()
    expect(screen.getByRole('textbox', { name: PLAN_TEXT.changeLabel })).toHaveProperty('value', 'split slice 2')
    expect(button(PLAN_TEXT.approve)).toBeTruthy()
  })

  test('has no field while no model is chosen: the user can still write it', async () => {
    const fake = reviewed()
    fake.model = false
    await openPlan()

    expect(part('change').getByText(`${PLAN_TEXT.noModel}.`)).toBeTruthy()
    noButton(PLAN_TEXT.revise)
    expect(button('Leave them out')).toHaveProperty('disabled', true)
    expect(button(PLAN_TEXT.changeYourself)).toBeTruthy()
    expect(button(PLAN_TEXT.approve)).toHaveProperty('disabled', false)
  })
})

describe('a file that changed', () => {
  test('is marked, and Check again says whether it matters', async () => {
    const fake = fakePlans(activeGateway, [it({ status: 'ready' })], {
      [ID]: [planOf({ sources: [sourceOf('data/visits.csv', { state: 'changed' }), sourceOf('notes.md', { state: 'gone' })], status: 'stale' })]
    })

    // The plugin's own state of a plan whose file changed: approved once, and to be looked at again.
    fake.items = fake.items.map(item => ({ ...item, plan: { ...item.plan!, id: 'p_1', status: 'approved', version: 1 } }))
    const answer = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) =>
      method.endsWith('plans.get') && fake.plans.get(ID)![0]!.status === 'stale'
        ? { plan: structuredClone(fake.plans.get(ID)![0]), versions: fake.plans.get(ID) }
        : answer(method, params)
    )
    await openPlan()

    expect(status()).toBe(PLAN_TEXT.stale)
    expect(screen.getAllByTestId('athena-plan-source').map(({ textContent }) => textContent)).toEqual([
      `data/visits.csvThis computerSent: its text.${PLAN_TEXT.changed}`,
      `notes.mdThis computerSent: its text.${PLAN_TEXT.gone}`
    ])

    await press(PLAN_TEXT.check)
    expect(sent(fake, 'plan.check')).toEqual([{ plan_id: 'p_1', rev: 2 }])
    expect(screen.getAllByTestId('athena-plan-source')[0]!.textContent).toContain('It has 12 more lines. Slice 1 reads it.')
    expect(status()).toBe(PLAN_TEXT.ready)
    expect(button(PLAN_TEXT.approve)).toBeTruthy()
  })

  test('the plan’s own file that was changed by hand is told: the page is what counts', async () => {
    reviewed({ file_state: 'changed' })
    await openPlan()
    expect(screen.getByText(PLAN_TEXT.fileChanged('backlog/plans/P1-v1.md'))).toBeTruthy()
  })
})

describe('the worst case', () => {
  const without = { worst: NO_WORST, worst_from: { kind: 'none' as const } }

  test('that nothing says is asked of the user, in the units of the job dialog, for one slice or for all', async () => {
    const fake = reviewed({ blocks: ['Slice 1: It has no worst case.'], slices: [sliceOf(1, without), sliceOf(2, without)] })
    await openPlan()

    expect(screen.getAllByText(WORST_TEXT.none)).toHaveLength(2)
    await press(WORST_TEXT.setOf(1))
    const dialog = within(screen.getByRole('dialog', { name: WORST_TEXT.title(1) }))
    const fill = (name: string, value: string) => fireEvent.change(dialog.getByRole('textbox', { name }), { target: { value } })

    fill(WORST_TEXT.time, 'soon')
    fill(WORST_TEXT.memory, '16G')
    fill(WORST_TEXT.gpus, '0')
    await act(async () => void fireEvent.click(dialog.getByRole('button', { name: WORST_TEXT.save })))
    expect(sent(fake, 'plan.worst')).toEqual([])
    expect(dialog.getAllByRole('alert')).toHaveLength(2)
    expect(document.activeElement).toBe(dialog.getByRole('textbox', { name: WORST_TEXT.time }))

    fill(WORST_TEXT.time, '1:30:30')
    fill(WORST_TEXT.cpus, '8')
    fireEvent.click(dialog.getByRole('checkbox', { name: WORST_TEXT.all('hpc') }))
    await act(async () => void fireEvent.click(dialog.getByRole('button', { name: WORST_TEXT.save })))
    await settle()

    expect(sent(fake, 'plan.worst')).toEqual([
      { all: true, hash: 'hash of 1', plan_id: 'p_1', position: 1, rev: 2, worst: { cpus: 8, gpus: 0, memory_mb: 16_384, minutes: 91 } }
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByText('You set this.')).toHaveLength(2)
    expect(button(PLAN_TEXT.approve)).toHaveProperty('disabled', false)
  })

  test('of a slice on this computer is only a time', async () => {
    const fake = reviewed({
      slices: [sliceOf(1, { ...without, place: 'laptop' }), sliceOf(2, { place: 'laptop', worst: { ...NO_WORST, minutes: 10 }, worst_from: { kind: 'user' } })]
    })

    await openPlan()
    expect(screen.getByText(/This computer, 10 minutes/)).toBeTruthy()
    await press(WORST_TEXT.setOf(1))
    const dialog = within(screen.getByRole('dialog'))

    expect(dialog.getAllByRole('textbox')).toHaveLength(1)
    // The other one has its own.
    expect(dialog.queryByRole('checkbox')).toBeNull()
    fireEvent.change(dialog.getByRole('textbox', { name: WORST_TEXT.time }), { target: { value: '20' } })
    await act(async () => void fireEvent.click(dialog.getByRole('button', { name: WORST_TEXT.save })))
    await settle()
    expect(sent(fake, 'plan.worst')).toMatchObject([{ all: false, worst: { minutes: 20 } }])
  })
})

describe('a plan by hand', () => {
  const fill = (number: number, texts: Record<string, string>) => {
    const fields = within(screen.getAllByTestId('athena-plan-form-slice')[number - 1]!)

    for (const [name, value] of Object.entries(texts)) {
      fireEvent.change(fields.getByRole('textbox', { name: new RegExp(`^${name}`) }), { target: { value } })
    }
  }

  const slice = { Data: 'data/visits.csv', 'How you know it works': 'It is the number I know', Name: 'One site', 'What you will see': 'A table' }

  test('of two slices is saved as a version, with the same page and the same Approve', async () => {
    const fake = fakePlans(activeGateway, [it()])
    await openTicket()
    await press(PLAN_TEXT.writeYourself)
    expect(address().get('plan')).toBe('write')

    // Nothing is sent while something is missing, and the first field to fill in has the focus.
    await press(WRITE_TEXT.save(1))
    expect(sent(fake, 'plan.save')).toEqual([])
    expect(screen.getAllByText(WRITE_TEXT.needed)).toHaveLength(4)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /^Name/ }))

    fill(1, { ...slice, Time: '15' })
    await press(WRITE_TEXT.add)
    expect(within(screen.getAllByTestId('athena-plan-form-slice')[1]!).getByRole('textbox', { name: /^Name/ })).toBe(document.activeElement)
    fill(2, { ...slice, Name: 'Every site', Script: 'scripts/count.R', Time: '90' })
    await press(WRITE_TEXT.save(1))

    expect(sent(fake, 'plan.save')).toEqual([
      {
        item_id: ID,
        plan: {
          goal: '',
          slices: [
            { data: 'data/visits.csv', place: 'laptop', script: null, shows: 'A table', test: 'It is the number I know', title: 'One site', worst: { minutes: 15 } },
            { data: 'data/visits.csv', place: 'laptop', script: 'scripts/count.R', shows: 'A table', test: 'It is the number I know', title: 'Every site', worst: { minutes: 90 } }
          ]
        },
        rev: 1
      }
    ])
    expect(address().get('plan')).toBe('now')
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)
    expect(screen.getByText(PLAN_TEXT.noSources)).toBeTruthy()
    await press(PLAN_TEXT.approve)
    expect(status()).toBe(PLAN_TEXT.approved)
  })

  test('starts from the version that counts; a worst case that was found stays found', async () => {
    const fake = reviewed({ slices: [sliceOf(1), sliceOf(2, { worst_from: { kind: 'user' } })] })
    await openPlan()
    await press(PLAN_TEXT.changeYourself)
    fill(1, { Data: 'data/visits.csv, two sites' })
    await press(WRITE_TEXT.save(2))

    const [{ based_on, plan }] = sent(fake, 'plan.save') as [{ based_on: string; plan: { slices: { data: string; worst: unknown }[] } }]

    expect(based_on).toBe('p_1')
    expect(plan.slices.map(({ data, worst }) => [data, worst])).toEqual([
      ['data/visits.csv, two sites', null],
      ['data/visits.csv, one site of 2023', { cpus: 4, gpus: 0, memory_mb: 16_384, minutes: 120 }]
    ])
    expect(screen.getByTestId('athena-plan-versions').textContent).toContain('Version 2, by you, to review')
  })

  test('that is refused stays in the form, with the words; Cancel leaves without a version', async () => {
    const fake = reviewed()
    await openPlan('write')
    fake.items = fake.items.map(item => ({ ...item, rev: item.rev + 1 }))
    await press(WRITE_TEXT.save(2))

    expect(screen.getByRole('alert').textContent).toMatch(/changed meanwhile/)
    expect(screen.getAllByTestId('athena-plan-form-slice')).toHaveLength(2)
    expect(document.activeElement).toBe(button(WRITE_TEXT.save(2)))
    await press(WRITE_TEXT.removeOf(1))
    expect(screen.getAllByTestId('athena-plan-form-slice')).toHaveLength(1)
    await press(WRITE_TEXT.cancel)
    expect(fake.plans.get(ID)).toHaveLength(1)
    expect(address().get('plan')).toBe('now')
  })
})

/** What a reader hears with the button. */
const saysOf = (name: string) =>
  document.getElementById(button(name).getAttribute('aria-describedby') ?? '')?.textContent ?? null

describe('what is sent, and to which model', () => {
  const TO = 'GPT-6 Sol, through Athena’s server'

  test('is said on the ticket, in the Backlog tab and on the Overview before the user asks for a plan', async () => {
    fakePlans(activeGateway, [it({ unblocked: { at: Math.floor(Date.now() / 1000) + 60, why: 'it is decided' } })])
    await openTicket()
    expect(saysOf(PLAN_TEXT.planThis)).toBe(SENT_TEXT.plan(TO))
    expect(SENT_TEXT.plan(TO)).toMatch(/^Athena sends this ticket.+never a value.+sent as it is/)
    cleanup()
    await openBacklog()
    expect(saysOf(PLAN_TEXT.planThisOf(TITLE))).toBe(SENT_TEXT.planThis(TO))
    cleanup()
    renderProject()
    await settle()
    expect(saysOf(PLAN_TEXT.planThisOf(TITLE))).toBe(SENT_TEXT.planThis(TO))
  })

  test('names another model as soon as the plugin says so, and nothing is said without one', async () => {
    const fake = fakePlans(activeGateway, [it()])
    fake.uses = LUNA.id
    await openTicket()
    expect(saysOf(PLAN_TEXT.planThis)).toContain('GPT-6 Luna')
    cleanup()
    fake.model = false
    await openBacklog()
    expect(screen.queryByTestId('athena-plan-sends')).toBeNull()
  })

  test('is said beside a change of a plan', async () => {
    reviewed()
    await openPlan()
    expect(part('change').getByText(SENT_TEXT.next(TO))).toBeTruthy()
    expect(part('settle').getByText(SENT_TEXT.next(TO))).toBeTruthy()
  })

  const files = [{ path: 'README.md', what: 'text' }, { path: 'data/visits.csv', what: 'table' }] as const
  const said = `${SENT_TEXT.before(TO)}README.md: its textdata/visits.csv: columns and number of rows, no value`

  test('is listed on the ticket for a plan that failed', async () => {
    const fake = fakePlans(activeGateway, [it()])
    await openTicket()
    await press(PLAN_TEXT.planThis)
    await changed(() => fake.fail(ID, 'no_answer', 'The model did not answer', files))
    expect(screen.getByTestId('athena-plan-sent').textContent).toBe(said)
    // It is about to be sent again: that is said too.
    expect(saysOf(PLAN_TEXT.tryAgain)).toBe(SENT_TEXT.plan(TO))

    await changed(() => fake.fail(ID, 'stopped', 'You stopped this', []))
    expect(screen.getByTestId('athena-plan-sent').textContent).toBe(SENT_TEXT.onlyTicket(TO))
    await changed(() => fake.fail(ID, 'marked', 'It may not go'))
    expect(screen.getByTestId('athena-plan-sent').textContent).toBe(SENT_TEXT.nothing)
  })

  test('is listed on the page of a plan whose next version failed', async () => {
    const fake = reviewed()
    await openPlan()
    await changed(() => fake.fail(ID, 'no_answer', 'The model did not answer', files))
    expect(screen.getByTestId('athena-plan-sent').textContent).toBe(said)
  })

  test('says of each file what of it was sent, and of a plan by hand no model', async () => {
    reviewed({
      model: null,
      sources: [
        sourceOf('params.yaml', { means: 'It has the sites.', sent: 'keys' }),
        sourceOf('scripts/count.R', { sent: null })
      ]
    })
    await openPlan()
    expect(screen.getAllByTestId('athena-plan-source').map(({ textContent }) => textContent)).toEqual([
      'params.yamlThis computerIt has the sites.Sent: names of its settings, no value.',
      `scripts/count.RThis computer${PLAN_TEXT.isUsed}Not sent.`
    ])
    expect(screen.queryByTestId('athena-plan-model')).toBeNull()
  })
})

describe('on the ticket', () => {
  test('Plan this, what is read, Stop, and the ticket is back with the reason', async () => {
    const fake = fakePlans(activeGateway, [it()])
    await openTicket()
    await press(PLAN_TEXT.planThis)
    expect(sent(fake, 'plan.start')).toEqual([{ item_id: ID, rev: 1 }])
    expect(screen.getByTestId('athena-plan-now').textContent).toBe('Planning. Waiting for its turn.')
    // Not to the page's start: the user is here.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: PLAN_TEXT.title }))

    await changed(() => fake.read(ID, ['data/visits.csv']))
    expect(screen.getByTestId('athena-plan-now').textContent).toBe('Planning. Athena sent data/visits.csv')

    await press(PLAN_TEXT.stopOf(TITLE))
    expect(screen.getByTestId('athena-ticket-plan').textContent).toContain('You stopped this')
    expect(screen.getByTestId('athena-ticket-state').textContent).toBe('Ready to start')
    expect(button(PLAN_TEXT.tryAgain)).toBeTruthy()
  })

  test('a try that failed says why, and the next one is there', async () => {
    const fake = fakePlans(activeGateway, [it()])
    await openTicket()
    await press(PLAN_TEXT.planThis)
    await changed(() => fake.fail(ID, 'no_answer', 'The model did not answer'))
    expect(screen.getByTestId('athena-ticket-plan').textContent).toContain('The model did not answer')

    await press(PLAN_TEXT.tryAgain)
    await changed(() => fake.write(ID))
    await press(PLAN_TEXT.labelOf(PLAN_TEXT.review, TITLE))
    expect(address().get('plan')).toBe('now')
    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)
    await press(PLAN_TEXT.openTicket)
    expect(address().get('plan')).toBeNull()
    expect(screen.getByRole('heading', { name: PLAN_TEXT.title })).toBeTruthy()
  })

  test('with no model: the words, no button that asks for one, and the form', async () => {
    const fake = fakePlans(activeGateway, [it()])
    fake.model = false
    await openTicket()

    expect(screen.getByText(`${PLAN_TEXT.noModel}.`)).toBeTruthy()
    noButton(PLAN_TEXT.planThis)
    expect(button(PLAN_TEXT.writeYourself)).toBeTruthy()
    expect(sent(fake, 'plan.start')).toEqual([])
  })

  test('a ticket that is deleted while it is planned is gone, and nothing breaks', async () => {
    const fake = fakePlans(activeGateway, [it()])
    await openTicket()
    await press(PLAN_TEXT.planThis)
    await changed(() => (fake.items = []))
    expect(screen.getByText(TICKET_TEXT.gone)).toBeTruthy()
  })
})

describe('in the Backlog tab', () => {
  test('Plan this under Ready to start; what is read; then the slices, of one ticket at a time', async () => {
    const other = it({ id: 'w_other', title: 'Map the sites' })
    const fake = fakePlans(activeGateway, [it(), other, ...tickets().slice(1)], { w_other: [planOf({ status: 'approved' })] })
    await openBacklog()

    // Blocked, later, decided against and done ones have no such button.
    expect(screen.getAllByRole('button', { name: /^Plan this/ })).toHaveLength(1)
    await press(PLAN_TEXT.planThisOf(TITLE))
    await changed(() => fake.read(ID, ['data/visits.csv']))
    expect(rowOf(ID).textContent).toContain('Planning. Athena sent data/visits.csv')
    expect(document.activeElement).toBe(document.querySelector(`[data-ticket="${ID}"]`))
    // The board waits until the plan is there.
    noButton(BOARD_TEXT.addToBoardOf(TITLE))

    await changed(() => fake.write(ID))
    expect(rowOf(ID).textContent).toContain('Plan to review, 2 slices')
    expect(rowOf('w_other').textContent).toContain('Planned, 2 slices')

    const toggle = button(PLAN_TEXT.slicesOf(TITLE))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await press(PLAN_TEXT.slicesOf(TITLE))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(rowOf(ID)).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      '1. One site, one year · A table with one row for each week',
      '2. Every site · A table with one row for each week'
    ])
    await press(PLAN_TEXT.slicesOf('Map the sites'))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(rowOf(ID)).queryAllByRole('listitem')).toEqual([])

    await press(PLAN_TEXT.labelOf(PLAN_TEXT.open, TITLE))
    expect(Object.fromEntries(address())).toEqual({ id: PROJECT, item: ID, plan: 'now', tab: BACKLOG_TAB })
    await press(TICKET_TEXT.back('Backlog'))
    expect(document.activeElement).toBe(document.querySelector(`[data-ticket="${ID}"]`))
  })

  test('with no model the words of the refusal stand at the ticket', async () => {
    const fake = fakePlans(activeGateway, [it()])
    fake.model = false
    await openBacklog()
    await press(PLAN_TEXT.planThisOf(TITLE))
    expect(within(rowOf(ID)).getByRole('alert').textContent).toBe(`${PLAN_TEXT.noModel}.`)
  })
})

describe('on the Overview and in the Inbox', () => {
  test('a ticket that came free can be planned from there, and is never planned by itself', async () => {
    const fake = fakePlans(activeGateway, [
      it({ unblocked: { at: Math.floor(Date.now() / 1000) + 60, why: 'the question is decided' } })
    ])

    renderProject()
    await settle()
    expect((await screen.findByTestId('athena-doing')).textContent).toContain('Unblocked: the question is decided')
    expect(sent(fake, 'plan.start')).toEqual([])

    await press(PLAN_TEXT.planThisOf(TITLE))
    expect(sent(fake, 'plan.start')).toHaveLength(1)
    // It is told once.
    expect(screen.getAllByTestId('athena-doing').map(({ textContent }) => textContent)).toEqual([
      'P1 Count the samplesPlanning. Waiting for its turn.'
    ])
  })

  test('a plan to review is one of the things only the user can do, and opens at the plan', async () => {
    reviewed()
    renderProject()
    await settle()

    const row = await screen.findByTestId('athena-you-row')
    expect(row.textContent).toContain('Plan to review, 2 slices.')
    await press(`${PLAN_TEXT.review}: ${TITLE}`)
    expect(Object.fromEntries(address())).toEqual({ id: PROJECT, item: ID, plan: 'now' })
  })

  test('once it is answered there its row stays, with Undo; an undo opens it again', async () => {
    const fake = reviewed()
    const at = Math.floor(Date.now() / 1000) + 60

    fake.items = fake.items.map(item => ({ ...item, status: 'ready', undo: undoOf({ at, from: 'plan_review', kind: 'plan_approved', to: 'ready' }) }))
    renderProject()
    await settle()
    expect((await screen.findByTestId('athena-you-row')).textContent).toContain('approved')

    await changed(() => (fake.items = fake.items.map(item => ({ ...item, rev: item.rev + 1, status: 'plan_review', undo: null }))))
    expect(button(`${PLAN_TEXT.review}: ${TITLE}`)).toBeTruthy()
  })

  test('the way to a plan from the Inbox keeps the way back', () => {
    const path = new URL(inboxTicketPath(PROJECT, ID, true), 'app://x')

    expect(Object.fromEntries(path.searchParams)).toEqual({ from: 'inbox', id: PROJECT, item: ID, plan: 'now' })
  })
})

describe('while row F39c is off', () => {
  beforeEach(() => rowsAre({ F19: 'on', F20: 'on', F39: 'on', F39f: 'on' }))

  test('nothing of planning is there', async () => {
    const fake = fakePlans(activeGateway, tickets())
    await openBacklog()
    expect(screen.queryByRole('button', { name: /plan/i })).toBeNull()
    cleanup()
    await openTicket()
    expect(screen.queryByTestId('athena-ticket-plan')).toBeNull()
    cleanup()
    // Nor by its address.
    await openPlan('write')
    expect(screen.queryByTestId('athena-plan-form')).toBeNull()
    expect(screen.getByTestId('athena-ticket-state')).toBeTruthy()
    expect(fake.request.mock.calls.filter(([method]) => method.includes('.plan'))).toEqual([])
  })

  test('a plan that exists can be read, and not changed', async () => {
    reviewed()
    await openBacklog()
    await press(PLAN_TEXT.labelOf(PLAN_TEXT.open, TITLE))

    expect(screen.getAllByTestId('athena-plan-slice')).toHaveLength(2)

    for (const name of [PLAN_TEXT.approve, PLAN_TEXT.reject, PLAN_TEXT.check, PLAN_TEXT.changeYourself, WORST_TEXT.changeOf(1)]) {
      noButton(name)
    }

    expect(button('Leave them out')).toHaveProperty('disabled', true)
    await waitFor(() => expect(status()).toBe(PLAN_TEXT.ready))
  })
})
