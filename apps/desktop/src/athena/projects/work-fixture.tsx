/**
 * Test fixture for F39 slice 01: a project's page with tickets as `athena_projects` answers them, and a stand-in for the
 * plugin and for main that moves a ticket as they do.
 *
 * `fakeAthena(items)` puts both in place and returns what they were asked. The tests mock `@/store/gateway` themselves,
 * because `vi.mock` is of the file it is written in, and hand its `activeGateway` over.
 */

import { JSON_RPC_METHOD_NOT_FOUND, JsonRpcGatewayError } from '@hermes/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import type { WritableAtom } from 'nanostores'
import { MemoryRouter, useLocation } from 'react-router'
import { type Mock, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $projects, $projectTree } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { $gatewayState } from '@/store/session'

import type { ProjectForeignJobsApi } from '../../../electron/athena/project-foreign-job-types'
import type {
  ProjectFolderJobsResult,
  ProjectLevelResult,
  ProjectLevelView,
  ProjectRulesApi
} from '../../../electron/athena/project-rule-types'
import type {
  AthenaProjectsApi,
  ProjectRunCancelResult,
  ProjectRunCandidatesResult,
  ProjectRunLogResult,
  ProjectRunSettle,
  ProjectRunSettleResult,
  ProjectRunSubmit,
  ProjectRunSubmitResult,
  ProjectRunValues,
  ProjectRunView
} from '../../../electron/athena/project-run-types'
import type { ProjectScriptResult, ProjectSlicesApi } from '../../../electron/athena/project-slice-types'
import { FolderPage } from '../folders/folder-page'
import { $managedFolders } from '../folders/store'
import { $hpcConnection, type HpcConnection } from '../managed/hpc-connection'

import { $lastPage } from './address'
import { $dayTime } from './day-head'
import { $projectLevels } from './level'
import { forgetStarts } from './start-store'
import { $planningModel, $planningUses, $projectBoards, $projectDays, $projectRuns, $projectWork, $workMissing } from './store'
import { $inboxOpened, $openQuestions, $summaryError, $workSummary, type WorkSummary } from './summary'
import { forgetVisits } from './visit'
import type { DayRow, ForeignJob, WorkDecision, WorkItem, WorkRun, WorkUndo } from './work-types'

export const PROJECT = 'p_0a1b2c3d'
export const PROJECT_NAME = 'Cohort study'
export const RUN_FOLDER = '/hpf/projects/lab/cohort'
export const NEW_TOKEN = 'ffff000000000001'
export const UNSETTLED_TOKEN = 'ffff000000000002'
export const PROPOSAL_TOKEN = 'ffff000000000003'
const PATH = '/Users/someone/Documents/Athena/Cohort study'

export const values = (over: ProjectRunValues = {}): ProjectRunValues => ({
  account: 'lab',
  array: null,
  array_parallel: null,
  cpus_per_task: 4,
  gpus: 0,
  memory: '1G',
  partition: null,
  tasks: 1,
  time: '02:00:00',
  ...over
})

const run = (over: Partial<WorkRun>): WorkRun => ({
  asked_for: values(),
  end_state: null,
  ended_at: null,
  job_id: '4101',
  place: 'hpc',
  previous: null,
  slice_id: null,
  state: 'ended',
  submitted_at: 1_798_624_860,
  token: '0000000000000001',
  used: true,
  ...over
})

export const ticket = (over: Partial<WorkItem>): WorkItem => ({
  ask: null,
  chat: 'chat-1',
  checks: [],
  created_at: null,
  decided: null,
  decision: null,
  doer: 'both',
  done_at: null,
  due_at: null,
  expires_at: null,
  file: null,
  fixes: [],
  foreign_job: null,
  goal: null,
  group: 'in_work',
  happened: null,
  id: 'w_1',
  kind: 'ticket',
  merged_into: null,
  minutes: null,
  offer: null,
  origin: 'job',
  overlaps: null,
  places: [],
  plan: null,
  project_id: PROJECT,
  proposal: null,
  quotes: [],
  reason: null,
  ref: null,
  rev: 1,
  runs: [],
  status: 'needs_you',
  talk: null,
  title: 'align.sh',
  unblocked: null,
  unblocks: [],
  undo: null,
  waits_for: [],
  ...over
})

const CLOSE = { id: 'done', label: 'Close without a rerun' }

/** A job that ran out of memory: one fix. */
export const outOfMemory = (over: Partial<WorkItem> = {}): WorkItem =>
  ticket({
    ask: {
      id: 'a_memory',
      kind: 'fix',
      minutes: null,
      options: [{ id: 'memory', label: 'More memory' }, CLOSE],
      question: 'Rerun align.sh with more memory?',
      state: 'open'
    },
    fixes: [
      {
        id: 'memory',
        text: '2 GB instead of 1 GB. It may wait longer for a node.',
        title: 'More memory',
        values: values({ memory: '2G' })
      }
    ],
    happened: { raw: 'OUT_OF_MEMORY (exit code 0:125)', words: 'Ran out of memory at 1 GB after 4 min' },
    id: 'w_memory',
    runs: [run({ end_state: 'OUT_OF_MEMORY' })],
    ...over
  })

/** Some jobs of an array ran out of memory and one out of time: two fixes, with a goal and checks. */
export const twoFixes = (): WorkItem => {
  const big = values({ array: '0-10', cpus_per_task: 16, memory: '64G', time: '08:00:00' })

  return ticket({
    ask: {
      id: 'a_two',
      kind: 'fix',
      minutes: 5,
      options: [{ id: 'memory', label: 'More memory' }, { id: 'time', label: 'More time' }, CLOSE],
      question: 'Rerun match.sh?',
      state: 'open'
    },
    checks: [
      { done: true, id: 'c_1', text: 'Sample names are cleaned' },
      { done: false, id: 'c_2', text: 'Every batch is matched' }
    ],
    fixes: [
      { id: 'memory', text: '128 GB instead of 64 GB.', title: 'More memory', values: { ...big, memory: '128G' } },
      { id: 'time', text: '16 h instead of 8 h.', title: 'More time', values: { ...big, time: '16:00:00' } }
    ],
    goal: 'Match each sample to one batch.',
    happened: {
      raw: '8 COMPLETED, 2 OUT_OF_MEMORY, 1 TIMEOUT',
      words: '2 of 11 jobs ran out of memory at 64 GB, 1 reached its time limit of 8 h'
    },
    id: 'w_two',
    runs: [run({ asked_for: big, end_state: '8 COMPLETED, 2 OUT_OF_MEMORY, 1 TIMEOUT', job_id: '4102' })],
    title: 'Match the samples'
  })
}

/** A job that failed by itself: code knows no fix. */
export const noFix = (): WorkItem =>
  ticket({
    ask: {
      id: 'a_none',
      kind: 'fix',
      minutes: null,
      options: [CLOSE],
      question: 'report.sh stopped. What now?',
      state: 'open'
    },
    happened: { raw: 'FAILED (exit code 1:0)', words: 'Failed with exit code 1 after 1 min' },
    id: 'w_none',
    runs: [run({ end_state: 'FAILED', job_id: '4103', token: '0000000000000003' })],
    title: 'report.sh'
  })

/** A job that was submitted again and waits in the queue. */
export const working = (): WorkItem =>
  ticket({
    happened: { raw: 'TIMEOUT (exit code 0:0)', words: 'Reached its time limit of 8 h' },
    id: 'w_working',
    runs: [
      run({
        asked_for: values({ cpus_per_task: 16, memory: '64G', time: '08:00:00' }),
        job_id: '4104',
        previous: '0000000000000002',
        state: 'submitted',
        token: '0000000000000004'
      }),
      run({ end_state: 'TIMEOUT', job_id: '4102', token: '0000000000000002' })
    ],
    status: 'working',
    title: 'count.sh'
  })

/** A job that ended without an error; `endState` null: Slurm no longer knows. */
export const toCheck = (endState: null | string = 'COMPLETED'): WorkItem =>
  ticket({
    ask: {
      id: 'a_check',
      kind: 'check',
      minutes: null,
      options: [{ id: 'done', label: 'Done' }],
      question: 'Check the result of plot.sh',
      state: 'open'
    },
    happened: { raw: endState, words: endState ? 'Finished after 41 min' : 'Ended, result not known' },
    id: 'w_check',
    runs: [run({ end_state: endState, job_id: '4105', token: '0000000000000005' })],
    title: 'plot.sh'
  })

/** A stopped job whose next run nobody has confirmed (slice 02), or that was not submitted. */
export const lastRun = (state: 'intended' | 'not_submitted' | 'unknown'): WorkItem => {
  const item = outOfMemory({ rev: 2 })

  return {
    ...item,
    runs: [
      run({
        asked_for: values({ memory: '2G' }),
        job_id: null,
        previous: item.runs[0]!.token,
        state,
        token: UNSETTLED_TOKEN
      }),
      ...item.runs
    ]
  }
}

const folder = { created_at: 1, location: '~/Documents/Athena', path: PATH, project_id: PROJECT }

/** A job that Athena proposes and may not start (slice 05), on a ticket of its own. */
export const proposed = (over: Partial<WorkItem> = {}): WorkItem =>
  ticket({
    ask: {
      id: 'a_start',
      kind: 'start',
      minutes: null,
      options: [
        { id: 'start', label: 'Start this job' },
        { id: 'done', label: 'Close without starting it' }
      ],
      question: 'Start fit.sh?',
      state: 'open'
    },
    fixes: [{ id: 'start', text: 'Fits the model of the first batch.', title: 'Start this job', values: values({ time: '06:00:00' }) }],
    id: 'w_proposed',
    proposal: { folder: RUN_FOLDER, script: `${RUN_FOLDER}/fit.sh`, token: PROPOSAL_TOKEN },
    title: 'fit.sh',
    ...over
  })

const THERE: ProjectRunValues = { arguments: '', cpu: 2, gpu: 0, memory: 8, name: 'fit.py', runtime: 'python-3.11', timeout: 30 }

/** A job on Expedition that ran out of memory (slice 18). */
export const outThere = (over: Partial<WorkItem> = {}): WorkItem =>
  outOfMemory({
    ask: {
      id: 'a_there',
      kind: 'fix',
      minutes: null,
      options: [{ id: 'memory', label: 'More memory' }, CLOSE],
      question: 'Rerun fit.py with more memory?',
      state: 'open'
    },
    fixes: [{ id: 'memory', text: '16 GB instead of 8 GB.', title: 'More memory', values: { ...THERE, memory: 16 } }],
    happened: { raw: null, words: 'Ran out of memory at 8 GB after 4 min' },
    id: 'w_there',
    runs: [run({ asked_for: THERE, end_state: 'OUT_OF_MEMORY', job_id: 'job-7', place: 'expedition', token: '0000000000000007' })],
    title: 'fit.py',
    ...over
  })

/** A ticket whose job ended where Athena only suggests: it asks whether the ticket moves (slice 05). */
export const asksToMove = (): WorkItem => ({
  ...working(),
  ask: {
    id: 'a_move',
    kind: 'move',
    minutes: null,
    options: [
      { id: 'move', label: 'Move to Needs you' },
      { id: 'stay', label: 'Leave it in Working' }
    ],
    question: 'The job ended. Move this ticket to Needs you?',
    state: 'open'
  },
  runs: [run({ end_state: 'COMPLETED', job_id: '4104', token: '0000000000000004' })]
})

/** A job that was not started from here (slice 22), as main's look at the queue saw it. */
export const foreignJob = (over: Partial<ForeignJob> = {}): ForeignJob => ({
  cancel: null,
  cpus: '4',
  end_state: null,
  folder: `${RUN_FOLDER}/run 2`,
  job_id: '4711',
  memory: '16G',
  name: 'sweep.sh',
  partition: 'short',
  place: 'hpc',
  seen_at: Math.floor(Date.now() / 1000),
  state: 'running',
  submitted_at: Math.floor(Date.now() / 1000) - 3600,
  tasks: null,
  time_limit: '06:00:00',
  token: '00000000000000f1',
  ...over
})

/** The ticket that asks whose that job is. */
export const notFromHere = (job: Partial<ForeignJob> = {}, over: Partial<WorkItem> = {}): WorkItem =>
  ticket({
    ask: {
      id: 'a_foreign',
      kind: 'foreign_job',
      minutes: null,
      options: [
        { id: 'mine', label: 'I started it' },
        { id: 'cancel', label: 'Cancel it' }
      ],
      question: 'This job was not started from here',
      state: 'open'
    },
    chat: null,
    foreign_job: foreignJob(job),
    id: 'w_foreign',
    title: 'sweep.sh',
    ...over
  })

type MainApis = ProjectForeignJobsApi & ProjectRulesApi & ProjectSlicesApi

/** The script the user approved, unchanged. */
export const shownScript = (over: Partial<Extract<ProjectScriptResult, { status: 'ok' }>> = {}): ProjectScriptResult => ({
  most: { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 },
  script: `${RUN_FOLDER}/scripts/count.sh`,
  sha256: 'a'.repeat(64),
  state: 'approved',
  status: 'ok',
  text: '#!/bin/bash\nRscript count.R --year 2023\n',
  values: values({ memory: '16G' }),
  ...over
})

export interface FakeAthena {
  /** The projects that are archived, by their ids. */
  archived: Set<string>
  /** The number of the last thing the user did. */
  events: number
  /** The jobs in the project's folders on the HPC. */
  inFolders: ProjectFolderJobsResult
  /** The tickets, as the plugin has them now. */
  items: WorkItem[]
  /** What main has beside the tickets' runs, or says more of one of them, by its token. */
  kept: ({ token: string } & Partial<ProjectRunView>)[]
  /** Main says that its record changed. */
  mainChanged: () => void
  /** What changed since the user was there, as the plugin says it. */
  news: string[]
  /** What main says of the project's level; `refuses` instead of it. */
  level: ProjectLevelView & { refuses?: Exclude<ProjectLevelResult, { status: 'ok' }> }
  /** The level changed elsewhere: in another window, or by an admin. */
  levelChanged: () => void
  /** What main says it would send for a slice, or for a script Athena changed (slice 11). */
  script: ProjectScriptResult
  projects: { [Call in keyof MainApis]: Mock<MainApis[Call]> } & {
    cancel: Mock<(run: { token: string }) => Promise<ProjectRunCancelResult>>
    candidates: Mock<(run: { token: string }) => Promise<ProjectRunCandidatesResult>>
    log: Mock<(run: { token: string }) => Promise<ProjectRunLogResult>>
    onChanged: Mock<AthenaProjectsApi['onChanged']>
    runs: Mock<AthenaProjectsApi['runs']>
    settle: Mock<(answer: ProjectRunSettle) => Promise<ProjectRunSettleResult>>
    submit: Mock<(request: ProjectRunSubmit) => Promise<ProjectRunSubmitResult>>
  }
  request: Mock<(method: string, params?: Record<string, unknown>) => Promise<unknown>>
}

/** A question to decide, with two answers. */
export const question = (over: Partial<WorkItem> = {}): WorkItem =>
  ticket({
    ask: {
      id: 'a_question',
      kind: 'decide',
      minutes: 5,
      options: [
        { id: '1', label: 'Keep a copy' },
        { id: '2', label: 'Ask each time' }
      ],
      question: 'Where should the table come from?',
      state: 'open'
    },
    chat: null,
    id: 'w_question',
    origin: 'user',
    title: 'Where should the table come from?',
    ...over
  })

const TIMES = [30, 120, 480]
const MINUTES: Readonly<Record<string, number>> = { check: 10, decide: 5, fix: 2, foreign_job: 1, move: 1, review: 15, start: 5, task: 45 }

const waits = ({ ask, status }: Pick<WorkItem, 'ask' | 'status'>): boolean =>
  status === 'needs_you' || status === 'plan_review' || ask?.kind === 'move'

/** The plugin's list, in the order of the tickets. Its rules are tested in the plugin (order.py). */
function rowsOf(items: readonly WorkItem[], opened: number): DayRow[] {
  let used = 0

  return items.flatMap(({ ask, doer, id, kind: sort, minutes, status, unblocks, undo }) => {
    const answered = Boolean(undo && undo.at >= opened)
    const kind = status === 'plan_review' ? 'review' : (ask?.kind ?? (doer === 'user' ? 'task' : 'decide'))

    if (sort === 'suggestion' || (!waits({ ask, status }) && !answered && doer !== 'user')) {
      return []
    }

    const takes = ask?.minutes ?? minutes ?? MINUTES[kind]!
    const place = TIMES.findIndex(most => used + takes <= most)

    used += place < 0 ? 0 : takes

    return [
      {
        answered,
        count: null,
        fits: place < 0 ? null : place,
        id,
        item_id: id,
        kind,
        minutes: takes,
        why: unblocks.length > 0 ? [{ count: unblocks.length, what: 'unblocks' }] : [{ days: 0, what: 'waited' }]
      }
    ]
  })
}

export const undoOf = (over: Partial<WorkUndo>): WorkUndo => ({
  answer: null,
  ask: null,
  asked: false,
  at: Math.floor(Date.now() / 1000),
  event_id: 1,
  from: 'needs_you',
  job: null,
  kind: 'answered',
  label: null,
  refused: null,
  run: null,
  to: 'done',
  ...over
})

const summaryOf = (items: readonly WorkItem[]): WorkSummary[] =>
  [...new Set(items.map(({ project_id }) => project_id))].map(project => ({
    active_at: null,
    needs_you: items.filter(item => item.project_id === project && waits(item)).length,
    project_id: project,
    queued: {},
    running: {}
  }))

/** What waits in all projects, and what was answered since. No time is chosen there: no row has a `fits`. */
function questionsOf(items: readonly WorkItem[], opened: number) {
  const rows = rowsOf(items, opened).filter(({ answered, kind }) => answered || kind !== 'task')

  return {
    items: structuredClone(items.filter(({ id }) => rows.some(({ item_id }) => item_id === id))),
    rows: rows.map(row => ({ ...row, fits: null }))
  }
}

/** A decision made in the chat `s1`, which unblocked two tickets. */
export const decisionOf = (over: Partial<WorkDecision> = {}): WorkDecision => ({
  answer: '1',
  ask: 'a_question',
  at: 1_798_624_860,
  brief: 'added',
  chat: 'Where the table comes from',
  event_id: 1,
  label: 'Keep a copy',
  message: 'm-1',
  session_id: 's1',
  unblocked: [
    { item_id: 'w_count', ref: null, title: 'Count the samples' },
    { item_id: 'w_plot', ref: null, title: 'Plot the counts' }
  ],
  undone: false,
  ...over
})

export const refusedBy = (detail: string): JsonRpcGatewayError =>
  new JsonRpcGatewayError('plugin method failed', {
    code: 5000,
    data: { detail: `ValueError: ${detail}`, reason: 'plugin_rpc_failed' }
  })

/** `plugin: false`: a gateway that has no `athena_projects`. */
export function fakeAthena(
  activeGateway: unknown,
  items: WorkItem[],
  { plugin = true }: { plugin?: boolean } = {}
): FakeAthena {
  const listeners = new Set<() => void>()
  /** Each ticket before the user's last answer, by its id. */
  const before = new Map<string, WorkItem>()

  /** Every ticket as it is once this one is done, or waits again. */
  const freed = (id: string, done: boolean): WorkItem[] =>
    fake.items.map(item => {
      const was = before.get(item.id) ?? item

      return was.waits_for.some(({ item_id }) => item_id === id)
        ? { ...was, rev: item.rev + 1, ...(done ? { group: 'ready', unblocked: { at: Math.floor(Date.now() / 1000), why: 'the question is decided' }, waits_for: [] } : {}) }
        : item
    })

  const levelListeners = new Set<() => void>()

  const level = (): ProjectLevelResult => {
    const { refuses, ...view } = fake.level

    return refuses ?? { status: 'ok', ...view }
  }

  const fake: FakeAthena = {
    archived: new Set(),
    events: 0,
    inFolders: { jobs: [], status: 'ok' },
    items,
    kept: [],
    level: { level: 'asks', off: { small: 'not_yet' } },
    levelChanged: () => levelListeners.forEach(listener => listener()),
    mainChanged: () => listeners.forEach(listener => listener()),
    news: [],
    script: shownScript(),
    projects: {
      cancel: vi.fn(async () => ({ status: 'cancelled' as const })),
      cancelForeign: vi.fn(async ({ token }) => {
        fake.items = fake.items.map(item =>
          item.foreign_job?.token === token
            ? {
                ...item,
                ask: null,
                foreign_job: { ...item.foreign_job, cancel: 'cancelled' },
                rev: item.rev + 1,
                status: 'working',
                undo: undoOf({
                  answer: 'cancel',
                  ask: item.ask?.id,
                  label: 'Cancel it',
                  refused: 'You had the job cancelled, and that cannot be taken back.',
                  to: 'working'
                })
              }
            : item
        )
        fake.level = { ...fake.level, back: { at: new Date().toISOString(), job: '4711' }, level: 'asks' }

        return { status: 'cancelled' as const }
      }),
      candidates: vi.fn(async () => ({ jobs: [], status: 'ok' as const })),
      chatOpened: vi.fn(async () => {}),
      folderJobs: vi.fn(async () => fake.inFolders),
      forget: vi.fn(async () => ({ status: 'ok' as const })),
      level: vi.fn(async () => level()),
      log: vi.fn(async () => ({ status: 'ok' as const, text: 'the end of the log', truncated: false })),
      onChanged: vi.fn(listener => {
        listeners.add(listener)

        return () => void listeners.delete(listener)
      }),
      onLevelChanged: vi.fn(listener => {
        levelListeners.add(listener)

        return () => void levelListeners.delete(listener)
      }),
      pause: vi.fn(async ({ paused }) => {
        if (!fake.level.refuses) {
          const { paused: _before, ...rest } = fake.level

          fake.level = paused ? { ...rest, paused: { at: new Date().toISOString() } } : rest
        }

        return level()
      }),
      runs: vi.fn(async () => {
        const kept = new Map(fake.kept.map(run => [run.token, run]))

        const runs = fake.items.flatMap(item =>
          item.runs.map(({ previous, token }) => ({
            folder: RUN_FOLDER,
            previous,
            script: `${RUN_FOLDER}/align.sh`,
            token,
            ...kept.get(token)
          }))
        )

        return [...fake.kept.filter(({ token }) => !runs.some(run => run.token === token)), ...runs] as never
      }),
      setLevel: vi.fn(async choice => {
        const why = fake.level.off[choice.level]

        if (why) {
          return { status: 'off' as const, why }
        }

        if (!fake.level.refuses) {
          fake.level = { ...fake.level, level: choice.level, problem: undefined }
        }

        return level()
      }),
      settle: vi.fn(async answer => {
        const jobId = 'jobId' in answer ? answer.jobId : null

        fake.kept = fake.kept.map(run => (run.token === answer.token ? { ...run, state: 'not_submitted' } : run))

        fake.items = fake.items.map(item => ({
          ...item,
          ...(jobId ? { ask: null, fixes: [], status: 'working' } : {}),
          rev: item.rev + 1,
          runs: item.runs.map(old =>
            old.token === answer.token ? { ...old, job_id: jobId, state: jobId ? 'submitted' : 'not_submitted' } : old
          )
        }))

        return jobId ? { jobId, status: 'submitted' as const } : { status: 'not_submitted' as const }
      }),
      approveSlices: vi.fn(async ({ slices }) => ({ approved: slices.map(({ slice }) => slice), status: 'ok' as const })),
      sliceResult: vi.fn(async () => ({ status: 'ok' as const, text: 'week,visits\n1,12\n' })),
      sliceScript: vi.fn(async () => fake.script),
      submit: vi.fn(async request => {
        fake.items.forEach(item => before.set(item.id, item))
        fake.items = fake.items.map(item =>
          item.id === request.item
            ? {
                ...item,
                ask: null,
                fixes: [],
                proposal: null,
                rev: item.rev + 1,
                runs: [
                  run({
                    asked_for: request.values,
                    job_id: '4210',
                    place: item.proposal?.place ?? item.runs[0]?.place ?? 'hpc',
                    previous: request.previous,
                    state: 'submitted',
                    token: NEW_TOKEN
                  }),
                  ...item.runs
                ],
                status: 'working',
                undo: undoOf({ ask: item.ask?.id, job: 'waiting', kind: 'run', run: NEW_TOKEN, to: 'working' })
              }
            : item
        )

        return { jobId: '4210', status: 'submitted' as const, token: NEW_TOKEN }
      })
    },
    request: vi.fn(async (method, params) => {
      if (method.startsWith('plugin.athena_projects.') && !plugin) {
        throw new JsonRpcGatewayError(`unknown method: ${method}`, { code: JSON_RPC_METHOD_NOT_FOUND })
      }

      switch (method) {
        case 'folders.files.list':
          return { files: [], folder, status: 'ok' }

        case 'folders.instructions.get':
          return { folder, instructions: '', refused: [] }

        case 'folders.list':
          return { folders: [folder] }
        case 'plugin.athena_projects.ask.answer': {
          const item = fake.items.find(({ ask }) => ask?.id === params?.ask_id)

          if (!item || item.rev !== params?.rev) {
            throw refusedBy('stale: the ticket changed')
          }

          fake.items.forEach(old => before.set(old.id, old))
          const label = item.ask!.options.find(({ id }) => id === params?.answer)?.label
          const undo = undoOf({ answer: params?.answer as string, ask: item.ask!.id, event_id: ++fake.events, label })
          const done = { ...item, ask: null, fixes: [], rev: item.rev + 1, status: 'done', undo }

          if (params?.session_id) {
            done.decided = label ?? null
            done.decision = decisionOf({
              answer: undo.answer!,
              ask: undo.ask!,
              event_id: undo.event_id,
              label,
              message: params.message as string,
              session_id: params.session_id as string,
              unblocked: item.unblocks
            })
          }

          fake.items = freed(item.id, true).map(old => (old.id === item.id ? done : old))

          return done
        }

        case 'plugin.athena_projects.event.undo': {
          const item = fake.items.find(({ undo }) => undo?.event_id === params?.event_id && undo?.refused === null)

          if (!item || item.rev !== params?.rev) {
            throw refusedBy('stale: the ticket changed')
          }

          const over = item.undo!.job === null || item.undo!.job === 'ended'

          if (!over && !params?.job_cancelled) {
            throw refusedBy('not_allowed: Its job is not over. Cancel the job first.')
          }

          const next: WorkItem = over
            ? {
                ...before.get(item.id)!,
                decision: item.decision && { ...item.decision, undone: true },
                rev: item.rev + 1,
                runs: item.runs.map(old => (old.token === item.undo!.run ? { ...old, used: false } : old))
              }
            : { ...item, rev: item.rev + 1, undo: { ...item.undo!, asked: true } }

          fake.items = freed(item.id, false).map(old => (old.id === item.id ? next : old))

          return next
        }

        case 'plugin.athena_projects.location.list':
          return { locations: [], project_id: params?.project_id }
        case 'plugin.athena_projects.item.talk': {
          fake.items = fake.items.map(item =>
            item.id === params?.item_id
              ? { ...item, rev: item.rev + 1, talk: { name: '', session_id: params.session_id as string } }
              : item
          )

          return fake.items.find(({ id }) => id === params?.item_id)
        }

        case 'plugin.athena_projects.visit':
          return { now: 1, seen_at: null }
        case 'plugin.athena_projects.work.summary': {
          const there = fake.items.filter(({ project_id }) => !fake.archived.has(project_id))

          return {
            now: 1,
            projects: summaryOf(there),
            ...(params?.opened === undefined ? {} : { questions: questionsOf(there, params.opened as number) })
          }
        }

        case 'plugin.athena_projects.backlog.scan':
          return { folder: 'backlog', left_out: [], more: false, most: 500, rows: [], there: false }
        case 'plugin.athena_projects.work.get': {
          const own = fake.items.filter(({ project_id }) => project_id === params?.project_id)

          return {
            items: structuredClone(own),
            news: params?.opened === undefined ? null : fake.news,
            now: 1,
            project_id: params?.project_id,
            you: { rows: rowsOf(own, (params?.opened as number | undefined) ?? Infinity), times: TIMES }
          }
        }

        default:
          return {}
      }
    })
  }

  vi.mocked(activeGateway as () => unknown).mockReturnValue({ connectionState: 'open', request: fake.request })
  Object.assign(window, { athenaDesktop: { projects: fake.projects } })

  return fake
}

/** How often the plugin was asked `name`. */
export const asked = (fake: FakeAthena, name: string): unknown[] =>
  fake.request.mock.calls.filter(([method]) => method === `plugin.athena_projects.${name}`).map(([, params]) => params)

const connection = $hpcConnection as WritableAtom<HpcConnection>
const noConnection = $hpcConnection.get()

export const connectionIs = (over: Partial<HpcConnection>): void => connection.set({ ...$hpcConnection.get(), ...over })

/** The app's state around the page. Returns the cleanup. */
export function setUpProject(): () => void {
  $gatewayState.set('open')
  $projects.set([
    {
      archived: false,
      board_slug: null,
      color: null,
      created_at: 1,
      description: null,
      folders: [{ added_at: 1, is_primary: true, label: null, path: PATH }],
      icon: null,
      id: PROJECT,
      name: PROJECT_NAME,
      primary_path: PATH,
      slug: PROJECT
    }
  ])
  $projectTree.set([
    { id: PROJECT, label: PROJECT_NAME, lastActive: 1, path: PATH, repos: [], sessionCount: 0, sessionIds: [] }
  ])
  $managedFolders.set(new Map([[PROJECT, folder]]))
  $routeRequest.set(null)
  connectionIs({ cluster: true, state: 'connected', username: 'researcher1' })

  return () => {
    connection.set(noConnection)
    $projectLevels.set({})
    $projectRuns.set(new Map())
    $projectBoards.set({})
    $planningModel.set(false)
    $planningUses.set(null)
    $projectDays.set({})
    $dayTime.set(0)
    forgetStarts()
    forgetVisits()
    $projectWork.set({})
    $workMissing.set(false)
    $workSummary.set(null)
    $inboxOpened.set(null)
    $openQuestions.set(null)
    $summaryError.set(null)
    $lastPage.set(null)
    delete (window as { athenaDesktop?: unknown }).athenaDesktop
  }
}

function Address() {
  const { search } = useLocation()

  return <output data-testid="address">{search}</output>
}

/** The project's page, or with `item` the page of that ticket. `at` is another address. */
export const renderProject = (item?: string, at = `/folder?id=${PROJECT}${item ? `&item=${item}` : ''}`) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <I18nProvider configClient={null} initialLocale="en">
          <Address />
          <FolderPage />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

export const settle = (): Promise<void> => act(async () => await new Promise(resolve => setTimeout(resolve, 30)))
