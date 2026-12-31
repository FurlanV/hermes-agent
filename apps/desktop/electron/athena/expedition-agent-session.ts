// Athena Expedition (F28 slice 21, design D): the session the user accepts before the agent works in a project of the
// workbench in a chat. The twin of the HPC's (hpc-agent-session.ts), without a shell: nothing starts on the workbench.
//
// A session is the project and the largest job the agent may propose there (CPU, memory, GPU), with the runtime its
// jobs use (expedition-session-types.ts). The agent proposes one with the `expedition_session` tool, which is the
// `session` operation of the Expedition socket (expedition-socket.ts). Main reads what the dialog offers from the
// workbench (expedition-session-options.ts: the user's projects with their permission, the CPU and memory profiles,
// the GPU profiles, the runtimes and the user's quota), checks the proposal, and asks the Athena window to show a
// dialog with each value editable.
//
// - **Only the Athena window accepts a session.** A session takes effect on an answer that comes over Electron IPC
//   (`athena:expedition:session:answer`) from the main frame of one of the app's own windows, and names the id main
//   made for the open request. The socket has no operation and no argument that accepts one: `session` takes a
//   proposal and nothing else (any other argument is a `bad_request`), and its answer only reports what the window
//   said. So neither the model nor any program that speaks the socket can accept a session. What comes back from the
//   window is checked again with the same rules and the options the dialog offered.
// - Main holds the accepted sessions in memory, one per chat (hermes's session id; a request with no chat id has the
//   Profile's one). They are gone when the app quits: a chat proposes again. The last session accepted in each project
//   is kept beside them, in memory too: a chat with no session that proposes nothing different in that project gets
//   the short dialog, "Same as last time", with Use and Edit. Any difference, and a chat that has a session, gets the
//   full dialog. Every Accept replaces what is kept for its project.
// - The wait is inside the tool call, which hermes ends after 420 s. The operation waits `waitMs` for the user and
//   then answers `waiting`; the dialog stays open. A second proposal for a chat whose dialog is open joins that dialog
//   (and `expedition_status` says the dialog is open, then the session once it is accepted). With no window to show
//   it in, the answer is `no_window` and nothing is kept.
// - The user's permission in the project is shown in the dialog. A project the user may not read (`none`) is not a
//   valid value. In a project the user may only read (`read`) the session is read-only whatever Athena's level is:
//   the tools that write are refused before any call to the workbench (`expeditionSessionGate`). Athena's level stays
//   the upper limit: the socket's `admit` refuses what the role may not do before the session is asked.
// - Until a session is accepted, every tool that works in a project answers `session_required` (`expeditionSessionGate`,
//   which the socket puts around each operation that declares `session`), before any call.
// - "Pause Expedition access" closes the open dialogs (answered `closed`) and no answer is taken while it is on; the
//   accepted sessions are kept. Removing the key and row F28 going off close the dialogs and end every session
//   (`drop`). The last values of each project are kept: they are not a session.
// - The windows are told which chats have a session, with the project's name (slice 22, `chats`, on
//   `athena:expedition:session:sessions` and pushed on `…:sessions-changed`), for the label by the chat input. Names
//   only: no channel of these acts on a session.
// - The user ends a chat's session on the Expedition page (slice 36, `end`, the page's `athena:expedition:view:end`,
//   expedition-view.ts). The chat's next request that needs a session is answered `session_required` with
//   `ended_by: 'user'`, once (`toldEnded`, in `expeditionSessionGate`): the agent is told the user ended it and not to
//   propose one again unless asked. A session accepted again clears that, as the HPC's does (hpc-agent-session.ts).
// - A chat of an Athena project (F39 slice 05). The dialog names that project, as main itself works it out
//   (project-chats.ts), beside the workbench's own; Accept ties the session to it. A chat that is in another project by
//   now has no session any more: its agent is told `ended_by: 'moved'`, once, and proposes one again.
// - The key is in none of this, and the log names that a session was proposed, accepted or cancelled, never a value.

import { randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { type Expedition, type ExpeditionChannelLevels, expeditionWindowChannel } from './expedition'
import type { ExpeditionCallFailure } from './expedition-call'
import { expeditionRefusalRecorder, type ExpeditionRefusedId } from './expedition-level'
import { readExpeditionSessionOptions } from './expedition-session-options'
import {
  checkExpeditionSessionValues,
  EXPEDITION_SESSION_CHANNELS,
  EXPEDITION_SESSION_FIELDS,
  type ExpeditionChatSession,
  type ExpeditionPermission,
  expeditionPermissionAllows,
  type ExpeditionSessionAnswerResult,
  type ExpeditionSessionField,
  type ExpeditionSessionNeed,
  type ExpeditionSessionOptions,
  type ExpeditionSessionProblems,
  type ExpeditionSessionRequest,
  type ExpeditionSessionValues,
  sameExpeditionSession
} from './expedition-session-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { type HpcSocketCall, HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'
import { ProjectBindings, projectRules, type ProjectRules, type ShownProject } from './project-rules'

export interface ExpeditionAgentSessionTimings {
  /** How long the operation waits for the user's answer before it answers `waiting`. */
  waitMs: number
}

// The wait and the room after it stay under the socket's 360 s for a request, which is under hermes's 420 s.
export const EXPEDITION_AGENT_SESSION_TIMINGS: ExpeditionAgentSessionTimings = Object.freeze({ waitMs: 300_000 })

/** Room in the request's deadline beside the wait: reading the options (a few calls of 30 s at most) and the answer. */
const DEADLINE_ROOM_MS = 50_000

/** More dialogs than any use opens at once: past it a proposal is not shown. */
const MAX_OPEN_REQUESTS = 8

const MAX_CHAT_LENGTH = 256

/** The key of the Profile's session: a request with no chat id. */
const PROFILE = ''

/** The names of a session's values on the socket. */
const WIRE: Readonly<Record<ExpeditionSessionField, string>> = {
  cpu: 'cpu',
  gpu: 'gpu',
  memory: 'memory',
  projectId: 'project_id',
  runtime: 'runtime'
}

/** Everything a `session` request may carry: a proposal and the chat. Nothing here says "accepted". */
const ARGUMENTS: readonly string[] = ['chat', ...Object.values(WIRE)]

/** A session as the agent is told it. */
export interface ExpeditionWireSession {
  cpu: number
  gpu: number
  memory: number
  /** What the user may do in the project: `write`, `operator` or `read`. */
  permission: ExpeditionPermission
  project_id: string
  project_name: string
  /** True in a project the user may only read: the tools that write are refused. */
  read_only: boolean
  runtime: null | string
}

/** An accepted session, as the operations that work in its project are given it. */
export interface ExpeditionAcceptedSession {
  /** Hermes's id of the chat; null for the Profile's session. In memory only. */
  chat: null | string
  permission: ExpeditionPermission
  projectName: string
  values: ExpeditionSessionValues
}

/** The `result` of a `session` request. */
export type ExpeditionSessionResult =
  | { changed: string[]; session: ExpeditionWireSession; status: 'accepted' }
  | { problems: Record<string, string>; status: 'invalid' }
  | { status: 'cancelled' | 'closed' | 'no_window' | 'too_many_dialogs' | 'waiting' }
  | { status: ExpeditionCallFailure }

/** What `status` says of a chat's session, when there is one or a dialog waits (nothing otherwise). */
export interface ExpeditionSessionReport {
  session?: ExpeditionWireSession
  session_dialog_open?: true
}

type Settled = { accepted: ExpeditionAcceptedSession; changed: string[] } | { closed: 'cancelled' | 'closed' }

interface Open {
  chat: null | string
  id: string
  key: string
  options: ExpeditionSessionOptions
  /** The Athena project the chat is in, as the dialog says it: an accepted session belongs to it (F39 slice 05). */
  project: ShownProject
  sameAsLast: boolean
  settle: (how: Settled) => void
  settled: Promise<Settled>
  values: ExpeditionSessionValues
}

export interface ExpeditionAgentSessionsOptions {
  /** Draw the user's eye to the Athena window without taking the focus (a new request opened). */
  attention?: () => void
  /** Expedition in main: the workbench's calls, the connection (the user's name, for the quota) and the pause. */
  expedition: Pick<Expedition, 'call' | 'paused' | 'state'>
  /** Whether an Athena window is there to show a dialog in. */
  hasWindow: () => boolean
  log?: (line: string) => void
  /** Called with the open requests after each change: main sends them to every window. */
  onChange?: (requests: ExpeditionSessionRequest[]) => void
  /** The projects' rules (F39 slice 05): which project a chat is in. Default: none, as with row F39 off. */
  rules?: Pick<ProjectRules, 'on' | 'projectOf'>
  timings?: Partial<ExpeditionAgentSessionTimings>
}

/** What a proposal may say of each value. */
type Proposed = { [Field in ExpeditionSessionField]?: number | string }

export const expeditionWireSession = (session: ExpeditionAcceptedSession): ExpeditionWireSession => ({
  cpu: session.values.cpu,
  gpu: session.values.gpu,
  memory: session.values.memory,
  permission: session.permission,
  project_id: session.values.projectId,
  project_name: session.projectName,
  read_only: !expeditionPermissionAllows(session.permission, 'write'),
  runtime: session.values.runtime
})

const problemsOnTheWire = (problems: ExpeditionSessionProblems): Record<string, string> =>
  Object.fromEntries(
    Object.entries(problems).map(([field, problem]) => [WIRE[field as ExpeditionSessionField], problem as string])
  )

/** Resolves after `ms`, or at once when the signal aborts. Answers whether the time passed. */
const pause = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', left)
      resolve(true)
    }, ms)

    const left = () => {
      clearTimeout(timer)
      resolve(false)
    }

    signal.addEventListener('abort', left, { once: true })

    if (signal.aborted) {
      left()
    }
  })

/** The chat a request names; null for none (the Profile's session). */
export function expeditionChatOf(args: Record<string, unknown>): null | string {
  const chat = args.chat

  return typeof chat === 'string' && chat !== '' && chat.length <= MAX_CHAT_LENGTH ? chat : null
}

export class ExpeditionAgentSessions {
  private readonly log: (line: string) => void
  private readonly timings: ExpeditionAgentSessionTimings
  /** The accepted session of each chat, by its key. */
  private readonly sessions = new Map<string, ExpeditionAcceptedSession>()
  /** The requests waiting for the user, by the same key: one per chat. */
  private readonly open = new Map<string, Open>()
  /** A request being made for a chat (the options are read first): a second proposal joins it. */
  private readonly asking = new Map<string, Promise<ExpeditionSessionResult | Open>>()
  /** The values last accepted in each project, by its id. In memory only. */
  private readonly last = new Map<string, ExpeditionSessionValues>()
  /** The name of each project a session was accepted in, by its id (slice 26: the trash row). In memory only. */
  private readonly names = new Map<string, string>()
  /** Told when the accepted sessions changed. */
  private readonly viewers = new Set<() => void>()
  /** Slice 36: the chats whose session the user ended on the page, until their agent is told or one is accepted. */
  private readonly endedByUser = new Set<string>()

  /** The Athena project each chat's session was accepted for (F39 slice 05). */
  private readonly athenaProjects: ProjectBindings

  constructor(private readonly options: ExpeditionAgentSessionsOptions) {
    this.athenaProjects = new ProjectBindings(options.rules)
    this.log = options.log ?? (() => {})
    this.timings = { ...EXPEDITION_AGENT_SESSION_TIMINGS, ...options.timings }
  }

  /** The `session` operation of the socket: propose a session and wait for the user's answer. */
  op(): HpcSocketOp {
    return {
      deadlineMs: this.timings.waitMs + DEADLINE_ROOM_MS,
      run: (args, { signal }) => this.propose(args, signal)
    }
  }

  /** The requests waiting for the user, as the windows are told them. */
  requests(): ExpeditionSessionRequest[] {
    return [...this.open.values()].map(({ id, options, project, sameAsLast, values }) => ({
      id,
      options,
      sameAsLast,
      values,
      ...project.shown
    }))
  }

  /** The chat's accepted session (null: none). What the operations that work in a project are given. */
  session(chat: null | string): ExpeditionAcceptedSession | null {
    const key = chat ?? PROFILE
    const session = this.sessions.get(key)

    if (session && !this.athenaProjects.holds(key, chat)) {
      this.sessions.delete(key)
      this.log('[athena] expedition session: over, the chat is in another project')
      this.sessionsChanged()

      return null
    }

    return session ?? null
  }

  /** Every accepted session, for the window. */
  accepted(): ExpeditionAcceptedSession[] {
    return [...this.sessions.values()]
  }

  /**
   * The projects of the remembered sessions (slice 26): each project a session was accepted in since the app started,
   * newest first, whether or not the session is still there (removing the key ends the sessions, not what they were
   * in). What the Trash row of Settings › Expedition covers. In memory only, as the sessions are.
   */
  projects(): { id: string; name: string }[] {
    return [...this.names].reverse().map(([id, name]) => ({ id, name }))
  }

  /** The chats that have an accepted session, with their project's name: what the label by the chat input shows. */
  chats(): ExpeditionChatSession[] {
    return this.accepted().map(session => ({ chat: session.chat, projectName: session.projectName }))
  }

  /** Tell `listener` when the accepted sessions changed. Returns the removal. */
  onSessionsChange(listener: () => void): () => void {
    this.viewers.add(listener)

    return () => {
      this.viewers.delete(listener)
    }
  }

  /** What `status` says of the chat: its session, and whether a dialog for it waits. Nothing when neither. */
  report(chat: null | string): ExpeditionSessionReport {
    const key = chat ?? PROFILE
    const session = this.session(chat)

    return {
      ...(session ? { session: expeditionWireSession(session) } : {}),
      ...(this.open.has(key) ? { session_dialog_open: true as const } : {})
    }
  }

  /**
   * The user's answer to an open request, from the Athena window. The one place a session is accepted. The values are
   * checked again, with the options the dialog offered: what the dialog sent is not trusted more than the proposal.
   */
  answer(input: unknown): ExpeditionSessionAnswerResult {
    const given = (input && typeof input === 'object' ? input : {}) as {
      action?: unknown
      id?: unknown
      values?: unknown
    }

    const found = [...this.open.values()].find(open => open.id === given.id)
    // While access is paused no answer is taken: the dialogs were closed.
    const request = found && !this.options.expedition.paused ? found : undefined

    if (!request || (given.action !== 'accept' && given.action !== 'cancel')) {
      return { ok: false, reason: 'gone' }
    }

    if (given.action === 'cancel') {
      this.close(request, { closed: 'cancelled' })
      this.log('[athena] expedition session: cancelled in the Athena window')

      return { ok: true }
    }

    const checked = checkExpeditionSessionValues(given.values, request.options)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    // The check found the project among the options, and one the user may read.
    const project = request.options.projects.find(entry => entry.id === checked.values.projectId)!

    const accepted: ExpeditionAcceptedSession = {
      chat: request.chat,
      permission: project.permission,
      projectName: project.name,
      values: checked.values
    }

    this.sessions.set(request.key, accepted)
    this.athenaProjects.accept(request.key, request.project)
    // What the user ended is behind them: this chat has a session again.
    this.endedByUser.delete(request.key)
    // The next chat in this project is offered the same again.
    this.last.set(checked.values.projectId, checked.values)
    // Newest last in the map, so `projects` lists it first.
    this.names.delete(checked.values.projectId)
    this.names.set(checked.values.projectId, project.name)
    this.log('[athena] expedition session: accepted in the Athena window')
    this.close(request, {
      accepted,
      changed: EXPEDITION_SESSION_FIELDS.filter(field => checked.values[field] !== request.values[field]).map(
        field => WIRE[field]
      )
    })
    this.sessionsChanged()

    return { ok: true }
  }

  /**
   * Close the open dialogs, each answered `closed`. The accepted sessions stay: the user paused Expedition access,
   * which ends nothing they agreed to.
   */
  closeDialogs(): void {
    const closing = [...this.open.values()]

    for (const request of closing) {
      this.open.delete(request.key)
      request.settle({ closed: 'closed' })
    }

    if (closing.length > 0) {
      this.changed()
    }
  }

  /**
   * Slice 36: the user ended the chat's session on the Expedition page (`chat` null: the Profile's session). Answers
   * whether it had one. Nothing on the workbench changes: runs go on, files stay.
   */
  end(chat: null | string): boolean {
    const key = chat ?? PROFILE

    if (!this.sessions.has(key)) {
      return false
    }

    this.sessions.delete(key)
    this.endedByUser.add(key)
    this.log('[athena] expedition session: ended on the Expedition page')
    this.sessionsChanged()

    return true
  }

  /**
   * Slice 36: whether the user ended the chat's session on the page and its agent was not told yet; or `moved`: it is
   * over because the chat is in another Athena project now (F39 slice 05). Asking is telling: the next answer is false.
   */
  toldEnded(chat: null | string): 'moved' | boolean {
    const key = chat ?? PROFILE

    return this.endedByUser.delete(key) || (this.athenaProjects.toldMoved(key) ? 'moved' : false)
  }

  /** The key was removed, or row F28 went off: the open dialogs are closed and no chat has a session. */
  drop(): void {
    this.closeDialogs()
    this.endedByUser.clear()

    if (this.sessions.size > 0) {
      this.sessions.clear()
      this.log('[athena] expedition session: every session ended')
      this.sessionsChanged()
    }
  }

  private changed(): void {
    this.options.onChange?.(this.requests())
  }

  private sessionsChanged(): void {
    for (const viewer of this.viewers) {
      try {
        viewer()
      } catch {
        // A viewer's failure is not the session's.
      }
    }
  }

  private close(request: Open, how: Settled): void {
    this.open.delete(request.key)
    request.settle(how)
    this.changed()
  }

  /** What a request proposes, or the refusal of arguments that are not a proposal. */
  private readArgs(args: Record<string, unknown>): { chat: null | string; proposed: Proposed } {
    const chat = args.chat ?? null
    const proposed: Proposed = {}

    let usable =
      Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
      (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH))

    for (const field of EXPEDITION_SESSION_FIELDS) {
      const value = args[WIRE[field]]

      if (
        (typeof value === 'string' && value.length <= 1024) ||
        (typeof value === 'number' && Number.isFinite(value))
      ) {
        proposed[field] = value
      } else if (value !== undefined && value !== null) {
        usable = false
      }
    }

    if (!usable) {
      throw new HpcSocketError('bad_request')
    }

    return { chat: typeof chat === 'string' && chat !== '' ? chat : null, proposed }
  }

  private async propose(args: Record<string, unknown>, signal: AbortSignal): Promise<ExpeditionSessionResult> {
    const { chat, proposed } = this.readArgs(args)
    const until = Date.now() + this.timings.waitMs
    const key = chat ?? PROFILE

    const waiting = this.open.get(key)

    if (waiting) {
      // The chat's dialog is open already: this proposal waits for the same answer.
      this.log('[athena] expedition session: proposed again, joining the dialog that waits')
    }

    const request =
      waiting ??
      (await (this.asking.get(key) ??
        (() => {
          const asked = this.ask(key, chat, proposed).finally(() => this.asking.delete(key))
          this.asking.set(key, asked)

          return asked
        })()))

    if ('status' in request) {
      return request
    }

    const settled = await Promise.race([
      request.settled,
      pause(Math.max(0, until - Date.now()), signal).then(passed => (passed ? ('waiting' as const) : ('left' as const)))
    ])

    if (settled === 'left') {
      // Whoever asked is gone. The dialog stays: the user may still answer it.
      throw new HpcSocketError('timeout')
    }

    if (settled === 'waiting') {
      return { status: 'waiting' }
    }

    if ('closed' in settled) {
      return { status: settled.closed }
    }

    return { changed: settled.changed, session: expeditionWireSession(settled.accepted), status: 'accepted' }
  }

  /**
   * Open a request for the user: the proposal, with what it leaves out taken from the session last accepted in its
   * project, else from the smallest CPU profile, no GPU and no runtime. The project must be named.
   */
  private async ask(key: string, chat: null | string, proposed: Proposed): Promise<ExpeditionSessionResult | Open> {
    const projectId = typeof proposed.projectId === 'string' ? proposed.projectId.trim() : ''

    // The project is the agent's to name (it lists them first); its kind is checked before anything is read.
    const named = checkExpeditionSessionValues({ cpu: 1, memory: 1, projectId })

    if ('problems' in named && named.problems.projectId) {
      return { problems: { project_id: named.problems.projectId }, status: 'invalid' }
    }

    const connection = this.options.expedition.state().connection
    const username = connection?.state === 'connected' ? (connection.username ?? null) : null
    const read = await readExpeditionSessionOptions(this.options.expedition, projectId, username)

    if ('failure' in read) {
      return { status: read.failure }
    }

    // The switch was turned while main read the workbench: no dialog opens while access is paused.
    if (this.options.expedition.paused) {
      throw new HpcSocketError('paused')
    }

    const { options } = read
    const last = this.last.get(projectId) ?? null
    const smallest = options.cpuProfiles[0] ?? { cpu: 1, memory: 2 }

    const checked = checkExpeditionSessionValues(
      {
        cpu: proposed.cpu ?? last?.cpu ?? smallest.cpu,
        gpu: proposed.gpu ?? last?.gpu ?? 0,
        memory: proposed.memory ?? last?.memory ?? smallest.memory,
        projectId,
        runtime: proposed.runtime ?? last?.runtime ?? null
      },
      options
    )

    if ('problems' in checked) {
      return { problems: problemsOnTheWire(checked.problems), status: 'invalid' }
    }

    if (!this.options.hasWindow()) {
      return { status: 'no_window' }
    }

    // A proposal that came while this one read the workbench may have opened the chat's dialog: join it.
    const already = this.open.get(key)

    if (already) {
      return already
    }

    if (this.open.size >= MAX_OPEN_REQUESTS) {
      return { status: 'too_many_dialogs' }
    }

    let settle!: (how: Settled) => void

    const settled = new Promise<Settled>(resolve => {
      settle = resolve
    })

    const request: Open = {
      chat,
      id: randomBytes(16).toString('hex'),
      key,
      options,
      project: this.athenaProjects.show(key, chat),
      // "Same as last time" is for a chat's first session, when nothing proposed differs from what was accepted.
      sameAsLast: last !== null && this.session(chat) === null && sameExpeditionSession(checked.values, last),
      settle,
      settled,
      values: checked.values
    }

    this.open.set(key, request)
    this.log('[athena] expedition session: proposed, waiting in the Athena window')
    this.changed()
    this.options.attention?.()

    return request
  }
}

// ── The gate of the operations that work in a project ───────────────────────

/** What an operation that declares `session` is given beside its arguments: the chat's accepted session. */
export interface ExpeditionSocketCall extends HpcSocketCall {
  session?: ExpeditionAcceptedSession
}

/**
 * An operation that works in the session's project, behind its gate: with no accepted session for the request's chat
 * it answers `session_required` (with `ended_by` once: `user` after the user ended the chat's session, slice 36; `moved` after the chat was moved to another Athena project, F39 slice 05), and in a project whose permission does not allow what it needs (`write` in a project
 * the user may only read) `session_read_only` with the permission, before it runs, so nothing is sent to the
 * workbench. Otherwise it runs with the session (`ExpeditionSocketCall.session`).
 */
export function expeditionSessionGate(
  op: HpcSocketOp & {
    run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
  },
  need: ExpeditionSessionNeed,
  sessions: (Pick<ExpeditionAgentSessions, 'session'> & Partial<Pick<ExpeditionAgentSessions, 'toldEnded'>>) | null
): HpcSocketOp {
  return {
    ...op,
    run: async (args, call) => {
      const chat = expeditionChatOf(args)
      const session = sessions?.session(chat) ?? null

      // Slice 36: the user ended this chat's session on the page; its agent is told so, once.
      if (!session) {
        const ended = sessions?.toldEnded?.(chat)

        return ended
          ? { ended_by: ended === 'moved' ? ended : 'user', status: 'session_required' }
          : { status: 'session_required' }
      }

      if (!expeditionPermissionAllows(session.permission, need)) {
        return { permission: session.permission, status: 'session_read_only' }
      }

      return op.run(args, { ...call, session })
    }
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallExpeditionSessionsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** Draw the user's eye to a window that is not in front, without taking the focus (hpc-agent-session.ts). */
  attention?: () => void
  /** The running client-config source: its snapshot says whether row F28 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: Pick<Expedition, 'call' | 'onPause' | 'onRemoved' | 'paused' | 'state'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** Tests only: the window channels' levels (default `EXPEDITION_CHANNEL_LEVELS`). */
  levels?: ExpeditionChannelLevels['levels']
  log: (line: string) => void
  timings?: Partial<ExpeditionAgentSessionTimings>
}

export function installAthenaExpeditionSessions(options: InstallExpeditionSessionsOptions): ExpeditionAgentSessions {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const sessions = new ExpeditionAgentSessions({
    attention: options.attention,
    expedition: options.expedition,
    hasWindow: () => live().length > 0,
    log: options.log,
    onChange: requests => {
      for (const win of live()) {
        win.webContents.send(EXPEDITION_SESSION_CHANNELS.changed, requests)
      }
    },
    rules: projectRules(options),
    timings: options.timings
  })

  // "Pause Expedition access" closes the agent's dialogs (slice 16's hook); the sessions stay.
  options.expedition.onPause(now => {
    if (now) {
      sessions.closeDialogs()
    }
  })

  // Removing the key ends whatever was agreed with it (design C).
  options.expedition.onRemoved(() => sessions.drop())

  // Row F28 going off ends every session, as the HPC's row does its own.
  onMainPoliciesChanged(() => {
    const current = options.clientConfig()?.snapshot() ?? null

    if (!current || current.variant === 'stock' || !featureStates(current.config).flag(EXPEDITION_FEATURE)) {
      sessions.drop()
    }
  })

  // These channels are the only way a session is accepted. Row F28's, from an app window's main frame, at the level
  // each declares (`EXPEDITION_CHANNEL_LEVELS`: `read`, as accepting changes nothing on the workbench).
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    levels: options.levels,
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  options.ipcMain.handle(
    EXPEDITION_SESSION_CHANNELS.pending,
    guarded(EXPEDITION_SESSION_CHANNELS.pending, () => sessions.requests())
  )
  options.ipcMain.handle(
    EXPEDITION_SESSION_CHANNELS.answer,
    guarded(EXPEDITION_SESSION_CHANNELS.answer, payload => sessions.answer(payload))
  )

  // Slice 22: the chats that have a session, for the label by the chat input, asked and pushed after each change.
  options.ipcMain.handle(
    EXPEDITION_SESSION_CHANNELS.sessions,
    guarded(EXPEDITION_SESSION_CHANNELS.sessions, () => sessions.chats())
  )
  sessions.onSessionsChange(() => {
    const chats = sessions.chats()

    for (const win of live()) {
      win.webContents.send(EXPEDITION_SESSION_CHANNELS.sessionsChanged, chats)
    }
  })

  return sessions
}
