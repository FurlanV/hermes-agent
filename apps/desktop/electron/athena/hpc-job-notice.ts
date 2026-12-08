// Athena HPC cluster (F19 slice 31): how a job-end notice reaches the chat that submitted the job.
//
// Main sends the notice to the primary Athena window (`athena:hpc:job:notice`), which puts it into the chat the way
// Quick Entry puts a message into a stored chat: it resumes the chat in the background and submits the text there,
// which starts a turn (src/athena/managed/hpc-job.ts). The window answers on `athena:hpc:job:notice-ack` with how it
// went, and only an answer from the main frame of one of the app's own windows, naming a delivery main made, counts.
//
// Not hermes's `inject_message`: in the Desktop's backend the plugin runs in hermes's gateway, which routes injected
// messages to messaging platforms and drops one for a Desktop chat, though it answers that it took it (seen with
// 0.2.0-alpha.5). The Desktop's own submit path is the one that reaches its chats, and tells whether it did.
//
// - No window, or no answer within `timeoutMs`: `failed`; the watch offers the notice again a pace later.
// - Row F19 off: nothing is sent.

import { randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { hpcWindowChannel } from './hpc-agent-session'
import { HPC_JOB_CHANNELS, type HpcJobNotice, type HpcJobNoticeOutcome } from './hpc-job-types'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

/** How long main waits for the window to say how a delivery went: a resume and a submit. */
export const HPC_JOB_NOTICE_TIMEOUT_MS = 60_000

const OUTCOMES: readonly HpcJobNoticeOutcome[] = ['delivered', 'failed', 'unknown']

export interface HpcJobNoticeOptions {
  /** The app's windows: an answer is taken only from the main frame of one of them. */
  allWindows: () => readonly Window[]
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  log?: (line: string) => void
  /** The primary window, which puts the notice into the chat; null when there is none. */
  primaryWindow: () => null | Window
  timeoutMs?: number
}

export type HpcJobNoticeDeliver = (notice: Omit<HpcJobNotice, 'id'>) => Promise<HpcJobNoticeOutcome>

/** Register the answer channel and answer the function that delivers one notice. */
export function installHpcJobNotices(options: HpcJobNoticeOptions): HpcJobNoticeDeliver {
  const waiting = new Map<string, (outcome: HpcJobNoticeOutcome) => void>()
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const guarded = hpcWindowChannel(options.clientConfig, live)

  options.ipcMain.handle(
    HPC_JOB_CHANNELS.noticeAck,
    guarded(HPC_JOB_CHANNELS.noticeAck, payload => {
      const { id, outcome } = (payload && typeof payload === 'object' ? payload : {}) as {
        id?: unknown
        outcome?: unknown
      }

      const settle = typeof id === 'string' ? waiting.get(id) : undefined

      if (!settle || !OUTCOMES.includes(outcome as HpcJobNoticeOutcome)) {
        return { ok: false }
      }

      settle(outcome as HpcJobNoticeOutcome)

      return { ok: true }
    })
  )

  return notice =>
    new Promise(resolve => {
      const win = options.primaryWindow()

      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
        resolve('failed')

        return
      }

      const id = randomBytes(16).toString('hex')

      const timer = setTimeout(() => settle('failed'), options.timeoutMs ?? HPC_JOB_NOTICE_TIMEOUT_MS)

      timer.unref?.()

      function settle(outcome: HpcJobNoticeOutcome) {
        clearTimeout(timer)
        waiting.delete(id)
        resolve(outcome)
      }

      waiting.set(id, settle)

      try {
        win.webContents.send(HPC_JOB_CHANNELS.notice, { ...notice, id } satisfies HpcJobNotice)
      } catch (error) {
        options.log?.(`[athena] hpc jobs: notice not sent: ${error instanceof Error ? error.message : String(error)}`)
        settle('failed')
      }
    })
}
