// F19 slice 19: the session dialog of the HPC cluster. A request main holds open is shown with the working
// directory, the account, the partition and the environment setup in fields the user can change; Accept sends the
// values as the user left them, and main's refusal of one is said at its field; Cancel, Escape and the X answer
// Cancel; a click outside answers nothing; a window that opens later asks main what is waiting; and nothing shows
// with row F19 off or in a stock build.
// Slice 20: a request main marks as the same as last time opens as one line with a summary, Use and Edit; Use
// accepts the saved values, and Edit shows the fields.
// Slice 47: how the dialog reads. The fields have the layout of the HPC cluster settings, in four groups; the main
// button is filled and the other outlined; an Accept that is refused puts
// the cursor in the first field with a problem; "Same as last time" shows the saved session as a short list.
// Slice 48: there are no read folders; the note that what the agent reads goes to the model is at the top of the
// dialog, in both its forms, and stands out.
// Main is a stand-in (`window.athenaDesktop.hpcSession`) that checks with main's own rules;
// electron/athena/hpc-agent-session.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaHpcSessionApi,
  checkHpcSessionValues,
  type HpcSessionAnswer,
  type HpcSessionRequest,
  type HpcSessionValues
} from '../../../electron/athena/hpc-agent-session-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { HPC_FIELD } from './hpc-field'
import { hpcReadSentence } from './hpc-model-note'
import { $hpcSessionRequests } from './hpc-session'
import {
  AthenaHpcSessionDialog,
  HPC_SESSION_DIALOG,
  HPC_SESSION_EXAMPLES,
  HPC_SESSION_PROBLEMS,
  hpcSessionSummary,
  hpcSessionSummaryRows
} from './hpc-session-dialog'
import { LUNA, managedSnapshot } from './managed-models-fixture'
import { SESSION_PROJECT } from './session-project-note'

const FOLDER = '/hpf/largeprojects/tcagstor/users/researcher1'

const VALUES: HpcSessionValues = {
  account: 'lab_a',
  environmentSetup: 'module load R/4.3',
  partition: 'short',
  workingDirectory: FOLDER,
  writeFolders: []
}

const request = (id: string, values: Partial<HpcSessionValues> = {}, sameAsLast = false): HpcSessionRequest => ({
  id,
  sameAsLast,
  values: { ...VALUES, ...values }
})

interface FakeMain {
  /** Every answer the window sent. */
  answers: HpcSessionAnswer[]
  api: { [Call in keyof AthenaHpcSessionApi]: ReturnType<typeof vi.fn<AthenaHpcSessionApi[Call]>> }
  /** The sessions main accepted, as it would keep them. */
  accepted: HpcSessionValues[]
  /** Main opens a request, or closes them, and tells the window. */
  push: (requests: HpcSessionRequest[]) => void
  requests: HpcSessionRequest[]
}

/** Main, stood in: it holds the open requests, checks an answer with main's own rules and tells the window. */
function fakeMain(requests: HpcSessionRequest[] = []): FakeMain {
  let listener: (requests: HpcSessionRequest[]) => void = () => {}

  const main: FakeMain = {
    accepted: [],
    answers: [],
    api: {
      answer: vi.fn(async (answer: HpcSessionAnswer) => {
        main.answers.push(answer)

        if (!main.requests.some(open => open.id === answer.id)) {
          return { ok: false as const, reason: 'gone' as const }
        }

        if (answer.action === 'accept') {
          const checked = checkHpcSessionValues(answer.values)

          if ('problems' in checked) {
            return { ok: false as const, problems: checked.problems }
          }

          main.accepted.push(checked.values)
        }

        main.push(main.requests.filter(open => open.id !== answer.id))

        return { ok: true as const }
      }),
      onChanged: vi.fn((callback: (requests: HpcSessionRequest[]) => void) => {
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
    requests
  }

  return main
}

const snapshot = (options: { feature?: 'off' | 'on'; variant?: 'stock' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), ...(options.feature ? { F19: options.feature } : {}) },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    },
    ...(options.variant ? { variant: options.variant } : {})
  }
}

function open(main: FakeMain, config: ClientConfigSnapshot = snapshot()) {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcSession: main.api }
  setClientConfigSnapshot(config)

  return render(<AthenaHpcSessionDialog />)
}

const field = (name: string) =>
  window.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="athena-hpc-session-${name}"]`)!

const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const shown = () => screen.findByTestId('athena-hpc-session-dialog')
const gone = () => waitFor(() => expect(screen.queryByTestId('athena-hpc-session-dialog')).toBeNull())
const accept = () => fireEvent.submit(screen.getByTestId('athena-hpc-session-form'))

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
  $hpcSessionRequests.set([])
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the HPC session dialog', () => {
  test('nothing shows until main has a request; then the values are in editable fields, with Accept and Cancel', async () => {
    const main = fakeMain()

    open(main)
    await waitFor(() => expect(main.api.pending).toHaveBeenCalled())
    expect(screen.queryByTestId('athena-hpc-session-dialog')).toBeNull()

    act(() => main.push([request('r1')]))

    const dialog = await shown()

    expect(dialog.textContent).toContain(HPC_SESSION_DIALOG.title)
    expect(dialog.textContent).toContain('Nothing runs on the cluster until you accept')
    expect(['workingDirectory', 'account', 'partition', 'environmentSetup'].map(name => field(name).value)).toEqual([
      FOLDER,
      'lab_a',
      'short',
      'module load R/4.3'
    ])
    expect(field('environmentSetup').tagName).toBe('TEXTAREA')
    expect(['workingDirectory', 'account', 'partition', 'environmentSetup'].some(name => field(name).disabled)).toBe(
      false
    )
    expect(screen.getByText(HPC_SESSION_DIALOG.accept)).toBeTruthy()
    expect(screen.getByText(HPC_SESSION_DIALOG.cancel)).toBeTruthy()
    // No credential is asked for here.
    expect(window.document.querySelector('input[type="password"]')).toBeNull()
    expect(dialog.textContent).not.toMatch(/Hermes/i)
    expect(main.answers).toEqual([])
  })

  test('a window that opens while a request waits asks main and shows it', async () => {
    const main = fakeMain([request('r1', { account: null, environmentSetup: '', partition: null })])

    open(main)
    await shown()
    expect(['account', 'partition', 'environmentSetup'].map(name => field(name).value)).toEqual(['', '', ''])
  })

  test('Accept sends the values as shown, and the dialog closes', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    accept()
    await gone()
    expect(main.answers).toEqual([
      {
        action: 'accept',
        id: 'r1',
        // Not ticked unless the user ticks it (slice 31).
        jobNotices: false,
        values: {
          account: 'lab_a',
          environmentSetup: 'module load R/4.3',
          partition: 'short',
          workingDirectory: FOLDER,
          writeFolders: ''
        }
      }
    ])
    expect(main.accepted).toEqual([VALUES])
  })

  test('values the user changed are the ones sent', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    type('workingDirectory', `${FOLDER}/run2`)
    type('account', 'lab_b')
    type('partition', '')
    type('environmentSetup', 'module load R/4.4\nexport THREADS=4')
    accept()
    await gone()
    expect(main.accepted).toEqual([
      {
        account: 'lab_b',
        environmentSetup: 'module load R/4.4\nexport THREADS=4',
        partition: null,
        workingDirectory: `${FOLDER}/run2`,
        writeFolders: []
      }
    ])
  })

  test('the write folders are shown one per line, and a folder typed there is sent only on Accept; there are no read folders', async () => {
    const main = fakeMain([request('r1', { writeFolders: ['/scratch/researcher1', '/hpf/projects/lab/results'] })])

    open(main)

    const dialog = await shown()

    expect(field('writeFolders').tagName).toBe('TEXTAREA')
    expect(field('writeFolders').value).toBe('/scratch/researcher1\n/hpf/projects/lab/results')
    // Slice 48: the agent reads anywhere the user's account may, so there is no field of read folders.
    expect(window.document.querySelector('[name="athena-hpc-session-readFolders"]')).toBeNull()
    expect(dialog.textContent).not.toMatch(/read folders/i)
    expect(dialog.textContent).toContain('The agent may always write files here')

    // The user takes a write folder out and adds one. Typing sends nothing.
    type('writeFolders', '/scratch/researcher1\n\n  /hpf/projects/lab/figures/  \n')
    expect(main.answers).toEqual([])
    expect(main.accepted).toEqual([])

    accept()
    await gone()
    expect(main.answers).toHaveLength(1)
    expect(main.answers[0]).toMatchObject({ action: 'accept' })
    expect((main.answers[0] as { values: object }).values).not.toHaveProperty('readFolders')
    expect(main.accepted).toEqual([{ ...VALUES, writeFolders: ['/scratch/researcher1', '/hpf/projects/lab/figures'] }])
  })

  test('a folder main would refuse is named at its field before anything is sent', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    type('writeFolders', '/scratch/researcher1\nresults')
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-writeFolders')).textContent).toBe(
      HPC_SESSION_PROBLEMS.writeFolders.not_absolute
    )
    expect(main.answers).toEqual([])

    type('writeFolders', '/hpf')
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-writeFolders')).textContent).toBe(
      HPC_SESSION_PROBLEMS.writeFolders.shared_parent
    )
    expect(main.answers).toEqual([])

    type('writeFolders', Array.from({ length: 17 }, (_, n) => `/scratch/researcher1/f${n}`).join('\n'))
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-writeFolders')).textContent).toBe(
      HPC_SESSION_PROBLEMS.writeFolders.too_many
    )
    expect(main.answers).toEqual([])
  })

  test('Cancel answers Cancel and nothing is accepted', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    type('account', 'lab_b')
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.cancel))
    await gone()
    expect(main.answers).toEqual([{ action: 'cancel', id: 'r1' }])
    expect(main.accepted).toEqual([])
  })

  test('Escape and the X answer Cancel; a click outside answers nothing', async () => {
    const main = fakeMain([request('r1')])

    open(main)

    const dialog = await shown()

    fireEvent.pointerDown(window.document.body)
    fireEvent.click(window.document.body)
    expect(main.answers).toEqual([])
    expect(screen.getByTestId('athena-hpc-session-dialog')).toBeTruthy()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await gone()
    expect(main.answers).toEqual([{ action: 'cancel', id: 'r1' }])

    act(() => main.push([request('r2')]))
    await shown()
    fireEvent.click(window.document.querySelector('[data-slot="dialog-close-button"]')!)
    await gone()
    expect(main.answers.at(-1)).toEqual({ action: 'cancel', id: 'r2' })
    expect(main.accepted).toEqual([])
  })

  test('a value main would refuse is named at its field before anything is sent', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    type('workingDirectory', 'relative/path')
    type('account', 'not an account')
    accept()

    expect((await screen.findByTestId('athena-hpc-session-problem-workingDirectory')).textContent).toBe(
      HPC_SESSION_PROBLEMS.workingDirectory.not_absolute
    )
    expect(screen.getByTestId('athena-hpc-session-problem-account').textContent).toBe(
      HPC_SESSION_PROBLEMS.account.invalid
    )
    expect(main.answers).toEqual([])

    // Typing in a field takes its problem away; the corrected values go through.
    type('workingDirectory', FOLDER)
    expect(screen.queryByTestId('athena-hpc-session-problem-workingDirectory')).toBeNull()
    type('account', '')
    accept()
    await gone()
    expect(main.accepted).toEqual([{ ...VALUES, account: null }])
  })

  test('what main refuses after the dialog let it through is said too, and the dialog stays', async () => {
    const main = fakeMain([request('r1')])

    main.api.answer.mockResolvedValueOnce({ ok: false, problems: { environmentSetup: 'invalid' } })
    open(main)
    await shown()
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-environmentSetup')).textContent).toBe(
      HPC_SESSION_PROBLEMS.environmentSetup.invalid
    )
    expect(screen.getByTestId('athena-hpc-session-dialog')).toBeTruthy()

    // Main did not answer at all (the row went off under the dialog): said, and the dialog stays.
    main.api.answer.mockRejectedValueOnce(new Error('refused_by_policy: ipc athena:hpc:session:answer'))
    accept()
    expect((await screen.findByTestId('athena-hpc-session-error')).textContent).toBe(HPC_SESSION_DIALOG.failed)
  })

  test('a folder the administrator keeps Athena out of is refused by main, and the dialog says why and stays (slice 25)', async () => {
    const main = fakeMain([request('r1')])

    main.api.answer.mockResolvedValueOnce({
      ok: false,
      problems: { workingDirectory: 'denied_path', writeFolders: 'denied_path' }
    })
    open(main)
    await shown()
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-workingDirectory')).textContent).toBe(
      HPC_SESSION_PROBLEMS.workingDirectory.denied_path
    )
    expect(screen.getByTestId('athena-hpc-session-problem-writeFolders').textContent).toBe(
      HPC_SESSION_PROBLEMS.writeFolders.denied_path
    )
    expect(HPC_SESSION_PROBLEMS.writeFolders.denied_path).toMatch(/administrator does not allow Athena/)
    expect(screen.getByTestId('athena-hpc-session-dialog')).toBeTruthy()
    expect(main.accepted).toEqual([])
  })

  test('a request answered in another window, or closed by main, closes here', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    act(() => main.push([]))
    await gone()
    expect(main.answers).toEqual([])

    // Answered elsewhere between main's push and this window's Accept: gone, and the dialog closes.
    act(() => main.push([request('r2')]))
    await shown()
    main.requests = []
    accept()
    await gone()
    expect(main.accepted).toEqual([])
  })

  test('one request at a time, the oldest first, with the number still waiting', async () => {
    const main = fakeMain([request('r1'), request('r2', { workingDirectory: `${FOLDER}/other` })])

    open(main)
    await shown()
    expect(field('workingDirectory').value).toBe(FOLDER)
    expect(screen.getByTestId('athena-hpc-session-more').textContent).toBe(HPC_SESSION_DIALOG.more(1))

    accept()
    await waitFor(() => expect(field('workingDirectory').value).toBe(`${FOLDER}/other`))
    expect(screen.queryByTestId('athena-hpc-session-more')).toBeNull()
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.cancel))
    await gone()
    expect(main.answers.map(answer => [answer.action, answer.id])).toEqual([
      ['accept', 'r1'],
      ['cancel', 'r2']
    ])
  })

  test('with row F19 off, and in a stock build, main is not asked and nothing shows', async () => {
    for (const config of [snapshot({ feature: 'off' }), snapshot({ variant: 'stock' })]) {
      const main = fakeMain([request('r1')])

      open(main, config)
      await act(async () => {})
      expect(main.api.pending).not.toHaveBeenCalled()
      expect(screen.queryByTestId('athena-hpc-session-dialog')).toBeNull()
      cleanup()
    }
  })

  test('the row going off under an open dialog closes it', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    act(() => setClientConfigSnapshot(snapshot({ feature: 'off' })))
    await gone()
    expect(main.answers).toEqual([])
  })
})

describe('the HPC session dialog, same as last time', () => {
  const SAME = `${HPC_SESSION_DIALOG.sameAsLast}: ${FOLDER} · no other folders · account lab_a · partition short · setup: module load R/4.3`

  test('a request that is the same as last time shows one line with a summary, and Use and Edit', async () => {
    const main = fakeMain([request('r1', {}, true)])

    open(main)

    const dialog = await shown()

    expect(screen.getByTestId('athena-hpc-session-summary').textContent).toBe(SAME)
    expect(dialog.textContent).toContain('Nothing runs on the cluster until you accept')
    // One line: no fields, and no Accept.
    expect(screen.queryByTestId('athena-hpc-session-form')).toBeNull()
    expect(window.document.querySelector('[name^="athena-hpc-session-"]')).toBeNull()
    expect(screen.queryByText(HPC_SESSION_DIALOG.accept)).toBeNull()
    expect(screen.getByText(HPC_SESSION_DIALOG.use)).toBeTruthy()
    expect(screen.getByText(HPC_SESSION_DIALOG.edit)).toBeTruthy()
    expect(main.answers).toEqual([])
  })

  test('Use accepts the saved session as it is', async () => {
    const main = fakeMain([request('r1', {}, true)])

    open(main)
    await shown()
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.use))
    await gone()
    expect(main.answers).toEqual([{ action: 'accept', id: 'r1', jobNotices: false, values: VALUES }])
    expect(main.accepted).toEqual([VALUES])
  })

  test('"Let the agent go on when a job ends" is in both forms, not ticked, and kept across Edit (slice 31)', async () => {
    const main = fakeMain([request('r1', {}, true)])

    open(main)
    await shown()

    const box = () => screen.getByTestId('athena-hpc-session-job-notices')

    expect(box().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(HPC_SESSION_DIALOG.jobNotices)).toBeTruthy()
    expect(HPC_SESSION_DIALOG.jobNoticesHint).toContain('uses the model and is captured')
    expect(HPC_SESSION_DIALOG.jobNoticesHint).toContain('you get a notification')

    fireEvent.click(box())
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.edit))
    expect(await screen.findByTestId('athena-hpc-session-form')).toBeTruthy()
    expect(box().getAttribute('aria-checked')).toBe('true')

    accept()
    await gone()
    expect(main.answers).toEqual([expect.objectContaining({ action: 'accept', id: 'r1', jobNotices: true })])
  })

  test('Edit leads to the full dialog, and what is accepted there is what was edited', async () => {
    const main = fakeMain([request('r1', {}, true)])

    open(main)
    await shown()
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.edit))

    expect(await screen.findByTestId('athena-hpc-session-form')).toBeTruthy()
    expect(screen.queryByTestId('athena-hpc-session-same')).toBeNull()
    expect(['workingDirectory', 'account', 'partition', 'environmentSetup'].map(name => field(name).value)).toEqual([
      FOLDER,
      'lab_a',
      'short',
      'module load R/4.3'
    ])
    expect(main.answers).toEqual([])

    type('partition', 'long')
    accept()
    await gone()
    expect(main.accepted).toEqual([{ ...VALUES, partition: 'long' }])
  })

  test('Escape on the one line answers Cancel; a request that is not the same opens in full', async () => {
    const main = fakeMain([request('r1', {}, true), request('r2', { account: 'lab_b' })])

    open(main)
    fireEvent.keyDown(await shown(), { key: 'Escape' })
    await waitFor(() => expect(main.answers).toEqual([{ action: 'cancel', id: 'r1' }]))
    expect(main.accepted).toEqual([])
    // The next request differs from what was saved: main did not mark it, and the fields show.
    await waitFor(() => expect(screen.getByTestId('athena-hpc-session-form')).toBeTruthy())
    expect(field('account').value).toBe('lab_b')
    expect(screen.queryByTestId('athena-hpc-session-same')).toBeNull()
  })

  test('saved values main no longer takes open the fields, with what is wrong', async () => {
    const main = fakeMain([request('r1', { workingDirectory: '/hpf' }, true)])

    open(main)
    await shown()
    fireEvent.click(screen.getByText(HPC_SESSION_DIALOG.use))
    expect(await screen.findByTestId('athena-hpc-session-form')).toBeTruthy()
    expect(main.accepted).toEqual([])
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-workingDirectory')).textContent).toBe(
      HPC_SESSION_PROBLEMS.workingDirectory.shared_parent
    )
  })

  test('the summary names what is not set, and shortens a long setup to its first line', () => {
    expect(hpcSessionSummary({ ...VALUES, account: null, environmentSetup: '', partition: null })).toBe(
      `${FOLDER} · no other folders · no account · no partition · no setup`
    )
    expect(
      hpcSessionSummary({ ...VALUES, environmentSetup: 'module load R/4.3\nconda activate rna\nexport THREADS=4' })
    ).toBe(`${FOLDER} · no other folders · account lab_a · partition short · setup: module load R/4.3…`)
    expect(hpcSessionSummary({ ...VALUES, environmentSetup: `export LONG=${'x'.repeat(80)}` })).toBe(
      `${FOLDER} · no other folders · account lab_a · partition short · setup: export LONG=${'x'.repeat(48)}…`
    )
    // The folders the user accepts with one click are in the line.
    expect(hpcSessionSummary({ ...VALUES, writeFolders: ['/scratch/researcher1', '/hpf/x/y'] })).toBe(
      `${FOLDER} · also writes in /scratch/researcher1, /hpf/x/y · account lab_a · partition short · setup: module load R/4.3`
    )
  })
})

// Each name in a row of its own.
const IS = `${SESSION_PROJECT.is}Cohort study`
const WAS = `${SESSION_PROJECT.before}Old study`

// F39 slice 17: main lets small jobs go only after a session that was accepted in a dialog that said this.
test.each([false, true])('in a project that runs small jobs the dialog says that they start without asking (same as last time: %s)', async same => {
  const main = fakeMain([{ ...request('r1', {}, same), project: 'Cohort study', smallJobs: true }])

  open(main)
  await shown()

  const note = screen.getByTestId('athena-hpc-session-small-jobs')

  expect(note.textContent).toBe(HPC_SESSION_DIALOG.smallJobs)
  // Read with the dialog's title, and not only seen.
  expect(window.document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)?.contains(note)).toBe(true)

  act(() => main.push([{ ...request('r2', {}, same), project: 'Cohort study' }]))
  expect(screen.queryByTestId('athena-hpc-session-small-jobs')).toBeNull()
})

// F39 slices 04 and 05: main names the project the chat is in, only with row F39 on.
test.each([false, true])('a session of a project names it (same as last time: %s)', async same => {
  const main = fakeMain([{ ...request('r1', {}, same), project: 'Cohort study' }])

  open(main)
  await shown()
  expect(screen.getByTestId('athena-hpc-session-project').textContent).toBe(IS + SESSION_PROJECT.accept)

  act(() => main.push([request('r2', {}, same)]))
  expect(screen.queryByTestId('athena-hpc-session-project')).toBeNull()
})

test('a session of a project says what else main knows of it', async () => {
  const main = fakeMain([{ ...request('r1'), project: 'Cohort study', projectBefore: 'Old study', projectFolder: true }])
  const said = () => screen.getByTestId('athena-hpc-session-project').textContent

  open(main)
  await shown()
  expect(said()).toBe(
    `${IS}${WAS}${SESSION_PROJECT.accept} ${SESSION_PROJECT.folder}`
  )

  // The chat left its project; and one whose project main could not find out.
  act(() => main.push([{ ...request('r2'), projectBefore: 'Old study' }]))
  expect(said()).toBe(WAS)
  act(() => main.push([{ ...request('r3'), projectUnknown: true }]))
  expect(said()).toBe(SESSION_PROJECT.unknown)
  act(() => main.push([{ ...request('r4'), project: 'Cohort study', projectBefore: 'Old study', projectMore: true }]))
  expect(said()).toBe(
    `${IS}${WAS}${SESSION_PROJECT.accept} ${SESSION_PROJECT.more}`
  )
})

describe('the HPC session dialog: how it reads', () => {
  const NAMES = ['workingDirectory', 'account', 'partition', 'environmentSetup', 'writeFolders']

  const described = (name: string) =>
    (field(name).getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map(id => window.document.getElementById(id)?.textContent ?? null)

  const groupOf = (name: string) => field(name).closest('section')!.querySelector('h3')!.textContent
  const button = (text: string) => screen.getByText(text).closest('button')!

  test('one sentence at the top says what Athena asks for', async () => {
    open(fakeMain([request('r1')]))

    const dialog = await shown()
    const description = dialog.querySelector('[data-slot="dialog-description"]')!

    expect(description.textContent).toBe(`${HPC_SESSION_DIALOG.intro}${HPC_SESSION_DIALOG.introNote}`)
    expect(HPC_SESSION_DIALOG.intro).toBe('Athena wants to work on the HPC cluster in this chat with these settings.')
    expect(dialog.getAttribute('aria-describedby')).toBe(description.id)
  })

  test('each field has its label, its hint as its description, and an example while it is empty', async () => {
    open(fakeMain([request('r1', { account: null, environmentSetup: '', partition: null })]))
    await shown()

    const labels: [string, string, string][] = [
      ['workingDirectory', HPC_SESSION_DIALOG.workingDirectory, HPC_SESSION_DIALOG.workingDirectoryHint],
      ['account', HPC_SESSION_DIALOG.account, HPC_SESSION_DIALOG.accountHint],
      ['partition', HPC_SESSION_DIALOG.partition, HPC_SESSION_DIALOG.partitionHint],
      ['environmentSetup', HPC_SESSION_DIALOG.environmentSetup, HPC_SESSION_DIALOG.environmentSetupHint],
      ['writeFolders', HPC_SESSION_DIALOG.writeFolders, HPC_SESSION_DIALOG.writeFoldersHint]
    ]

    for (const [name, label, hint] of labels) {
      expect(screen.getByLabelText(label), name).toBe(field(name))
      expect(described(name), name).toContain(hint)
      // The partition has no example (F23), as in the settings form.
      expect(field(name).getAttribute('placeholder'), name)[name === 'partition' ? 'toBeNull' : 'toBeTruthy']()
    }

    // The fields come in the order of the groups.
    expect(
      [...window.document.querySelectorAll('[name^="athena-hpc-session-"]')].map(node => node.getAttribute('name'))
    ).toEqual(NAMES.map(name => `athena-hpc-session-${name}`))
    expect(NAMES.map(groupOf)).toEqual(['Where it works', 'Slurm defaults', 'Slurm defaults', 'Environment', 'Folders'])

    // "Optional" is a tag; the working directory is the one field that is needed.
    const tagged = (name: string) =>
      field(name).closest('[data-athena-hpc-field]')!.textContent!.includes(HPC_FIELD.optional)

    expect(NAMES.map(tagged)).toEqual([false, true, true, true, true])
    expect(NAMES.map(name => field(name).getAttribute('aria-required'))).toEqual(['true', null, null, null, null])

    // Names are short fields; paths, lists and the setup take the width, in the monospace font.
    const short = (name: string) => field(name).className.includes('max-w-[18rem]')
    const mono = (name: string) => field(name).className.includes('font-mono')

    expect(NAMES.map(short)).toEqual([false, true, true, false, false])
    expect(NAMES.map(mono)).toEqual([true, false, false, true, true])
  })

  test('the examples are values the dialog itself takes', () => {
    expect(checkHpcSessionValues({ ...HPC_SESSION_EXAMPLES, writeFolders: '' })).toEqual({
      values: { ...HPC_SESSION_EXAMPLES, partition: null, writeFolders: [] }
    })
  })

  test('the note that what the agent reads goes to the model is at the top of the dialog, and stands out (slice 48)', async () => {
    open(fakeMain([request('r1')]))
    await shown()

    const note = screen.getByTestId('athena-hpc-session-read-warning')
    const body = screen.getByTestId('athena-hpc-session-body')

    expect(note.getAttribute('role')).toBe('note')
    // F26 slice 14: the models it goes to, from the config.
    expect(note.textContent).toBe(hpcReadSentence($clientConfig.get()?.config ?? null))
    // At the top: the first thing under the title and the sentence, above every field.
    expect(body.firstElementChild).toBe(note)
    expect(note.compareDocumentPosition(field('workingDirectory')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // No field describes itself with it, and it is the dialog's only note.
    expect(described('writeFolders')).toEqual([HPC_SESSION_DIALOG.writeFoldersHint])
    expect(screen.getAllByRole('note')).toEqual([note])
  })

  test('"Same as last time" has the note at its top too', async () => {
    open(fakeMain([request('r1', {}, true)]))
    await shown()

    const note = screen.getByTestId('athena-hpc-session-read-warning')

    expect(screen.getByTestId('athena-hpc-session-same').contains(note)).toBe(true)
    expect(screen.getByTestId('athena-hpc-session-body').firstElementChild).toBe(note)
    expect(note.textContent).toBe(hpcReadSentence($clientConfig.get()?.config ?? null))
  })

  test('the fields scroll inside the dialog, and the buttons are outside what scrolls', async () => {
    open(fakeMain([request('r1'), request('r2')]))
    await shown()

    const body = screen.getByTestId('athena-hpc-session-body')

    expect(body.className).toContain('overflow-y-auto')
    expect(NAMES.every(name => body.contains(field(name)))).toBe(true)
    expect(body.contains(button(HPC_SESSION_DIALOG.accept))).toBe(false)
    expect(body.contains(button(HPC_SESSION_DIALOG.cancel))).toBe(false)
    expect(body.contains(screen.getByTestId('athena-hpc-session-more'))).toBe(false)
    // Accept is the main button, and the one Enter in a field presses; Cancel is the other.
    expect(button(HPC_SESSION_DIALOG.accept).getAttribute('type')).toBe('submit')
    expect(button(HPC_SESSION_DIALOG.accept).getAttribute('data-variant')).toBe('default')
    expect(button(HPC_SESSION_DIALOG.cancel).getAttribute('data-variant')).toBe('outline')
  })

  test('a problem is said directly under its field, and a refused Accept puts the cursor in the first one', async () => {
    open(fakeMain([request('r1')]))
    await shown()
    type('account', 'not an account')
    type('writeFolders', 'relative/path')
    accept()

    const problem = await screen.findByTestId('athena-hpc-session-problem-account')

    expect(problem.previousElementSibling).toBe(field('account'))
    expect(problem.getAttribute('role')).toBe('alert')
    expect(field('account').getAttribute('aria-invalid')).toBe('true')
    expect(described('account')).toEqual([HPC_SESSION_PROBLEMS.account.invalid, HPC_SESSION_DIALOG.accountHint])
    expect(field('workingDirectory').getAttribute('aria-invalid')).toBeNull()
    await waitFor(() => expect(window.document.activeElement).toBe(field('account')))

    // Putting one right does not move the user to the next.
    type('account', 'lab_b')
    expect(screen.queryByTestId('athena-hpc-session-problem-account')).toBeNull()
    expect(screen.getByTestId('athena-hpc-session-problem-writeFolders')).toBeTruthy()
    await act(async () => {})
    expect(window.document.activeElement).toBe(field('account'))
  })

  test('"Same as last time" shows the saved session as a short list, with Use as the main button', async () => {
    const values = { writeFolders: ['/scratch/researcher1', '/hpf/x/y'] }

    open(fakeMain([request('r1', values, true)]))

    const dialog = await shown()
    const list = screen.getByTestId('athena-hpc-session-summary-list')
    const rows = [...list.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling!.textContent])

    expect(dialog.textContent).toContain(HPC_SESSION_DIALOG.sameAsLast)
    expect(rows).toEqual([
      ['Working directory', FOLDER],
      ['Write folders', '/scratch/researcher1\n/hpf/x/y'],
      ['Slurm account', 'lab_a'],
      ['Slurm partition', 'short'],
      ['Environment setup', 'module load R/4.3']
    ])
    // The one sentence stays, for a screen reader; the list is the same session for the eye.
    expect(list.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByTestId('athena-hpc-session-summary').className).toContain('sr-only')
    expect(button(HPC_SESSION_DIALOG.use).getAttribute('data-variant')).toBe('default')
    expect(button(HPC_SESSION_DIALOG.edit).getAttribute('data-variant')).toBe('outline')
    expect(screen.getByTestId('athena-hpc-session-body').contains(button(HPC_SESSION_DIALOG.use))).toBe(false)
  })

  test('the short list says what is not set, and shortens a long setup to its first line', () => {
    const said = (values: Partial<HpcSessionValues>) =>
      hpcSessionSummaryRows({ ...VALUES, ...values }).map(row => [row.value, row.mono])

    expect(said({ account: null, environmentSetup: '', partition: null })).toEqual([
      [FOLDER, true],
      ['The working directory only', false],
      ['None', false],
      ['None', false],
      ['None', false]
    ])
    expect(said({ environmentSetup: 'module load R/4.3\nconda activate rna' })[4]).toEqual(['module load R/4.3…', true])
  })
})

describe('the HPC session dialog: what it says of the cluster (F23)', () => {
  test('a proposal with no write folders shows none, and the dialog names no scratch folder', async () => {
    open(fakeMain([request('r1', { writeFolders: [] })]))

    const dialog = await shown()

    expect(field('writeFolders').value).toBe('')
    expect(dialog.textContent).not.toMatch(/scratch/i)
  })

  test('the partition says when to leave it empty and shows no example', async () => {
    open(fakeMain([request('r1', { partition: null })]))

    const dialog = await shown()

    expect(dialog.textContent).toContain(
      'Leave empty unless the HPC team gave you one. The cluster chooses from what a job asks for.'
    )
    expect(field('partition').value).toBe('')
    expect(field('partition').getAttribute('placeholder')).toBeNull()
    expect(dialog.innerHTML).not.toMatch(/\bgpu\b/i)
  })
})
