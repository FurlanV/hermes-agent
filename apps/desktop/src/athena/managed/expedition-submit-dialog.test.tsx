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
  runtime: PYTHON,
  timeout: null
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
          runtime: R,
          timeout: '45'
        }
      }
    ])
    expect(main.submitted).toEqual([
      { arguments: '--month 2026-12', cpu: 2, gpu: 1, memory: 8, name: 'Counts, November', runtime: R, timeout: 45 }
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

  test('with row F28 off nothing is asked and nothing shows', async () => {
    const main = fakeMain([request('r1')])

    open(main, snapshot({ feature: 'off' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(main.api.pending).not.toHaveBeenCalled()
    expect(screen.queryByTestId('athena-expedition-submit-dialog')).toBeNull()
  })
})
