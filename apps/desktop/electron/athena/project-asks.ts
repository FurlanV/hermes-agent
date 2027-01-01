// Athena's Project section (F39 slice 05): in a chat of a project main itself asks the user before the agent cancels a
// job or stops a run, at every level, and before it writes to Expedition where the project lets it ask for that. While
// there is a project it asks before a write in every other chat too: a request can name another chat than its own. A
// hermes approval card is not enough there: hermes shows none when its approvals are turned off, and a program that
// speaks the socket has none.
//
// - **One question, one answer.** It is held here, shown in the app's windows (`athena:projects:asks-changed`) with the
//   chat and the project, and answered over IPC from the main frame of one of them. No socket operation answers one,
//   nothing remembers an answer, and there is no "Do not ask again".
// - The operation waits. Nothing is done without a yes: `declined`, `timed_out` (nobody answered in time), `closed` (the
//   row went off), `no_window` and `too_many_dialogs` are answered to the agent, and a request nobody waits for any more
//   closes its question.
// - What was asked is looked at once more after the yes: the level, and the session (expedition-socket.ts).
// - The plugins' hooks ask the user nothing for such a call: main tells them that it will (`desktop_asks`, or `go`).
// - Both sockets share the questions of a Profile. With row F39 off nothing is asked here.

import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { hpcWindowChannel } from './hpc-agent-session'
import { HPC_SOCKET_MAX_DEADLINE_MS } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'
import {
  PROJECT_ASK_CHANNELS,
  type ProjectAsk,
  type ProjectAskAnswerResult,
  type ProjectQuestion
} from './project-ask-types'
import type { ChatShown } from './project-rule-types'
import type { ProjectRules } from './project-rules'
import { PROJECTS_FEATURE } from './project-run-types'
import { readable, shownName, shownText } from './shown-text'

/** How long a question waits for the user. */
const WAIT_MS = 240_000

/** It waits less before a call that may take long itself, and at least this long. */
const MIN_WAIT_MS = 120_000

const MAX_OPEN = 8

/** The most of a file's text that a question shows. */
const MAX_TEXT = 2000

/** Why the user did not say yes. The words are those of the job dialogs. */
export type ProjectAskRefusal = 'closed' | 'declined' | 'no_window' | 'timed_out' | 'too_many_dialogs'

interface Windows {
  attention?: () => void
  live: () => readonly Window[]
  /** Tests: a shorter wait. */
  waitMs?: number
}

interface Open {
  ask: ProjectAsk
  settle: (how: 'closed' | 'declined' | 'yes') => void
}

export class ProjectAsks {
  private readonly open = new Map<string, Open>()
  private windows: null | Windows = null

  /** The windows the questions are shown in, from now on. */
  showIn(windows: null | Windows): void {
    this.windows = windows
  }

  pending(): ProjectAsk[] {
    return [...this.open.values()].map(({ ask }) => ask)
  }

  /** How long a question waits before a call that may take `callMs`. */
  waitMs(callMs: number): number {
    return this.windows?.waitMs ?? Math.min(WAIT_MS, Math.max(MIN_WAIT_MS, HPC_SOCKET_MAX_DEADLINE_MS - callMs))
  }

  /** Ask the user, and wait. `callMs`: how long the call itself may take after it. */
  async ask(question: ProjectQuestion, chat: ChatShown, callMs: number, signal: AbortSignal): Promise<'yes' | ProjectAskRefusal> {
    if (!this.windows?.live().length) {
      return 'no_window'
    }

    if (this.open.size >= MAX_OPEN) {
      return 'too_many_dialogs'
    }

    const id = randomBytes(16).toString('hex')
    const { begins, from, name, subject } = question

    const ask: ProjectAsk = {
      ...question,
      ...chat,
      ...(begins === undefined ? {} : { begins: shownText(begins, MAX_TEXT) }),
      ...(from === undefined ? {} : { from: readable(from) }),
      ...(name === undefined ? {} : { name: shownName(name) }),
      id,
      subject: readable(subject)
    }

    const answered = new Promise<'closed' | 'declined' | 'yes'>(settle => this.open.set(id, { ask, settle }))
    const over = new AbortController()

    this.changed()
    this.windows.attention?.()

    try {
      return await Promise.race([
        answered,
        pause(this.waitMs(callMs), 'timed_out' as const, { signal: AbortSignal.any([signal, over.signal]) }).catch(
          () => 'closed' as const
        )
      ])
    } finally {
      over.abort()

      if (this.open.delete(id)) {
        this.changed()
      }
    }
  }

  /** The user's answer, from a window. */
  answer(input: unknown): ProjectAskAnswerResult {
    const { id, yes } = (input && typeof input === 'object' ? input : {}) as { id?: unknown; yes?: unknown }
    const open = typeof id === 'string' && typeof yes === 'boolean' ? this.open.get(id) : undefined

    if (!open) {
      return { ok: false, reason: 'gone' }
    }

    this.open.delete(open.ask.id)
    open.settle(yes === true ? 'yes' : 'declined')
    this.changed()

    return { ok: true }
  }

  /** Nothing of what is asked is done. */
  closeAll(): void {
    for (const { settle } of this.open.values()) {
      settle('closed')
    }

    if (this.open.size > 0) {
      this.open.clear()
      this.changed()
    }
  }

  private changed(): void {
    for (const window of this.windows?.live() ?? []) {
      window.webContents.send(PROJECT_ASK_CHANNELS.changed, this.pending())
    }
  }
}

const held = new Map<string, ProjectAsks>()

/** The questions of a Profile. `athenaDir`: `$HERMES_HOME/athena`. */
export function projectAsks(athenaDir: string): ProjectAsks {
  const known = held.get(athenaDir) ?? new ProjectAsks()

  held.set(athenaDir, known)

  return known
}

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallProjectAsksOptions {
  allWindows: () => readonly Window[]
  asks: ProjectAsks
  /** Draws the user's eye to a window that is not in front, without taking the focus. */
  attention?: () => void
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  rules: Pick<ProjectRules, 'on'>
  waitMs?: number
}

export function installAthenaProjectAsks({
  allWindows,
  asks,
  attention,
  clientConfig,
  ipcMain,
  rules,
  waitMs
}: InstallProjectAsksOptions): { close: () => void } {
  const live = () => allWindows().filter(window => !window.isDestroyed() && !window.webContents.isDestroyed())
  const guarded = hpcWindowChannel(clientConfig, live, PROJECTS_FEATURE)

  asks.showIn({ attention, live, waitMs })

  ipcMain.handle(
    PROJECT_ASK_CHANNELS.pending,
    guarded(PROJECT_ASK_CHANNELS.pending, () => asks.pending())
  )
  ipcMain.handle(
    PROJECT_ASK_CHANNELS.answer,
    guarded(PROJECT_ASK_CHANNELS.answer, payload => asks.answer(payload))
  )

  const off = onMainPoliciesChanged(() => {
    if (!rules.on()) {
      asks.closeAll()
    }
  })

  return {
    close: () => {
      off()
      asks.closeAll()
      asks.showIn(null)
    }
  }
}
