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

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $hpcJobRequests } from './hpc-job'
import { AthenaHpcJobDialog, HPC_JOB_DIALOG, HPC_JOB_PROBLEMS } from './hpc-job-dialog'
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

const request = (id: string, values: Partial<HpcJobValues> = {}, estimatedStart: null | string = null): HpcJobRequest => ({
  estimatedStart,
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

  test('says when the cluster expects the job to start, or that it gave no time', async () => {
    const main = fakeMain([request('j1', {}, '2026-12-09T03:00:00')])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-hpc-job-start').textContent).toBe(HPC_JOB_DIALOG.start('2026-12-09T03:00:00'))

    act(() => main.push([request('j2')]))
    await waitFor(() => expect(screen.getByTestId('athena-hpc-job-start').textContent).toBe(HPC_JOB_DIALOG.noStart))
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
