// Test helper (F39 slice 18): main with Expedition, its socket and the record of the projects' runs, as they are installed,
// against the stand-in workbench; and the app that was killed at a call, with the next one on its files. There is no
// cluster: what would ask one fails.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, expect, vi } from 'vitest'

import { EXPEDITION_RUN_TIMINGS, type ExpeditionRunTimings } from './expedition-project-runs'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { type ExpeditionSocketTestApp, installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_SUBMIT_CHANNELS, type ExpeditionJobValues, type ExpeditionSubmitRequest } from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { testCipher } from './hpc-cluster.test-helper'
import { ProjectApprovals } from './project-approvals'
import { readProjectProposals } from './project-proposals'
import { forgetProjectRules, PROJECT_RULES_FILE, projectRules } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { PROJECT_RUN_CHANNELS, type ProjectRun } from './project-run-types'
import { installAthenaProjectRuns, PROJECT_RUNS_FILE, readProjectRuns } from './project-runs'
import { PROJECT_SLICE_CHANNELS } from './project-slice-types'
import { ProjectSlices } from './project-slices'
import { approvalOf, type Plans, plans } from './project-slices.test-helper'

export const KEY = 'fake-expedition-key-for-tests-0000-not-real-18aa'
export const PYTHON = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5'
export const PROJECT = 'p_1'
export const ITEM = 'w_00000001'
export const SCRIPT = 'scripts/hello.py'

export interface World {
  at: Places
  athenaDir: string
  certificates: StandinCertificates
  plan: Plans
  /** The project of the workbench. */
  project: string
  standin: ExpeditionStandin
}

export interface AppOptions {
  /** The first look, and each one after it. Default: none by itself. */
  followMs?: number
  /** The role's level for Expedition. */
  level?: 'full' | 'read'
  rows?: Record<string, string>
  timings?: Partial<ExpeditionRunTimings>
}

type Answer = { status: string } & Record<string, unknown>

let certificates: StandinCertificates | undefined
const quits: (() => void)[] = []

/** A project with a slice for Expedition, whose script is on the workbench. */
export function worldHooks(): World {
  const world = {} as World
  let home = ''

  beforeEach(async () => {
    home = realpathSync(mkdtempSync('/tmp/aexr-'))
    world.athenaDir = path.join(home, 'hermes', 'athena')
    mkdirSync(world.athenaDir, { recursive: true })
    certificates ??= newCertificates()
    world.certificates = certificates
    world.standin = await startExpeditionStandin({ key: KEY, tls: certificates })
    world.project = world.standin.projectNamed('Pipelines').id
    world.at = hermesPlaces(world.athenaDir)

    const study = world.at.folder('study')

    world.at.project(PROJECT, 'Pilot', [study])
    world.at.chat('chat-1', study)
    world.at.chat('chat-2', world.at.folder('other'))
    world.plan = plans(world.athenaDir, PROJECT, ITEM)
    world.plan.place('l_exp', 'expedition', world.project)
    world.plan.slices({
      names: ['results/table.csv'],
      place: 'expedition',
      script: { file: SCRIPT, location: 'l_exp', sha256: null },
      title: 'Count the visits',
      worst: [30, 2, 4096, 0]
    })
    world.plan.set('s_1', 'starting')
  })

  afterEach(async () => {
    quits.splice(0).forEach(quit => quit())
    await world.standin.close()
    forgetProjectRules(world.athenaDir)
    rmSync(home, { force: true, recursive: true })
  })

  return world
}

export function setLevel({ athenaDir }: World, level: string, paused = false): void {
  writeFileSync(
    path.join(athenaDir, PROJECT_RULES_FILE),
    JSON.stringify({ projects: { [PROJECT]: { level, ...(paused ? { paused: true } : {}) } }, v: 1 })
  )
  forgetProjectRules(athenaDir)
}

export type RunsApp = Awaited<ReturnType<typeof startApp>>

/** Main as it starts, with a key. */
export async function startApp(world: World, { followMs = 600_000, level = 'full', rows, timings }: AppOptions = {}) {
  const { athenaDir, standin } = world

  const never = async () => {
    throw new Error('there is no cluster')
  }

  let close = () => {}

  const app: ExpeditionSocketTestApp = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    before: ({ allWindows, clientConfig, ipcMain, log }) => {
      const rules = projectRules({ athenaDir, clientConfig: () => clientConfig })

      const approvals = new ProjectApprovals({ athenaDir, sign: text => createHash('sha256').update(`k${text}`).digest('hex') })

      const record = installAthenaProjectRuns({
        approvals,
        allWindows,
        athenaDir,
        clientConfig: () => clientConfig,
        cluster: { client: () => null, paused: false, scrubber: () => ({ text: (text: string) => text }), signInQuietly: never } as never,
        deniedPaths: () => [],
        ipcMain,
        jobs: { submitTicket: never, ticketValues: never } as never,
        log: line => log.push(line),
        sessions: { closeForTicket: () => {}, openForTicket: never } as never,
        slices: new ProjectSlices({
          approvals,
          athenaDir,
          deniedPaths: () => [],
          on: () => rules.pauses(),
          paused: project => rules.paused(project),
          pausedIn: chat => rules.pausedIn(chat)
        })
      })

      ;({ close } = record)
      quits.push(close)
    },
    ca: world.certificates.ca,
    cipher: testCipher(),
    config: { expedition: { level } },
    features: { F19: 'on', F28: 'on', F39: 'on', F39c: 'on', ...rows },
    runTimings: { ...EXPEDITION_RUN_TIMINGS, followMs, ...timings },
    sessionTimings: { waitMs: 5000 },
    submitTimings: { waitMs: 5000 }
  })

  quits.push(app.quit)

  if (rows?.F28 !== 'off') {
    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
  }

  const last = <T>(channel: string): T[] => (app.sent.filter(([sent]) => sent === channel).at(-1)?.[1] as T[] | undefined) ?? []
  const dialogs = () => last<ExpeditionSubmitRequest>(EXPEDITION_SUBMIT_CHANNELS.changed)
  const call = async (channel: string, input: unknown) => (await app.invoke(channel, input)) as Answer

  const dialog = async () => {
    await vi.waitFor(() => expect(dialogs()).toHaveLength(1), { timeout: 5000 })

    return dialogs()[0]!
  }

  const press = async (values: Partial<ExpeditionJobValues> = {}, action: 'decline' | 'submit' = 'submit') => {
    const { id, values: shown } = await dialog()

    return app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, {
      action,
      id,
      ...(action === 'submit' ? { dontAskAgain: false, values: { ...shown, runtime: shown.runtime ?? PYTHON, ...values } } : {})
    })
  }

  /** The user's Submit on the ticket, for the slice unless it says else. */
  const submit = (given: Record<string, unknown> = {}) =>
    call(PROJECT_RUN_CHANNELS.submit, {
      item: ITEM,
      project: PROJECT,
      ...('previous' in given ? {} : { slice: 's_1' }),
      values: {},
      ...given
    })

  const scriptOf = (given: Record<string, unknown> = {}) =>
    call(PROJECT_SLICE_CHANNELS.script, { item: ITEM, project: PROJECT, ...('previous' in given ? {} : { slice: 's_1' }), ...given })

  /** The user approves the plan with its page on the screen. */
  const approve = async () => {
    world.plan.approve('in_review')
    expect(await call(PROJECT_SLICE_CHANNELS.approve, approvalOf(athenaDir, PROJECT, ITEM))).toMatchObject({ approved: ['s_1'], status: 'ok' })
    world.plan.approve('approved')
  }

  /** Submit with the script the user saw, and press Submit in main's dialog. */
  const run = async (given: Record<string, unknown> = {}) => {
    const { sha256 } = await scriptOf('previous' in given ? { previous: given.previous } : {})
    const answer = submit({ scriptSha256: sha256, ...given })

    await Promise.race([press(), answer])

    return answer
  }

  const ask = async (op: string, args: object, chat = 'chat-1') =>
    (await app.ask(op, { chat, ...args }))!.result as Record<string, unknown>

  const session = async (chat = 'chat-1') => {
    const answer = ask('session', { cpu: 4, gpu: 0, memory: 16, project_id: world.project }, chat)

    await vi.waitFor(() => expect(last(EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1))

    const [open] = last<ExpeditionSessionRequest>(EXPEDITION_SESSION_CHANNELS.changed)

    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open!.id, values: open!.values })
    expect(await answer).toMatchObject({ status: 'accepted' })
  }

  return {
    app,
    approve,
    ask,
    call,
    /** The app quits. */
    close: () => {
      app.quit()
      close()
    },
    dialog,
    dialogs,
    press,
    proposals: () => readProjectProposals(athenaDir),
    /** The runs on the disk. */
    runs: () => readProjectRuns(athenaDir),
    run,
    scriptOf,
    session,
    submit,
    submitJob: (args: object = {}, chat?: string) =>
      ask('submit', { cpu: 1, memory: 2, name: 'Report', reason: 'A small test.', runtime: PYTHON, script: SCRIPT, ...args }, chat)
  }
}

export const runOf = (app: RunsApp): ProjectRun => {
  const runs = app.runs()

  expect(runs).toHaveLength(1)

  return runs[0]!
}

/**
 * The app is killed at a call to the workbench, before it leaves or once it was carried out: from there on that app does
 * nothing more, and nothing of its answer is on the disk. Resolves at that moment.
 */
export function killedAt({ app, close }: RunsApp, op: string, when: 'after' | 'before'): Promise<void> {
  const send = app.expedition.call.bind(app.expedition)

  return new Promise(resolve => {
    app.expedition.call = (async (name: string, ...rest: unknown[]) => {
      if (name !== op) {
        return send(name as never, ...(rest as [never]))
      }

      if (when === 'after') {
        await send(name as never, ...(rest as [never]))
      }

      close()
      resolve()

      return new Promise(() => {})
    }) as never
  })
}

/** The record's text, for what must not be in it. */
export const recordText = ({ athenaDir }: World): string => readFileSync(path.join(athenaDir, PROJECT_RUNS_FILE), 'utf8')

/** The runs that were asked for on the workbench, and the jobs. */
export const asked = ({ standin }: World, what: 'jobs' | 'runs'): number =>
  standin.requests.filter(({ method, path: at }) => method === 'POST' && (what === 'jobs' ? /\/jobs$/ : /\/runs$/).test(at)).length
