// Athena update while running (F27 slice 08): start the launcher's update mode so that it outlives the app. It is
// detached, in its own process group, with its output in the launcher's log, so the app can quit at once.

import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import path from 'node:path'

import type { HandoffCommand } from './launcher-handoff'

export type StartLauncher = (run: HandoffCommand) => Promise<void>

/** Starts it, and settles once the OS has started it (or refused to: the promise rejects, and the app stays). */
export const startLauncher: StartLauncher = run =>
  new Promise((resolve, reject) => {
    let out: 'ignore' | number = 'ignore'

    try {
      if (run.logFile) {
        mkdirSync(path.dirname(run.logFile), { recursive: true })
        out = openSync(run.logFile, 'a')
      }

      const child = spawn(run.command, run.args, {
        detached: true,
        env: run.env,
        stdio: ['ignore', out, out],
        windowsHide: true
      })

      child.once('error', reject)
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
    } finally {
      if (typeof out === 'number') {
        // The child holds its own copy of the log's descriptor.
        closeSync(out)
      }
    }
  })
