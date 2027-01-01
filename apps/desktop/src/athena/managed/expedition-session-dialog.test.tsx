// F28 slice 21: the Expedition session dialog. A request main holds open is shown with the project, the largest job
// (CPU and memory, GPUs) and the runtime, each a choice of the workbench's own, with the user's permission in the
// project and the quota beside the sizes; at its top it names the models that what the agent reads may go to. Accept
// sends the values as the user left them, and main's refusal of one is said at its field; Cancel, Escape and the X
// answer Cancel; a request marked "Same as last time" opens as a short list with Use and Edit; a window that opens
// later asks main what is waiting; and nothing shows with row F28 off.
// Main is a stand-in (`window.athenaDesktop.expeditionSession`) that checks with main's own rules;
// electron/athena/expedition-session.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaExpeditionSessionApi,
  checkExpeditionSessionValues,
  type ExpeditionSessionAnswer,
  type ExpeditionSessionOptions,
  type ExpeditionSessionRequest,
  type ExpeditionSessionValues
} from '../../../electron/athena/expedition-session-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { EXPEDITION_MODEL_LINE, expeditionReadSentence } from './expedition-model-note'
import { $expeditionSessionRequests } from './expedition-session'
import {
  AthenaExpeditionSessionDialog,
  EXPEDITION_SESSION_DIALOG,
  EXPEDITION_SESSION_PROBLEMS,
  expeditionSessionSummaryRows
} from './expedition-session-dialog'
import { LUNA, managedSnapshot, QWEN, SOL } from './managed-models-fixture'
import { SESSION_PROJECT } from './session-project-note'

const RUNTIME = 'docker.repository.example.invalid/cml/python3.11-standard:2025.09.1-b5'

const OPTIONS: ExpeditionSessionOptions = {
  cpuProfiles: [
    { cpu: 1, memory: 2 },
    { cpu: 2, memory: 8 },
    { cpu: 4, memory: 16 }
  ],
  gpuProfiles: [{ label: 'NVIDIA-A10', maxGpu: 2 }],
  projects: [
    { id: 'p-write', name: 'Pipelines', permission: 'write' },
    { id: 'p-read', name: 'Shared results', permission: 'read' },
    { id: 'p-op', name: 'Nightly', permission: 'operator' },
    { id: 'p-none', name: 'Apps only', permission: 'none' }
  ],
  projectsTruncated: false,
  quota: { configured: { cpu: '8', gpu: '1', memory: '32' }, usage: { cpu: '2', gpu: '0', memory: '8' } },
  runtimes: [{ id: RUNTIME, label: 'PBJ Workbench · Python 3.11 · Standard' }]
}

const VALUES: ExpeditionSessionValues = { cpu: 1, gpu: 0, memory: 2, projectId: 'p-write', runtime: null }

const request = (
  id: string,
  values: Partial<ExpeditionSessionValues> = {},
  more: Partial<ExpeditionSessionRequest> = {}
): ExpeditionSessionRequest => ({ id, options: OPTIONS, sameAsLast: false, values: { ...VALUES, ...values }, ...more })

interface FakeMain {
  answers: ExpeditionSessionAnswer[]
  api: { [Call in keyof AthenaExpeditionSessionApi]: ReturnType<typeof vi.fn<AthenaExpeditionSessionApi[Call]>> }
  accepted: ExpeditionSessionValues[]
  push: (requests: ExpeditionSessionRequest[]) => void
  requests: ExpeditionSessionRequest[]
}

/** Main, stood in: it holds the open requests, checks an answer with main's own rules and tells the window. */
function fakeMain(requests: ExpeditionSessionRequest[] = []): FakeMain {
  let listener: (requests: ExpeditionSessionRequest[]) => void = () => {}

  const main: FakeMain = {
    accepted: [],
    answers: [],
    api: {
      answer: vi.fn(async (answer: ExpeditionSessionAnswer) => {
        main.answers.push(answer)
        const open = main.requests.find(entry => entry.id === answer.id)

        if (!open) {
          return { ok: false as const, reason: 'gone' as const }
        }

        if (answer.action === 'accept') {
          const checked = checkExpeditionSessionValues(answer.values, open.options)

          if ('problems' in checked) {
            return { ok: false as const, problems: checked.problems }
          }

          main.accepted.push(checked.values)
        }

        main.push(main.requests.filter(entry => entry.id !== answer.id))

        return { ok: true as const }
      }),
      onChanged: vi.fn((callback: (requests: ExpeditionSessionRequest[]) => void) => {
        listener = callback

        return () => {
          listener = () => {}
        }
      }),
      onSessionsChanged: vi.fn(() => () => {}),
      pending: vi.fn(async () => main.requests),
      sessions: vi.fn(async () => [])
    },
    push: next => {
      main.requests = next
      listener(next)
    },
    requests
  }

  return main
}

const snapshot = (options: { feature?: 'off' | 'on' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([SOL, LUNA, QWEN])

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { allowed_models: [LUNA.id, QWEN.id] },
      features: { ...(base.config.features as object), F28: options.feature ?? 'on' },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    }
  }
}

function open(main: FakeMain, config: ClientConfigSnapshot = snapshot()) {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expeditionSession: main.api }
  setClientConfigSnapshot(config)

  return render(<AthenaExpeditionSessionDialog />)
}

const field = (name: string) =>
  window.document.querySelector<HTMLSelectElement>(`[name="athena-expedition-session-${name}"]`)!

const choose = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const shown = () => screen.findByTestId('athena-expedition-session-dialog')
const gone = () => waitFor(() => expect(screen.queryByTestId('athena-expedition-session-dialog')).toBeNull())
const accept = () => fireEvent.submit(screen.getByTestId('athena-expedition-session-form'))

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
  $expeditionSessionRequests.set([])
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the models sentence', () => {
  test('names the models allowed for Expedition, a gateway model marked as not local', () => {
    expect(expeditionReadSentence(snapshot().config)).toBe(
      `What the agent reads on the workbench goes only to: ${LUNA.label} (not local), ${QWEN.label}.`
    )
    expect(expeditionReadSentence({ ...snapshot().config, expedition: { allowed_models: [] } })).toBe(
      EXPEDITION_MODEL_LINE.noModel
    )
    expect(expeditionReadSentence(null)).toBe(EXPEDITION_MODEL_LINE.noModel)
  })
})

describe('the Expedition session dialog', () => {
  test('nothing shows until main has a request; then each value is a choice of the workbench`s, with the models named', async () => {
    const main = fakeMain()

    open(main)
    await waitFor(() => expect(main.api.pending).toHaveBeenCalled())
    expect(screen.queryByTestId('athena-expedition-session-dialog')).toBeNull()

    act(() => main.push([request('r1')]))

    const dialog = await shown()

    expect(dialog.textContent).toContain(EXPEDITION_SESSION_DIALOG.title)
    expect(dialog.textContent).toContain('Nothing is done on the workbench until you accept')
    // The models what the agent reads may go to.
    expect(screen.getByTestId('athena-expedition-session-read-warning').textContent).toBe(
      expeditionReadSentence(snapshot().config)
    )
    expect(field('projectId').value).toBe('p-write')
    expect([...field('projectId').options].map(option => [option.textContent, option.disabled])).toEqual([
      ['Pipelines (write)', false],
      ['Shared results (read only)', false],
      ['Nightly (start and stop jobs)', false],
      ['Apps only (no access)', true]
    ])
    expect([...field('size').options].map(option => option.textContent)).toEqual([
      '1 vCPU · 2 GiB memory',
      '2 vCPU · 8 GiB memory',
      '4 vCPU · 16 GiB memory'
    ])
    expect([...field('gpu').options].map(option => option.textContent)).toEqual(['None', '1 GPU', '2 GPUs'])
    expect([...field('runtime').options].map(option => option.textContent)).toEqual([
      EXPEDITION_SESSION_DIALOG.anyRuntime,
      'PBJ Workbench · Python 3.11 · Standard'
    ])
    expect(dialog.textContent).toContain('NVIDIA-A10 (up to 2 per job)')
    expect(screen.getByTestId('athena-expedition-session-quota').textContent).toBe(
      'Your quota on the workbench: 8 vCPU, 32 GiB memory, 1 GPU (in use now: 2 vCPU, 8 GiB memory, 0 GPU).'
    )
    expect(screen.getByTestId('athena-expedition-session-permission').textContent).toContain(
      EXPEDITION_SESSION_DIALOG.permissions.write
    )
    // No credential is asked for here.
    expect(window.document.querySelector('input[type="password"]')).toBeNull()
    expect(dialog.textContent).not.toMatch(/Hermes|api key|token/i)
    expect(main.answers).toEqual([])
  })

  // F39 slice 05: main names the Athena project the chat is in, only with row F39 on.
  test.each([false, true])('a session of an Athena project names it (same as last time: %s)', async sameAsLast => {
    const main = fakeMain([request('r1', {}, { project: 'Cohort study', sameAsLast })])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-expedition-session-project').textContent).toBe(
      `${SESSION_PROJECT.is}Cohort study${SESSION_PROJECT.accept}`
    )

    act(() => main.push([request('r2', {}, { sameAsLast })]))
    expect(screen.queryByTestId('athena-expedition-session-project')).toBeNull()
  })

  test('the user`s permission follows the project chosen: a read-only project says the session is read-only', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    choose('projectId', 'p-read')
    expect(screen.getByTestId('athena-expedition-session-permission').textContent).toContain(
      'this session is read-only'
    )
    choose('projectId', 'p-op')
    expect(screen.getByTestId('athena-expedition-session-permission').textContent).toContain(
      EXPEDITION_SESSION_DIALOG.permissions.operator
    )
  })

  test('Accept sends the values as the user left them, and the dialog closes', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    choose('projectId', 'p-read')
    choose('size', '4|16')
    choose('gpu', '1')
    choose('runtime', RUNTIME)
    accept()
    await gone()
    expect(main.answers).toEqual([
      { action: 'accept', id: 'r1', values: { cpu: 4, gpu: 1, memory: 16, projectId: 'p-read', runtime: RUNTIME } }
    ])
    expect(main.accepted).toEqual([{ cpu: 4, gpu: 1, memory: 16, projectId: 'p-read', runtime: RUNTIME }])
  })

  test('a proposed size that is no profile is offered as proposed, first', async () => {
    const main = fakeMain([request('r1', { cpu: 3, memory: 12 })])

    open(main)
    await shown()
    expect(field('size').value).toBe('3|12')
    expect(field('size').options[0]!.textContent).toBe('3 vCPU · 12 GiB memory (proposed)')
  })

  test('main`s refusal of a value is said at its field, and the dialog stays', async () => {
    const main = fakeMain([request('r1')])

    main.api.answer.mockResolvedValueOnce({ ok: false, problems: { projectId: 'not_listed' } })
    open(main)
    await shown()
    accept()
    expect((await screen.findByTestId('athena-expedition-session-problem-projectId')).textContent).toBe(
      EXPEDITION_SESSION_PROBLEMS.projectId.not_listed
    )
    expect(screen.getByTestId('athena-expedition-session-dialog')).toBeTruthy()
  })

  test('Cancel and Escape answer Cancel; a click outside answers nothing', async () => {
    const main = fakeMain([request('r1'), request('r2')])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-expedition-session-more').textContent).toBe('1 more chat is waiting.')
    fireEvent.pointerDown(window.document.body)
    expect(main.answers).toEqual([])
    fireEvent.click(screen.getByText(EXPEDITION_SESSION_DIALOG.cancel))
    await waitFor(() => expect(main.answers).toEqual([{ action: 'cancel', id: 'r1' }]))
    await waitFor(() => expect(field('projectId')).toBeTruthy())
    fireEvent.keyDown(window.document.activeElement ?? window.document.body, { key: 'Escape' })
    await waitFor(() => expect(main.answers.at(-1)).toEqual({ action: 'cancel', id: 'r2' }))
    await gone()
  })

  test('"Same as last time" is a short list with Use and Edit; Use accepts the values as they are', async () => {
    const values = { cpu: 2, gpu: 1, memory: 8, projectId: 'p-write', runtime: RUNTIME }
    const main = fakeMain([request('r1', values, { sameAsLast: true })])

    open(main)
    await shown()
    expect(screen.getByTestId('athena-expedition-session-same')).toBeTruthy()
    expect(screen.queryByTestId('athena-expedition-session-form')).toBeNull()
    // The models are named in this form too.
    expect(screen.getByTestId('athena-expedition-session-read-warning').textContent).toContain(LUNA.label)
    expect(expeditionSessionSummaryRows(request('r1', values))).toEqual([
      { label: 'Project', value: 'Pipelines' },
      { label: 'Your permission', value: 'write' },
      { label: 'Largest job', value: '2 vCPU · 8 GiB memory · 1 GPU' },
      { label: 'Runtime', value: 'PBJ Workbench · Python 3.11 · Standard' }
    ])
    fireEvent.click(screen.getByText(EXPEDITION_SESSION_DIALOG.use))
    await gone()
    expect(main.answers).toEqual([{ action: 'accept', id: 'r1', values }])
  })

  test('Edit shows the fields with the same values', async () => {
    const main = fakeMain([request('r1', { cpu: 2, memory: 8 }, { sameAsLast: true })])

    open(main)
    await shown()
    fireEvent.click(screen.getByText(EXPEDITION_SESSION_DIALOG.edit))
    expect(await screen.findByTestId('athena-expedition-session-form')).toBeTruthy()
    expect(field('size').value).toBe('2|8')
  })

  test('with no GPU profile the GPUs are none, and an unknown quota says so', async () => {
    const main = fakeMain([request('r1', {}, { options: { ...OPTIONS, gpuProfiles: [], quota: null } })])

    open(main)
    const dialog = await shown()

    expect(field('gpu').disabled).toBe(true)
    expect([...field('gpu').options].map(option => option.textContent)).toEqual(['None'])
    expect(dialog.textContent).toContain(EXPEDITION_SESSION_DIALOG.gpuNoProfile)
    expect(screen.getByTestId('athena-expedition-session-quota').textContent).toBe(
      EXPEDITION_SESSION_DIALOG.quotaUnknown
    )
  })

  test('with row F28 off nothing is asked and nothing shows', async () => {
    const main = fakeMain([request('r1')])

    open(main, snapshot({ feature: 'off' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(main.api.pending).not.toHaveBeenCalled()
    expect(screen.queryByTestId('athena-expedition-session-dialog')).toBeNull()
  })
})
