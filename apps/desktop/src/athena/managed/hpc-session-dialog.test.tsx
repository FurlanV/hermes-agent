// F19 slice 19: the session dialog of the HPC cluster. A request main holds open is shown with the working
// directory, the account, the partition and the environment setup in fields the user can change; Accept sends the
// values as the user left them, and main's refusal of one is said at its field; Cancel, Escape and the X answer
// Cancel; a click outside answers nothing; a window that opens later asks main what is waiting; and nothing shows
// with row F19 off or in a stock build.
// Slice 20: a request main marks as the same as last time opens as one line with a summary, Use and Edit; Use
// accepts the saved values, and Edit shows the fields.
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
import { $hpcSessionRequests } from './hpc-session'
import {
  AthenaHpcSessionDialog,
  HPC_SESSION_DIALOG,
  HPC_SESSION_PROBLEMS,
  hpcSessionSummary
} from './hpc-session-dialog'
import { LUNA, managedSnapshot } from './managed-models-fixture'

const FOLDER = '/hpf/largeprojects/tcagstor/users/researcher1'

const VALUES: HpcSessionValues = {
  account: 'lab_a',
  environmentSetup: 'module load R/4.3',
  partition: 'short',
  readFolders: [],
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
        values: {
          account: 'lab_a',
          environmentSetup: 'module load R/4.3',
          partition: 'short',
          readFolders: '',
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
        readFolders: [],
        workingDirectory: `${FOLDER}/run2`,
        writeFolders: []
      }
    ])
  })

  test('the write and read folders are shown one per line, and a folder typed there is sent only on Accept', async () => {
    const main = fakeMain([
      request('r1', {
        readFolders: ['/hpf/tools'],
        writeFolders: ['/scratch/researcher1', '/hpf/projects/lab/results']
      })
    ])

    open(main)

    const dialog = await shown()

    expect(field('writeFolders').tagName).toBe('TEXTAREA')
    expect(field('writeFolders').value).toBe('/scratch/researcher1\n/hpf/projects/lab/results')
    expect(field('readFolders').value).toBe('/hpf/tools')
    // What a read folder means is said where it is typed.
    expect(dialog.textContent).toContain('What the agent reads goes to the model and may be captured')
    expect(dialog.textContent).toContain('The agent may always write files here')

    // The user takes a write folder out and adds a lab data folder to read. Typing sends nothing.
    type('writeFolders', '/scratch/researcher1\n')
    type('readFolders', '/hpf/tools\n\n  /hpf/projects/lab/data/  \n')
    expect(main.answers).toEqual([])
    expect(main.accepted).toEqual([])

    accept()
    await gone()
    expect(main.answers).toHaveLength(1)
    expect(main.accepted).toEqual([
      { ...VALUES, readFolders: ['/hpf/tools', '/hpf/projects/lab/data'], writeFolders: ['/scratch/researcher1'] }
    ])
  })

  test('a folder main would refuse is named at its field before anything is sent', async () => {
    const main = fakeMain([request('r1')])

    open(main)
    await shown()
    type('writeFolders', '/scratch/researcher1\nresults')
    type('readFolders', '/hpf')
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-writeFolders')).textContent).toBe(
      HPC_SESSION_PROBLEMS.writeFolders.not_absolute
    )
    expect(screen.getByTestId('athena-hpc-session-problem-readFolders').textContent).toBe(
      HPC_SESSION_PROBLEMS.readFolders.shared_parent
    )
    expect(main.answers).toEqual([])

    type('writeFolders', Array.from({ length: 17 }, (_, n) => `/scratch/researcher1/f${n}`).join('\n'))
    type('readFolders', '')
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
      problems: { readFolders: 'denied_path', workingDirectory: 'denied_path' }
    })
    open(main)
    await shown()
    accept()
    expect((await screen.findByTestId('athena-hpc-session-problem-workingDirectory')).textContent).toBe(
      HPC_SESSION_PROBLEMS.workingDirectory.denied_path
    )
    expect(screen.getByTestId('athena-hpc-session-problem-readFolders').textContent).toBe(
      HPC_SESSION_PROBLEMS.readFolders.denied_path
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
    expect(main.answers).toEqual([{ action: 'accept', id: 'r1', values: VALUES }])
    expect(main.accepted).toEqual([VALUES])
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
    expect(
      hpcSessionSummary({ ...VALUES, readFolders: ['/hpf/tools'], writeFolders: ['/scratch/researcher1', '/hpf/x/y'] })
    ).toBe(
      `${FOLDER} · also writes in /scratch/researcher1, /hpf/x/y · also reads /hpf/tools · account lab_a · partition short · setup: module load R/4.3`
    )
    expect(hpcSessionSummary({ ...VALUES, readFolders: ['/hpf/tools'] })).toContain(
      `${FOLDER} · also reads /hpf/tools · `
    )
  })
})
