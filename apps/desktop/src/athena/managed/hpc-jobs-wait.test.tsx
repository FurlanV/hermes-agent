// F23 slice 08: a plain sentence under a waiting job, in the Jobs section of the HPC page.
// - Main sends the sentence beside Slurm's reason (electron/athena/hpc-wait-reasons.ts), with row F23 on. The row
//   still shows Slurm's word; the sentence is on a line under it.
// - For a dependency that can never be met, the job's Cancel is beside the sentence: it asks once, as the row's
//   Cancel does, and nothing is cancelled without the user.
// - A job main sent no sentence for (a reason not on the list, a running or an ended job, or row F23 off) is shown
//   as before.
// Main is a stand-in (`window.athenaDesktop.hpcCluster` and `.hpcView`, hpc-view-fixture.ts).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type {
  AthenaHpcViewApi,
  HpcViewJob,
  HpcViewJobCancelResult,
  HpcViewJobOutputResult,
  HpcViewJobsResult
} from '../../../electron/athena/hpc-view-types'
import { HPC_WAIT_SENTENCES } from '../../../electron/athena/hpc-wait-reasons'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_JOBS, installHpcJobsView } from './hpc-jobs-section'
import { HpcPage, installHpcPage } from './hpc-page'
import { installHpcStatusItem } from './hpc-status-item'
import { fakeHpcCluster, hpcFixtureJob, type HpcFixtureRows, hpcFixtureSnapshot } from './hpc-view-fixture'
import { resetLocalModels } from './local-models'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const waiting = (id: string, reason: string, kind?: 'busy' | 'dependency' | 'limit'): HpcViewJob =>
  hpcFixtureJob(id, {
    elapsed: '0:00',
    phase: 'waiting',
    reason,
    state: 'PENDING',
    ...(kind ? { reasonKind: kind, reasonSentence: HPC_WAIT_SENTENCES[kind] } : {})
  })

/** What main sends with row F23 on: a sentence for each reason on its list. */
const WITH_SENTENCES: HpcViewJob[] = [
  hpcFixtureJob('2006'),
  waiting('2001', 'QOSMaxJobsPerUserLimit', 'limit'),
  waiting('2002', 'DependencyNeverSatisfied', 'dependency'),
  waiting('2003', 'Resources', 'busy'),
  waiting('2004', 'Priority', 'busy'),
  waiting('2005', 'BeginTime'),
  hpcFixtureJob('1990', { ended: '2026-12-08T10:10:00', phase: 'ended', state: 'FAILED' })
]

/** The same jobs as main sends them with row F23 off: no sentence. */
const WITHOUT: HpcViewJob[] = WITH_SENTENCES.map(({ reasonKind: _kind, reasonSentence: _sentence, ...job }) => job)

let offs: (() => void)[] = []

const view = {
  cancelled: [] as string[],
  jobCancel: vi.fn(async (id: string): Promise<HpcViewJobCancelResult> => {
    view.cancelled.push(id)

    return { ok: true }
  }),
  jobOutput: vi.fn(async (_id: string): Promise<HpcViewJobOutputResult> => ({ failure: 'no_output_file', ok: false })),
  jobs: vi.fn(
    async (_options?: { refresh?: boolean }): Promise<HpcViewJobsResult> => ({
      accountingRead: true,
      at: Date.now(),
      jobs: view.list,
      ok: true,
      queueRead: true
    })
  ),
  list: [] as HpcViewJob[]
}

const flush = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

/** The window as boot.ts wires it, connected to the HPC, with the HPC page open and main sending these jobs. */
async function boot(jobs: HpcViewJob[], rows: HpcFixtureRows = {}) {
  view.list = jobs
  view.cancelled = []
  view.jobCancel.mockClear()
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: fakeHpcCluster().api,
    hpcView: view satisfies Pick<AthenaHpcViewApi, 'jobCancel' | 'jobOutput' | 'jobs'>,
    policy: { record: vi.fn() }
  }
  offs = [installFeaturePolicy(), installModelPolicy(), installHpcStatusItem(), installHpcPage(), installHpcJobsView()]
  setClientConfigSnapshot(hpcFixtureSnapshot(rows))
  await flush()

  const shown = render(
    <MemoryRouter>
      <HpcPage />
    </MemoryRouter>
  )

  await flush()
  await waitFor(() => expect(screen.queryByTestId('athena-hpc-jobs-table')).not.toBeNull())

  return shown
}

const row = (id: string) => screen.getByTestId(`athena-hpc-job-${id}`)
const wait = (id: string) => screen.queryByTestId(`athena-hpc-job-wait-${id}`)
const sentence = (id: string) => screen.queryByTestId(`athena-hpc-job-wait-sentence-${id}`)?.textContent ?? null

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the sentence under a waiting job', () => {
  test('each waiting job main sent a sentence for shows it under its row, and the row keeps Slurm`s word', async () => {
    await boot(WITH_SENTENCES)

    expect(sentence('2001')).toBe(
      'You already run as many jobs of this kind as the cluster allows one user. This one starts when one of yours ends.'
    )
    expect(sentence('2002')).toBe(
      'The job this one waits for failed, so this one will never run. Cancel it: it counts against your limit of jobs.'
    )
    expect(sentence('2003')).toBe('The cluster is busy. The job starts when its turn comes.')
    expect(sentence('2004')).toBe('The cluster is busy. The job starts when its turn comes.')
    expect(row('2001').textContent).toContain('Reason: QOSMaxJobsPerUserLimit')
    expect(row('2002').textContent).toContain('Reason: DependencyNeverSatisfied')
    expect(row('2003').textContent).toContain('Reason: Resources')
    // The line follows its job's row.
    expect(row('2001').nextElementSibling).toBe(wait('2001'))
  })

  test('a reason not on the list, a running job and an ended one have no sentence', async () => {
    await boot(WITH_SENTENCES)

    expect(row('2005').textContent).toContain('Reason: BeginTime')

    for (const id of ['2005', '2006', '1990']) {
      expect(wait(id), id).toBeNull()
    }
  })

  test('Cancel is beside the sentence of a dependency that failed, only there; it asks first', async () => {
    await boot(WITH_SENTENCES)

    expect(within(wait('2002')!).getByRole('button', { name: HPC_JOBS.cancel })).not.toBeNull()

    for (const id of ['2001', '2003', '2004']) {
      expect(within(wait(id)!).queryByRole('button'), id).toBeNull()
    }

    // Nothing is cancelled by itself, nor by opening the question.
    await act(async () => void fireEvent.click(within(wait('2002')!).getByRole('button', { name: HPC_JOBS.cancel })))
    expect(screen.getByRole('dialog').textContent).toContain('Cancel job 2002?')
    expect(view.jobCancel).not.toHaveBeenCalled()

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelKeep })))
    expect(view.jobCancel).not.toHaveBeenCalled()

    await act(async () => void fireEvent.click(within(wait('2002')!).getByRole('button', { name: HPC_JOBS.cancel })))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelConfirm })))
    await flush()

    // That job, by its id and nothing else.
    expect(view.cancelled).toEqual(['2002'])
  })

  test('with the look (F37) off the row says "Waiting:" and Slurm`s word, and the sentence is under it too', async () => {
    await boot(WITH_SENTENCES, { f37: 'off' })

    expect(row('2001').textContent).toContain('Waiting: QOSMaxJobsPerUserLimit')
    expect(row('2005').textContent).toContain('Waiting: BeginTime')
    expect(row('2001').nextElementSibling).toBe(wait('2001'))
  })

  test('with row F23 off main sends no sentence, and the section is as before', async () => {
    const before = await boot(WITHOUT)
    const html = before.container.innerHTML

    expect(screen.queryAllByTestId(/^athena-hpc-job-wait-/)).toEqual([])
    expect(row('2002').textContent).toContain('Reason: DependencyNeverSatisfied')
    expect(html).not.toContain('will never run')
  })
})
