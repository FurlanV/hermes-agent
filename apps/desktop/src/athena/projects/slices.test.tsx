// F39 slice 11: a plan runs slice by slice, as the window shows it. Start and what it needs, the job with its script, the
// result beside the test, the user's word, the three choices, Stop, the switch, the chat of a slice, the second fix on a
// ticket, the pause, and all of it while row F39c is off. What the plugin lets through is tested in athena
// (test_projects_slices.py), what main sends in electron/athena/project-slices.test.ts.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { announceNewSessionDraftKey, rotateFreshDraftKey, takeSessionDraft } from '@/store/composer'
import { notifyProjectsChanged } from '@/store/live-sync'
import { $projects, $startWorkSessionRequest } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { $selectedStoredSessionId, $sessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import { makeSessionInfo } from '@/test/session-info'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, projectPagePath } from './address'
import { backlogTicket, sent } from './backlog-fixture'
import { fakeBring, forgetBrought, resultsOf } from './bring-fixture'
import { planOf, sliceOf } from './plan-fixture'
import { NO_WORST, type Plan } from './plan-store'
import { PLAN_TEXT } from './plan-words'
import { $sliceDraft, installSliceChats } from './slice-chats'
import { doneOf, type FakeSlices, fakeSlices, fileOf } from './slice-fixture'
import { PAUSE_TEXT, SLICE_TEXT } from './slice-words'
import { $talk } from './talk'
import { TICKET_TEXT } from './words'
import { connectionIs, NEW_TOKEN, outOfMemory, PROJECT, renderProject, settle, setUpProject, shownScript, ticket } from './work-fixture'
import type { WorkItem } from './work-types'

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

const ON = { F19: 'on', F20: 'on', F39: 'on', F39c: 'on', F39f: 'on' } as const
const ID = 'w_ready'
const TITLE = 'Count the samples'
const SHA = 'a'.repeat(64)

let restore = () => {}

let tidy = () => {}

let off = () => {}
let fake: FakeSlices

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
  $startWorkSessionRequest.set(null)
  off = installSliceChats()
})

afterEach(() => {
  cleanup()
  off()
  restore()
  tidy()
  forgetBrought()
  $sliceDraft.set(null)
  $talk.set(null)
  $sessions.set([])
  $selectedStoredSessionId.set(null)
  announceNewSessionDraftKey(null)
  vi.clearAllMocks()
})

const rowsAre = (rows: Parameters<typeof applyFoldersConfig>[0]) => {
  restore()
  restore = applyFoldersConfig(rows)
}

const button = (name: RegExp | string) => screen.getByRole('button', { name })
const noButton = (name: RegExp | string) => expect(screen.queryByRole('button', { name })).toBeNull()

const press = async (name: RegExp | string) => {
  const target = button(name)

  target.focus()
  await act(async () => void fireEvent.click(target))
  await settle()
}

const it = (over: Partial<WorkItem> = {}): WorkItem => backlogTicket({ id: ID, ref: 'P1', ...over })

/** The ticket with an approved plan of two slices, or the given one. */
const planned = (plan: Partial<Plan> = {}, item: Partial<WorkItem> = {}): FakeSlices =>
  (fake = fakeSlices(
    activeGateway,
    [it({ status: plan.status === 'in_review' ? 'plan_review' : 'ready', ...item })],
    { [ID]: [planOf({ question: null, status: 'approved', ...plan })] }
  ))

const openAt = async (search: string) => {
  renderProject(undefined, `/folder?id=${PROJECT}&tab=${BACKLOG_TAB}&item=${ID}${search}`)
  await screen.findByRole('heading', { level: 1 })
  await settle()
}

const openPlan = () => openAt('&plan=now')

const changed = async (change: () => void) => {
  change()
  await act(async () => notifyProjectsChanged())
  await settle()
}

const status = () => screen.getByTestId('athena-plan-status').textContent
const states = () => screen.getAllByTestId('athena-slice-state').map(({ textContent }) => textContent)
const started = () => sent(fake, 'slice.start')
const job = () => within(screen.getByTestId('athena-slice-job'))
const result = () => within(screen.getByTestId('athena-slice-result'))
const submitted = () => fake.projects.submit.mock.calls.map(([request]) => request)
const startLabel = SLICE_TEXT.start(1)

/** Slice 1 has its job. */
const running = async () => {
  await openPlan()
  await press(startLabel)
  await press(TICKET_TEXT.submit)
}

describe('what main hears of an approval', () => {
  const hash = 'b'.repeat(64)
  const slices = [sliceOf(1, { script_sha256: hash }), sliceOf(2, { worst: { ...NO_WORST, minutes: 30 } }), sliceOf(3, { place: 'laptop' })]
  const told = () => fake.projects.approveSlices.mock.calls.map(([ask]) => ask)

  const all = {
    item: ID,
    plan: 'p_1',
    project: PROJECT,
    slices: [
      { most: { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 }, sha256: hash, slice: 's_1' },
      { most: { cpus: 0, gpus: 0, memoryMb: 0, minutes: 30 }, sha256: null, slice: 's_2' }
    ]
  }

  test('Approve tells it each script and worst case on the screen, before the plugin is asked', async () => {
    planned({ slices, status: 'in_review' })
    await openPlan()

    let before = -1

    fake.projects.approveSlices.mockImplementationOnce(async () => {
      before = sent(fake, 'plan.approve').length

      return { approved: [], status: 'ok' }
    })
    await press(PLAN_TEXT.approve)
    expect(told()).toEqual([all])
    expect(before).toBe(0)
    expect(sent(fake, 'plan.approve')).toHaveLength(1)
  })

  test('so does a Start that approves, and no other Start', async () => {
    planned({ slices, status: 'in_review' })
    await openPlan()
    await press(startLabel)
    expect(told()).toEqual([all])
    cleanup()

    planned({ slices })
    await openPlan()
    await press(startLabel)
    expect(started()).toHaveLength(1)
    expect(told()).toEqual([])
  })

  test('an approval that main cannot keep stops nothing', async () => {
    planned({ slices, status: 'in_review' })
    fake.projects.approveSlices.mockRejectedValue(new Error('locked'))
    await openPlan()
    await press(PLAN_TEXT.approve)
    expect(status()).toBe(PLAN_TEXT.approved)
  })

  test('a script it cannot confirm is open, with words that say so, and Submit names what was shown', async () => {
    planned()
    fake.script = shownScript({ state: 'unconfirmed' })
    await openPlan()
    await press(startLabel)
    expect(job().getByText(/Athena could not confirm that you approved this script/)).toBeTruthy()
    expect(job().queryByText(SLICE_TEXT.asIs)).toBeNull()
    expect(job().getByRole('group', { name: SLICE_TEXT.script }).textContent).toContain('Rscript count.R --year 2023')
    await press(TICKET_TEXT.submit)
    expect(submitted()).toEqual([expect.objectContaining({ scriptSha256: SHA })])
  })
})

describe('Start', () => {
  test('shows the script the user approved and at most the worst case, and Submit sends just that', async () => {
    planned()
    await openPlan()
    expect(status()).toBe(PLAN_TEXT.approved)
    expect(states()).toEqual(['Not started', 'Not started'])

    await press(startLabel)
    // Main is asked before anything starts.
    expect(fake.projects.sliceScript.mock.calls[0]![0]).toEqual({ item: ID, project: PROJECT, slice: 's_1' })
    expect(started()).toEqual([{ hash: 'hash of 1', plan_id: 'p_1', position: 1, rev: expect.any(Number) }])
    expect(submitted()).toEqual([])
    expect(status()).toBe('The job of slice 1 waits for your Submit.')
    expect(states()).toEqual(['Waits for your Submit', 'Not started'])
    expect(job().getByText(SLICE_TEXT.asIs)).toBeTruthy()
    expect(job().queryByTestId('athena-script-lines')).toBeNull()
    expect(job().getByText(/^At most 4 CPUs, 16G of memory, 02:00:00 and no GPU/)).toBeTruthy()
    expect((job().getByRole('textbox', { name: /^Memory/ }) as HTMLInputElement).value).toBe('16G')

    await press('Show the whole script')
    expect(job().getByRole('group', { name: SLICE_TEXT.script }).textContent).toContain('Rscript count.R --year 2023')

    await press(TICKET_TEXT.submit)
    expect(submitted()).toEqual([
      { item: ID, project: PROJECT, scriptSha256: SHA, slice: 's_1', values: expect.objectContaining({ cpus_per_task: 4, memory: '16G' }) }
    ])
    expect(status()).toBe('Working on slice 1 of 2.')
    expect(states()).toEqual(['Working', 'Not started'])
    noButton(TICKET_TEXT.submit)
  })

  test('says that Slurm will not read the lines of another scheduler, where the script has some', async () => {
    planned()
    expect(fake.script.status).toBe('ok')
    fake.script = { ...fake.script, text: '#!/bin/bash\n#PBS -l nodes=4\n./count.sh\n' } as typeof fake.script
    await openPlan()
    await press(startLabel)
    expect(job().getByTestId('athena-script-lines').textContent).toBe(SLICE_TEXT.linesIgnored)
  })

  test('says when Slurm reads an option that Athena takes for a note', async () => {
    planned()
    fake.script = { ...fake.script, text: '#!/bin/bash\n#SBATCH-old --nodes=4\n./count.sh\n' } as typeof fake.script
    await openPlan()
    await press(startLabel)
    expect(job().getByTestId('athena-script-joined').textContent).toBe(SLICE_TEXT.linesRead)
    expect(job().queryByTestId('athena-script-lines')).toBeNull()
  })

  test('is the approval of a plan that waits for one, and an approval alone stays there', async () => {
    planned({ status: 'in_review' })
    await openPlan()
    expect(button(PLAN_TEXT.approve)).toBeTruthy()
    await press(startLabel)
    expect(started()).toHaveLength(1)
    expect(sent(fake, 'plan.approve')).toEqual([])
    expect(status()).toBe('The job of slice 1 waits for your Submit.')
  })

  test('is off while the plan cannot be approved', async () => {
    planned({ blocks: ['Slice 2: It has no worst case.'], status: 'in_review' })
    await openPlan()
    expect((button(startLabel) as HTMLButtonElement).disabled).toBe(true)
  })

  test('without a connection nothing starts, and Connect is there', async () => {
    planned()
    fake.script = { reason: 'not_signed_in', status: 'not_connected' }
    connectionIs({ state: 'not_connected' })
    await openPlan()
    await press(startLabel)
    expect(screen.getByRole('alert').textContent).toContain('The HPC is not connected, so nothing was started.')
    expect(button(TICKET_TEXT.connect)).toBeTruthy()
    expect(started()).toEqual([])
    expect(states()).toEqual(['Not started', 'Not started'])
  })

  test.each([
    [{ problem: 'gone', script: 'count.sh', status: 'slice_script' }, /count\.sh is not there any more/],
    [{ problem: 'other', script: 'count.sh', status: 'slice_script' }, /another file named count\.sh/],
    [{ status: 'no_folder' }, /You have not let Athena work where this slice’s script is/],
    [{ status: 'paused' }, /You paused Athena’s access to the HPC/]
  ] as const)('main says why the script cannot be sent: %o', async (script, words) => {
    planned()
    fake.script = script
    await openPlan()
    await press(startLabel)
    expect(screen.getByRole('alert').textContent).toMatch(words)
    expect(screen.getByRole('alert').textContent).toMatch(/othing was started/)
    expect(started()).toEqual([])
  })

  test('a file of the plan changed: nothing starts, and the plan is to be looked at again', async () => {
    planned()
    fake.changes = 1
    await openPlan()
    await press(startLabel)
    expect(screen.getByText(/^A file of this plan changed, so nothing was started\./)).toBeTruthy()
    expect(screen.getByText(/It has 12 more lines/)).toBeTruthy()
    expect(button(PLAN_TEXT.approve)).toBeTruthy()
    expect(screen.queryByTestId('athena-slice-job')).toBeNull()
  })

  test('what the plugin refuses is said in its words, such as a slice that runs already', async () => {
    planned()
    fake.refuses = 'not_allowed: Already running since 09:12: slice 1, One site, one year.'
    await openPlan()
    await press(startLabel)
    expect(screen.getByRole('alert').textContent).toBe('Already running since 09:12: slice 1, One site, one year.')
  })

  test('from the Backlog tab it starts the approved version and opens its page', async () => {
    planned()
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await screen.findByTestId('athena-backlog')
    await settle()
    await press(`${startLabel}: ${TITLE}`)
    expect(started()).toEqual([{ hash: 'hash of 1', plan_id: 'p_1', position: 1, rev: expect.any(Number) }])
    expect(new URLSearchParams(screen.getByTestId('address').textContent!).get('plan')).toBe('now')
    expect(screen.getByTestId('athena-slice-job')).toBeTruthy()
  })

  test('from the Backlog tab a refusal stays in the row', async () => {
    planned()
    fake.script = { reason: 'not_signed_in', status: 'not_connected' }
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await screen.findByTestId('athena-backlog')
    await settle()
    await press(`${startLabel}: ${TITLE}`)
    expect(screen.getByRole('alert').textContent).toContain('nothing was started')
    expect(started()).toEqual([])
  })
})

describe('the job of a slice', () => {
  const ready = async () => {
    planned()
    await openPlan()
    await press(startLabel)
  }

  test('more than the plan is told first, and sent only by another press', async () => {
    await ready()

    fake.projects.submit.mockResolvedValueOnce({
      most: { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 },
      over: ['memory'],
      status: 'over_plan'
    })
    fireEvent.change(job().getByRole('textbox', { name: /^Memory/ }), { target: { value: '64G' } })
    await press(TICKET_TEXT.submit)
    expect(submitted()[0]).not.toHaveProperty('above')
    expect(job().getByRole('alert').textContent).toContain('This is more memory than the worst case in the plan (memory: 16G')

    // Another number is another question.
    fireEvent.change(job().getByRole('textbox', { name: /^Memory/ }), { target: { value: '65G' } })
    expect(job().queryByRole('alert')).toBeNull()

    fake.projects.submit.mockResolvedValueOnce({
      most: { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 },
      over: ['memory'],
      status: 'over_plan'
    })
    await press(TICKET_TEXT.submit)
    expect(submitted()[1]).not.toHaveProperty('above')
    await press(SLICE_TEXT.above)
    expect(submitted()[2]).toMatchObject({ above: true, values: { memory: '65G' } })
    expect(status()).toBe('Working on slice 1 of 2.')
  })

  test('a script and numbers that both changed are each told once, and then it is sent', async () => {
    await ready()

    const NEW = 'b'.repeat(64)
    const most = { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 }

    // Main's own order: the numbers first, then the script.
    fake.projects.submit.mockImplementation(async request =>
      request.above !== true
        ? { most, over: ['memory'], status: 'over_plan' }
        : request.scriptSha256 !== NEW
          ? { script: '/hpf/x/count.sh', sha256: NEW, status: 'script_changed' }
          : { jobId: '4711', status: 'submitted', token: NEW_TOKEN }
    )
    fireEvent.change(job().getByRole('textbox', { name: /^Memory/ }), { target: { value: '64G' } })
    fake.script = shownScript({ sha256: NEW, state: 'changed', text: 'echo changed\n' })
    await press(TICKET_TEXT.submit)
    await press(SLICE_TEXT.above)
    // The new script is there to read, and the numbers the user typed are still there.
    expect(job().getByRole('group', { name: SLICE_TEXT.script }).textContent).toBe('echo changed\n')
    expect((job().getByRole('textbox', { name: /^Memory/ }) as HTMLInputElement).value).toBe('64G')
    await press(TICKET_TEXT.submitChanged)
    expect(submitted()).toHaveLength(3)
    expect(submitted()[2]).toMatchObject({ above: true, scriptSha256: NEW, values: { memory: '64G' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('a script that changed since the approval is told and shown before the Submit', async () => {
    planned()
    fake.script = shownScript({ sha256: 'b'.repeat(64), state: 'changed', text: 'echo changed\n' })
    await openPlan()
    await press(startLabel)
    expect(job().getByText(SLICE_TEXT.changedScript)).toBeTruthy()
    expect(job().getByRole('group', { name: SLICE_TEXT.script }).textContent).toBe('echo changed\n')
    await press(TICKET_TEXT.submit)
    expect(submitted()[0]).toMatchObject({ scriptSha256: 'b'.repeat(64) })
  })

  test('one that is on this computer says where Submit copies it', async () => {
    planned()
    fake.script = shownScript({ copiesTo: '/hpf/projects/lab/cohort' })
    await openPlan()
    await press(startLabel)
    expect(job().getByText('It is on this computer. Submit copies it to /hpf/projects/lab/cohort on the HPC first.')).toBeTruthy()
  })

  test('what the cluster refuses leaves the form, and Stop', async () => {
    await ready()
    fake.projects.submit.mockResolvedValueOnce({ exit_code: 1, message: 'Invalid qos', status: 'submit_failed' })
    await press(TICKET_TEXT.submit)
    expect(job().getByRole('alert').textContent).toContain('Slurm did not take the job: Invalid qos')
    await press(SLICE_TEXT.stop)
    // There is no job to cancel, and so no question.
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    expect(sent(fake, 'slice.stop')).toEqual([{ rev: expect.any(Number), slice_id: 's_1' }])
    expect(status()).toBe('You stopped slice 1.')
  })
})

describe('the result', () => {
  const ended = async (files = [fileOf(), fileOf({ lines: null, name: 'big.bam', path: '/hpf/x/big.bam', size: 9_000_000 })]) => {
    planned()
    await running()
    await changed(() => fake.jobEnds(ID, 'COMPLETED', files))
  }

  test('stands beside the test, with small files whole and where they are', async () => {
    await ended()
    expect(status()).toBe('Slice 1 needs your check.')
    expect(states()).toEqual(['Ready for your check', 'Not started'])

    const [small, big] = screen.getAllByTestId('athena-made-file')

    expect(fake.projects.sliceResult.mock.calls).toEqual([[{ name: 'weeks.csv', token: NEW_TOKEN }]])
    expect(small!.textContent).toContain('HPC')
    expect(small!.textContent).toContain('2 KB, 53 lines')
    expect(within(small!).getByRole('group', { name: 'What is in weeks.csv' }).textContent).toBe('week,visits\n1,12\n')
    expect(big!.textContent).toContain(SLICE_TEXT.tooLarge)
    expect(result().getByRole('heading', { name: SLICE_TEXT.test })).toBeTruthy()
    expect(result().getByText('The sum is the number you know')).toBeTruthy()
    expect(result().getByTestId('athena-changed-files').textContent).toContain('plots/draft.txt')
  })

  test('a file that is not there, one from before, and one main cannot show say so', async () => {
    planned()
    await running()
    fake.projects.sliceResult.mockResolvedValue({ status: 'not_shown' })
    await changed(() =>
      fake.jobEnds(ID, 'COMPLETED', [fileOf({ lines: null, path: null, size: null }), fileOf({ name: 'old.csv', old: true }), fileOf({ name: 'x.csv' })])
    )
    expect(screen.getAllByTestId('athena-made-file').map(({ textContent }) => textContent)).toEqual([
      `weeks.csvHPC${SLICE_TEXT.gone}`,
      expect.stringContaining(SLICE_TEXT.old),
      expect.stringContaining('Athena cannot show it now.')
    ])
  })

  test('one that did not come to this computer by itself says why, also one in no folder of the project', async () => {
    rowsAre({ ...ON, F39e: 'on' })
    planned()
    const bring = fakeBring()
    bring.results.runs = [
      { ...resultsOf('l_1', [{ path: 'weeks.csv', size: 2048, wait: 'exists' }, { path: 'big.bam', size: 9, wait: null }]), token: NEW_TOKEN },
      { ...resultsOf('', [{ path: '/elsewhere/fit.csv', size: null, wait: 'no_place' }]), token: NEW_TOKEN }
    ]
    Object.assign((window as unknown as { athenaDesktop: { projects: object } }).athenaDesktop.projects, bring.main)
    await running()
    await changed(() =>
      fake.jobEnds(ID, 'COMPLETED', [
        fileOf(),
        fileOf({ lines: null, name: 'big.bam', path: '/hpf/projects/lab/cohort/big.bam', size: 9_000_000 }),
        fileOf({ lines: null, name: '/elsewhere/fit.csv', path: null, size: null })
      ])
    )

    const [weeks, bam, away] = screen.getAllByTestId('athena-made-file').map(({ textContent }) => textContent)

    expect(weeks).toContain('Not copied here: another file has its name.')
    expect(bam).not.toContain('Not copied here')
    expect(away).toContain('Not copied here: it is in no folder of this project.')
  })

  test('slice 2 cannot start before “Looks right, continue”, and then waits for its own start', async () => {
    await ended()
    noButton(SLICE_TEXT.start(2))
    await press(SLICE_TEXT.check)
    expect(sent(fake, 'slice.check')).toEqual([{ passed: true, rev: expect.any(Number), slice_id: 's_1' }])
    expect(status()).toBe('Slice 1 of 2 is done. Slice 2 has not started.')
    expect(states()).toEqual(['Done', 'Not started'])
    expect(button(SLICE_TEXT.start(2))).toBeTruthy()
    expect(started()).toHaveLength(1)
    // The answer took its button away: the focus is where the new state is.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
    expect(button(/^Undo/)).toBeTruthy()
  })

  test('it does not work: three choices, and nothing goes on by itself', async () => {
    await ended()
    await press(SLICE_TEXT.no)
    expect(status()).toBe('Slice 1 did not work.')
    expect(states()).toEqual(['Did not work', 'Not started'])

    const choices = within(screen.getByTestId('athena-slice-choices'))

    expect(choices.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      SLICE_TEXT.rerun,
      SLICE_TEXT.changePlan,
      SLICE_TEXT.end
    ])
    noButton(SLICE_TEXT.start(2))

    // To the field where the change is said.
    fake.model = true
    await changed(() => {})
    await press(SLICE_TEXT.changePlan)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: PLAN_TEXT.changeLabel }))

    await press(SLICE_TEXT.end)
    expect(sent(fake, 'slice.end')).toHaveLength(1)
    expect(fake.items[0]!.status).toBe('todo')
    noButton(SLICE_TEXT.end)
  })

  test('run it again starts the slice anew, with the script of its last job', async () => {
    await ended()
    await press(SLICE_TEXT.no)
    fake.script = shownScript({ state: 'ran' })
    await press(SLICE_TEXT.rerun)
    expect(started()).toHaveLength(2)
    expect(fake.projects.sliceScript.mock.lastCall![0]).toEqual({ item: ID, previous: NEW_TOKEN, project: PROJECT })
    expect(job().getByText(SLICE_TEXT.asRan)).toBeTruthy()
  })

  test('a script Athena changed after that is offered there, with what changed', async () => {
    await ended()
    await press(SLICE_TEXT.no)
    fake.items[0] = {
      ...fake.items[0]!,
      offer: { chat: null, created_at: 1, id: 'f_1', previous: NEW_TOKEN, reason: 'Counts each once.', script: '/hpf/b.sh', slice_id: 's_1' }
    }
    fake.script = shownScript({ before: 'count\n', script: '/hpf/b.sh', sha256: 'c'.repeat(64), state: 'new', text: 'count once\n' })
    await changed(() => {})
    expect(job().getByTestId('athena-script-changes').textContent).toContain('Added: count once')
    await press(TICKET_TEXT.submit)
    expect(started()).toHaveLength(2)
    expect(submitted()[1]).toMatchObject({ offer: 'f_1', previous: NEW_TOKEN, scriptSha256: 'c'.repeat(64) })
  })

  test('the last slice is done by the user’s word', async () => {
    planned({ slices: [sliceOf(1, { status: 'passed', work: doneOf({ ended_at: 1, files: [fileOf()], judged_by: 'user' }) }), sliceOf(2)] })
    await openPlan()
    await press(SLICE_TEXT.start(2))
    await press(TICKET_TEXT.submit)
    await changed(() => fake.jobEnds(ID))
    noButton(SLICE_TEXT.check)
    await press(SLICE_TEXT.checkLast)
    expect(status()).toBe('All 2 slices done.')
    noButton(SLICE_TEXT.stop)

    // The results of the slices before are still there.
    await press(/^See the result of slice 1/)
    expect(result().getByRole('heading', { name: SLICE_TEXT.result(1) })).toBeTruthy()
  })

  test('what code found is told, and the user can say otherwise until the next slice starts', async () => {
    planned({
      slices: [
        sliceOf(1, { status: 'passed', work: doneOf({ ended_at: 1, files: [fileOf()], judged_by: 'code', run: { job_id: '1', state: 'ended', token: NEW_TOKEN } }) }),
        sliceOf(2)
      ],
      stops: false
    })
    fake.says = { holds: true, words: 'weeks.csv has 53 lines.' }
    await openPlan()
    expect(states()[0]).toBe('Done, checked by Athena')
    expect(result().getByText(/^Athena compared: weeks\.csv has 53 lines\. That holds\./)).toBeTruthy()
    noButton(SLICE_TEXT.check)
    await press(SLICE_TEXT.no)
    expect(sent(fake, 'slice.check')).toEqual([{ passed: false, rev: expect.any(Number), slice_id: 's_1' }])
  })
})

describe('a job that stopped', () => {
  const stopped = async () => {
    planned()
    await running()
    await changed(() => fake.jobEnds(ID, 'OUT_OF_MEMORY'))
  }

  test('has the fixes of code: a Submit starts the slice again and sends that job', async () => {
    await stopped()
    expect(states()[0]).toBe('Its job stopped')
    expect(job().getByRole('radio', { name: 'More memory' })).toBeTruthy()
    await press(TICKET_TEXT.submit)
    expect(started()).toHaveLength(2)
    expect(submitted()[1]).toEqual({ item: ID, previous: NEW_TOKEN, project: PROJECT, values: expect.objectContaining({ memory: '8G' }) })
    expect(states()[0]).toBe('Working')
  })

  test('when the start is refused no job is sent, and the form stays', async () => {
    await stopped()
    fake.changes = 2
    await press(TICKET_TEXT.submit)
    expect(submitted()).toHaveLength(1)
    expect(screen.getAllByRole('alert').some(({ textContent }) => /^2 files of this plan changed/.test(textContent!))).toBe(true)
  })

  test('on its ticket the way is to the plan, not a Submit past it', async () => {
    await stopped()
    cleanup()
    await openAt('')
    noButton(TICKET_TEXT.submit)
    expect(screen.getByTestId('athena-ticket-plan').textContent).toContain('The job of slice 1 stopped: One site, one year. What now?')
    await press(`${PLAN_TEXT.review}: ${TITLE}`)
    expect(screen.getByTestId('athena-slice-job')).toBeTruthy()
  })
})

describe('Stop', () => {
  test('cancels the job after a question, and then stops the slice', async () => {
    planned()
    await running()
    await press(SLICE_TEXT.stop)
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent).toContain(SLICE_TEXT.stopJob)
    await press(SLICE_TEXT.stopConfirm)
    expect(fake.projects.cancel.mock.calls).toEqual([[{ token: NEW_TOKEN }]])
    expect(sent(fake, 'slice.stop')).toEqual([{ job_cancelled: true, rev: expect.any(Number), slice_id: 's_1' }])
  })

  test('a job that could not be cancelled stops nothing', async () => {
    planned()
    fake.projects.cancel.mockResolvedValue({ reason: 'not_signed_in', status: 'not_connected' })
    await running()
    await press(SLICE_TEXT.stop)
    await press(SLICE_TEXT.stopConfirm)
    expect(screen.getByRole('dialog').textContent).toContain('the job was not cancelled')
    expect(sent(fake, 'slice.stop')).toEqual([])
  })

  test('what passed before stays, with its result', async () => {
    planned({
      slices: [sliceOf(1, { status: 'passed', work: doneOf({ ended_at: 1, files: [], judged_by: 'user' }) }), sliceOf(2, { status: 'starting', work: doneOf() })]
    }, { status: 'working' })
    await openPlan()
    await press(SLICE_TEXT.stop)
    expect(states()).toEqual(['Done', 'Stopped'])
    expect(status()).toBe('You stopped slice 2. The slice before it stays done.')
    expect(screen.getByTestId('athena-slice-choices')).toBeTruthy()
  })
})

test('the switch says what Athena does by itself once it is off', async () => {
  planned()
  await openPlan()

  const box = screen.getByRole('checkbox', { name: SLICE_TEXT.stops })

  expect(box.getAttribute('aria-checked')).toBe('true')
  await act(async () => void fireEvent.click(box))
  await settle()
  expect(sent(fake, 'slice.pace')).toEqual([{ item_id: ID, rev: expect.any(Number), stops: false }])
  expect(box.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText(SLICE_TEXT.judgeOff)).toBeTruthy()
})

describe('a slice Athena does in a chat', () => {
  const here = (over: Partial<Plan> = {}) => planned({ slices: [sliceOf(1, { place: 'laptop' }), sliceOf(2)], ...over })

  /** What hermes does with the request, and the first message. */
  const send = (chat: string) =>
    act(async () => {
      $sessions.set([makeSessionInfo({ cwd: $projects.get()[0]!.primary_path!, id: chat, message_count: 1, title: '' })])
      announceNewSessionDraftKey(chat)
      $selectedStoredSessionId.set(chat)
    })

  test('Start opens a chat with the task to send, and the plugin is told which chat it is', async () => {
    here()
    await openPlan()
    await press(startLabel)
    // Nothing of the cluster is needed.
    expect(fake.projects.sliceScript).not.toHaveBeenCalled()
    expect($startWorkSessionRequest.get()).toMatchObject({ draft: 'Do slice 1 of the plan: One site, one year' })
    await act(async () => void rotateFreshDraftKey())
    expect(sent(fake, 'slice.link')).toEqual([])
    await send('new-1')
    expect(sent(fake, 'slice.link')).toEqual([{ session_id: 'new-1', slice_id: 's_1' }])
    await settle()
    await changed(() => {})
    expect(states()[0]).toBe('Working')
    expect(screen.getByTestId('athena-slice-at-work').textContent).toContain(SLICE_TEXT.inChat)

    await press(SLICE_TEXT.openChat)
    expect($routeRequest.get()?.path).toContain('new-1')

    await press(SLICE_TEXT.ready)
    expect(sent(fake, 'slice.ready')).toHaveLength(1)
    expect(result().getByRole('group', { name: 'What is in weeks.csv' })).toBeTruthy()
    expect(screen.getByTestId('athena-made-file').textContent).toContain('This computer')
    // It is on this computer: main is not asked.
    expect(fake.projects.sliceResult).not.toHaveBeenCalled()
  })

  test.each([
    ['the plan', { places: ['hpc' as const] }, {}],
    ['the ticket', {}, { places: ['expedition' as const] }],
    ['a ticket of an older plugin', {}, { places: undefined }]
  ])('the new chat is on the usual model: it gets no title when %s may hold data', async (_what, plan, item) => {
    planned({ ...plan, slices: [sliceOf(1, { how: 'chat', place: 'laptop', script: null, title: 'Herons and otters' }), sliceOf(2)] }, item)
    await openPlan()
    await press(startLabel)
    expect($startWorkSessionRequest.get()).toMatchObject({ draft: 'Do slice 1 of the plan.' })
    $startWorkSessionRequest.set(null)
    await press(SLICE_TEXT.openChat)
    expect($startWorkSessionRequest.get()).toMatchObject({ draft: 'Do slice 1 of the plan.' })
  })

  test('nor does the chat that changes the script of a slice', async () => {
    planned({ places: ['hpc'], slices: [sliceOf(1, { title: 'Herons and otters' }), sliceOf(2)] })
    await openPlan()
    await press(startLabel)
    await press(SLICE_TEXT.editScript)
    expect($startWorkSessionRequest.get()?.draft).toMatch(/^Write a changed job script for slice 1 of the plan, as a new file/)
  })

  test('another chat that the user opens meanwhile is not the slice’s', async () => {
    here()
    await openPlan()
    await press(startLabel)
    await act(async () => void rotateFreshDraftKey())
    await act(async () => $selectedStoredSessionId.set('old-1'))
    expect(sent(fake, 'slice.link')).toEqual([])
  })

  test('a slice on the HPC without a script is a chat’s too, once the HPC is connected', async () => {
    planned({ slices: [sliceOf(1, { how: 'chat', script: null }), sliceOf(2)] })
    fake.script = { status: 'chat' }
    await openPlan()
    await press(startLabel)
    expect(fake.projects.sliceScript).toHaveBeenCalled()
    expect($startWorkSessionRequest.get()?.draft).toContain('Do slice 1 of the plan')
    expect(status()).toBe('Working on slice 1 of 2.')
    noButton(SLICE_TEXT.ready)
  })
})

describe('the script Athena changed, on a ticket whose job stopped', () => {
  const offered = (): WorkItem =>
    outOfMemory({
      offer: {
        chat: null,
        created_at: 1,
        id: 'f_1',
        previous: '0000000000000001',
        reason: 'Reads one site at a time.',
        script: '/hpf/projects/lab/cohort/align-2.sh',
        slice_id: null
      }
    })

  const setUp = (item: WorkItem) => {
    fake = fakeSlices(activeGateway, [item], {})
    fake.script = shownScript({
      before: '#!/bin/bash\n#SBATCH --mem=1G\n./align.sh all\n',
      most: undefined,
      script: '/hpf/projects/lab/cohort/align-2.sh',
      sha256: 'c'.repeat(64),
      state: 'new',
      text: '#!/bin/bash\n#SBATCH --mem=1G\n./align.sh one\n'
    })
    renderProject(item.id)

    return settle()
  }

  test('is the second fix: the changed lines are shown before Submit, and that script is sent', async () => {
    await setUp(offered())
    expect(screen.getByText('Two ways to fix it')).toBeTruthy()
    expect(fake.projects.sliceScript).not.toHaveBeenCalled()
    await act(async () => void fireEvent.click(screen.getByRole('radio', { name: SLICE_TEXT.proposed })))
    await settle()
    expect(fake.projects.sliceScript.mock.calls).toEqual([
      [{ item: 'w_memory', offer: 'f_1', previous: '0000000000000001', project: PROJECT }]
    ])

    const lines = [...screen.getByTestId('athena-script-changes').querySelectorAll('[data-line]')]

    // In words and signs, not only in colour.
    expect(lines.map(({ textContent }) => textContent)).toEqual([
      ' #!/bin/bash',
      ' #SBATCH --mem=1G',
      '−Removed: ./align.sh all',
      '+Added: ./align.sh one'
    ])

    await press(TICKET_TEXT.submit)
    expect(submitted()).toEqual([
      expect.objectContaining({ offer: 'f_1', previous: '0000000000000001', scriptSha256: 'c'.repeat(64) })
    ])
  })

  test('the first fix sends the script that ran, and names no other', async () => {
    await setUp(offered())
    await press(TICKET_TEXT.submit)
    expect(submitted()[0]).not.toHaveProperty('offer')
    expect(submitted()[0]).not.toHaveProperty('scriptSha256')
  })

  test('Edit script opens the ticket’s chat with what to ask', async () => {
    await setUp(outOfMemory())
    await press(SLICE_TEXT.editScript)
    expect($startWorkSessionRequest.get()?.draft).toMatch(/^The job of the ticket “.+” stopped: .+ Write a changed job script as a new file/)
    cleanup()

    // A new chat is on the usual model, which may not be given what the ticket says.
    await setUp(outOfMemory({ places: ['hpc'], title: 'Herons and otters' }))
    await press(SLICE_TEXT.editScript)
    expect($startWorkSessionRequest.get()?.draft).toMatch(/^The job of this ticket stopped\. Write a changed job script as a new file/)
    cleanup()

    await setUp(outOfMemory({ talk: { name: null, session_id: 'talk-1' } }))
    await press(SLICE_TEXT.editScript)
    expect($routeRequest.get()?.path).toContain('talk-1')
    expect(takeSessionDraft('talk-1').text).toContain('Write a changed job script')
  })

  test('with row F39c off there is neither', async () => {
    rowsAre({ ...ON, F39c: 'off' })
    await setUp(offered())
    noButton(SLICE_TEXT.editScript)
    expect(screen.queryByRole('radio', { name: SLICE_TEXT.proposed })).toBeNull()
  })
})

describe('Pause all', () => {
  const overview = async () => {
    renderProject(undefined, projectPagePath(PROJECT))
    await screen.findByTestId('athena-meanwhile')
    await settle()
  }

  test('says that jobs that run go on, and that Submit is held too, until it is lifted', async () => {
    planned()
    await overview()
    expect(screen.getByTestId('athena-paused').textContent).toBe('')
    await press(PAUSE_TEXT.pause)
    expect(fake.projects.pause.mock.calls).toEqual([[{ paused: true, project: PROJECT }]])
    expect(screen.getByTestId('athena-paused').textContent).toContain(`${PAUSE_TEXT.paused}. ${PAUSE_TEXT.what}`)
    noButton(PAUSE_TEXT.pause)
    cleanup()

    await openPlan()
    expect((button(startLabel) as HTMLButtonElement).disabled).toBe(true)
    await press(PAUSE_TEXT.go)
    expect(fake.projects.pause.mock.lastCall).toEqual([{ paused: false, project: PROJECT }])
    expect((button(startLabel) as HTMLButtonElement).disabled).toBe(false)
  })

  test('main did not take it: it is not said to be paused', async () => {
    planned()
    await overview()
    fake.projects.pause.mockResolvedValue({ status: 'not_saved' } as never)
    await press(PAUSE_TEXT.pause)
    expect(screen.getByTestId('athena-meanwhile').textContent).toContain(PAUSE_TEXT.failed)
    expect(button(PAUSE_TEXT.pause)).toBeTruthy()
  })

  test('a Submit of the user’s is refused with the reason', async () => {
    fake = fakeSlices(activeGateway, [outOfMemory()], {})
    fake.projects.submit.mockResolvedValue({ status: 'project_paused' })
    renderProject('w_memory')
    await settle()
    await press(TICKET_TEXT.submit)
    expect(screen.getByRole('alert').textContent).toContain('You paused this project, so nothing was submitted.')
  })
})

describe('elsewhere', () => {
  test('a result to check is in Needs you, and opens the plan', async () => {
    planned()
    await running()
    fake.jobEnds(ID)
    cleanup()
    renderProject(undefined, projectPagePath(PROJECT))
    await screen.findByTestId('athena-you')
    await settle()

    const row = within(screen.getByTestId('athena-you-row'))

    expect(row.getByRole('heading', { name: 'Does slice 1 work: One site, one year?' })).toBeTruthy()
    fireEvent.click(row.getByRole('button', { name: `Check the result: ${TITLE}` }))
    await settle()
    expect(screen.getByTestId('athena-slice-result')).toBeTruthy()
  })

  test('a slice a chat works on is in “Athena, meanwhile”', async () => {
    planned({ slices: [sliceOf(1, { place: 'laptop', status: 'running', work: doneOf() }), sliceOf(2)] }, { status: 'working' })
    renderProject(undefined, projectPagePath(PROJECT))
    await screen.findByTestId('athena-meanwhile')
    await settle()
    await waitFor(() => expect(screen.getByTestId('athena-doing').textContent).toContain('Working on slice 1 of 2.'))
  })
})

test('with row F39c off a plan is only read: nothing starts, stops, or is paused', async () => {
  rowsAre({ ...ON, F39c: 'off' })
  planned({ slices: [sliceOf(1, { status: 'checking', work: doneOf({ ended_at: 1, files: [] }) }), sliceOf(2)] }, { status: 'needs_you' })
  await openPlan()
  expect(states()).toEqual(['Ready for your check', 'Not started'])
  noButton(SLICE_TEXT.check)
  noButton(SLICE_TEXT.no)
  noButton(SLICE_TEXT.stop)
  noButton(/^Start/)
  expect(screen.queryByRole('checkbox')).toBeNull()
  cleanup()

  renderProject(undefined, projectPagePath(PROJECT))
  await screen.findByTestId('athena-meanwhile')
  await settle()
  noButton(PAUSE_TEXT.pause)
})

test('a ticket without a plan is as it was', async () => {
  fake = fakeSlices(activeGateway, [ticket({ id: ID, status: 'todo', title: TITLE })], {})
  await openAt('')
  noButton(/^Start/)
})
