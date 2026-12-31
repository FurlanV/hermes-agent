// F28 slice 30: the Expedition job dialog. A job main holds open is shown with its script, project and reason, and each
// value in a field the user can change (name, runtime, CPU and memory, GPUs, arguments, timeout), the choices the
// workbench's own, with the session's largest job and the quota beside the sizes. Submit sends the values as the user
// left them, with "Do not ask again" when ticked, and main's refusal of one is said at its field; Decline, Escape and
// the X answer Decline; a window that opens later asks main what is waiting; and nothing shows with row F28 off.
// Main is a stand-in (`window.athenaDesktop.expeditionSubmit`) that checks with main's own rules;
// electron/athena/expedition-submit.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaExpeditionSubmitApi,
  checkExpeditionJobValues,
  type ExpeditionJobValues,
  type ExpeditionSubmitAnswer,
  type ExpeditionSubmitRequest
} from '../../../electron/athena/expedition-submit-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $expeditionSubmitRequests } from './expedition-submit'
import {
  AthenaExpeditionSubmitDialog,
  EXPEDITION_CHANGE_DIALOG,
  EXPEDITION_RUN_DIALOG,
  EXPEDITION_SUBMIT_DIALOG,
  EXPEDITION_SUBMIT_PROBLEMS
} from './expedition-submit-dialog'
import { LUNA, managedSnapshot, QWEN, SOL } from './managed-models-fixture'

const PYTHON = 'docker.repository.example.invalid/cml/python3.11-standard:2025.09.1-b5'
const R = 'docker.repository.example.invalid/cml/r4.4-standard:2025.09.1-b5'

const VALUES: ExpeditionJobValues = {
  arguments: '--month 2026-11',
  cpu: 1,
  gpu: 0,
  memory: 2,
  name: 'Monthly counts',
  runs_after: null,
  runtime: PYTHON,
  schedule: null,
  timeout: null,
  timezone: 'America/Toronto'
}

const request = (id: string, values: Partial<ExpeditionJobValues> = {}): ExpeditionSubmitRequest => ({
  id,
  options: {
    cpuProfiles: [
      { cpu: 1, memory: 2 },
      { cpu: 2, memory: 8 },
      { cpu: 4, memory: 16 }
    ],
    gpuProfiles: [{ label: 'NVIDIA-A10', maxGpu: 1 }],
    quota: { configured: { cpu: '8', gpu: '1', memory: '32' }, usage: { cpu: '2', gpu: '0', memory: '8' } },
    runtimes: [
      { id: PYTHON, kernel: 'Python 3.11', label: 'PBJ Workbench · Python 3.11 · Standard' },
      { id: R, kernel: 'R 4.4', label: 'PBJ Workbench · R 4.4 · Standard' }
    ]
  },
  projectId: 'p-write',
  projectName: 'Pipelines',
  reason: 'Counts the rows of last month.',
  script: 'scripts/count.py',
  session: { cpu: 4, gpu: 0, memory: 16 },
  values: { ...VALUES, ...values }
})

interface FakeMain {
  answers: ExpeditionSubmitAnswer[]
  api: { [Call in keyof AthenaExpeditionSubmitApi]: ReturnType<typeof vi.fn<AthenaExpeditionSubmitApi[Call]>> }
  push: (requests: ExpeditionSubmitRequest[]) => void
  requests: ExpeditionSubmitRequest[]
  submitted: ExpeditionJobValues[]
}

/** Main, stood in: it holds the open requests, checks an answer with main's own rules and tells the window. */
function fakeMain(requests: ExpeditionSubmitRequest[] = []): FakeMain {
  let listener: (requests: ExpeditionSubmitRequest[]) => void = () => {}

  const main: FakeMain = {
    answers: [],
    api: {
      answer: vi.fn(async (answer: ExpeditionSubmitAnswer) => {
        main.answers.push(answer)
        const open = main.requests.find(entry => entry.id === answer.id)

        if (!open) {
          return { ok: false as const, reason: 'gone' as const }
        }

        if (answer.action === 'submit') {
          const checked = checkExpeditionJobValues(answer.values, open.options)

          if ('problems' in checked) {
            return { ok: false as const, problems: checked.problems }
          }

          main.submitted.push(checked.values)
        }

        main.push(main.requests.filter(entry => entry.id !== answer.id))

        return { ok: true as const }
      }),
      onChanged: vi.fn((callback: (requests: ExpeditionSubmitRequest[]) => void) => {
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

const snapshot = (options: { feature?: 'off' | 'on' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([SOL, LUNA, QWEN])

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { allowed_models: [LUNA.id, QWEN.id], level: 'full' },
      features: { ...(base.config.features as object), F28: options.feature ?? 'on' },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    }
  }
}

function open(main: FakeMain, config: ClientConfigSnapshot = snapshot()) {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expeditionSubmit: main.api }
  setClientConfigSnapshot(config)

  return render(<AthenaExpeditionSubmitDialog />)
}

const field = <T extends HTMLElement = HTMLInputElement>(name: string) =>
  window.document.querySelector<T>(`[name="athena-expedition-submit-${name}"]`)!

const choose = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const shown = () => screen.findByTestId('athena-expedition-submit-dialog')
const gone = () => waitFor(() => expect(screen.queryByTestId('athena-expedition-submit-dialog')).toBeNull())
const submit = () => fireEvent.submit(screen.getByTestId('athena-expedition-submit-form'))

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
  $expeditionSubmitRequests.set([])
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the Expedition job dialog', () => {
  test('nothing shows until main has a request; then the script, the reason and each value, the workbench`s choices', async () => {
    const main = fakeMain()

    open(main)
    await waitFor(() => expect(main.api.pending).toHaveBeenCalled())
    expect(screen.queryByTestId('athena-expedition-submit-dialog')).toBeNull()

    act(() => main.push([request('r1')]))

    const dialog = await shown()

    expect(dialog.textContent).toContain(EXPEDITION_SUBMIT_DIALOG.title)
    expect(dialog.textContent).toContain('Nothing is created on the workbench until you press Submit')
    expect(screen.getByTestId('athena-expedition-submit-script').textContent).toBe('scripts/count.py')
    expect(screen.getByTestId('athena-expedition-submit-project').textContent).toBe('Pipelines')
    expect(screen.getByTestId('athena-expedition-submit-reason').textContent).toBe('Counts the rows of last month.')
    expect(field('name').value).toBe('Monthly counts')
    expect(field('arguments').value).toBe('--month 2026-11')
    expect(field('timeout').value).toBe('')
    expect([...field<HTMLSelectElement>('size').options].map(option => option.textContent)).toEqual([
      '1 vCPU · 2 GiB memory',
      '2 vCPU · 8 GiB memory',
      '4 vCPU · 16 GiB memory'
    ])
    expect([...field<HTMLSelectElement>('gpu').options].map(option => option.textContent)).toEqual(['None', '1 GPU'])
    expect([...field<HTMLSelectElement>('runtime').options].map(option => option.textContent)).toEqual([
      EXPEDITION_SUBMIT_DIALOG.runtimeChoose,
      'PBJ Workbench · Python 3.11 · Standard',
      'PBJ Workbench · R 4.4 · Standard'
    ])
    expect(field<HTMLSelectElement>('runtime').value).toBe(PYTHON)
    // The session's largest job and the quota beside the sizes.
    expect(screen.getByTestId('athena-expedition-submit-session').textContent).toBe(
      "This session's largest job: 4 vCPU · 16 GiB memory · no GPU."
    )
    expect(screen.getByTestId('athena-expedition-submit-quota').textContent).toContain('Your quota on the workbench')
    expect(
      (screen.getByTestId('athena-expedition-submit-dont-ask') as HTMLButtonElement).getAttribute('data-state')
    ).toBe('unchecked')
    // No credential is asked for here.
    expect(window.document.querySelector('input[type="password"]')).toBeNull()
    expect(dialog.textContent).not.toMatch(/Hermes|api key|token|password/i)
    expect(main.answers).toEqual([])
  })

  test('a chat’s job of a slice says when its script is not the one of the plan', async () => {
    const asks = { ...request('r1'), alwaysAsk: true as const, slice: { minutes: 0, otherScript: true as const, position: 2, title: 'Every site' } }

    open(fakeMain([asks]))
    await shown()
    expect(screen.getByRole('alert').textContent).toBe(
      `${asks.script} is not the script you approved with the plan. Read it on the workbench before you press Submit.`
    )
  })

  test('and when main cannot confirm that it is', async () => {
    const asks = { ...request('r1'), alwaysAsk: true as const, slice: { minutes: 0, position: 2, title: 'Every site', unconfirmed: true as const } }

    open(fakeMain([asks]))
    await shown()
    expect(screen.getByRole('alert').textContent).toBe(
      `Athena could not confirm that ${asks.script} is the script you approved with the plan. Read it on the workbench before you press Submit.`
    )
  })

  test('a ticket’s job names the ticket and its slice, runs once, and says when it may take longer than the plan', async () => {
    const plan = () => screen.getByTestId('athena-expedition-submit-plan').textContent

    const main = fakeMain([
      { ...request('r1', { timeout: 30 }), alwaysAsk: true, reason: '', slice: { minutes: 30, position: 2, title: 'Every site' }, ticket: 'Count the visits' }
    ])

    open(main)

    const dialog = await shown()

    expect(dialog.textContent).toContain('You started it from its ticket.')
    expect(screen.getByTestId('athena-expedition-submit-ticket').textContent).toBe('Count the visits')
    expect(screen.getByTestId('athena-expedition-submit-slice').textContent).toBe('2. Every site')

    // No chat asks, so there is no session, no reason, no schedule and nothing to be asked less often.
    for (const part of ['reason', 'session', 'dont-ask']) {
      expect(screen.queryByTestId(`athena-expedition-submit-${part}`)).toBeNull()
    }

    expect(field('schedule')).toBeNull()
    expect(plan()).toBe('The plan gives this slice at most 30 minutes.')
    expect(screen.queryByTestId('athena-expedition-submit-other-script')).toBeNull()

    for (const timeout of ['45', '']) {
      choose('timeout', timeout)
      expect(plan()).toContain('lets this job run longer')
    }

    choose('timeout', '20')
    expect(plan()).toBe('The plan gives this slice at most 30 minutes.')
    submit()
    await gone()
    expect(main.submitted).toMatchObject([{ runs_after: null, schedule: null, timeout: 20 }])
  })

  test('Submit sends the values as the user left them, with "Do not ask again" when ticked', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    choose('name', 'Counts, November')
    choose('size', '2|8')
    choose('gpu', '1')
    choose('runtime', R)
    choose('arguments', '--month 2026-12')
    choose('timeout', '45')
    fireEvent.click(screen.getByTestId('athena-expedition-submit-dont-ask'))
    submit()
    await gone()
    expect(main.answers).toEqual([
      {
        action: 'submit',
        dontAskAgain: true,
        id: 'r1',
        values: {
          arguments: '--month 2026-12',
          cpu: 2,
          gpu: 1,
          memory: 8,
          name: 'Counts, November',
          runs_after: null,
          runtime: R,
          schedule: null,
          timeout: '45',
          timezone: 'America/Toronto'
        }
      }
    ])
    expect(main.submitted).toEqual([
      {
        arguments: '--month 2026-12',
        cpu: 2,
        gpu: 1,
        memory: 8,
        name: 'Counts, November',
        runs_after: null,
        runtime: R,
        schedule: null,
        timeout: 45,
        timezone: 'America/Toronto'
      }
    ])
  })

  test('a value the dialog would refuse is said at its field and nothing is sent; main`s refusal is said too', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    choose('name', '')
    choose('timeout', '1.5')
    submit()
    expect(await screen.findByTestId('athena-expedition-submit-problem-name')).toHaveProperty(
      'textContent',
      EXPEDITION_SUBMIT_PROBLEMS.name.required
    )
    expect(screen.getByTestId('athena-expedition-submit-problem-timeout').textContent).toBe(
      EXPEDITION_SUBMIT_PROBLEMS.timeout.invalid
    )
    expect(main.answers).toEqual([])

    choose('name', 'Counts')
    choose('timeout', '')
    main.api.answer.mockResolvedValueOnce({ ok: false, problems: { runtime: 'not_listed' } })
    submit()
    expect(await screen.findByTestId('athena-expedition-submit-problem-runtime')).toHaveProperty(
      'textContent',
      EXPEDITION_SUBMIT_PROBLEMS.runtime.not_listed
    )
    expect(screen.getByTestId('athena-expedition-submit-dialog')).toBeTruthy()
  })

  test('Decline and Escape answer Decline; nothing is submitted; a click beside the dialog does nothing', async () => {
    const main = fakeMain([request('r1'), request('r2')])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-expedition-submit-more').textContent).toBe(EXPEDITION_SUBMIT_DIALOG.more(1))
    fireEvent.click(screen.getByRole('button', { name: EXPEDITION_SUBMIT_DIALOG.decline }))
    await waitFor(() => expect(main.answers).toEqual([{ action: 'decline', id: 'r1' }]))
    await waitFor(() => expect(screen.queryByTestId('athena-expedition-submit-more')).toBeNull())
    fireEvent.keyDown(screen.getByTestId('athena-expedition-submit-dialog'), { key: 'Escape' })
    await gone()
    expect(main.answers).toEqual([
      { action: 'decline', id: 'r1' },
      { action: 'decline', id: 'r2' }
    ])
    expect(main.submitted).toEqual([])
  })

  test('slice 46: it names the user`s script and says Athena starts it through a wrapper, or that the output cannot be read', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()

    const output = () => screen.getByTestId('athena-expedition-submit-output')

    expect(output().getAttribute('data-athena-output')).toBe('kept')
    expect(output().textContent).toBe(EXPEDITION_SUBMIT_DIALOG.outputKept('scripts/count.py'))
    expect(output().textContent).toContain('scripts/count.py')
    expect(output().textContent).not.toContain('athena-run.py')
    // An R runtime: the wrapper does not serve it.
    choose('runtime', R)
    expect(output().getAttribute('data-athena-output')).toBe('not_kept')
    expect(output().textContent).toBe(EXPEDITION_SUBMIT_DIALOG.outputNotKept)
  })

  test('slice 31: a schedule is said in words with its time zone, and that the job runs again by itself', async () => {
    const main = fakeMain([request('r1', { schedule: '0 2 * * *' })])

    open(main)
    await shown()

    const repeats = () => screen.getByTestId('athena-expedition-submit-repeats')

    expect(field('schedule').value).toBe('0 2 * * *')
    expect(field('timezone').value).toBe('America/Toronto')
    expect(repeats().getAttribute('data-athena-repeats')).toBe('yes')
    expect(repeats().textContent).toBe(
      'This job runs again by itself, without being asked: every day at 02:00, America/Toronto time.'
    )
    // "Do not ask again" is not offered for a job that runs again by itself.
    expect(screen.queryByTestId('athena-expedition-submit-dont-ask')).toBeNull()

    choose('schedule', '30 6 * * 1-5')
    choose('timezone', 'UTC')
    expect(repeats().textContent).toContain('every weekday (Monday to Friday) at 06:30, UTC time')
    submit()
    await gone()
    expect(main.answers[0]).toMatchObject({
      action: 'submit',
      dontAskAgain: false,
      values: { runs_after: null, schedule: '30 6 * * 1-5', timezone: 'UTC' }
    })
  })

  test('slice 31: a job to run after is chosen among the project`s jobs, by name; not with a schedule', async () => {
    const jobs = [
      { id: 'load-job', name: 'Load' },
      { id: 'clean-job', name: 'Clean' }
    ]

    const main = fakeMain([
      { ...request('r1', { runs_after: 'load-job' }), options: { ...request('r1').options, jobs } }
    ])

    open(main)
    await shown()

    const repeats = () => screen.getByTestId('athena-expedition-submit-repeats')

    expect([...field<HTMLSelectElement>('runs-after').options].map(option => option.textContent)).toEqual([
      EXPEDITION_SUBMIT_DIALOG.runsAfterNone,
      'Load',
      'Clean'
    ])
    expect(repeats().textContent).toBe('This job runs again by itself, without being asked: after the job Load ends.')

    // Both a schedule and a job to run after: refused at the field, nothing sent.
    choose('schedule', '0 2 * * *')
    submit()
    expect(await screen.findByTestId('athena-expedition-submit-problem-runs-after')).toHaveProperty(
      'textContent',
      EXPEDITION_SUBMIT_PROBLEMS.runs_after.both
    )
    expect(main.answers).toEqual([])

    // No job to run after and no schedule: it runs once, and "Do not ask again" is offered again.
    choose('schedule', '')
    choose('runs-after', '')
    expect(repeats().textContent).toBe(EXPEDITION_SUBMIT_DIALOG.once)
    expect(screen.getByTestId('athena-expedition-submit-dont-ask')).toBeTruthy()
  })

  test('slice 32: a new run shows the job, its last run and the new run`s sizes; only the sizes change', async () => {
    const current = { ...VALUES, cpu: 1, memory: 2 }

    const run = (athena: boolean, extra: Partial<ExpeditionJobValues> = {}): ExpeditionSubmitRequest => ({
      ...request('r1', { ...current, memory: 8 }),
      job: {
        athena,
        current: { ...current, ...extra },
        id: 'job1-aaaa',
        lastRun: { endedAt: '2026-12-13T02:10:00Z', id: 'run1aaaa', state: 'timed_out' },
        name: 'Monthly counts',
        script: '.athena/runs/x/athena-run.py'
      },
      kind: 'run',
      script: '.athena/runs/x/athena-run.py'
    })

    const main = fakeMain([run(true)])

    open(main)

    const dialog = await shown()

    expect(dialog.textContent).toContain(EXPEDITION_RUN_DIALOG.title)
    expect(dialog.textContent).toContain(EXPEDITION_RUN_DIALOG.intro('Monthly counts', 'Pipelines'))
    expect(screen.getByTestId('athena-expedition-submit-job').textContent).toBe('Monthly counts (job1-aaaa)')
    expect(screen.getByTestId('athena-expedition-submit-last-run').textContent).toBe('timed out (run run1aaaa)')
    expect(screen.getByTestId('athena-expedition-submit-now').textContent).toContain(
      'The job asks for 1 vCPU · 2 GiB memory · no GPU now.'
    )
    expect(screen.getByTestId('athena-expedition-submit-now').textContent).toContain(EXPEDITION_RUN_DIALOG.sizesSaved)
    // Only the sizes: no name, runtime, arguments or schedule field.
    expect(field('name')).toBeNull()
    expect(field('schedule')).toBeNull()
    expect(field<HTMLSelectElement>('size').value).toBe('1|8')
    expect(screen.queryByTestId('athena-expedition-submit-not-athena')).toBeNull()
    choose('size', '4|16')
    fireEvent.click(screen.getByTestId('athena-expedition-submit-dont-ask'))
    submit()
    await gone()
    expect(main.answers).toEqual([
      { action: 'submit', dontAskAgain: true, id: 'r1', values: { ...current, cpu: 4, gpu: 0, memory: 16 } }
    ])
    cleanup()

    // A job Athena did not create: said, and "Do not ask again" is not offered; nor for a job that repeats.
    open(fakeMain([run(false)]))
    await shown()
    expect(screen.getByTestId('athena-expedition-submit-not-athena').textContent).toBe(EXPEDITION_RUN_DIALOG.notAthena)
    expect(screen.queryByTestId('athena-expedition-submit-dont-ask')).toBeNull()
    cleanup()

    open(fakeMain([run(true, { schedule: '0 2 * * *' })]))
    await shown()
    expect(screen.getByTestId('athena-expedition-submit-repeats').textContent).toBe(
      EXPEDITION_RUN_DIALOG.alsoRepeats('every day at 02:00, America/Toronto time')
    )
    expect(screen.queryByTestId('athena-expedition-submit-dont-ask')).toBeNull()
  })

  // F39 slice 05: a project whose level is "Prepares, then asks" asks for each job and each run.
  test('in a project that asks each time there is no "Do not ask again"', async () => {
    const job = { athena: true, current: VALUES, id: 'job1-aaaa', lastRun: null, name: 'Monthly counts', script: 'count.py' }

    for (const shownFor of [request('r1'), { ...request('r2'), job, kind: 'run' as const }]) {
      open(fakeMain([shownFor]))
      await shown()
      expect(screen.getByTestId('athena-expedition-submit-dont-ask')).toBeTruthy()
      cleanup()

      open(fakeMain([{ ...shownFor, alwaysAsk: true, chat: { known: true, title: 'Monthly' }, chatProject: 'Pilot' }]))
      await shown()
      expect(screen.queryByTestId('athena-expedition-submit-dont-ask')).toBeNull()
      expect(screen.getByTestId('athena-dialog-chat').textContent).toBe(
        'Asked in the chatMonthlyIn your projectPilot'
      )
      cleanup()
    }
  })

  test('slice 33: a change shows each changed field`s old and new value, environment names only, no "Do not ask"', async () => {
    const current = { ...VALUES, memory: 2, schedule: '0 2 * * *' }

    const change: ExpeditionSubmitRequest = {
      ...request('r1', { ...current, memory: 8, schedule: '0 3 * * *' }),
      job: {
        athena: false,
        current,
        environment: ['DB_PASSWORD', 'REGION'],
        id: 'job1-aaaa',
        lastRun: null,
        name: 'Monthly counts',
        script: 'scripts/count.py'
      },
      kind: 'change',
      script: 'scripts/count_v2.py'
    }

    const main = fakeMain([change])

    open(main)

    const dialog = await shown()
    const row = (name: string) => screen.getByTestId(`athena-expedition-submit-change-${name}`)
    const cells = (name: string) => [...row(name).querySelectorAll('dd')].map(cell => cell.textContent)

    expect(dialog.textContent).toContain(EXPEDITION_CHANGE_DIALOG.title)
    expect(dialog.textContent).toContain(EXPEDITION_CHANGE_DIALOG.intro('Monthly counts', 'Pipelines'))
    expect(screen.getByTestId('athena-expedition-submit-not-athena').textContent).toBe(
      EXPEDITION_CHANGE_DIALOG.notAthena
    )
    expect(cells('script')).toEqual(['scripts/count.py', 'scripts/count_v2.py'])
    expect(cells('memory')).toEqual(['2 GiB', '8 GiB'])
    expect(cells('schedule')).toEqual(['0 2 * * * (every day at 02:00)', '0 3 * * * (every day at 03:00)'])
    expect(screen.queryByTestId('athena-expedition-submit-change-cpu')).toBeNull()
    // Environment variables by name only; no field for them.
    expect(screen.getByTestId('athena-expedition-submit-environment').textContent).toBe(
      EXPEDITION_CHANGE_DIALOG.environment('DB_PASSWORD, REGION')
    )
    expect(window.document.querySelector('[name*="environment"]')).toBeNull()
    expect(screen.queryByTestId('athena-expedition-submit-dont-ask')).toBeNull()

    // The table follows the user's edits: back to 2 GiB is no change of memory; 2 vCPU is one of CPU.
    choose('size', '2|8')
    expect(cells('cpu')).toEqual(['1 vCPU', '2 vCPU'])
    choose('size', '1|2')
    expect(screen.queryByTestId('athena-expedition-submit-change-memory')).toBeNull()
    submit()
    await gone()
    expect(main.answers[0]).toMatchObject({
      action: 'submit',
      dontAskAgain: false,
      values: { cpu: 1, memory: 2, schedule: '0 3 * * *' }
    })
  })

  test('with row F28 off nothing is asked and nothing shows', async () => {
    const main = fakeMain([request('r1')])

    open(main, snapshot({ feature: 'off' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(main.api.pending).not.toHaveBeenCalled()
    expect(screen.queryByTestId('athena-expedition-submit-dialog')).toBeNull()
  })
})
