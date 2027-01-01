// F39 slice 18: a ticket's job and a slice of a plan on Expedition, as the window shows them. The ticket with its size and
// its Submit, what main refuses, a role that may only read, the workbench's own words, the plan's page, the Compute tab
// with both places in one table, and the Overview. What main does is tested in electron/athena/expedition-project-runs.test.ts.
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { notifyProjectsChanged } from '@/store/live-sync'
import { $startWorkSessionRequest } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { ExpeditionLevel } from '../../../electron/athena/expedition-config'
import type { ProjectRunSubmitResult } from '../../../electron/athena/project-run-types'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $clientConfig } from '../managed/client-config'

import { BACKLOG_TAB, projectPagePath } from './address'
import { backlogTicket, sent } from './backlog-fixture'
import { COMPUTE_TAB } from './compute'
import { EXPEDITION_TEXT } from './expedition-job'
import { setUpElsewhere } from './locations-fixture'
import { planOf, sliceOf } from './plan-fixture'
import { installSliceChats } from './slice-chats'
import { fakeSlices, fileOf } from './slice-fixture'
import { SLICE_TEXT } from './slice-words'
import { fakeAthena, outOfMemory, outThere, PROJECT, renderProject, settle, setUpProject, shownScript } from './work-fixture'


vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))
vi.mock('../folders/folder-gone', () => ({ folderGone: vi.fn(async () => false) }))
vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const { activeGateway } = await import('@/store/gateway')
const TOKEN = '0000000000000007'

let tidy: (() => void)[] = []

const levelIs = (level: ExpeditionLevel) => {
  const now = $clientConfig.get()!

  $clientConfig.set({ ...now, config: { ...now.config, expedition: { level } } })
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = [
    setUpProject(),
    setUpElsewhere(),
    applyFoldersConfig({ F18: 'on', F19: 'on', F20: 'on', F28: 'on', F37: 'on', F39: 'on', F39c: 'on' }),
    installSliceChats()
  ]
  levelIs('full')
  $startWorkSessionRequest.set(null)
})

afterEach(() => {
  cleanup()
  tidy.reverse().forEach(undo => undo())
  vi.clearAllMocks()
})

const button = (name: RegExp | string) => screen.getByRole('button', { name })

const press = async (name: RegExp | string) => {
  await act(async () => void fireEvent.click(button(name)))
  await settle()
}

const openTicket = async (over: Parameters<typeof outThere>[0] = {}, set: (fake: ReturnType<typeof fakeAthena>) => void = () => {}) => {
  const fake = fakeAthena(activeGateway, [outThere(over)])

  set(fake)
  renderProject('w_there')
  await screen.findByRole('heading', { level: 1, name: 'fit.py' })
  await settle()

  return fake
}

describe('a ticket whose job on Expedition stopped', () => {
  test('says what the next one asks for, and Submit hands just that to main', async () => {
    const fake = await openTicket()
    const page = globalThis.document.body.textContent!

    expect(page).toContain('Ran out of memory at 8 GB after 4 min')
    expect(page).toContain('Expedition')
    expect(page).toContain('16 GB, 2 CPUs, no GPU')
    expect(page).toContain('30 minutes')
    // Its values are changed in main's dialog, and a job there has no partition, no node and no Slurm.
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(page).not.toMatch(/Slurm|HPC|node/)
    expect(page).toContain(EXPEDITION_TEXT.confirm)
    expect(screen.queryByRole('button', { name: SLICE_TEXT.editScript })).toBeNull()

    await press(EXPEDITION_TEXT.submit)
    expect(fake.projects.submit).toHaveBeenCalledWith({
      item: 'w_there',
      previous: TOKEN,
      project: PROJECT,
      values: expect.objectContaining({ cpu: 2, memory: 16, timeout: 30 })
    })
    expect(screen.queryByRole('button', { name: EXPEDITION_TEXT.submit })).toBeNull()
  })

  test('with the role’s level at read Submit is off and says why', async () => {
    const fake = await openTicket()

    act(() => levelIs('read'))

    const submit = button(EXPEDITION_TEXT.submit) as HTMLButtonElement

    expect(submit.disabled).toBe(true)
    expect(globalThis.document.getElementById(submit.getAttribute('aria-describedby')!)?.textContent).toBe(EXPEDITION_TEXT.readOnly)
    fireEvent.submit(submit.closest('form')!)
    await settle()
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test.each<[ProjectRunSubmitResult, RegExp, boolean]>([
    [{ failure: 'key_refused', status: 'expedition' }, /Nothing was submitted.*refused your key.*expired/, true],
    [{ failure: 'unreachable', status: 'expedition' }, /Nothing was submitted.*hospital’s network/, false],
    [{ failure: 'not_found', status: 'expedition' }, /Nothing was submitted.*not on Expedition any more/, false],
    [{ status: 'expedition_level' }, /may only read on Expedition/, false],
    [{ status: 'not_confirmed', why: 'declined' }, /did not press Submit in the dialog. Nothing was submitted/, false],
    [{ failure: 'workbench_error', jobId: 'job-9', status: 'not_started' }, /has the job as job-9, but did not start it. Nothing runs/, false],
    [{ status: 'submit_unknown' }, /did not say whether it took the job.*Do not submit it again/, false]
  ])('main’s answer %j is said, with the way to Settings where it helps', async (refusal, words, settings) => {
    const fake = await openTicket()

    fake.projects.submit.mockResolvedValueOnce(refusal)
    await press(EXPEDITION_TEXT.submit)
    expect(screen.getAllByRole('alert').map(({ textContent }) => textContent).join(' ')).toMatch(words)
    expect(screen.queryByRole('button', { name: EXPEDITION_TEXT.settings }) !== null).toBe(settings)

    if (settings) {
      await press(EXPEDITION_TEXT.settings)
      expect($routeRequest.get()?.path).toMatch(/settings/)
    }
  })

  test('the workbench’s own words, and why there is no output, are said to the user', async () => {
    const fake = await openTicket({ fixes: [], happened: { raw: null, words: 'Failed after 4 min' } }, fake => {
      fake.kept = [{ end: { at: '2026-12-30T09:00:00.000Z', exitCode: '', reason: 'The engine was evicted', state: 'FAILED' }, token: TOKEN }]
      fake.projects.log.mockResolvedValue({ status: 'not_kept' })
    })

    expect(globalThis.document.body.textContent).toContain('Expedition says: The engine was evicted')
    await press('Full log')
    expect(fake.projects.log).toHaveBeenCalledWith({ token: TOKEN })
    expect((await screen.findByRole('dialog')).textContent).toContain('its runtime does not keep it')
  })

  test('while nobody knows whether it was created there is no Submit, and the ticket says who is asked', async () => {
    const [run] = outThere().runs

    await openTicket({ ask: null, fixes: [], runs: [{ ...run!, end_state: null, job_id: null, state: 'intended', submitted_at: 1 }] })
    expect(globalThis.document.body.textContent).toContain(EXPEDITION_TEXT.checking)
    expect(screen.queryByRole('button', { name: EXPEDITION_TEXT.submit })).toBeNull()
  })

  test('when Expedition does not let Athena look, the user goes on without the job, and is told why that did not work', async () => {
    const [run] = outThere().runs
    const lost = { ...run!, end_state: null, job_id: null, state: 'unknown' as const, submitted_at: 1 }

    const fake = await openTicket({ ask: null, fixes: [], runs: [lost] }, ({ projects }) =>
      projects.settle.mockResolvedValueOnce({ failure: 'unreachable', status: 'expedition' })
    )

    const page = () => globalThis.document.body.textContent

    expect(page()).toContain(EXPEDITION_TEXT.unknownWhy)
    expect(page()).toContain(`ends in “(athena ${TOKEN})”`)
    expect(page()).not.toMatch(/HPC does not say|your jobs on the HPC/)
    expect(fake.projects.candidates).not.toHaveBeenCalled()
    await press(EXPEDITION_TEXT.goOn)
    expect(fake.projects.settle).toHaveBeenLastCalledWith({ notSubmitted: true, token: TOKEN })
    expect(screen.getByRole('alert').textContent).toMatch(/^Athena could not look for the job, so nothing changed\./)
    await press(EXPEDITION_TEXT.goOn)
    expect(fake.projects.settle).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('a job Athena proposes names the project on Expedition', async () => {
    const [fix] = outThere().fixes

    const fake = await openTicket({
      ask: { id: 'a_1', kind: 'start', minutes: null, options: [{ id: 'start', label: 'Start this job' }, { id: 'done', label: 'Close without starting it' }], question: 'Start fit.py?', state: 'open' },
      fixes: [{ ...fix!, id: 'start', text: 'Fits the first batch.', title: 'Start this job' }],
      happened: null,
      proposal: { folder: null, place: 'expedition', project_name: 'Pipelines', script: 'work/fit.py', token: 'ffff000000000003' },
      runs: []
    })

    const page = globalThis.document.body.textContent!

    expect(page).toContain('Pipelines')
    expect(page).toContain('work/fit.py')
    await press(EXPEDITION_TEXT.submit)
    expect(fake.projects.submit).toHaveBeenCalledWith(expect.objectContaining({ previous: 'ffff000000000003' }))
  })
})

describe('the Compute tab', () => {
  const rows = () =>
    screen.queryAllByTestId('athena-project-job').map(row => [...row.children].map(({ textContent }) => textContent))

  const open = async () => {
    fakeAthena(activeGateway, [outOfMemory(), outThere()])
    renderProject(undefined, projectPagePath(PROJECT, COMPUTE_TAB))
    await settle()
  }

  test('has a job of the HPC and one of Expedition in one table', async () => {
    await open()
    expect(screen.getAllByRole('table')).toHaveLength(1)
    expect(rows()).toEqual([
      ['align.sh', 'HPC', 'Stopped, out of memory', '2 hours, no GPU', 'You choose a fix'],
      ['fit.py', 'Expedition', 'Stopped, out of memory', '30 minutes, no GPU', 'You choose a fix']
    ])
    expect(screen.getByTestId('athena-project-jobs').textContent).toMatch(/HPC connected\. Expedition connected\./)
    act(() => levelIs('read'))
    expect(screen.getByTestId('athena-project-jobs').textContent).toContain('Expedition connected, read only.')
  })
})

describe('the Overview', () => {
  test('offers the fix, and where the role may only read just the ticket', async () => {
    fakeAthena(activeGateway, [outThere()])
    renderProject()
    await settle()

    const fix = () => screen.queryByRole('button', { name: 'Rerun with 16 GB' })

    expect(fix()).toBeTruthy()
    expect(globalThis.document.body.textContent).toContain('16 GB, 2 CPUs, no GPU, 30 minutes')
    act(() => levelIs('read'))
    expect(fix()).toBeNull()
    expect(screen.getAllByRole('button').length).toBeGreaterThan(0)
  })
})

describe('a slice of a plan', () => {
  const ID = 'w_ready'

  const openPlan = async (slice: Parameters<typeof sliceOf>[1]) => {
    const fake = fakeSlices(activeGateway, [backlogTicket({ id: ID, ref: 'P1', status: 'ready' })], {
      [ID]: [planOf({ question: null, slices: [sliceOf(1, { place: 'expedition', worst: { cpus: null, gpus: null, memory_mb: null, minutes: 30 }, ...slice }), sliceOf(2)], status: 'approved' })]
    })

    fake.script = shownScript({
      most: { cpus: 0, gpus: 0, memoryMb: 0, minutes: 30 },
      script: 'work/count.py',
      state: 'ran',
      text: 'print("count")\n',
      values: { arguments: '', cpu: 2, gpu: 0, memory: 8, name: 'Count', runtime: 'python-3.11', timeout: 30 }
    })
    renderProject(undefined, `/folder?id=${PROJECT}&tab=${BACKLOG_TAB}&item=${ID}&plan=now`)
    await screen.findByRole('heading', { level: 1 })
    await settle()

    return fake
  }

  test('without a script there starts in a chat, which is told to the plugin', async () => {
    const fake = await openPlan({ how: 'chat' })

    fake.script = { status: 'chat' }

    await press(SLICE_TEXT.start(1))
    expect(sent(fake, 'slice.start')).toHaveLength(1)
    expect($startWorkSessionRequest.get()).not.toBeNull()
  })

  test('with one there shows it and the plan’s time, and its Submit moves it to its result', async () => {
    const fake = await openPlan({ how: 'job' })

    await press(SLICE_TEXT.start(1))

    const job = within(screen.getByTestId('athena-slice-job'))

    expect(screen.getByTestId('athena-slice-job').textContent).toContain('work/count.py')
    expect(screen.getByTestId('athena-slice-job').textContent).toContain('At most 30 minutes, as the plan says.')
    expect(job.queryByRole('button', { name: SLICE_TEXT.editScript })).toBeNull()
    await press(EXPEDITION_TEXT.submit)
    expect(fake.projects.submit).toHaveBeenCalledWith(expect.objectContaining({ scriptSha256: 'a'.repeat(64), slice: 's_1' }))
    expect(screen.getAllByTestId('athena-slice-state')[0]!.textContent).toBe('Working')

    fake.jobEnds(ID, 'COMPLETED', [fileOf({ path: 'work/weeks.csv', place: 'expedition' })])
    await act(async () => notifyProjectsChanged())
    await settle()

    const result = screen.getByTestId('athena-slice-result').textContent!

    expect(result).toContain('weeks.csv')
    expect(result).toContain('Expedition')
    expect(result).not.toContain('HPC')
    expect(button('Looks right, continue')).toBeTruthy()
  })

  test('with the role’s level at read its Submit is off', async () => {
    await openPlan({ how: 'job' })
    await press(SLICE_TEXT.start(1))
    act(() => levelIs('read'))
    expect((button(EXPEDITION_TEXT.submit) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('athena-slice-job').textContent).toContain(EXPEDITION_TEXT.readOnly)
  })
})
