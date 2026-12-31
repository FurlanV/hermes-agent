// Athena's Project section (F39 slice 17): the channels of the jobs Athena starts without asking (project-small-jobs.ts).
// They are row F39d's, and need F39, F39c and F19 with it: not registered while the row is off, and each call asks the rows
// again and must come from the main frame of one of the app's own windows. No socket has an operation for any of them: an
// agent cannot allow a script, and cannot start a slice.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { hpcWindowChannel } from './hpc-agent-session'
import { policyRefusalMessage } from './policy-seams'
import type { ProjectRunSubmitResult } from './project-run-types'
import { SMALL_JOB_CHANNELS, SMALL_JOBS_FEATURE, type SmallJobNotice } from './project-small-job-types'
import type { SmallJobs } from './project-small-jobs'

export interface InstallSmallJobsOptions {
  allWindows: () => readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[]
  /** Draw the user's eye to the Athena window: a job was sent and nobody was asked. */
  attention?: () => void
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** Send the job of a slice the user started, when it is a small one (project-runs.ts). */
  run: (payload: unknown) => Promise<ProjectRunSubmitResult>
  small: SmallJobs
}

/** Register the channels. Answers what tells the windows of a job. */
export function installAthenaSmallJobs(options: InstallSmallJobsOptions): (notice: SmallJobNotice) => void {
  const { allWindows, attention, clientConfig, ipcMain, run, small } = options
  const live = () => allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const guarded = hpcWindowChannel(clientConfig, live, SMALL_JOBS_FEATURE)

  const handle = <T>(channel: string, answer: (payload: unknown) => T) =>
    ipcMain.handle(
      channel,
      guarded(channel, payload => {
        if (!small.on()) {
          throw new Error(policyRefusalMessage('ipc', channel))
        }

        return answer(payload)
      })
    )

  handle(SMALL_JOB_CHANNELS.allow, payload => small.allow(payload))
  handle(SMALL_JOB_CHANNELS.list, payload => small.list(payload))
  handle(SMALL_JOB_CHANNELS.run, payload => run(payload))

  return notice => {
    for (const win of live()) {
      win.webContents.send(SMALL_JOB_CHANNELS.ran, notice)
    }

    attention?.()
  }
}
