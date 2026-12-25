// For tests of the job card in a chat and of the line above the message box (F37 slices 20 and 21): the tool calls
// that started a job, as the chat keeps them, and what main last read of the jobs.
import type { ExpeditionWireRun } from '../../../electron/athena/expedition-jobs'
import type { ExpeditionOverviewResult } from '../../../electron/athena/expedition-overview'
import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { $hpcJobsView, type HpcJobsView } from './hpc-jobs-view'

type Values = Record<string, unknown>

export const hpcCallFixture = (id = '4103', patch: Values = {}, values: Values = {}) => ({
  args: { script: '/hpf/run/annotate.sh' } as Values,
  result: JSON.stringify({
    asked: true,
    changed: [],
    job_id: id,
    notify: true,
    script: '/hpf/run/annotate.sh',
    status: 'submitted',
    totals: '',
    values: { account: 'lab', array: null, cpus_per_task: 4, memory: '8G', partition: 'short', time: '02:00:00', ...values },
    ...patch
  }),
  toolName: 'hpc_submit'
})

export const RUN_FIXTURE = { jobId: 'job-7', projectId: 'project-1', runId: 'run-3' }

export const expeditionCallFixture = (patch: Values = {}) => ({
  args: {} as Values,
  result: JSON.stringify({
    asked: true,
    changed: [],
    job_id: RUN_FIXTURE.jobId,
    output: 'kept',
    project_id: RUN_FIXTURE.projectId,
    repeats: null,
    run_id: RUN_FIXTURE.runId,
    script: 'fit.py',
    status: 'submitted',
    values: { name: 'fit-model', timeout: 240 },
    ...patch
  }),
  toolName: 'expedition_submit'
})

/** A list of the user's jobs, just read. */
export function readJobs(jobs: HpcViewJob[], patch: Partial<HpcJobsView> = {}): void {
  $hpcJobsView.set({
    accountingRead: true,
    at: Date.now(),
    failure: null,
    jobs,
    loading: false,
    queueRead: true,
    ...patch
  })
}

export const overviewFixture = (
  run: Partial<ExpeditionWireRun>,
  at = Date.now()
): Extract<ExpeditionOverviewResult, { status: 'overview' }> => ({
  age_seconds: 0,
  jobs: [
    {
      athena: true,
      environment: [],
      id: RUN_FIXTURE.jobId,
      name: 'fit-model',
      project_id: RUN_FIXTURE.projectId,
      project_name: 'SHANK3',
      runs: [{ ended_at: null, id: RUN_FIXTURE.runId, started_at: null, state: 'scheduling', ...run }],
      runs_after: null,
      schedule: null,
      script: 'fit.py'
    }
  ],
  left_out: [],
  more_jobs: false,
  projects: [],
  read_at: new Date(at).toISOString(),
  runs_not_read: [],
  status: 'overview',
  summary: { failed: 0, running: 1, scheduled: 0, succeeded: 0 },
  truncated: false
})
