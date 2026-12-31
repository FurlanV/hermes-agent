// Athena HPC cluster (F19 slices 19, 20, 22, 25 and 48): the session the user accepts before the agent acts on the cluster in a chat.
//
// A session is the working directory, the write folders, the default Slurm account and partition and the
// environment setup the agent works with in one chat (hpc-agent-session-types.ts). The agent proposes one with the `hpc_session` tool, which is
// the `session` operation of the local socket (hpc-socket.ts). Main fills what the proposal leaves out from the
// saved settings, checks it, and asks the Athena window to show a dialog with the values in editable fields.
//
// - **Only the Athena window accepts a session.** A session takes effect on an answer that comes over Electron IPC
//   (`athena:hpc:session:answer`) from the main frame of one of the app's own windows, and names the id main made
//   for the open request. The socket has no operation and no argument that accepts one: `session` takes a proposal
//   and nothing else (any other argument is a `bad_request`; `read_folders`, which a plugin from before slice 48 may
//   still send, is taken and ignored), and its answer only reports what the window said.
//   So neither the model nor any program that speaks the socket can accept a session. What comes back from the
//   window is checked again with the same rules.
// - Main holds the accepted sessions in memory, one per chat (the key of the chat's shell, hpc-run.ts; a request
//   with no chat id has the Profile's one). They are gone when the app quits: a chat proposes again.
// - The wait is inside the tool call, which hermes ends after 420 s. The operation waits `waitMs` for the user and
//   then answers `waiting`; the dialog stays open, and once the user accepts, `status` (hpc-status.ts) reports the
//   session. A second proposal for a chat whose dialog is open joins that dialog. With no window to show it in,
//   the answer is `no_window` and nothing is kept.
// - On Accept the chat's shell is started from the session: its state on the cluster is removed, and one command
//   runs in the working directory under a login shell that exports the account and the partition for Slurm
//   (`SBATCH_*` for sbatch, `SALLOC_*` for salloc, `SLURM_*` for srun) and then runs the environment setup. The
//   shell's driver keeps what that leaves (hpc-shell-driver.ts), so every later command of the chat has it. A
//   session accepted for a chat that had one resets the chat's shell the same way.
// - A setup that fails (its last command's exit code is not 0, or it takes longer than `setupMs`) is not passed
//   over: the answer says so with its output, `status` says so, and a chat whose agent was told neither is told by
//   its next `run`, once, before anything runs.
// - What could not be done yet (the connection dropped, a command of the chat is still running, the working
//   directory is not there) is done by the chat's next `run`, which answers why when it still cannot.
// - Before a session is accepted `run` answers `session_required` (hpc-run.ts asks `accepted`).
// - Row F19 going off and the HPC settings being deleted close the open dialogs and drop every accepted session
//   (`drop`). A session is also over when the HPC user name is no longer the one it was accepted under: its shell
//   was that user's. Signing out keeps the sessions: the session is not the sign-in.
// - The session last accepted in each working directory is saved (slice 20, hpc-saved-sessions.ts). A proposal for
//   a working directory that has one takes what it leaves out from it, before the saved settings. When a chat with
//   no session yet proposes nothing that differs from it, the request says `sameAsLast` and the dialog opens as one
//   line, "Same as last time", with Use and Edit. Any difference, another working directory, and a chat changing
//   the session it has, get the full dialog. Every Accept replaces what is saved for its working directory.
// - While the user has paused the agent's cluster access (slice 36) the open dialogs are closed (`closeDialogs`),
//   no new one opens and no answer is taken. The accepted sessions are kept: turning the switch back goes on with
//   them.
// - The folders (slice 22). A proposal that names no write folders is shown with the extra write folders of the
//   settings form (hpc-cluster-types.ts), and with no `/scratch` folder (F23: the cluster has none per user). The
//   session last accepted in the working directory comes first, as for every value. A session has no read folders (slice 48): the file tool reads
//   anywhere the user's account on the cluster may, outside the denied folders. The user changes them in the dialog, and they take effect on Accept, like
//   everything else: until then the chat's file tool (hpc-files.ts, which asks `folders`) works with the folders
//   of the session it has, or with none. A change of folders is a changed session, so it gets the full dialog.
// - The HPC password is in none of this. A value that holds it is refused, from the agent and from the dialog.
// - The environment setup is commands, so it passes the check every command passes (slice 21, hpc-deny-list.ts):
//   a setup that holds a refused command is not a valid value (`not_allowed`), from the agent (`invalid`, nothing
//   is shown) and from the dialog (the request stays open and says so). So no accepted session holds one.
// - The folders the signed client config keeps the agent out of (slice 25, `hpc.denied_paths`): a working
//   directory or a write folder that is one, or is inside one, is not a valid value
//   (`denied_path`), from the agent (`invalid`, nothing is shown) and from the dialog (the request stays open and
//   says so). The list is read when a value is checked, so a config sync takes effect at the next proposal or
//   answer. A session accepted before a folder was denied keeps its values; the file tool refuses the folder
//   whatever the session says (hpc-files.ts).
// - What the windows are shown (F20 slice 08, hpc-view-sessions.ts). Each session and each open request keeps the
//   chat's id as hermes gave it, in memory only: it is in no file (hpc-saved-sessions.json holds values by working
//   directory) and is never sent to the cluster. `view` lists them, and `onViewChange` tells when the list changed.
//   - The user can end a chat's session in the window (`end`). The chat's next request that needs a session is
//     answered `session_required` with `ended_by: 'user'`, once (`hpcToldEnded`); an accepted session clears that.
//   - The user can change a chat's session there (`edit`): the dialog opens with the session's values, as a request
//     main made itself, so no tool call waits on it. Accept replaces the session as an accepted proposal does;
//     Decline leaves it. It is the user's own request: the pause neither closes it nor refuses its answer.
// - A ticket of a project (F39, project-runs.ts) has no chat, and so no session of its own. When the user presses Submit
//   on one, main takes the session they last accepted for the script's folder and opens it under a key made for the
//   ticket (`openForTicket`), checked again with the rules above, until the Submit is answered (`closeForTicket`). No
//   agent can name that key, and the windows' list of sessions does not show it.
// - A chat of a project (F39 slice 05). The dialog names the project the chat is in, as main itself works it out
//   (project-chats.ts), and Accept ties the session to it. A chat that is in another project by now has no session any
//   more: the agent is told `ended_by: 'moved'` and proposes one again. What a plugin says of the project (`project`,
//   slice 04) only adds that the working directory is from the project's folders, when it names the same one.
// - A project at "Runs small jobs" (F39 slice 17). The dialog says that Athena starts small jobs of the project without
//   asking (`smallJobs`), and main keeps with the session that it said so. Only such a session lets one go (`acceptedIn`):
//   one that was accepted while the project was at another level does not, and the user accepts it again.
// - The log names that a session was proposed, accepted or cancelled; never a value of one.

import { randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import {
  checkHpcSessionValues,
  HPC_SESSION_CHANNELS,
  HPC_SESSION_FIELDS,
  type HpcSessionAnswerResult,
  type HpcSessionField,
  type HpcSessionProblems,
  type HpcSessionRequest,
  type HpcSessionValues,
  hpcWriteFolders,
  sameHpcSession,
  sameHpcSessionValue
} from './hpc-agent-session-types'
import type { HpcCluster } from './hpc-cluster'
import {
  deniedFolderOf,
  HPC_CLUSTER_FEATURE,
  HPC_MAX_FOLDERS,
  hpcFolderLines,
  projectFolder
} from './hpc-cluster-types'
import { shellQuote } from './hpc-exec'
import { hpcChatKey, type HpcRunSessions, type HpcShellReady } from './hpc-run'
import { savedHpcSession, saveHpcSession } from './hpc-saved-sessions'
import type { HpcShell } from './hpc-shell'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'
import { policyRefusalMessage } from './policy-seams'
import { ProjectBindings, type ProjectPlaces, type ProjectRules, type ShownProject } from './project-rules'

export interface HpcAgentSessionTimings {
  /** How long the operation waits, after an Accept, for the chat's shell to be started from the session. */
  applyWaitMs: number
  /** How long the environment setup may take. Past it, it is interrupted and reported as failed. */
  setupMs: number
  /** How long the operation waits for the user's answer before it answers `waiting`. */
  waitMs: number
}

// The wait and the room after it stay under the socket's 360 s for a request, which is under hermes's 420 s.
export const HPC_AGENT_SESSION_TIMINGS: HpcAgentSessionTimings = Object.freeze({
  applyWaitMs: 40_000,
  setupMs: 120_000,
  waitMs: 300_000
})

/** Room in the request's deadline beside the two waits: the answer. */
const DEADLINE_ROOM_MS = 5000

/** More dialogs than any use opens at once: past it a proposal is not shown. */
const MAX_OPEN_REQUESTS = 8

const MAX_CHAT_LENGTH = 256

/** The longest proposed value read at all: longer is not a proposal. */
const MAX_VALUE_LENGTH = 16 * 1024

/** The names of a session's values on the socket. */
const WIRE: Readonly<Record<HpcSessionField, string>> = {
  account: 'account',
  environmentSetup: 'environment_setup',
  partition: 'partition',
  workingDirectory: 'working_directory',
  writeFolders: 'write_folders'
}

/** What a proposal may say of each value: text, and for the write folders a list of paths. */
interface Proposed {
  account?: string
  environmentSetup?: string
  partition?: string
  workingDirectory?: string
  writeFolders?: string[]
}

const isFolderField = (field: HpcSessionField): field is 'writeFolders' => field === 'writeFolders'

/**
 * The folders the agent's file tool changes things inside in a chat (`HpcAgentSessions.folders`). It reads anywhere
 * the user's account may (slice 48): there is no list of folders for that.
 */
export interface HpcSessionFolders {
  workingDirectory: string
  /** The folders it may write to: the working directory, then the session's write folders. */
  write: string[]
}

/**
 * Arguments a plugin from before slice 48 may still send, taken and ignored: `read_folders`, the read folders a
 * session no longer has. Refusing them would break that plugin's every proposal.
 */
const RETIRED_ARGUMENTS: readonly string[] = ['read_folders']

/**
 * Everything a `session` request may carry: a proposal, the chat, and the name of the project the working directory
 * was taken from (F39 slice 04). Nothing here says "accepted".
 */
const ARGUMENTS: readonly string[] = ['chat', 'project', ...Object.values(WIRE), ...RETIRED_ARGUMENTS]

/** The longest name of a project a dialog shows. */
const MAX_PROJECT_LENGTH = 256

/** A session on the socket. */
export interface HpcWireSession {
  account: null | string
  environment_setup: string
  partition: null | string
  working_directory: string
  /** More folders the agent may write to, beside the working directory. */
  write_folders: string[]
}

/**
 * Where the chat's shell stands with its session:
 * - `applied`: it was started from the session, and the environment setup (if there is one) ended with 0;
 * - `failed`: the environment setup failed (`exit_code`: null when it ran out of time; `output`: what it printed);
 * - `not_applied`: not started from the session yet, with why (`reason`; `starting`: it is being started now).
 *   The chat's next command waits for it, or tries again.
 */
export type HpcSessionEnvironment =
  | { environment: 'applied' }
  | { environment: 'failed'; exit_code: null | number; output: string }
  | { environment: 'not_applied'; reason: 'starting' | HpcSessionWaitingFor }

export type HpcSessionWaitingFor =
  'busy' | 'connection_lost' | 'failed_to_start' | 'not_signed_in' | 'start_folder_missing' | 'too_many'

/** The `result` of a `session` request. */
export type HpcSessionResult =
  | ({
      /** The values the user changed in the dialog, by their names here. */
      changed: string[]
      /** Whether the chat is told, with a turn, when a job it submitted ends (slice 31). */
      job_notices: boolean
      session: HpcWireSession
      shell: 'chat' | 'profile'
      status: 'accepted'
    } & HpcSessionEnvironment)
  | { problems: Record<string, string>; status: 'invalid' }
  | { status: 'cancelled' | 'closed' | 'no_window' | 'too_many_dialogs' | 'waiting' }
  | { status: Exclude<HpcStatusWord, 'connected'> }

/** What `status` says of a chat's session. */
export interface HpcSessionReport {
  /** The accepted session; null when the chat has none. */
  session: (HpcSessionEnvironment & HpcWireSession) | null
  /** Whether a proposed session is waiting for the user in the Athena window. */
  session_dialog_open: boolean
}

type SetupState =
  | { exitCode: null | number; output: string; state: 'failed'; told: boolean }
  | { state: 'applied' }
  | { state: 'pending'; why: HpcSessionWaitingFor }

interface Accepted {
  /** The start of the chat's shell from this session that is under way. */
  applying: null | Promise<void>
  /** Opened for one Submit on a ticket (`openForTicket`), with the folder its shell starts in. Absent for a chat's. */
  ticket?: { startFolder: string }
  /** Hermes's id of the chat; null for the Profile's shell. In memory only: it is written to no file. */
  chat: null | string
  /** Whether the user ticked "Let the agent go on when a job ends" (slice 31). */
  jobNotices: boolean
  setup: SetupState
  shell: 'chat' | 'profile'
  /** The dialog said that small jobs of the project start without asking (F39 slice 17). */
  smallJobs: boolean
  /** The HPC user name the session was accepted under. */
  username: null | string
  values: HpcSessionValues
}

type Settled = { accepted: Accepted; changed: string[] } | { closed: 'cancelled' | 'closed' }

interface Open {
  /** Hermes's id of the chat; null for the Profile's shell. In memory only. */
  chat: null | string
  /** The user asked for it in the window (`edit`): no tool call waits on it, and the pause does not close it. */
  edit: boolean
  id: string
  /** With `edit`: whether the session's box "Let the agent go on when a job ends" is ticked now. */
  jobNotices: boolean
  key: string
  /** The project the chat is in, as the dialog says it: an accepted session belongs to it (F39 slice 05). */
  project: ShownProject
  sameAsLast: boolean
  /** Resolves with the user's answer, or when the dialog is closed for them. */
  settled: Promise<Settled>
  settle: (how: Settled) => void
  shell: 'chat' | 'profile'
  /** What the dialog says of small jobs, from when it opened. */
  smallJobs: boolean
  values: HpcSessionValues
}

export interface HpcAgentSessionsOptions {
  /** `$HERMES_HOME/athena`: names the Profile, for the session of requests with no chat id. */
  athenaDir: string
  /** Draw the user's eye to the Athena window without taking the focus (a new request opened). */
  attention?: () => void
  cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly' | 'state'>
  /** `hpc.denied_paths` as the signed client config says now: no folder of a session is one, or inside one. */
  deniedPaths?: () => readonly string[]
  /** Whether an Athena window is there to show a dialog in. */
  hasWindow: () => boolean
  log?: (line: string) => void
  /** Called with the open requests after each change: main sends them to every window. */
  onChange?: (requests: HpcSessionRequest[]) => void
  /** Whether the user has paused the agent's cluster access (default: never). */
  paused?: () => boolean
  /**
   * Whether main refuses to run these commands on the cluster (default: it refuses none). Asked of a setup, with
   * the write folders of the session it is the setup of.
   */
  refuses?: (commands: string, writeFolders: readonly string[]) => boolean
  /** The projects' rules (F39 slice 05): which project a chat is in. Default: none, as with row F39 off. */
  rules?: Partial<Pick<ProjectRules, 'level'>> & Pick<ProjectRules, 'forChat'> & ProjectPlaces
  shell: Pick<HpcShell, 'interrupt' | 'reset' | 'run'>
  timings?: Partial<HpcAgentSessionTimings>
}

/** One chat's session and open request, as the windows are shown them (`HpcAgentSessions.view`). */
export interface HpcSessionView {
  /** Hermes's id of the chat; null for the Profile's shell. */
  chat: null | string
  /** Whether a request for this chat waits in a window. */
  dialogOpen: boolean
  /** Where the chat's shell stands with its session; null when the chat has no session. */
  environment: HpcSessionEnvironment['environment'] | null
  key: string
  /** The accepted session; null when the chat has only a request that waits. */
  values: HpcSessionValues | null
}

/** What `edit` answers: the dialog is open, or why not. */
export type HpcSessionEditResult =
  { failure: 'dialog_open' | 'no_session' | 'no_window' | 'too_many_dialogs'; ok: false } | { ok: true }

const wire = (values: HpcSessionValues): HpcWireSession => ({
  account: values.account,
  environment_setup: values.environmentSetup,
  partition: values.partition,
  working_directory: values.workingDirectory,
  write_folders: values.writeFolders
})

/**
 * The command a chat's shell is started with: the account and the partition for Slurm's three submitting commands,
 * then the environment setup. Its exit code is the setup's.
 */
export function hpcSessionStartCommand(values: HpcSessionValues): string {
  const lines: string[] = []

  for (const [suffix, value] of [
    ['ACCOUNT', values.account],
    ['PARTITION', values.partition]
  ] as const) {
    if (value !== null) {
      // sbatch, salloc and srun each read their own variable (Slurm's "input environment variables").
      lines.push(
        `export ${['SBATCH', 'SALLOC', 'SLURM'].map(tool => `${tool}_${suffix}=${shellQuote(value)}`).join(' ')}`
      )
    }
  }

  if (values.environmentSetup !== '') {
    lines.push(values.environmentSetup)
  }

  return lines.length > 0 ? lines.join('\n') : ':'
}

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

/** The folder a session's shell starts in. */
const startFolder = (session: Accepted): string => session.ticket?.startFolder ?? session.values.workingDirectory

export class HpcAgentSessions implements HpcRunSessions {
  private readonly log: (line: string) => void
  private readonly timings: HpcAgentSessionTimings
  /** The accepted session of each chat, by the key of the chat's shell. */
  private readonly sessions = new Map<string, Accepted>()
  /** The requests waiting for the user, by the same key: one per chat. */
  private readonly open = new Map<string, Open>()
  /** The chats whose session the user ended in the window, until their agent is told or a session is accepted. */
  private readonly endedByUser = new Set<string>()
  /** Told when what `view` answers changed. */
  private readonly viewers = new Set<() => void>()

  /** The project each chat's session was accepted for (F39 slice 05). */
  private readonly projects: ProjectBindings

  constructor(private readonly options: HpcAgentSessionsOptions) {
    this.projects = new ProjectBindings(options.rules)
    this.log = options.log ?? (() => {})
    this.timings = { ...HPC_AGENT_SESSION_TIMINGS, ...options.timings }
  }

  /** The `session` operation of the socket: propose a session and wait for the user's answer. */
  op(): HpcSocketOp {
    const { applyWaitMs, waitMs } = this.timings

    return {
      deadlineMs: waitMs + applyWaitMs + DEADLINE_ROOM_MS,
      run: (args, { signal }) => this.propose(args, signal)
    }
  }

  /** The requests waiting for the user, as the windows are told them. */
  requests(): HpcSessionRequest[] {
    return [...this.open.values()].map(({ edit, id, jobNotices, project, sameAsLast, smallJobs, values }) => ({
      id,
      sameAsLast,
      values,
      ...project.shown,
      ...(smallJobs ? { smallJobs: true as const } : {}),
      // Only a request the user made in the window says these: the dialog opens with the session as it is.
      ...(edit ? { edit: true, jobNotices } : {})
    }))
  }

  /**
   * Every chat that has a session or a request that waits, for the windows. Reading it tells the agent nothing: a
   * failed setup is still told to the chat's next command.
   */
  view(): HpcSessionView[] {
    const keys = new Set([...this.sessions.keys(), ...this.open.keys()])
    const views: HpcSessionView[] = []

    for (const key of keys) {
      const session = this.of(key)
      const open = this.open.get(key)

      // The session of a ticket's Submit is no chat's.
      if (!session?.ticket && (session || open)) {
        views.push({
          chat: session ? session.chat : open!.chat,
          dialogOpen: Boolean(open),
          environment: session ? (session.setup.state === 'pending' ? 'not_applied' : session.setup.state) : null,
          key,
          values: session?.values ?? null
        })
      }
    }

    return views
  }

  /** Tell `listener` when what `view` answers changed. Returns the removal. */
  onViewChange(listener: () => void): () => void {
    this.viewers.add(listener)

    return () => {
      this.viewers.delete(listener)
    }
  }

  /**
   * The user ended the chat's session in the Athena window. Answers whether it had one. The chat's shell is the
   * caller's to stop and reset (hpc-view-sessions.ts).
   */
  end(key: string): boolean {
    if (!this.of(key)) {
      return false
    }

    this.sessions.delete(key)
    this.endedByUser.add(key)
    this.log('[athena] hpc session: ended in the Athena window')
    this.viewChanged()

    return true
  }

  /**
   * Whether the user ended the chat's session in the window and its agent was not told yet; or `moved`: it is over
   * because the chat is in another project now (F39 slice 05). Asking is telling: the next answer is false.
   */
  toldEnded(key: string): 'moved' | boolean {
    return this.endedByUser.delete(key) || (this.projects.toldMoved(key) ? 'moved' : false)
  }

  /**
   * The user asked in the window to change the chat's session: open the dialog with the session's values, as a
   * request main made itself. No tool call waits on it. The answer comes as for any request (`answer`).
   */
  edit(key: string): HpcSessionEditResult {
    const session = this.of(key)

    if (!session) {
      return { failure: 'no_session', ok: false }
    }

    if (this.open.has(key)) {
      return { failure: 'dialog_open', ok: false }
    }

    if (!this.options.hasWindow()) {
      return { failure: 'no_window', ok: false }
    }

    if (this.open.size >= MAX_OPEN_REQUESTS) {
      return { failure: 'too_many_dialogs', ok: false }
    }

    let settle!: (how: Settled) => void

    // Nobody waits for the answer, unless the agent proposes meanwhile: its proposal joins this dialog.
    const settled = new Promise<Settled>(resolve => {
      settle = resolve
    })

    const project = this.projects.show(key, session.chat)

    this.open.set(key, {
      chat: session.chat,
      edit: true,
      id: randomBytes(16).toString('hex'),
      jobNotices: session.jobNotices,
      key,
      project,
      sameAsLast: false,
      settle,
      settled,
      shell: session.shell,
      smallJobs: this.startsSmall(project),
      values: session.values
    })
    this.log('[athena] hpc session: the user asked to change it in the Athena window')
    this.changed()

    return { ok: true }
  }

  /**
   * The user's answer to an open request, from the Athena window. The one place a session is accepted. The values
   * are checked again: what the dialog sent is not trusted more than what the agent proposed.
   */
  answer(input: unknown): HpcSessionAnswerResult {
    const given = (input && typeof input === 'object' ? input : {}) as {
      action?: unknown
      id?: unknown
      jobNotices?: unknown
      values?: unknown
    }

    const found = [...this.open.values()].find(open => open.id === given.id)
    // While access is paused only a request the user made themselves is answered.
    const request = found && (found.edit || !this.options.paused?.()) ? found : undefined

    if (!request || (given.action !== 'accept' && given.action !== 'cancel')) {
      return { ok: false, reason: 'gone' }
    }

    if (given.action === 'cancel') {
      this.close(request, { closed: 'cancelled' })
      this.log('[athena] hpc session: cancelled in the Athena window')

      return { ok: true }
    }

    const checked = this.check(given.values)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    const accepted: Accepted = {
      applying: null,
      chat: request.chat,
      // Off unless the window says true: a turn nobody asked for costs tokens and is captured.
      jobNotices: given.jobNotices === true,
      setup: { state: 'pending', why: 'not_signed_in' },
      shell: request.shell,
      smallJobs: request.smallJobs,
      username: this.options.cluster.state().settings.username,
      values: checked.values
    }

    this.sessions.set(request.key, accepted)
    this.projects.accept(request.key, request.project)
    // What the user ended is behind them: this chat has a session again.
    this.endedByUser.delete(request.key)
    this.log('[athena] hpc session: accepted in the Athena window')

    try {
      // The next chat in this working directory is offered the same again.
      saveHpcSession(this.options.athenaDir, checked.values)
    } catch (error) {
      this.log(
        `[athena] hpc session: not saved for next time: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    const client = this.options.cluster.client

    if (client) {
      void this.apply(request.key, accepted, client)
    }

    this.close(request, {
      accepted,
      changed: HPC_SESSION_FIELDS.filter(
        field => !sameHpcSessionValue(checked.values[field], request.values[field])
      ).map(field => WIRE[field])
    })

    return { ok: true }
  }

  /**
   * Open a session the user accepted before, for one Submit of theirs on a ticket: `values` as they were saved, and the
   * folder the job starts in. Answers what is wrong with it now (a folder denied since, a setup main refuses), or null.
   * The caller closes it once the Submit is answered.
   */
  openForTicket(key: string, saved: HpcSessionValues, folder: string): HpcSessionProblems | null {
    const checked = this.check(saved)

    if ('problems' in checked) {
      return checked.problems
    }

    if (deniedFolderOf(folder, this.options.deniedPaths?.() ?? [])) {
      return { workingDirectory: 'denied_path' }
    }

    this.sessions.set(key, {
      applying: null,
      chat: null,
      jobNotices: false,
      setup: { state: 'pending', why: 'not_signed_in' },
      shell: 'profile',
      smallJobs: false,
      ticket: { startFolder: folder },
      username: this.options.cluster.state().settings.username,
      values: checked.values
    })

    return null
  }

  /** The Submit is answered: its session is over. */
  closeForTicket(key: string): void {
    this.sessions.delete(key)
  }

  /** Whether the chat has an accepted session (`HpcRunSessions`). */
  accepted(key: string): boolean {
    return this.of(key) !== null
  }

  /**
   * The folders of the chat's accepted session: what its file tool may write to. Null when the chat has no session.
   * A proposal that waits in the dialog changes nothing here.
   */
  folders(key: string): HpcSessionFolders | null {
    const session = this.of(key)

    return session
      ? {
          workingDirectory: session.values.workingDirectory,
          write: hpcWriteFolders(session.values)
        }
      : null
  }

  /** The values of the chat's accepted session; null when it has none. */
  values(key: string): HpcSessionValues | null {
    return this.of(key)?.values ?? null
  }

  /** Whether Athena starts small jobs without asking in the project a dialog is for. */
  private startsSmall({ bound: { id } }: ShownProject): boolean {
    return id !== '' && id !== '?' && this.options.rules?.level?.(id) === 'small'
  }

  /**
   * The sessions that chats of a project have now, as the user accepted them in this run of the app in a dialog that said
   * that small jobs of the project start without asking (F39 slice 17). None that only a file remembers, and none of a
   * ticket.
   */
  acceptedIn(project: string): HpcSessionValues[] {
    return [...this.sessions.keys()].flatMap(key => {
      const session = this.of(key)

      return session?.smallJobs && project !== '' && this.projects.of(key) === project ? [session.values] : []
    })
  }

  /**
   * Whether the user let the agent go on when a job of this chat ends (slice 31): the box of the session dialog. False
   * when the chat has no session.
   */
  jobNotices(key: string): boolean {
    return this.of(key)?.jobNotices ?? false
  }

  /** The chat's session; null when it has none, or had one under another HPC user name or in another project. */
  private of(key: string): Accepted | null {
    const session = this.sessions.get(key)

    if (
      session &&
      (session.username !== this.options.cluster.state().settings.username ||
        // A ticket's session is the user's own Submit, in the ticket's project.
        (!session.ticket && !this.projects.holds(key, session.chat)))
    ) {
      this.sessions.delete(key)
      this.viewChanged()

      return null
    }

    return session ?? null
  }

  /**
   * The chat's shell, ready for a command (`HpcRunSessions`): started from its session, now if that is still to
   * do. Or the answer the command gets instead.
   */
  async prepare(key: string, client: Client): Promise<HpcShellReady> {
    const session = this.of(key)

    if (!session) {
      return { status: 'session_required' }
    }

    if (session.applying || session.setup.state === 'pending') {
      await this.apply(key, session, client)
    }

    const { setup } = session

    if (setup.state === 'pending') {
      return setup.why === 'start_folder_missing'
        ? { status: 'start_folder_missing', working_directory: startFolder(session) }
        : { status: setup.why === 'not_signed_in' ? 'connection_lost' : setup.why }
    }

    if (setup.state === 'failed' && !setup.told) {
      // Said once, before anything runs: the agent must not go on as if the setup were in place.
      setup.told = true

      return { exit_code: setup.exitCode, output: setup.output, status: 'session_setup_failed' }
    }

    return { start: { folder: startFolder(session) } }
  }

  /** What `status` says of the chat. Telling of a failed setup here counts as having told the agent. */
  report(chat: null | string): HpcSessionReport {
    const key = hpcChatKey(this.options.athenaDir, chat)
    const session = this.of(key)

    return {
      session: session ? { ...wire(session.values), ...this.environment(session) } : null,
      session_dialog_open: this.open.has(key)
    }
  }

  /** Row F19 went off, or the HPC settings were deleted: the open dialogs are closed and no chat has a session. */
  drop(): void {
    this.closeDialogs(true)
    this.sessions.clear()
    this.endedByUser.clear()
    this.viewChanged()
  }

  /**
   * Close the open dialogs, each answered `closed`. The accepted sessions stay: the user paused the agent's cluster
   * access, which ends nothing they agreed to. A dialog the user opened themselves (`edit`) stays too, unless `all`.
   */
  closeDialogs(all = false): void {
    const closing = [...this.open.values()].filter(request => all || !request.edit)

    for (const request of closing) {
      this.open.delete(request.key)
      request.settle({ closed: 'closed' })
    }

    if (closing.length > 0) {
      this.changed()
    }
  }

  /** The open requests changed: the windows are sent them, and the view changed with them. */
  private changed(): void {
    this.options.onChange?.(this.requests())
    this.viewChanged()
  }

  private viewChanged(): void {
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

  /**
   * A session's values as they take effect, or what is wrong. A value that holds the HPC password is refused, and
   * so are a folder the signed client config keeps the agent out of and an environment setup that holds a command
   * main refuses to run.
   */
  private check(input: unknown): { problems: HpcSessionProblems } | { values: HpcSessionValues } {
    const checked = checkHpcSessionValues(input)

    if ('problems' in checked) {
      return checked
    }

    const scrubber = this.options.cluster.scrubber()
    const problems: HpcSessionProblems = {}

    for (const field of HPC_SESSION_FIELDS) {
      const value = checked.values[field]
      const text = Array.isArray(value) ? value.join('\n') : value

      if (text !== null && scrubber.text(text) !== text) {
        problems[field] = 'invalid'
      }
    }

    const denied = this.options.deniedPaths?.() ?? []
    const { workingDirectory, writeFolders } = checked.values

    if (!problems.workingDirectory && deniedFolderOf(workingDirectory, denied)) {
      problems.workingDirectory = 'denied_path'
    }

    if (!problems.writeFolders && writeFolders.some(folder => deniedFolderOf(folder, denied))) {
      problems.writeFolders = 'denied_path'
    }

    const setup = checked.values.environmentSetup

    if (!problems.environmentSetup && setup !== '' && this.options.refuses?.(setup, hpcWriteFolders(checked.values))) {
      problems.environmentSetup = 'not_allowed'
    }

    return Object.keys(problems).length > 0 ? { problems } : checked
  }

  private environment(session: Accepted): HpcSessionEnvironment {
    const { setup } = session

    if (setup.state === 'failed') {
      setup.told = true

      return { environment: 'failed', exit_code: setup.exitCode, output: setup.output }
    }

    return setup.state === 'applied'
      ? { environment: 'applied' }
      : { environment: 'not_applied', reason: session.applying ? 'starting' : setup.why }
  }

  /** Start the chat's shell from its session, once at a time. Never rejects: how it went is in `session.setup`. */
  private apply(key: string, session: Accepted, client: Client): Promise<void> {
    session.applying ??= this.start(key, session, client)
      .catch(() => {
        session.setup = { state: 'pending', why: 'connection_lost' }
      })
      .finally(() => {
        session.applying = null
        // The windows show where the shell stands with its session.
        this.viewChanged()
      })

    return session.applying
  }

  private async start(key: string, session: Accepted, client: Client): Promise<void> {
    const waitingFor = (why: HpcSessionWaitingFor) => {
      session.setup = { state: 'pending', why }
    }

    // What the chat's shell held before is not this session's.
    const reset = await this.options.shell.reset(client, key)

    if (reset !== 'ok') {
      waitingFor(reset)

      return
    }

    // Nobody can leave this wait: it is main's own.
    const signal = new AbortController().signal

    const outcome = await this.options.shell.run({
      // Without a chat's id the windows do not list the command: a ticket's is no chat's.
      ...(session.ticket ? {} : { chat: session.chat }),
      client,
      command: hpcSessionStartCommand(session.values),
      cpuSeconds: 0,
      key,
      nice: false,
      signal,
      // The setup is the agent's words, also in the session of a ticket, whose setup is the one of a chat.
      slurmOff: Boolean(session.ticket) || Boolean(this.options.rules?.forChat(session.chat)),
      start: { folder: startFolder(session) },
      waitMs: this.timings.setupMs
    })

    switch (outcome.status) {
      case 'done':
        session.setup =
          outcome.exitCode === 0
            ? { state: 'applied' }
            : { exitCode: outcome.exitCode, output: outcome.output, state: 'failed', told: false }

        return

      case 'interrupted':
        session.setup = { exitCode: outcome.exitCode, output: outcome.output, state: 'failed', told: false }

        return
      case 'running': {
        // Out of time: it is stopped, and what it printed is what the agent is told.
        const end = await this.options.shell.interrupt(key, signal)

        session.setup = {
          exitCode: null,
          output: outcome.output + ('output' in end ? end.output : ''),
          state: 'failed',
          told: false
        }

        return
      }

      case 'busy':

      case 'failed_to_start':

      case 'start_folder_missing':

      case 'too_many':
        waitingFor(outcome.status)

        return

      default:
        waitingFor('connection_lost')
    }
  }

  /** What a request proposes, or the refusal of arguments that are not a proposal. */
  private readArgs(args: Record<string, unknown>): {
    chat: null | string
    project: null | string
    proposed: Proposed
  } {
    const chat = args.chat ?? null
    const project = args.project ?? null
    const proposed: Proposed = {}

    let usable =
      Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
      (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
      (project === null || (typeof project === 'string' && project.length <= MAX_PROJECT_LENGTH))

    for (const field of HPC_SESSION_FIELDS) {
      const value = args[WIRE[field]]

      if (isFolderField(field)) {
        // A list of paths; more than a list may hold is a proposal still, refused by name (`too_many`).
        if (
          Array.isArray(value) &&
          value.length <= 4 * HPC_MAX_FOLDERS &&
          value.every(entry => typeof entry === 'string' && entry.length <= MAX_VALUE_LENGTH)
        ) {
          proposed[field] = value as string[]
        } else if (value !== undefined && value !== null) {
          usable = false
        }
      } else if (typeof value === 'string' && value.length <= MAX_VALUE_LENGTH) {
        proposed[field] = value
      } else if (value !== undefined && value !== null) {
        usable = false
      }
    }

    if (!usable) {
      throw new HpcSocketError('bad_request')
    }

    return {
      chat: typeof chat === 'string' && chat !== '' ? chat : null,
      project: typeof project === 'string' ? project.trim() : null,
      proposed
    }
  }

  private async propose(args: Record<string, unknown>, signal: AbortSignal): Promise<HpcSessionResult> {
    const { chat, project, proposed } = this.readArgs(args)
    const until = Date.now() + this.timings.waitMs
    const failure = await this.options.cluster.signInQuietly()

    if (failure === 'not_configured') {
      return { status: 'not_configured' }
    }

    // A session is for a cluster that answers: its shell is started on Accept.
    if (failure) {
      return { status: statusOf(failure) }
    }

    // The switch was turned while main signed in: no dialog opens while access is paused.
    if (this.options.paused?.()) {
      throw new HpcSocketError('paused')
    }

    const key = hpcChatKey(this.options.athenaDir, chat)
    const request = this.open.get(key) ?? this.ask(key, chat, proposed, project)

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

    const { accepted, changed } = settled

    if (accepted.applying) {
      await Promise.race([accepted.applying, pause(Math.max(0, until + this.timings.applyWaitMs - Date.now()), signal)])
    }

    return {
      changed,
      job_notices: accepted.jobNotices,
      session: wire(accepted.values),
      shell: accepted.shell,
      status: 'accepted',
      ...this.environment(accepted)
    }
  }

  /**
   * Open a request for the user: the proposal, with what it leaves out taken from the session last accepted in its
   * working directory, else from the saved settings.
   */
  private ask(
    key: string,
    chat: null | string,
    proposed: Proposed,
    project: null | string
  ): HpcSessionResult | Open {
    const { settings } = this.options.cluster.state()
    const workingDirectory = proposed.workingDirectory?.trim() || settings.projectFolder
    // Looked up by the folder as it would be kept (no doubled or trailing `/`).
    const folder = projectFolder(workingDirectory)
    const saved = 'folder' in folder ? savedHpcSession(this.options.athenaDir, folder.folder) : null
    const last = saved?.values ?? null
    // The folders of a session saved before there were folders were never accepted: they are proposed fresh.
    const lastFolders = saved?.foldersAccepted ? saved.values : null

    const checked = this.check({
      account: proposed.account ?? (last ? last.account : settings.account),
      environmentSetup: proposed.environmentSetup ?? last?.environmentSetup ?? '',
      partition: proposed.partition ?? (last ? last.partition : settings.partition),
      workingDirectory,
      writeFolders: proposed.writeFolders ?? lastFolders?.writeFolders ?? hpcFolderLines(settings.writeFolders)
    })

    if ('problems' in checked) {
      return {
        problems: Object.fromEntries(
          Object.entries(checked.problems).map(([field, problem]) => [WIRE[field as HpcSessionField], problem])
        ),
        status: 'invalid'
      }
    }

    if (!this.options.hasWindow()) {
      return { status: 'no_window' }
    }

    if (this.open.size >= MAX_OPEN_REQUESTS) {
      return { status: 'too_many_dialogs' }
    }

    let settle!: (how: Settled) => void

    const settled = new Promise<Settled>(resolve => {
      settle = resolve
    })

    const shown = this.projects.show(key, chat, project)

    const request: Open = {
      chat,
      edit: false,
      id: randomBytes(16).toString('hex'),
      jobNotices: false,
      key,
      project: shown,
      // "Same as last time" is for a chat's first session, when nothing proposed differs from what was accepted.
      sameAsLast: lastFolders !== null && this.of(key) === null && sameHpcSession(checked.values, lastFolders),
      settle,
      settled,
      shell: chat ? 'chat' : 'profile',
      smallJobs: this.startsSmall(shown),
      values: checked.values
    }

    this.open.set(key, request)
    this.log('[athena] hpc session: proposed, waiting in the Athena window')
    this.changed()
    this.options.attention?.()

    return request
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallHpcAgentSessionsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** Draw the user's eye to a window that is not in front (flash, bounce), without taking the focus. */
  attention?: () => void
  /** The running client-config source: its snapshot says whether row F19 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  cluster: HpcCluster
  /** `hpc.denied_paths` as the signed client config says now (default: none). */
  deniedPaths?: () => readonly string[]
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
  /** Whether main refuses to run these commands on the cluster: asked of a session's environment setup. */
  refuses?: (commands: string, writeFolders: readonly string[]) => boolean
  /** The projects' rules (F39 slice 05). */
  rules?: ProjectRules
  /** The agent's shell: a session starts a chat's shell. */
  shell: HpcShell
  timings?: Partial<HpcAgentSessionTimings>
}

/**
 * Draw the user's eye to Athena when a session waits for an answer and no window of the app is in front: the Dock
 * icon bounces once (macOS), or the taskbar button flashes until the window is looked at. The focus is not taken
 * and no window is raised: the user may be typing somewhere else.
 */
export function hpcSessionAttention(
  app: { dock?: { bounce: (type?: 'critical' | 'informational') => unknown } },
  windows: readonly Pick<BrowserWindow, 'flashFrame' | 'isDestroyed' | 'isFocused' | 'once'>[],
  platform: NodeJS.Platform = process.platform
): void {
  const live = windows.filter(win => !win.isDestroyed())
  const first = live[0]

  if (!first || live.some(win => win.isFocused())) {
    return
  }

  if (platform === 'darwin') {
    app.dock?.bounce('informational')

    return
  }

  first.flashFrame(true)
  first.once('focus', () => {
    if (!first.isDestroyed()) {
      first.flashFrame(false)
    }
  })
}

/**
 * A handler for one of the channels a window answers a dialog on (a session here, a job in hpc-jobs.ts). The
 * channels are row F19's (`ipc:athena:hpc:*`): the IPC guard registers them only while the row lets it, and each
 * call asks the row again. And each call must come from the main frame of one of the app's own windows. `feature`:
 * the row, for channels of another one (F39, project-runs.ts).
 */
export function hpcWindowChannel(
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>,
  live: () => readonly Window[],
  feature: string = HPC_CLUSTER_FEATURE
) {
  return <T>(channel: string, run: (payload: unknown) => T) =>
    (event?: unknown, payload?: unknown): T => {
      const current = clientConfig()?.snapshot() ?? null
      const from = event as { sender?: { mainFrame?: unknown }; senderFrame?: unknown } | undefined
      const window = from?.sender ? live().find(win => win.webContents === from.sender) : undefined

      if (
        !current ||
        current.variant === 'stock' ||
        !featureStates(current.config).flag(feature) ||
        !window ||
        !from?.senderFrame ||
        from.senderFrame !== from.sender?.mainFrame
      ) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    }
}

/**
 * An operation that needs a session (`run`, `files`, `transfer`, `submit`), telling the agent once when the user
 * ended the chat's session in the Athena window: its `session_required` then carries `ended_by: 'user'`; or `moved`,
 * when the session is over because the chat is in another project now.
 */
export function hpcToldEnded(
  op: HpcSocketOp,
  sessions: Pick<HpcAgentSessions, 'toldEnded'>,
  athenaDir: string
): HpcSocketOp {
  return {
    ...op,
    run: async (args, call) => {
      const result = await op.run(args, call)

      if (result.status !== 'session_required') {
        return result
      }

      const chat = typeof args.chat === 'string' && args.chat !== '' ? args.chat : null

      const ended = sessions.toldEnded(hpcChatKey(athenaDir, chat))

      return ended ? { ...result, ended_by: ended === 'moved' ? ended : 'user' } : result
    }
  }
}

export function installAthenaHpcAgentSessions(options: InstallHpcAgentSessionsOptions): HpcAgentSessions {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const sessions = new HpcAgentSessions({
    athenaDir: options.athenaDir,
    attention: options.attention,
    cluster: options.cluster,
    deniedPaths: options.deniedPaths,
    hasWindow: () => live().length > 0,
    log: options.log,
    onChange: requests => {
      for (const win of live()) {
        win.webContents.send(HPC_SESSION_CHANNELS.changed, requests)
      }
    },
    paused: () => options.cluster.paused,
    refuses: options.refuses,
    rules: options.rules,
    shell: options.shell,
    timings: options.timings
  })

  // The settings were deleted: what was agreed under them is over.
  options.cluster.onReset(() => sessions.drop())

  // These channels are the only way a session is accepted.
  const guarded = hpcWindowChannel(options.clientConfig, live)

  options.ipcMain.handle(
    HPC_SESSION_CHANNELS.pending,
    guarded(HPC_SESSION_CHANNELS.pending, () => sessions.requests())
  )
  options.ipcMain.handle(
    HPC_SESSION_CHANNELS.answer,
    guarded(HPC_SESSION_CHANNELS.answer, payload => sessions.answer(payload))
  )

  return sessions
}
