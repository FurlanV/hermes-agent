// F39 slice 10: a plan that rests on files of the HPC and Expedition. Where each is and what was read of it, a place that
// does not answer, what a model got that was asked first, and that a plan with data of a place stays with the models
// allowed there. Which files are read and what a model gets are tested in the plugin (test_projects_far.py), what main
// gives of a file in electron/athena/project-reads.test.ts.
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $clientConfig } from '../managed/client-config'
import { connectToHpc } from '../managed/hpc-connection'
import { LUNA, SOL } from '../managed/managed-models-fixture'

import { BACKLOG_TAB } from './address'
import { backlogTicket, sent } from './backlog-fixture'
import { setUpElsewhere } from './locations-fixture'
import { type FakePlans, fakePlans, planOf, sourceOf } from './plan-fixture'
import type { PlaceTrouble, Plan } from './plan-store'
import { PLAN_TEXT, SENT_TEXT } from './plan-words'
import { connectionIs, PROJECT, renderProject, settle, setUpProject } from './work-fixture'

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

vi.mock('../managed/hpc-connection', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  connectToHpc: vi.fn()
}))

const { activeGateway } = await import('@/store/gateway')

const ID = 'w_ready'
const FIT = 'HPC/study/scripts/fit.py'
const TABLE = 'HPC/study/data/all.csv'
const TO = 'GPT-6 Sol, through Athena’s server'
const AWAY: PlaceTrouble = { place: 'hpc', why: 'not_connected', words: 'it is not connected' }

let tidy: (() => void)[] = []

const rowsAre = (rows: Parameters<typeof applyFoldersConfig>[0]) => {
  tidy.push(applyFoldersConfig(rows))
  const now = $clientConfig.get()!
  $clientConfig.set({ ...now, config: { ...(now.config as object), models: { allowed: [SOL, LUNA] } } })
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  rowsAre({ F19: 'on', F28: 'on', F39: 'on', F39c: 'on' })
  tidy.push(setUpProject(), setUpElsewhere())
  connectionIs({ state: 'not_connected' })
})

afterEach(() => {
  cleanup()
  tidy.reverse().forEach(undo => undo())
  tidy = []
  vi.clearAllMocks()
})

const onTheCluster = (over: Partial<Plan> = {}): Plan =>
  planOf({
    not_read: [],
    places: ['hpc'],
    sources: [
      sourceOf(TABLE, {
        columns: ['id', 'week', 'weight'],
        means: 'Each row is one visit.',
        method: 'stat',
        place: 'hpc',
        sent: 'table'
      }),
      sourceOf(FIT, { method: 'sha256', place: 'hpc', sent: 'reading' }),
      sourceOf('README.md')
    ],
    ...over
  })

const planned = (plan: Plan, status: 'plan_review' | 'ready' = 'plan_review'): FakePlans => {
  const fake = fakePlans(activeGateway, [backlogTicket({ id: ID, ref: 'P1', status })], { [ID]: [plan] })

  // The plugin's own state of an approved plan that has to be checked again.
  if (plan.status === 'stale') {
    fake.items = fake.items.map(item => ({ ...item, plan: { ...item.plan!, id: plan.id, status: 'approved', version: 1 } }))
    const answer = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) =>
      method.endsWith('plans.get') && fake.plans.get(ID)![0]!.status === 'stale'
        ? { plan: structuredClone(fake.plans.get(ID)![0]), versions: fake.plans.get(ID) }
        : answer(method, params)
    )
  }

  return fake
}

async function open(shows = '&plan=now'): Promise<void> {
  renderProject(undefined, `/folder?id=${PROJECT}&tab=${BACKLOG_TAB}&item=${ID}${shows}`)
  await screen.findByRole('heading', { level: 1, name: 'Count the samples' })
  await settle()
}

const press = async (name: string, inside: HTMLElement = document.body) => {
  await act(async () => void fireEvent.click(within(inside).getByRole('button', { name })))
  await settle()
}

const status = () => screen.getByTestId('athena-plan-status').textContent
const checked = () => screen.getByTestId('athena-plan-checked')
const unchecked = () => screen.getByTestId('athena-plan-unchecked')
const connect = () => within(checked()).queryByRole('button', { name: 'Connect' })

describe('a plan that rests on files of the HPC', () => {
  test('names each with its place, what was read of it and how it is compared', async () => {
    planned(onTheCluster())
    await open()

    expect(screen.getAllByTestId('athena-plan-source').map(({ textContent }) => textContent)).toEqual([
      `${TABLE}HPC, columns readEach row is one visit.Columns: id, week, weight.` +
        'Sent: columns and number of rows, no value.It is large: only its size and time are compared.',
      // One that is not here is a row of its own, also when there is nothing more to say of it.
      `${FIT}HPC, text readSent: its text, in a request that asked what it does.`
    ])
    expect(checked().textContent).toContain(`${PLAN_TEXT.alsoSent}:README.md: its text`)
    expect(unchecked().textContent).toBe('')
    expect(connect()).toBeNull()
  })

  test('names the first columns of a wide table and counts the others', () => {
    const names = Array.from({ length: 1_212 }, (_, at) => `v${at + 1}`)

    expect(PLAN_TEXT.columns(names)).toBe('Columns: v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12 and 1,200 more.')
  })

  test('stays with the models allowed there, and its file in the project does not hold its words', async () => {
    planned(onTheCluster({ places: ['expedition', 'hpc'] }))
    await open()

    expect(checked().textContent).toContain(PLAN_TEXT.keptWith(['expedition', 'hpc']))
    expect(PLAN_TEXT.keptWith(['expedition', 'hpc'])).toContain('data of Expedition and the HPC. Only a model that your')
    expect(screen.getByText(PLAN_TEXT.fileShort('backlog/plans/P1-v1.md', ['expedition', 'hpc']))).toBeTruthy()
    expect(screen.queryByText(PLAN_TEXT.fileOk('backlog/plans/P1-v1.md'))).toBeNull()
  })

  test('names the model that was asked first and did not answer, with what it got', async () => {
    planned(
      planOf({
        asked_before: [
          { model: LUNA.id, sent: [{ path: FIT, what: 'reading' }] },
          { model: 'gone', sent: [] }
        ],
        not_read: [{ place: 'hpc', why: 'no_answer', words: 'the model that may be given what is there did not answer' }]
      })
    )
    await open()

    const [first, second] = screen.getAllByTestId('athena-plan-asked-before').map(({ textContent }) => textContent)

    expect(first).toMatch(/^GPT-6 Luna, .+ was asked first and did not answer\. It got the ticket, names of files and:/)
    expect(first).toContain(`${FIT}: its text, in a request that asked what it does`)
    expect(second).toBe(SENT_TEXT.asked('gone'))
    expect(screen.getByTestId('athena-plan-model').textContent).toBe(PLAN_TEXT.sentTo(TO))
    expect(checked().textContent).toContain(
      'The files on the HPC were not read for this plan: the model that may be given what is there did not answer.'
    )
  })

  test('says when a place has more files than were looked at', () => {
    expect(PLAN_TEXT.notRead({ place: 'hpc', why: 'part', words: 'it has more files than Athena looks at' })).toBe(
      'Not all files on the HPC were looked at for this plan: it has more files than Athena looks at.'
    )
  })
})

describe('Check again', () => {
  test('without the HPC says so with Connect beside it, and the plan is not called ready', async () => {
    const fake = planned(onTheCluster({ status: 'approved' }), 'ready')

    fake.finds = {
      sources: onTheCluster().sources.map(source => (source.place === 'hpc' ? { ...source, state: 'unknown' } : source)),
      status: 'in_review',
      unchecked: [AWAY]
    }
    await open()
    expect(status()).toBe(PLAN_TEXT.approved)

    await press(PLAN_TEXT.check)
    expect(sent(fake, 'plan.check')).toHaveLength(1)
    // It is read aloud: it stands in a part of the page whose changes are said.
    expect(unchecked().getAttribute('role')).toBe('status')
    expect(unchecked().textContent).toContain('The files on the HPC were not checked: it is not connected.')
    expect(status()).toBe(PLAN_TEXT.staleUnchecked)
    expect(checked().textContent).toContain(PLAN_TEXT.unknown)

    await press('Connect', checked())
    expect(connectToHpc).toHaveBeenCalledTimes(1)

    // Connected meanwhile: what is left to do is to check again.
    act(() => connectionIs({ state: 'connected' }))
    expect(connect()).toBeNull()
    expect(unchecked().textContent).toContain(PLAN_TEXT.nowConnected)

    fake.finds = { unchecked: [] }
    await press(PLAN_TEXT.check)
    expect(unchecked().textContent).toBe('')
    expect(status()).toBe(PLAN_TEXT.ready)
  })

  test('an approved plan with a place that did not answer is told apart from one with a changed file', async () => {
    planned(onTheCluster({ status: 'stale', unchecked: [AWAY] }), 'ready')
    await open()
    expect(status()).toBe(PLAN_TEXT.staleUnchecked)
    cleanup()

    planned(
      onTheCluster({ sources: [sourceOf(FIT, { place: 'hpc', state: 'changed' })], status: 'stale', unchecked: [AWAY] }),
      'ready'
    )
    await open()
    expect(status()).toBe(PLAN_TEXT.stale)
  })

  test('Expedition without a key: the way to its settings', async () => {
    tidy.push(setUpElsewhere({ key: { canSave: true, saved: false } }))
    planned(onTheCluster({ unchecked: [{ place: 'expedition', why: 'signed_out', words: 'you are not signed in to it' }] }))
    await open()

    expect(unchecked().textContent).toContain('The files on Expedition were not checked: you are not signed in to it.')
    expect(within(unchecked()).getByRole('button', { name: 'Set up' })).toBeTruthy()
  })

  test('a version that can only be read has no button for it', async () => {
    rowsAre({ F19: 'on', F28: 'on', F39: 'on', F39c: 'off' })
    planned(onTheCluster({ unchecked: [AWAY] }))
    await open()

    expect(unchecked().textContent).toContain('The files on the HPC were not checked')
    expect(within(checked()).queryAllByRole('button')).toEqual([])
  })
})

test('a plan that failed lists what each model got', async () => {
  const fake = fakePlans(activeGateway, [backlogTicket({ id: ID, ref: 'P1' })])

  fake.items = fake.items.map(item => ({
    ...item,
    plan: {
      author: null,
      failed: {
        asked_before: [{ model: LUNA.id, sent: [{ path: TABLE, what: 'table' }] }],
        model: SOL.id,
        sent: [],
        why: 'no_answer',
        words: 'The model did not answer'
      },
      id: null,
      now: null,
      slices: [],
      status: null,
      version: null
    }
  }))
  await open('')

  const said = screen.getByTestId('athena-plan-sent').textContent

  expect(said).toContain(SENT_TEXT.onlyTicket(TO))
  expect(said).toMatch(/GPT-6 Luna.+HPC\/study\/data\/all\.csv: columns and number of rows, no value/)
})

test('before a plan is asked for, the words say where data of the HPC goes', () => {
  for (const words of [SENT_TEXT.plan(TO), SENT_TEXT.planThis(TO), SENT_TEXT.keep(TO)]) {
    expect(words).toContain('goes only to a model that your administrator allowed for it')
  }
})
