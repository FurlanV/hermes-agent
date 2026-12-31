// F19 slice 27: the job dialog of the HPC cluster. A job main holds open is shown with the script, where it runs and
// the agent's reason, and each number in a field the user can change; what the numbers add up to follows the fields;
// the cluster's start time is said, or that it gave none; Submit sends the values as the user left them, and main's
// refusal of one is said at its field; Decline, Escape and the X answer Decline; a click outside answers nothing; and
// nothing shows with row F19 off.
// Main is a stand-in (`window.athenaDesktop.hpcJob`) that checks with main's own rules; electron/athena/hpc-jobs.test.ts
// covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaHpcJobApi,
  checkHpcJobValues,
  type HpcJobAnswer,
  type HpcJobRequest,
  type HpcJobValues
} from '../../../electron/athena/hpc-job-types'
import type { HpcClusterTiers } from '../../../electron/athena/hpc-tier-types'
import { SLICE_TEXT } from '../projects/slice-words'
import { SMALL_WHY } from '../projects/small-words'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $hpcJobRequests } from './hpc-job'
import { AthenaHpcJobDialog, HPC_JOB_DIALOG, HPC_JOB_PROBLEMS } from './hpc-job-dialog'
import { clockWords } from './job-time'
import { LUNA, managedSnapshot } from './managed-models-fixture'

const FOLDER = '/hpf/largeprojects/tcagstor/users/researcher1/run1'

const VALUES: HpcJobValues = {
  account: 'lab_a',
  array: '0-199',
  arrayParallel: 20,
  cpusPerTask: 4,
  gpus: 0,
  memoryMb: 16 * 1024,
  partition: 'short',
  tasks: 1,
  timeSeconds: 2 * 3600
}

const request = (id: string, values: Partial<HpcJobValues> = {}): HpcJobRequest => ({
  id,
  reason: 'Aligns 200 samples with bwa, 4 threads each; the last run used 11G at most.',
  script: `${FOLDER}/align.sh`,
  values: { ...VALUES, ...values },
  workflow: null,
  workingDirectory: FOLDER
})

interface FakeMain {
  answers: HpcJobAnswer[]
  api: { [Call in keyof AthenaHpcJobApi]: ReturnType<typeof vi.fn<AthenaHpcJobApi[Call]>> }
  push: (requests: HpcJobRequest[]) => void
  requests: HpcJobRequest[]
  /** What main would submit, as it would check it. */
  submitted: HpcJobValues[]
}

function fakeMain(requests: HpcJobRequest[] = [], refuse?: Record<string, 'invalid'>): FakeMain {
  let listener: (requests: HpcJobRequest[]) => void = () => {}

  const main: FakeMain = {
    answers: [],
    api: {
      ackNotice: vi.fn(async () => ({ ok: true })),
      onNotice: vi.fn(() => () => {}),
      answer: vi.fn(async (answer: HpcJobAnswer) => {
        main.answers.push(answer)

        if (!main.requests.some(open => open.id === answer.id)) {
          return { ok: false as const, reason: 'gone' as const }
        }

        if (answer.action === 'submit') {
          if (refuse) {
            return { ok: false as const, problems: refuse }
          }

          const checked = checkHpcJobValues(answer.values)

          if ('problems' in checked) {
            return { ok: false as const, problems: checked.problems }
          }

          main.submitted.push(checked.values)
        }

        main.push(main.requests.filter(open => open.id !== answer.id))

        return { ok: true as const }
      }),
      onChanged: vi.fn((callback: (requests: HpcJobRequest[]) => void) => {
        listener = callback

        return () => {
          listener = () => {}
        }
      }),
      pending: vi.fn(async () => main.requests)
    },
    push: next => {
      main.requests = next
      listener(next)
    },
    requests,
    submitted: []
  }

  return main
}

const snapshot = (feature?: 'off' | 'on'): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), ...(feature ? { F19: feature } : {}) },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    }
  }
}

function open(main: FakeMain, config: ClientConfigSnapshot = snapshot()) {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcJob: main.api }
  setClientConfigSnapshot(config)

  return render(<AthenaHpcJobDialog />)
}

const field = (name: string) => window.document.querySelector<HTMLInputElement>(`[name="athena-hpc-job-${name}"]`)!
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const shown = () => screen.findByTestId('athena-hpc-job-dialog')
const gone = () => waitFor(() => expect(screen.queryByTestId('athena-hpc-job-dialog')).toBeNull())
const submit = () => fireEvent.submit(screen.getByTestId('athena-hpc-job-form'))
const totals = () => screen.getByTestId('athena-hpc-job-totals').textContent

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
  $hpcJobRequests.set([])
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the HPC job dialog', () => {
  test('shows the script, where it runs and why, and each number in a field the user can change', async () => {
    const main = fakeMain()

    open(main)
    await waitFor(() => expect(main.api.pending).toHaveBeenCalled())
    expect(screen.queryByTestId('athena-hpc-job-dialog')).toBeNull()

    act(() => main.push([request('j1')]))

    const dialog = await shown()

    expect(dialog.textContent).toContain(HPC_JOB_DIALOG.title)
    expect(dialog.textContent).toContain('Nothing is submitted until you press Submit')
    expect(screen.getByTestId('athena-hpc-job-script').textContent).toBe(`${FOLDER}/align.sh`)
    expect(screen.getByTestId('athena-hpc-job-folder').textContent).toBe(FOLDER)
    expect(screen.getByTestId('athena-hpc-job-reason').textContent).toContain('the last run used 11G at most')
    expect(
      ['tasks', 'cpusPerTask', 'memory', 'gpus', 'time', 'array', 'arrayParallel', 'account', 'partition'].map(
        name => field(name).value
      )
    ).toEqual(['1', '4', '16G', '0', '02:00:00', '0-199', '20', 'lab_a', 'short'])
    expect(screen.getByText(HPC_JOB_DIALOG.submit)).toBeTruthy()
    expect(screen.getByText(HPC_JOB_DIALOG.decline)).toBeTruthy()
  })

  test('says what the numbers add up to, and follows the fields as the user types', async () => {
    const main = fakeMain([request('j1')])

    open(main)
    await shown()

    expect(totals()).toContain('200 tasks, 20 at once: up to 80 CPUs, 320G of memory at the same time, at most 1,600 CPU-hours.')

    type('arrayParallel', '5')
    expect(totals()).toContain('200 tasks, 5 at once: up to 20 CPUs, 80G of memory')

    type('memory', 'lots')
    expect(totals()).toContain(HPC_JOB_DIALOG.totalsUnknown)
  })

  test('gives no start time: the cluster`s guess named months ahead for a short job (slice 07)', async () => {
    open(fakeMain([request('j1')]))
    await shown()
    expect(screen.queryByTestId('athena-hpc-job-start')).toBeNull()
    expect(screen.getByTestId('athena-hpc-job-totals').textContent).not.toMatch(/start/i)
  })

  test('Submit sends the values as the user left them; main takes them and the dialog closes', async () => {
    const main = fakeMain([request('j1')])

    open(main)
    await shown()
    type('cpusPerTask', '2')
    type('memory', '12G')
    submit()
    await gone()

    expect(main.answers).toEqual([
      {
        action: 'submit',
        dontAskAgain: false,
        id: 'j1',
        values: expect.objectContaining({ cpusPerTask: '2', memory: '12G', time: '02:00:00' })
      }
    ])
    expect(main.submitted).toEqual([{ ...VALUES, cpusPerTask: 2, memoryMb: 12 * 1024 }])
  })

  test('"Do not ask again" is not ticked; ticked, it goes with the answer', async () => {
    const main = fakeMain([request('j1'), request('j2')])

    open(main)
    await shown()
    expect(screen.getByText(HPC_JOB_DIALOG.dontAskAgain)).toBeTruthy()
    submit()
    await waitFor(() => expect(main.answers).toHaveLength(1))
    expect(main.answers[0]).toMatchObject({ action: 'submit', dontAskAgain: false, id: 'j1' })

    await waitFor(() => expect(screen.getByTestId('athena-hpc-job-script')).toBeTruthy())
    fireEvent.click(screen.getByTestId('athena-hpc-job-dont-ask'))
    submit()
    await waitFor(() => expect(main.answers).toHaveLength(2))
    expect(main.answers[1]).toMatchObject({ action: 'submit', dontAskAgain: true, id: 'j2' })
  })

  // F39 slice 05: a project whose level is "Prepares, then asks" asks for each job.
  test('in a project that asks each time there is no "Do not ask again"', async () => {
    const main = fakeMain([{ ...request('j1'), alwaysAsk: true }])

    open(main)
    await shown()
    expect(screen.queryByTestId('athena-hpc-job-dont-ask')).toBeNull()
    submit()
    await waitFor(() => expect(main.answers).toHaveLength(1))
    expect(main.answers[0]).toMatchObject({ action: 'submit', dontAskAgain: false, id: 'j1' })
  })

  test('a value the dialog`s own rules refuse is said at its field, and nothing is sent', async () => {
    const main = fakeMain([request('j1')])

    open(main)
    await shown()
    type('time', '2 hours')
    submit()

    expect((await screen.findByTestId('athena-hpc-job-problem-time')).textContent).toBe(HPC_JOB_PROBLEMS.invalid)
    expect(main.answers).toEqual([])
    expect(screen.getByTestId('athena-hpc-job-dialog')).toBeTruthy()
  })

  test('main`s refusal is said at its field, and the dialog stays', async () => {
    const main = fakeMain([request('j1')], { partition: 'invalid' })

    open(main)
    await shown()
    submit()

    expect((await screen.findByTestId('athena-hpc-job-problem-partition')).textContent).toBe(HPC_JOB_PROBLEMS.invalid)
    expect(screen.getByTestId('athena-hpc-job-dialog')).toBeTruthy()
  })

  test('Decline, Escape and the X decline; a click outside answers nothing', async () => {
    const main = fakeMain([request('j1'), request('j2'), request('j3')])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-hpc-job-more').textContent).toBe(HPC_JOB_DIALOG.more(2))

    fireEvent.pointerDown(window.document.body)
    expect(main.answers).toEqual([])

    fireEvent.click(screen.getByText(HPC_JOB_DIALOG.decline))
    await waitFor(() => expect(main.answers).toEqual([{ action: 'decline', id: 'j1' }]))

    fireEvent.keyDown(await shown(), { key: 'Escape' })
    await waitFor(() => expect(main.answers.at(-1)).toEqual({ action: 'decline', id: 'j2' }))

    fireEvent.click(await screen.findByRole('button', { name: /close/i }))
    await waitFor(() => expect(main.answers.at(-1)).toEqual({ action: 'decline', id: 'j3' }))
    await gone()
    expect(main.submitted).toEqual([])
  })

  test('a workflow run shows its command and what it declared, read-only, and says Athena does not check each job', async () => {
    const run: HpcJobRequest = {
      ...request('w1', { array: null, arrayParallel: null, cpusPerTask: 8, memoryMb: 32 * 1024 }),
      script: '',
      workflow: { command: 'snakemake --profile slurm -j 20', configFile: `${FOLDER}/profiles/slurm/config.yaml`, maxJobs: 20 }
    }

    const main = fakeMain([run])

    open(main)

    const dialog = await shown()

    expect(dialog.textContent).toContain(HPC_JOB_DIALOG.workflowTitle)
    expect(screen.getByTestId('athena-hpc-job-command').textContent).toBe('snakemake --profile slurm -j 20')
    expect(screen.getByTestId('athena-hpc-job-config').textContent).toBe(`${FOLDER}/profiles/slurm/config.yaml`)
    expect(screen.getByTestId('athena-hpc-job-max-jobs').textContent).toBe('20')
    expect(screen.getByTestId('athena-hpc-job-largest').textContent).toBe('8 CPUs, 32G of memory, up to 02:00:00')
    expect(screen.getByTestId('athena-hpc-job-workflow-note').textContent).toContain('It does not check each job of this run')
    expect(totals()).toContain('Up to 20 jobs at once')
    // No field to change and no "Do not ask again".
    expect(window.document.querySelector('[name^="athena-hpc-job-"]')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-job-dont-ask')).toBeNull()

    submit()
    await gone()
    expect(main.answers).toEqual([{ action: 'submit', id: 'w1', values: expect.any(Object) }])
  })

  test('with row F19 off nothing shows, and main is not asked', async () => {
    const main = fakeMain([request('j1')])

    open(main, snapshot('off'))
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(screen.queryByTestId('athena-hpc-job-dialog')).toBeNull()
    expect(main.api.pending).not.toHaveBeenCalled()
  })
})

// F23 slice 04: local scratch, offered by main only while row F23 is on (`offersScratch`).
describe('the scratch line of the HPC job dialog (F23 slice 04)', () => {
  const offered = (id: string, values: Partial<HpcJobValues> = {}): HpcJobRequest => ({
    ...request(id, values),
    offersScratch: true
  })

  test('shows the agent`s amount under the wall time; the user`s amount is sent and follows the totals', async () => {
    const main = fakeMain([offered('j1', { array: null, arrayParallel: null, scratchMb: 100 * 1024 })])

    open(main)

    const dialog = await shown()

    expect(field('scratch').value).toBe('100G')
    expect(dialog.textContent).toContain(HPC_JOB_DIALOG.scratch)
    expect(dialog.textContent).toContain('Leave empty for the cluster’s small default')
    expect(totals()).toContain('100G of local scratch')

    type('scratch', '150G')
    expect(totals()).toContain('150G of local scratch')

    submit()
    await gone()
    expect(main.answers).toEqual([
      expect.objectContaining({ action: 'submit', id: 'j1', values: expect.objectContaining({ scratch: '150G' }) })
    ])
    expect(main.submitted).toEqual([{ ...VALUES, array: null, arrayParallel: null, scratchMb: 150 * 1024 }])
  })

  test('empty asks for none; a wrong amount is said at its field and nothing is sent', async () => {
    const main = fakeMain([offered('j1')])

    open(main)
    await shown()
    expect(field('scratch').value).toBe('')
    expect(totals()).not.toContain('scratch')

    type('scratch', 'lots')
    submit()
    expect((await screen.findByTestId('athena-hpc-job-problem-scratch')).textContent).toBe(HPC_JOB_PROBLEMS.invalid)
    expect(main.answers).toEqual([])

    type('scratch', '')
    submit()
    await gone()
    expect(main.submitted).toEqual([VALUES])
  })

  test('with row F23 off main offers no scratch line: the dialog is as before', async () => {
    const main = fakeMain([request('j1')])

    open(main)

    const dialog = await shown()

    expect(field('scratch')).toBeNull()
    expect(dialog.textContent).not.toContain(HPC_JOB_DIALOG.scratch)
    expect(
      [...window.document.querySelectorAll<HTMLInputElement>('[name^="athena-hpc-job-"]')].map(input => input.name)
    ).toEqual(
      ['tasks', 'cpusPerTask', 'memory', 'gpus', 'time', 'array', 'arrayParallel', 'account', 'partition'].map(
        name => `athena-hpc-job-${name}`
      )
    )

    submit()
    await gone()
    expect(main.answers[0]).toMatchObject({ action: 'submit', id: 'j1' })
    expect((main.answers[0] as { values: object }).values).not.toHaveProperty('scratch')
  })
})

// F23 slice 07: the wall-time tier under the wall time, from the tiers main read on this connection (`tiers`, row F23
// on). Made-up numbers: neither the HPC team's FAQ's nor the cluster's.
describe('the wall-time tier line of the HPC job dialog (F23 slice 07)', () => {
  const TIERS: HpcClusterTiers = {
    defaultPartition: 'main',
    tiers: [
      { maxRunning: 120, maxSeconds: 4 * 3600, maxSubmitted: 900, name: 'short' },
      { maxRunning: 80, maxSeconds: 2 * 86_400, maxSubmitted: 600, name: 'medium' },
      { maxRunning: null, maxSeconds: 12 * 86_400, maxSubmitted: 35, name: 'extralong' }
    ]
  }

  /** A job main sent with the tiers, in no partition, not an array, unless the values say otherwise. */
  const tiered = (id: string, values: Partial<HpcJobValues> = {}, tiers: unknown = TIERS): HpcJobRequest =>
    ({
      ...request(id, { array: null, arrayParallel: null, partition: null, ...values }),
      tiers
    }) as HpcJobRequest

  const line = () => screen.queryByTestId('athena-hpc-job-tier')
  const refused = () => screen.queryByTestId('athena-hpc-job-tier-refused')

  test('names the tier the proposed time falls in, with the cluster`s numbers, under the wall time', async () => {
    open(fakeMain([tiered('j1')]))
    await shown()

    expect(line()?.textContent).toBe('Tier short (up to 4 h): up to 120 of your jobs run at once.')
    expect(refused()).toBeNull()
    // Under the wall-time field, in its own field block.
    expect(field('time').closest('[data-athena-hpc-field]')?.contains(line())).toBe(true)
  })

  test('follows the time as the user edits it, across a tier`s limit, at once', async () => {
    open(fakeMain([tiered('j1')]))
    await shown()

    type('time', '4:00:00')
    expect(line()?.textContent).toBe('Tier short (up to 4 h): up to 120 of your jobs run at once.')
    type('time', '4:00:01')
    expect(line()?.textContent).toBe('Tier medium (up to 2 days): up to 80 of your jobs run at once.')
    type('time', '3-00:00:00')
    expect(line()?.textContent).toBe('Tier extralong (up to 12 days): no limit on how many of your jobs run at once.')
    // A time Slurm would not read: no line until it is one.
    type('time', 'soon')
    expect(line()).toBeNull()
    type('time', '30')
    expect(line()?.textContent).toContain('Tier short')
  })

  test('a time longer than every tier is named as such', async () => {
    open(fakeMain([tiered('j1', { timeSeconds: 20 * 86_400 })]))
    await shown()

    expect(line()?.textContent).toBe('Longer than the cluster’s longest tier, extralong (up to 12 days).')
    type('time', '12-00:00:00')
    expect(line()?.textContent).toContain('Tier extralong')
  })

  test('an array with more tasks than the tier takes submitted from one user says the cluster will refuse it', async () => {
    open(fakeMain([tiered('j1', { array: '0-899', timeSeconds: 3600 })]))
    await shown()

    // 900 tasks: as many as short takes.
    expect(refused()).toBeNull()
    type('array', '0-900')
    expect(refused()?.textContent).toBe(
      'The cluster will refuse this array: this tier takes at most 900 submitted jobs from you, and each task counts.'
    )
    // A longer time: medium takes fewer.
    type('array', '0-599')
    type('time', '1-00:00:00')
    expect(refused()).toBeNull()
    type('array', '0-600')
    expect(refused()?.textContent).toContain('at most 600 submitted jobs')
    type('array', '')
    expect(refused()).toBeNull()
  })

  test('only for a job in the cluster`s default partition: empty, or naming it', async () => {
    open(fakeMain([tiered('j1', { partition: 'gpu_part' })]))
    await shown()

    expect(line()).toBeNull()
    type('partition', 'MAIN')
    expect(line()?.textContent).toContain('Tier short')
    type('partition', 'bigmem_part')
    expect(line()).toBeNull()
    type('partition', ' ')
    expect(line()?.textContent).toContain('Tier short')
  })

  test('with no default partition known, only a job that names none gets the line', async () => {
    open(fakeMain([tiered('j1', { partition: 'main' }, { ...TIERS, defaultPartition: null })]))
    await shown()

    expect(line()).toBeNull()
    type('partition', '')
    expect(line()?.textContent).toContain('Tier short')
  })

  test('a screen reader reads the line with the wall-time field', async () => {
    open(fakeMain([tiered('j1', { array: '0-999' })]))
    await shown()

    const described = (field('time').getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
    const read = described.map(id => window.document.getElementById(id)?.textContent ?? '').join(' ')

    expect(read).toContain('Tier short (up to 4 h): up to 120 of your jobs run at once.')
    expect(read).toContain('The cluster will refuse this array')
    expect(read).toContain(HPC_JOB_DIALOG.timeHint)
  })

  test('with no tiers (row F23 off, or not known), or tiers that are not well formed, no line: as before', async () => {
    for (const tiers of [undefined, null, { defaultPartition: 'main', tiers: [] }, { tiers: [{ name: 'short' }] }]) {
      // Set over the helper's tiers: `undefined` is a main that sent none.
      const main = fakeMain([{ ...tiered('j1'), tiers } as HpcJobRequest])

      open(main)

      const dialog = await shown()

      expect(line()).toBeNull()
      expect(dialog.textContent).not.toContain('Tier ')
      expect(field('time').getAttribute('aria-describedby')?.split(' ')).toHaveLength(1)
      cleanup()
      $hpcJobRequests.set([])
    }
  })

  test('a workflow run gets no line, whatever main sent', async () => {
    const run = {
      ...tiered('w1'),
      script: '',
      workflow: { command: 'snakemake --profile slurm', configFile: null, maxJobs: 20 }
    }

    open(fakeMain([run]))

    const dialog = await shown()

    expect(line()).toBeNull()
    expect(dialog.textContent).not.toContain('Tier ')
  })
})


test('an earlier try of the job may be running: the dialog says since when, before the numbers', async () => {
  const main = fakeMain([{ ...request('1'), earlier: '2026-12-31T08:15:00.000Z' }])

  open(main)
  await shown()

  const note = screen.getByTestId('athena-hpc-job-earlier')

  expect(note.textContent).toContain(clockWords('2026-12-31T08:15:00.000Z'))
  expect(note.textContent).toMatch(/may run twice/)
  // Read with the dialog's title.
  expect(window.document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)?.contains(note)).toBe(true)

  act(() => main.push([request('2')]))
  await waitFor(() => expect(screen.queryByTestId('athena-hpc-job-earlier')).toBeNull())
})

test('the dialog says which chat asks, and its project, in a job and in a workflow run; nothing with row F39 off', async () => {
  const workflow = { command: 'snakemake --profile slurm', configFile: null, maxJobs: 20 }
  const known = { chat: { known: true, title: 'Count reads' }, chatProject: 'Pilot' }
  const said = () => screen.queryByTestId('athena-dialog-chat')?.textContent
  const main = fakeMain([{ ...request('1'), ...known }])

  open(main)
  await shown()
  expect(said()).toBe('Asked in the chatCount readsIn your projectPilot')
  expect(window.document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)?.textContent).toContain(said()!)
  act(() => main.push([{ ...request('2'), ...known, workflow }]))
  expect(said()).toBe('Asked in the chatCount readsIn your projectPilot')
  act(() => main.push([{ ...request('3'), chat: { known: false, title: null } }]))
  expect(said()).toContain('does not know the chat')
  act(() => main.push([{ ...request('4'), chat: { known: true, title: null } }]))
  expect(said()).toBe('Asked in a chat that has no name yet.')
  act(() => main.push([request('5')]))
  expect(said()).toBeUndefined()
})

test('the job of a slice of a plan says which, the most it may use and what the script does; more is sent by a second word', async () => {
  const most = { cpus: 4, gpus: 0, memoryMb: 16 * 1024, minutes: 120 }
  const slice = { most, position: 1, ticket: 'Count the samples', title: 'One site, one year' }
  const main = fakeMain([{ ...request('1'), scriptText: '#!/bin/bash\n./align.sh', slice }])

  main.api.answer.mockImplementationOnce(async answer => {
    main.answers.push(answer)

    return { ok: false, over: ['memory'], reason: 'over_plan' }
  })
  open(main)
  await shown()
  expect(screen.getByTestId('athena-hpc-job-slice').textContent).toContain('1. One site, one year\nAt most 4 CPUs, 16G of memory')
  expect(screen.getByRole('group', { name: HPC_JOB_DIALOG.scriptText }).textContent).toBe('#!/bin/bash\n./align.sh')

  await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOB_DIALOG.submit })))
  expect(screen.getByTestId('athena-hpc-job-over').textContent).toContain('more memory than the worst case')
  expect(main.answers[0]).not.toHaveProperty('overPlan')

  // It was said of these numbers: other ones are asked about again.
  fireEvent.change(screen.getByLabelText(HPC_JOB_DIALOG.memory), { target: { value: '12G' } })
  expect(screen.queryByTestId('athena-hpc-job-over')).toBeNull()
  main.api.answer.mockResolvedValueOnce({ ok: false, over: ['memory'], reason: 'over_plan' })
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOB_DIALOG.submit })))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOB_DIALOG.submitAbove })))
  expect(main.answers.at(-1)).toMatchObject({ action: 'submit', overPlan: true })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

// F39 slice 17: the project runs small jobs without asking, and this one is asked for.
test('the dialog says why Athena asks for the job of a slice, as part of its description; nothing for any other job', async () => {
  const main = fakeMain([{ ...request('1'), asksWhy: 'at_once' }])

  open(main)
  await shown()

  const note = screen.getByTestId('athena-hpc-job-asks')

  expect(note.textContent).toBe(SMALL_WHY.at_once)
  expect(window.document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)?.contains(note)).toBe(true)
  act(() => main.push([request('2')]))
  await waitFor(() => expect(screen.queryByTestId('athena-hpc-job-asks')).toBeNull())
})

test('the dialog of any other job shows no slice and no script text', async () => {
  open(fakeMain([request('1')]))
  await shown()
  expect(screen.queryByTestId('athena-hpc-job-slice')).toBeNull()
  expect(screen.queryByTestId('athena-hpc-job-script-text')).toBeNull()
})

// F39 slice 17: lines of the script that Athena does not check.
test('the dialog says whether Slurm reads the lines of another scheduler, in one sentence of its description', async () => {
  const main = fakeMain([{ ...request('1'), otherLines: 'ignored' }])

  open(main)
  await shown()

  const note = screen.getByTestId('athena-hpc-job-lines')

  expect(note.textContent).toBe(SLICE_TEXT.linesIgnored)
  expect(window.document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)?.contains(note)).toBe(true)
  act(() => main.push([{ ...request('2'), otherLines: 'read' }]))
  await waitFor(() => expect(screen.getByTestId('athena-hpc-job-lines').textContent).toBe(HPC_JOB_DIALOG.linesRead))
  act(() => main.push([request('3')]))
  await waitFor(() => expect(screen.queryByTestId('athena-hpc-job-lines')).toBeNull())
})
