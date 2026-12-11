// F23 slice 08: a plain sentence for a waiting job, by the reason Slurm gives.
// - One list, in hpc-wait-reasons.ts, matched by the reason's name: limits per user or per account, a dependency
//   that can never be met, and a busy cluster. The sentences are the slice's, with no number in them.
// - With row F23 on, main adds the sentence beside Slurm's reason, which stays: in the HPC page's list and in what
//   `hpc_jobs` is answered over the socket. A reason not on the list, a running job and an ended one get none.
// With row F23 off, both are as before: hpc-facts.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { factsNode, installFacts, QUEUE, queue } from './hpc-facts.test-helper'
import type { HpcAccountedJob, HpcQueuedJob } from './hpc-queue'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
import { hpcViewJobRows } from './hpc-view'
import type { HpcViewJob, HpcViewJobsResult } from './hpc-view-types'
import { HPC_WAIT_REASONS, HPC_WAIT_SENTENCES, hpcWaitKind, hpcWaitSentence } from './hpc-wait-reasons'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'

const LIMIT =
  'You already run as many jobs of this kind as the cluster allows one user. This one starts when one of yours ends.'

const DEPENDENCY =
  'The job this one waits for failed, so this one will never run. Cancel it: it counts against your limit of jobs.'

const BUSY = 'The cluster is busy. The job starts when its turn comes.'

describe('the list of reasons and their sentences', () => {
  test('the sentences are the slice`s, and hold no number', () => {
    expect(HPC_WAIT_SENTENCES).toEqual({ busy: BUSY, dependency: DEPENDENCY, limit: LIMIT })

    for (const sentence of Object.values(HPC_WAIT_SENTENCES)) {
      expect(sentence).not.toMatch(/\d/)
    }
  })

  test('the limits per user and per account are on the list', () => {
    for (const name of [
      'QOSMaxJobsPerUserLimit',
      'QOSMaxSubmitJobPerUserLimit',
      'QOSMaxGRESPerUser',
      'QOSMaxCpuPerUserLimit',
      'QOSMaxMemoryPerUser',
      'QOSMaxNodePerUserLimit',
      'AssocMaxJobsLimit',
      'AssocMaxSubmitJobLimit',
      'AssocGrpJobsLimit',
      'AssocGrpSubmitJobsLimit',
      'AssocGrpCpuLimit',
      'AssocGrpMemLimit',
      'AssocGrpGRES'
    ]) {
      expect(hpcWaitKind(name), name).toBe('limit')
    }

    expect(hpcWaitKind('DependencyNeverSatisfied')).toBe('dependency')
    expect(hpcWaitKind('Resources')).toBe('busy')
    expect(hpcWaitKind('Priority')).toBe('busy')
  })

  test('a limit of one job, the QoS`s total for every user, and any other reason are not on it', () => {
    for (const name of [
      'QOSMaxWallDurationPerJobLimit',
      'QOSMaxCpuPerJobLimit',
      'AssocMaxMemPerJob',
      'QOSGrpCpuLimit',
      'QOSGrpJobsLimit',
      'AssocGrpCPUMinutesLimit',
      'BeginTime',
      'Dependency',
      'ReqNodeNotAvail, UnavailableNodes:n1',
      'n12',
      'None',
      '',
      'priority',
      'Priority '
    ]) {
      expect(hpcWaitKind(name), name).toBe(name === 'Priority ' ? 'busy' : null)
    }
  })

  test('the name is matched as `squeue` prints it, in brackets, or bare', () => {
    expect(hpcWaitSentence('(QOSMaxJobsPerUserLimit)')).toBe(LIMIT)
    expect(hpcWaitSentence('QOSMaxJobsPerUserLimit')).toBe(LIMIT)
    expect(hpcWaitSentence('(DependencyNeverSatisfied)')).toBe(DEPENDENCY)
    expect(hpcWaitSentence('(Priority)')).toBe(BUSY)
    expect(hpcWaitSentence('(BeginTime)')).toBeNull()
    expect(hpcWaitSentence('(QOSMaxJobsPerUserLimit')).toBeNull()
  })

  test('every name on the list is a single word', () => {
    for (const name of HPC_WAIT_REASONS.keys()) {
      expect(name).toMatch(/^[A-Za-z]+$/)
    }
  })
})

const queued = (jobId: string, state: string, reason: string, id = jobId): HpcQueuedJob => ({
  comment: '',
  cpus: '4',
  elapsed: '0:00',
  id,
  jobId,
  memory: '16G',
  name: 'align',
  partition: 'short',
  reason,
  state,
  timeLimit: '2:00:00'
})

const ended = (jobId: string): HpcAccountedJob => ({
  cpuTime: '',
  cpus: '4',
  elapsed: '00:10:00',
  end: '2026-12-08T10:10:00',
  exitCode: '1:0',
  id: jobId,
  jobId,
  maxMemory: '',
  memory: '16G',
  name: 'align',
  partition: 'short',
  start: '2026-12-08T10:00:00',
  state: 'FAILED',
  timeLimit: '02:00:00'
})

describe('the rows of the HPC page`s list (hpcViewJobRows)', () => {
  const read = {
    accounting: [ended('1990')],
    queue: [
      queued('2001', 'PENDING', '(QOSMaxJobsPerUserLimit)'),
      queued('2002', 'PENDING', '(DependencyNeverSatisfied)'),
      queued('2003', 'PENDING', '(Resources)'),
      queued('2005', 'PENDING', '(BeginTime)'),
      queued('2006', 'RUNNING', 'n12'),
      // An array with one task running: the row runs, and gets no sentence.
      queued('2008', 'RUNNING', 'n13', '2008_1'),
      queued('2008', 'PENDING', '(Priority)', '2008_[2-4]')
    ]
  }

  const byId = (rows: HpcViewJob[]) => new Map(rows.map(row => [row.id, row]))

  test('with the facts on, a waiting job on a listed reason gets its sentence beside Slurm`s word', () => {
    const rows = byId(hpcViewJobRows(read, new Map(), text => text, true))

    expect(rows.get('2001')).toMatchObject({ reason: 'QOSMaxJobsPerUserLimit', reasonKind: 'limit', reasonSentence: LIMIT })
    expect(rows.get('2002')).toMatchObject({
      reason: 'DependencyNeverSatisfied',
      reasonKind: 'dependency',
      reasonSentence: DEPENDENCY
    })
    expect(rows.get('2003')).toMatchObject({ reason: 'Resources', reasonKind: 'busy', reasonSentence: BUSY })

    for (const id of ['2005', '2006', '2008', '1990']) {
      expect(rows.get(id), id).not.toHaveProperty('reasonSentence')
      expect(rows.get(id), id).not.toHaveProperty('reasonKind')
    }

    expect(rows.get('2005')!.reason).toBe('BeginTime')
  })

  test('without the facts the rows are as before: no new field', () => {
    expect(hpcViewJobRows(read, new Map(), text => text, false)).toEqual(hpcViewJobRows(read, new Map()))
    expect(JSON.stringify(hpcViewJobRows(read, new Map(), text => text, false))).not.toContain('reasonSentence')
  })
})

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

const listed = (result: HpcViewJobsResult): HpcViewJob[] => {
  if ('failure' in result) {
    throw new Error(`no list: ${result.failure}`)
  }

  return result.jobs
}

describe.skipIf(!posix)('with row F23 on, on the stand-in cluster', () => {
  test('the HPC page`s list and `hpc_jobs` give each waiting job on a listed reason its sentence', async () => {
    const h = await factsNode()

    open.push(h)
    queue(h, QUEUE)

    const main = await installFacts(h)

    closers.push(main.close)

    const rows = new Map(listed(await main.view()).map(row => [row.id, row]))

    expect(rows.get('2001')).toMatchObject({ phase: 'waiting', reason: 'QOSMaxJobsPerUserLimit', reasonSentence: LIMIT })
    expect(rows.get('2002')).toMatchObject({ reasonKind: 'dependency', reasonSentence: DEPENDENCY })
    expect(rows.get('2003')).toMatchObject({ reason: 'Resources', reasonSentence: BUSY })
    expect(rows.get('2004')).toMatchObject({ reason: 'Priority', reasonSentence: BUSY })
    expect(rows.get('2007')).toMatchObject({ array: true, reason: 'AssocMaxJobsLimit', reasonSentence: LIMIT })
    expect(rows.get('2005')).toMatchObject({ reason: 'BeginTime' })
    expect(rows.get('2005')).not.toHaveProperty('reasonSentence')
    expect(rows.get('2006')).toMatchObject({ phase: 'running', reason: '' })
    expect(rows.get('2006')).not.toHaveProperty('reasonSentence')

    const answer = await main.jobs()
    const jobs = new Map((answer.queue as Record<string, unknown>[]).map(job => [job.job_id, job]))

    expect(answer.status).toBe('listed')
    expect(jobs.get('2001')).toMatchObject({ reason: '(QOSMaxJobsPerUserLimit)', reason_sentence: LIMIT })
    expect(jobs.get('2002')).toMatchObject({ reason: '(DependencyNeverSatisfied)', reason_sentence: DEPENDENCY })
    expect(jobs.get('2003')).toMatchObject({ reason: '(Resources)', reason_sentence: BUSY })
    expect(jobs.get('2004')).toMatchObject({ reason: '(Priority)', reason_sentence: BUSY })
    expect(jobs.get('2007')).toMatchObject({ id: '2007_[1-4]', reason_sentence: LIMIT })
    expect(jobs.get('2005')).toMatchObject({ reason: '(BeginTime)' })
    expect(jobs.get('2005')).not.toHaveProperty('reason_sentence')
    expect(jobs.get('2006')).toMatchObject({ reason: 'n12', state: 'RUNNING' })
    expect(jobs.get('2006')).not.toHaveProperty('reason_sentence')
  })

  test('the row`s own flag on gives the same as the build default', async () => {
    const h = await factsNode()

    open.push(h)
    queue(h, QUEUE)

    const main = await installFacts(h, { f23: 'on' })

    closers.push(main.close)

    expect(listed(await main.view()).find(row => row.id === '2002')).toMatchObject({ reasonSentence: DEPENDENCY })
    expect(JSON.stringify(await main.jobs())).toContain(DEPENDENCY)
  })
})
