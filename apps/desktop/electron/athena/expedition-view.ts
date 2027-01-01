// Athena Expedition (F28 slice 35, design F): what the Expedition page is shown of the workbench, and the channels it
// asks on (`athena:expedition:view:*`), the twin of the HPC's see-and-steer channels (hpc-view.ts). It reads from the
// pieces that exist and holds no connection of its own.
//
// - **The channels.** Row F28's wildcard registers them (policy-seams.ts). Each call must come from the main frame of
//   one of the app's own windows, in the Athena build, with row F28 on, at the level it declares
//   (`expeditionWindowChannel`, `EXPEDITION_CHANNEL_LEVELS`). They are the user's own acts: they work while the agent's
//   Expedition access is paused, open no card, and are not behind the socket. What they read goes to the window only,
//   never to the model.
// - **The overview** (`athena:expedition:view:overview`, level `read`): what ran, failed and is scheduled across the
//   user's projects, from the one `ExpeditionOverview` main holds (expedition-overview.ts), so the page and the
//   agent's `expedition_jobs` with no project share a read, kept a minute. `{ refresh: true }` forgets it and reads
//   anew. The window is also told the chat a job was submitted from (F37 slice 22, expedition-kept-jobs.ts).
// - **One project's jobs and runs** (`athena:expedition:view:jobs`, `{ project_id }`, level `read`), and **one run**
//   (`athena:expedition:view:output`, `{ project_id, job_id, run_id }`, level `read`): the socket's own `jobs` operation
//   (expedition-jobs.ts), so the fields, the caps, the failure reasons and the scrubbing are the agent's. A run of a job
//   Athena created has the end of its output file (slice 46, `expeditionRunOutputReader`, the key taken out); any other
//   run its state and failure reason only.
// - **Stop** (`athena:expedition:view:stop`, `{ project_id, job_id, run_id }`, level `full`): the stop of
//   `expedition_cancel` (expedition-cancel.ts): main confirms on the workbench whose the run is and refuses another
//   user's (recorded under this channel), with no card: the user asked in the window. After a stop the overview is
//   forgotten, so the page does not show the old state for up to a minute.
// - **End** (slice 36, `athena:expedition:view:end`, `{ chat }`, level `read`): ends the chat's session
//   (`ExpeditionAgentSessions.end`); its agent's next request that needs one is told the user ended it, once. Nothing on
//   the workbench changes.
// - Nothing of a job's name, script or output is logged.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { type Expedition, type ExpeditionChannelLevels, expeditionWindowChannel } from './expedition'
import type { ExpeditionAgentSessions } from './expedition-agent-session'
import { expeditionCancelOps } from './expedition-cancel'
import { expeditionJobsOp, type ExpeditionJobsOptions } from './expedition-jobs'
import { readExpeditionKeptJobs } from './expedition-kept-jobs'
import { expeditionRefusalRecorder, type ExpeditionRefusedId } from './expedition-level'
import type { ExpeditionOverview } from './expedition-overview'
import { expeditionRunOutputReader } from './expedition-runs'
import {
  EXPEDITION_VIEW_CHANNELS,
  type ExpeditionViewEndResult,
  type ExpeditionViewJobsResult,
  type ExpeditionViewOutputResult,
  type ExpeditionViewOverviewResult,
  type ExpeditionViewStopResult
} from './expedition-view-types'
import { hpcDeadlineOf, HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { installExpeditionProjectFiles } from './project-files'
import { installExpeditionLocationList } from './project-locations'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The run a payload names: its three ids as the socket's operations take them, or null when one is missing. */
function runArgs(payload: unknown): null | Record<string, string> {
  if (!isRecord(payload)) {
    return null
  }

  const { job_id: jobId, project_id: projectId, run_id: runId } = payload

  return typeof projectId === 'string' && typeof jobId === 'string' && typeof runId === 'string'
    ? { job_id: jobId, project_id: projectId, run_id: runId }
    : null
}

/** Run one of the socket's operations for the window, with its own deadline; arguments it refuses are `bad_request`. */
async function ask(
  op: HpcSocketOp,
  args: Record<string, unknown>
): Promise<{ status: 'bad_request' } | Record<string, unknown>> {
  try {
    return await op.run(args, { signal: AbortSignal.timeout(hpcDeadlineOf(op)) })
  } catch (error) {
    if (error instanceof HpcSocketError && error.code === 'bad_request') {
      return { status: 'bad_request' }
    }

    throw error
  }
}

export interface InstallExpeditionViewOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** The running client-config source: row F28, and the role's level. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: Pick<Expedition, 'call' | 'downloadTo' | 'scrubber' | 'state'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** Tests only: the window channels' levels (default `EXPEDITION_CHANNEL_LEVELS`). */
  levels?: ExpeditionChannelLevels['levels']
  log: (line: string) => void
  /** The overview main holds (`installAthenaExpeditionOverview`), shared with the socket's `jobs`. */
  overview: Pick<ExpeditionOverview, 'forget' | 'read'>
  /** Tests only: the end of a run's output. Default: `expeditionRunOutputReader` over the same `Expedition`. */
  runOutput?: ExpeditionJobsOptions['output']
  /** Slice 36: the agents' sessions (`installAthenaExpeditionSessions`), for End. Without it there is no End channel. */
  sessions?: Pick<ExpeditionAgentSessions, 'end'>
}

/** What the page asks on, installed in main. Answers the operations, for the tests. */
export function installAthenaExpeditionView(options: InstallExpeditionViewOptions): {
  end: (payload: unknown) => ExpeditionViewEndResult
  jobs: (payload: unknown) => Promise<ExpeditionViewJobsResult>
  output: (payload: unknown) => Promise<ExpeditionViewOutputResult>
  overview: (payload: unknown) => Promise<ExpeditionViewOverviewResult>
  stop: (payload: unknown) => Promise<ExpeditionViewStopResult>
} {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    levels: options.levels,
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  // The socket's own operations: the same fields, caps, reasons and scrubbing as the agent's.
  const jobsOp = expeditionJobsOp(options.expedition, {
    athenaDir: options.athenaDir,
    output: options.runOutput ?? expeditionRunOutputReader(options.expedition),
    overview: options.overview
  })

  const { cancel } = expeditionCancelOps(options.expedition, {
    athenaDir: options.athenaDir,
    log: options.log,
    onRefused: refusal => recordRefusal(EXPEDITION_VIEW_CHANNELS.stop, refusal)
  })

  const overview = async (payload: unknown): Promise<ExpeditionViewOverviewResult> => {
    if (isRecord(payload) && payload.refresh === true) {
      options.overview.forget()
    }

    const result = await options.overview.read()

    if (result.status !== 'overview') {
      return result
    }

    const kept = readExpeditionKeptJobs(options.athenaDir)

    return {
      ...result,
      jobs: result.jobs.map(job => ({
        ...job,
        chat: kept.find(known => known.id === job.id && known.projectId === job.project_id)?.chat ?? null
      }))
    }
  }

  const jobs = async (payload: unknown): Promise<ExpeditionViewJobsResult> => {
    const projectId = isRecord(payload) ? payload.project_id : undefined

    // A project is named, or nothing is asked: with none `jobs` would be the overview, which has its own channel.
    if (typeof projectId !== 'string' || projectId === '') {
      return { status: 'bad_request' }
    }

    return (await ask(jobsOp, { project_id: projectId })) as ExpeditionViewJobsResult
  }

  const output = async (payload: unknown): Promise<ExpeditionViewOutputResult> => {
    const args = runArgs(payload)

    return args ? ((await ask(jobsOp, args)) as ExpeditionViewOutputResult) : { status: 'bad_request' }
  }

  const stop = async (payload: unknown): Promise<ExpeditionViewStopResult> => {
    const args = runArgs(payload)

    if (!args) {
      return { status: 'bad_request' }
    }

    const result = (await ask(cancel, args)) as ExpeditionViewStopResult

    // The page reads the overview again at once: what it kept still shows the run running.
    if (result.status === 'stopped') {
      options.overview.forget()
    }

    return result
  }

  const end = (payload: unknown): ExpeditionViewEndResult => {
    const given = isRecord(payload) ? payload.chat : undefined
    const chat = typeof given === 'string' && given !== '' && given.length <= 256 ? given : null

    if ((given !== null && chat === null) || !options.sessions) {
      return { failure: 'bad_request', ok: false }
    }

    return options.sessions.end(chat) ? { ok: true } : { failure: 'no_session', ok: false }
  }

  options.ipcMain.handle(EXPEDITION_VIEW_CHANNELS.overview, guarded(EXPEDITION_VIEW_CHANNELS.overview, overview))
  options.ipcMain.handle(EXPEDITION_VIEW_CHANNELS.jobs, guarded(EXPEDITION_VIEW_CHANNELS.jobs, jobs))
  options.ipcMain.handle(EXPEDITION_VIEW_CHANNELS.output, guarded(EXPEDITION_VIEW_CHANNELS.output, output))
  // The user's own act in the window, at level `full`: no card, and still only the user's own runs.
  options.ipcMain.handle(EXPEDITION_VIEW_CHANNELS.stop, guarded(EXPEDITION_VIEW_CHANNELS.stop, stop))

  // F39: the projects there, for the user to put one in an Athena project (slice 04), and what is in one (slice 12).
  installExpeditionLocationList(options)
  installExpeditionProjectFiles(options)

  if (options.sessions) {
    // The user's own act, at level `read`: it changes nothing on the workbench.
    options.ipcMain.handle(EXPEDITION_VIEW_CHANNELS.end, guarded(EXPEDITION_VIEW_CHANNELS.end, end))
  }

  return { end, jobs, output, overview, stop }
}
