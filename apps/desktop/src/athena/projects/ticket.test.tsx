// F39 slice 01: a ticket's page. It says what happened, offers the fixes that code found with what each asks the cluster
// for, submits the numbers the user saw, and says in plain words what main refused and what to do.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { sessionRoute } from '@/app/routes'
import { notifyProjectsChanged } from '@/store/live-sync'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import type { ProjectRunSubmitResult } from '../../../electron/athena/project-run-types'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { connectToHpc } from '../managed/hpc-connection'
import { HPC_JOB_DIALOG, HPC_JOB_PROBLEMS } from '../managed/hpc-job-dialog'
import { HPC_JOB_OUTPUT_FAILURES } from '../managed/hpc-jobs-section'

import { TICKET_TEXT } from './words'
import {
  asked,
  asksToMove,
  connectionIs,
  type FakeAthena,
  fakeAthena,
  noFix,
  outOfMemory,
  PROJECT,
  PROJECT_NAME,
  PROPOSAL_TOKEN,
  proposed,
  refusedBy,
  renderProject,
  RUN_FOLDER,
  settle,
  setUpProject,
  toCheck,
  twoFixes,
  working
} from './work-fixture'
import type { WorkItem } from './work-types'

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

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on' })
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

const button = (name: string) => screen.getByRole('button', { name })
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const title = () => screen.getByRole('heading', { level: 1 })
const state = () => screen.getByTestId('athena-ticket-state')
const said = () => screen.getByTestId('athena-ticket-sent')
const press = (name: string) => act(async () => void fireEvent.click(button(name)))
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })

/** The rows of the panel, by their names. */
function facts(): Record<string, string> {
  const panel = screen.getByTestId('athena-ticket-run')

  return Object.fromEntries(
    [...panel.querySelectorAll('dl > div')].map(row => [
      row.querySelector('dt')!.textContent!,
      row.querySelector('dd')!.textContent!
    ])
  )
}

async function open(item: WorkItem): Promise<FakeAthena> {
  const fake = fakeAthena(activeGateway, [item])
  renderProject(item.id)
  await screen.findByRole('heading', { level: 1, name: item.title })
  await settle()

  return fake
}

describe('the page', () => {
  test('opens from "Needs you" with the focus on its title, and the way back gives the focus to the button', async () => {
    fakeAthena(activeGateway, [noFix(), outOfMemory()])
    renderProject()
    fireEvent.click(await screen.findByRole('button', { name: 'See what happened: align.sh' }))

    await waitFor(() => expect(document.activeElement).toBe(title()))
    expect(title().textContent).toBe('align.sh')
    expect(screen.getByTestId('address').textContent).toBe(`?id=${PROJECT}&item=w_memory`)

    fireEvent.click(button(TICKET_TEXT.back(PROJECT_NAME)))
    const back = await screen.findByRole('button', { name: 'See what happened: align.sh' })

    await waitFor(() => expect(document.activeElement).toBe(back))
    expect(screen.getByTestId('address').textContent).toBe(`?id=${PROJECT}`)
  })

  test('says what happened in words, with Slurm’s own line under it, and its state in words with a mark', async () => {
    await open(outOfMemory())

    expect(screen.getByText('Ran out of memory at 1 GB after 4 min')).toBeTruthy()
    expect(screen.getByText('OUT_OF_MEMORY (exit code 0:125)')).toBeTruthy()
    expect(state().textContent).toContain('Needs you')
    expect(state().querySelector('svg, i')).toBeTruthy()
  })

  test('Goal and Done when are there only when the ticket has them', async () => {
    await open(outOfMemory())
    expect(screen.queryByRole('heading', { name: TICKET_TEXT.goal })).toBeNull()
    expect(screen.queryByRole('heading', { name: TICKET_TEXT.doneWhen })).toBeNull()
    cleanup()

    await open(twoFixes())
    expect(screen.getByRole('heading', { name: TICKET_TEXT.goal })).toBeTruthy()
    expect(screen.getByText('Match each sample to one batch.')).toBeTruthy()
    expect(
      screen.getAllByRole('checkbox').map(box => [box.closest('label')!.textContent, box.getAttribute('aria-checked')])
    ).toEqual([
      ['Sample names are cleaned', 'true'],
      ['Every batch is matched', 'false']
    ])
  })

  test('has no Edit script and no Split', async () => {
    await open(twoFixes())

    expect(screen.queryByText(/edit script/i)).toBeNull()
    expect(screen.queryByText(/split/i)).toBeNull()
  })

  test('Full log reads the log of the job that ended, and says why it cannot', async () => {
    const fake = await open(working())
    await press(TICKET_TEXT.fullLog)

    expect(await screen.findByText('the end of the log')).toBeTruthy()
    expect(fake.projects.log).toHaveBeenCalledExactlyOnceWith({ token: '0000000000000002' })
    expect(screen.getByRole('dialog').textContent).toContain('Log of job 4102')

    fake.projects.log.mockResolvedValue({ reason: 'not_signed_in', status: 'not_connected' })
    fireEvent.click(screen.getByTestId('athena-hpc-job-output-refresh'))
    expect(await screen.findByText(HPC_JOB_OUTPUT_FAILURES.not_signed_in)).toBeTruthy()
  })

  test('a ticket that is not there says so, and a plugin that fails can be asked again', async () => {
    fakeAthena(activeGateway, [])
    renderProject('w_gone')
    expect(await screen.findByText(TICKET_TEXT.gone)).toBeTruthy()
    cleanup()
    tidy()
    tidy = setUpProject()

    const fake = fakeAthena(activeGateway, [outOfMemory()])
    const works = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('work.get')) {
        throw new Error('the database is locked')
      }

      return works(method, params)
    })
    renderProject('w_memory')
    expect((await screen.findByRole('alert')).textContent).toContain('the database is locked')

    fake.request.mockImplementation(works)
    fireEvent.click(button(TICKET_TEXT.tryAgain))
    expect(await screen.findByRole('heading', { level: 1, name: 'align.sh' })).toBeTruthy()
  })
})

describe('the next run', () => {
  test('shows what the fix asks for, where it runs, and that reads and writes are not known', async () => {
    await open(outOfMemory())

    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'More memory' }).checked).toBe(true)
    expect(screen.getByRole('group', { name: 'One way to fix it' })).toBeTruthy()
    expect(facts()).toEqual({
      'Asks for': '2 GB, 4 CPUs, no GPU',
      'Job script': `${RUN_FOLDER}/align.sh`,
      Reads: `${TICKET_TEXT.notKnown}${TICKET_TEXT.readsHint}`,
      'Runs from': RUN_FOLDER,
      'Runs on': 'HPC, as researcher1',
      'Slurm account': 'lab',
      'Worst case': '2 hours, 8 CPU hours',
      Writes: `${TICKET_TEXT.notKnown}${TICKET_TEXT.writesHint}`
    })
  })

  test('the worst case is the time limit times the CPUs: 8 hours on 16 CPUs are 128 CPU hours', async () => {
    await open(outOfMemory())
    type(TICKET_TEXT.time, '8:00:00')
    type(TICKET_TEXT.cpus, '16')

    expect(facts()['Worst case']).toBe('8 hours, 128 CPU hours')
  })

  test('another fix changes the numbers, and an array says what each of its tasks asks for', async () => {
    await open(twoFixes())
    expect(screen.getByRole('group', { name: 'Two ways to fix it' })).toBeTruthy()
    expect(facts()['Asks for']).toBe('11 tasks, each 128 GB, 16 CPUs, no GPU')
    expect(facts()['Worst case']).toBe('8 hours each, 1,408 CPU hours')

    fireEvent.click(screen.getByRole('radio', { name: 'More time' }))
    expect(field(TICKET_TEXT.memory).value).toBe('64G')
    expect(facts()['Asks for']).toBe('11 tasks, each 64 GB, 16 CPUs, no GPU')
    expect(facts()['Worst case']).toBe('16 hours each, 2,816 CPU hours')
  })

  test('what is submitted is what the page showed: 4 GB in place of the 2 GB of the fix', async () => {
    const fake = await open(outOfMemory())
    type(TICKET_TEXT.memory, '4G')
    expect(facts()['Asks for']).toBe('4 GB, 4 CPUs, no GPU')
    await press(TICKET_TEXT.submit)

    expect(fake.projects.submit).toHaveBeenCalledExactlyOnceWith({
      item: 'w_memory',
      previous: '0000000000000001',
      project: PROJECT,
      values: {
        account: 'lab',
        array: null,
        array_parallel: null,
        cpus_per_task: 4,
        gpus: 0,
        memory: '4G',
        partition: null,
        tasks: 1,
        time: '02:00:00'
      }
    })
  })

  test('a number the cluster does not take is told at its field, and nothing is sent', async () => {
    const fake = await open(outOfMemory())
    type(TICKET_TEXT.memory, 'lots')
    expect(facts()['Asks for']).toBe(HPC_JOB_DIALOG.totalsUnknown)
    expect(facts()['Worst case']).toBeUndefined()
    await press(TICKET_TEXT.submit)

    expect(screen.getByText(HPC_JOB_PROBLEMS.invalid)).toBeTruthy()
    expect(document.activeElement).toBe(field(TICKET_TEXT.memory))
    expect(fake.projects.submit).not.toHaveBeenCalled()

    type(TICKET_TEXT.memory, '4G')
    expect(screen.queryByText(HPC_JOB_PROBLEMS.invalid)).toBeNull()
  })

  test('two presses submit once', async () => {
    const fake = await open(outOfMemory())

    let answer: (result: ProjectRunSubmitResult) => void = () => {}
    fake.projects.submit.mockImplementation(() => new Promise(resolve => (answer = resolve)))

    await press(TICKET_TEXT.submit)
    const submitting = screen.getByRole<HTMLButtonElement>('button', { name: TICKET_TEXT.submitting })
    expect(submitting.disabled).toBe(true)
    // Nor can the ticket be closed while its job may start.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Close without a rerun' }).disabled).toBe(true)
    fireEvent.submit(submitting.closest('form')!)
    await act(async () => answer({ status: 'busy' }))

    expect(fake.projects.submit).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Close without a rerun' }).disabled).toBe(false)
    )
  })

  test('without a fix there is no Submit: the chat, or closing the ticket', async () => {
    const fake = await open(noFix())
    expect(screen.queryByRole('button', { name: TICKET_TEXT.submit })).toBeNull()
    expect(screen.getByText(TICKET_TEXT.noFix)).toBeTruthy()

    fireEvent.click(button(TICKET_TEXT.openChat))
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))

    await press('Close without a rerun')
    expect(asked(fake, 'ask.answer')).toMatchObject([{ answer: 'done', ask_id: 'a_none', rev: 1 }])
    await waitFor(() => expect(state().textContent).toContain('Done'))
  })
})

// F39 slice 05: where Athena only suggests, a job it would start is a ticket, and the user starts it.
describe('a job that Athena proposes', () => {
  test('is shown with its script and what it asks for, and says that nothing was submitted', async () => {
    await open(proposed())

    expect(screen.getByRole('heading', { name: TICKET_TEXT.proposed })).toBeTruthy()
    expect(screen.getByText(TICKET_TEXT.proposedHint)).toBeTruthy()
    expect(screen.getByRole('group', { name: TICKET_TEXT.proposedLegend })).toBeTruthy()
    expect(facts()).toMatchObject({
      'Asks for': '1 GB, 4 CPUs, no GPU',
      'Job script': `${RUN_FOLDER}/fit.sh`,
      'Runs from': RUN_FOLDER,
      'Worst case': '6 hours, 24 CPU hours'
    })
  })

  test('starts with the user’s own Submit, by the token of the proposal, with the numbers the page showed', async () => {
    const fake = await open(proposed())
    type(TICKET_TEXT.memory, '4G')
    await press(TICKET_TEXT.submit)

    expect(fake.projects.submit).toHaveBeenCalledExactlyOnceWith({
      item: 'w_proposed',
      previous: PROPOSAL_TOKEN,
      project: PROJECT,
      values: expect.objectContaining({ memory: '4G', time: '06:00:00' })
    })
    await waitFor(() => expect(said().textContent).toBe('Submitted. The ticket moved to Working.'))
  })

  test('is closed without starting it', async () => {
    const fake = await open(proposed())
    await press('Close without starting it')

    expect(asked(fake, 'ask.answer')).toMatchObject([{ answer: 'done', ask_id: 'a_start', rev: 1 }])
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })
})

test('where Athena only suggests, the ticket of a job that ended asks whether it moves', async () => {
  const fake = await open(asksToMove())

  expect(state().textContent).toContain('Working, the job ended')
  expect(screen.getByRole('heading', { name: TICKET_TEXT.moveTicket })).toBeTruthy()
  expect(button('Leave it in Working')).toBeTruthy()
  await press('Move to Needs you')
  expect(asked(fake, 'ask.answer')).toMatchObject([{ answer: 'move', ask_id: 'a_move', rev: 1 }])
})

test('what the ticket says will happen after the job is what the level makes of it', async () => {
  await open(outOfMemory())
  expect(screen.getByText(TICKET_TEXT.then)).toBeTruthy()
  cleanup()

  const fake = fakeAthena(activeGateway, [outOfMemory()])
  fake.level = { level: 'suggests', off: {} }
  renderProject('w_memory')
  expect(await screen.findByText(TICKET_TEXT.thenAsks)).toBeTruthy()
  expect(screen.queryByText(TICKET_TEXT.then)).toBeNull()
  await settle()
})

describe('after Submit', () => {
  test('it says so aloud, the ticket is Working, and the focus is on the panel', async () => {
    await open(outOfMemory())
    // The region is there before it has words, or a screen reader says nothing.
    const region = said()

    expect(region.getAttribute('role')).toBe('status')
    expect(region.textContent).toBe('')
    await press(TICKET_TEXT.submit)

    await waitFor(() => expect(said().textContent).toBe('Submitted. The ticket moved to Working.'))
    expect(said()).toBe(region)
    expect(state().textContent).toContain('Working, queued on HPC')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: TICKET_TEXT.thisRun }))
    expect(screen.queryByRole('button', { name: TICKET_TEXT.submit })).toBeNull()
    expect(button(TICKET_TEXT.cancelJob)).toBeTruthy()
  })

  test('Submit does not come back while the plugin does not know the job yet', async () => {
    const fake = await open(outOfMemory())
    fake.projects.submit.mockResolvedValue({ jobId: '4210', status: 'submitted', token: 'ffff000000000001' })
    await press(TICKET_TEXT.submit)
    await settle()

    expect(said().textContent).toBe(TICKET_TEXT.submittedOnly)
    expect(screen.queryByRole('button', { name: TICKET_TEXT.submit })).toBeNull()
  })

  test('Cancel job asks first, then cancels that job; the ticket stays Working until Slurm says it ended', async () => {
    const fake = await open(outOfMemory())
    await press(TICKET_TEXT.submit)
    await waitFor(() => expect(said().textContent).toBe(TICKET_TEXT.submitted))
    await press(TICKET_TEXT.cancelJob)

    const dialog = await screen.findByRole('dialog', { name: TICKET_TEXT.cancelTitle('4210') })
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: TICKET_TEXT.cancelConfirm })))

    expect(fake.projects.cancel).toHaveBeenCalledExactlyOnceWith({ token: 'ffff000000000001' })
    await waitFor(() => expect(said().textContent).toBe(TICKET_TEXT.cancelled))
    expect(state().textContent).toContain('Working')
  })

  test('a job that was not cancelled says why, and can be cancelled again', async () => {
    const fake = await open(working())
    fake.projects.cancel.mockResolvedValue({ reason: 'not_signed_in', status: 'not_connected' })
    await press(TICKET_TEXT.cancelJob)
    const dialog = await screen.findByRole('dialog')
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: TICKET_TEXT.cancelConfirm })))

    expect(dialog.textContent).toContain('The HPC is not connected, so the job was not cancelled.')
    expect(said().textContent).toBe(TICKET_TEXT.queued)
  })

  test('the page follows the job: it runs, then its result waits for the user', async () => {
    const fake = await open(working())
    expect(facts()['Worst case']).toBe('8 hours, 128 CPU hours')

    const [active, ...before] = working().runs
    fake.items = [{ ...working(), rev: 2, runs: [{ ...active!, state: 'running' }, ...before] }]
    act(() => notifyProjectsChanged())
    await waitFor(() => expect(state().textContent).toContain('Working, running on HPC'))
    expect(said().textContent).toBe(TICKET_TEXT.runningNow)

    fake.items = [{ ...toCheck(), id: 'w_working', rev: 3, title: 'count.sh' }]
    act(() => fake.mainChanged())
    expect(await screen.findByRole('heading', { name: TICKET_TEXT.check })).toBeTruthy()
    expect(said().textContent).toBe('')
  })
})

describe('a result to check', () => {
  test('Done ends the ticket, and it leaves "Needs you"', async () => {
    const fake = await open(toCheck())
    expect(screen.getByText(TICKET_TEXT.checkHint)).toBeTruthy()
    await press('Done')

    expect(asked(fake, 'ask.answer')).toMatchObject([{ answer: 'done', ask_id: 'a_check', rev: 1 }])
    await waitFor(() => expect(state().textContent).toContain('Done'))
    expect(screen.queryByTestId('athena-ticket-run')).toBeNull()
    expect(document.activeElement).toBe(title())

    fireEvent.click(button(TICKET_TEXT.back(PROJECT_NAME)))
    await screen.findByRole('textbox', { name: 'Message' })
    await settle()
    // The Overview has it as answered on this visit.
    expect(screen.queryByRole('button', { name: /^Check the result/ })).toBeNull()
    expect(screen.getByTestId('athena-you-row').textContent).toContain('Decided: Done')
  })

  test('an end that Slurm no longer knows is not told as a good one', async () => {
    await open(toCheck(null))

    expect(screen.getByText('Ended, result not known')).toBeTruthy()
    expect(screen.getByText(TICKET_TEXT.checkUnknown)).toBeTruthy()
    expect(screen.queryByText(TICKET_TEXT.checkHint)).toBeNull()
  })

  test('an answer to a ticket that changed meanwhile says so and shows the ticket as it is', async () => {
    const fake = await open(toCheck())
    fake.items = [{ ...toCheck(), rev: 2, title: 'plot-all.sh' }]
    await press('Done')

    expect((await screen.findByRole('alert')).textContent).toBe(TICKET_TEXT.changed)
    await waitFor(() => expect(title().textContent).toBe('plot-all.sh'))
  })

  test('any other refusal has its words', async () => {
    const fake = await open(toCheck())
    const works = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('ask.answer')) {
        throw refusedBy('not_allowed: the job still runs')
      }

      return works(method, params)
    })
    await press('Done')
    expect((await screen.findByRole('alert')).textContent).toBe(TICKET_TEXT.failed('the job still runs'))
  })
})

describe('a refused Submit', () => {
  async function refused(result: ProjectRunSubmitResult): Promise<HTMLElement> {
    const fake = await open(outOfMemory())
    fake.projects.submit.mockResolvedValue(result)
    await press(TICKET_TEXT.submit)

    return screen.findByRole('alert')
  }

  test('not connected: Connect, and the words go once it is connected', async () => {
    const alert = await refused({ reason: 'not_signed_in', status: 'not_connected' })

    expect(alert.textContent).toContain('The HPC is not connected, so nothing was submitted.')
    act(() => connectionIs({ state: 'not_connected' }))
    fireEvent.click(within(alert).getByRole('button', { name: TICKET_TEXT.connect }))
    expect(connectToHpc).toHaveBeenCalledTimes(1)

    act(() => connectionIs({ state: 'connected' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button(TICKET_TEXT.submit)).toBeTruthy()
  })

  test('a folder that is not allowed: the chat', async () => {
    const alert = await refused({ status: 'no_folder' })

    expect(alert.textContent).toContain(`the folder ${RUN_FOLDER}`)
    fireEvent.click(within(alert).getByRole('button', { name: TICKET_TEXT.openChat }))
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))
  })

  test('a pause: the HPC page', async () => {
    const alert = await refused({ status: 'paused' })

    fireEvent.click(within(alert).getByRole('button', { name: TICKET_TEXT.openHpc }))
    expect($routeRequest.get()?.path).toBe(HPC_PAGE_ROUTE)
  })

  test('a number main does not take is told at its field too', async () => {
    const fake = await open(outOfMemory())
    fake.projects.submit.mockResolvedValue({ problems: { memory: 'too_large' }, status: 'invalid' })
    await press(TICKET_TEXT.submit)

    expect((await screen.findByTestId('athena-ticket-refusal')).textContent).toContain('Nothing was submitted.')
    expect(field(TICKET_TEXT.memory).getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field(TICKET_TEXT.memory))
  })

  test('a job that already runs: since when, and the page shows it', async () => {
    const fake = await open(outOfMemory())

    fake.projects.submit.mockImplementation(async () => {
      fake.items = [{ ...working(), id: 'w_memory', rev: 2, title: 'align.sh' }]

      return { jobId: '4104', since: new Date().toISOString(), status: 'already_running' }
    })
    await press(TICKET_TEXT.submit)

    await waitFor(() => expect(state().textContent).toContain('Working'))
    expect(button(TICKET_TEXT.cancelJob)).toBeTruthy()
    expect(said().textContent).toMatch(/^Already running since .*\d:\d\d.*, as job 4104\. Nothing more was submitted\.$/)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: TICKET_TEXT.thisRun }))
  })

  test('the script is another one: it says so, and the second Submit is for that very script', async () => {
    const fake = await open(outOfMemory())
    const changed = { script: '/hpf/projects/lab/align.sh', sha256: 'a'.repeat(64), status: 'script_changed' as const }

    fake.projects.submit.mockResolvedValueOnce(changed).mockResolvedValueOnce({ ...changed, sha256: 'b'.repeat(64) })
    await press(TICKET_TEXT.submit)

    expect((await screen.findByRole('alert')).textContent).toContain('/hpf/projects/lab/align.sh changed since the last run')
    expect(document.activeElement).toBe(button(TICKET_TEXT.submitChanged))
    expect(fake.projects.submit.mock.calls[0]![0]).not.toHaveProperty('scriptSha256')

    // It changed once more.
    await press(TICKET_TEXT.submitChanged)
    expect(fake.projects.submit.mock.calls[1]![0]).toMatchObject({ scriptSha256: 'a'.repeat(64) })
    await press(TICKET_TEXT.submitChanged)
    expect(fake.projects.submit.mock.calls[2]![0]).toMatchObject({ scriptSha256: 'b'.repeat(64) })
    await waitFor(() => expect(said().textContent).toBe(TICKET_TEXT.submitted))
  })

  test('a chat`s try of the script is not known: the user settles it here, and Submit is free', async () => {
    const fake = await open(outOfMemory())
    const token = '00000000000000cc'

    fake.kept = [{ state: 'unknown', token }]
    fake.projects.submit.mockResolvedValueOnce({ since: new Date().toISOString(), status: 'checking', token })
    await press(TICKET_TEXT.submit)
    act(() => fake.mainChanged())

    await waitFor(() => expect(screen.getByTestId('athena-ticket-refusal').textContent).toBe(TICKET_TEXT.otherUnknown))
    expect(fake.projects.candidates).toHaveBeenCalledExactlyOnceWith({ token })
    // As a click does.
    button(TICKET_TEXT.wasNotSubmitted).focus()
    await press(TICKET_TEXT.wasNotSubmitted)
    expect(fake.projects.settle).toHaveBeenCalledExactlyOnceWith({ notSubmitted: true, token })
    await waitFor(() => expect(screen.queryByTestId('athena-ticket-refusal')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: TICKET_TEXT.nextRun }))

    await press(TICKET_TEXT.submit)
    await waitFor(() => expect(said().textContent).toBe(TICKET_TEXT.submitted))
  })

  test('no answer from main: it does not say that nothing was submitted', async () => {
    const fake = await open(outOfMemory())
    fake.projects.submit.mockRejectedValue(new Error('refused'))
    await press(TICKET_TEXT.submit)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('does not know whether the HPC took the job')
    expect(alert.textContent).not.toMatch(/nothing was submitted/i)
    // It was disabled meanwhile, which takes the focus away.
    expect(document.activeElement).toBe(button(TICKET_TEXT.submit))
  })
})
