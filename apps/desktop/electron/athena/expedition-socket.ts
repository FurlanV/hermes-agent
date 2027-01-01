// Athena Expedition (F28 slice 14): the second local socket of Electron main, the one the `athena_expedition` hermes
// plugin reaches the workbench through (athena `client/athena_expedition/src/athena_expedition/client.py`).
//
// - It is the HPC's socket server (hpc-socket.ts, `HpcSocketServer`), with its own files (F28 slice 05):
//   `$HERMES_HOME/athena/expedition-socket.json` names `expedition.sock`, or `expedition-<12 hex>.sock` when the
//   Profile's path is too long, or the Windows pipe `\\.\pipe\athena-expedition-<16 hex>`, which is the prefix the
//   plugin checks (`PIPE_PREFIX`). The protocol, the handshake, the proof and the limits are the HPC's.
// - The plugin holds no key: main does (expedition.ts). No operation takes the key or answers it.
// - The socket is feature row F28's: main listens, and writes the pointer file, only while the row is on in an Athena
//   build, and stops, removing the pointer file, when the row goes off and when the app quits. `admit` asks the row
//   again for every request: with it off every request is refused (`unavailable`).
// - What a refused request is told (`EXPEDITION_SOCKET_ERRORS`) is fixed text about Expedition, with nothing of the
//   request in it. The log names the listen path and a refused proof, never the pointer's secret or an argument.
// - "Pause Expedition access" (slice 16, `Expedition.paused` and `onPause`): while the user has the switch on, every
//   request is answered `paused`, whatever it asks for (`status` too), before the operation is looked up. When the
//   switch is turned on, the requests being worked on are answered `paused` at once (`HpcSocketServer.pause`), and
//   the agent's Expedition dialogs close: a later slice's dialog subscribes with `Expedition.onPause`. Runs on the
//   workbench go on, and the window's own calls (Test connection, the status bar's read) are not behind the socket.
// - The operations (`expeditionSocketOps`, one or more per tool of the plugin): `status` (expedition-status-op.ts),
//   `projects` (slice 20, expedition-projects.ts), `session` (slice 21, expedition-agent-session.ts: the agent
//   proposes, only the user's answer in the Athena window accepts) and the file tool's, one per action (slice 23 on,
//   expedition-files.ts: `files_list` and `files_read`, level `read`, in the session's project; `files_write`, level
//   `full`, where the session allows writing, and `files_ask`, the plugin's hook's question before a write, which says
//   whether the user is asked first on a card; `files_delete` and `files_restore`, level `full`, which move to the
//   project's trash and back (no operation empties it); a refusal of their rules is recorded under
//   `expedition_files`), and the transfer's (slice 27, expedition-transfer.ts: `transfer`, level `full`, one file
//   between the chat's working folder and the session's project, and `transfer_ask`, the hook's question before it;
//   refusals recorded under `expedition_transfer`), and `jobs` (slice 28, expedition-jobs.ts, level `read`, no
//   session: a project's jobs and runs, Athena's marked, a failed run's reason, environment variables by name; with
//   no project, slice 29's overview across the user's projects, expedition-overview.ts), and `submit` (slice 30,
//   expedition-submit.ts, level `full`, session `write`: a new job and its first run, created only by the user's
//   Submit in the Athena window, from a short list of fields; slices 31 to 33: a schedule or a parent, a new run of a
//   job, a change to one), and `cancel` and `cancel_ask` (slice 34, expedition-cancel.ts, level `full`, no session:
//   stop one of the user's runs, confirmed on the workbench; the hook's question whether the run's job is Athena's,
//   which decides the card; refusals recorded under `expedition_cancel`). An
//   operation that works in a project declares `session` (what the user's permission there must allow): it answers
//   `session_required` until the chat has an accepted session, and `session_read_only` where the permission does not
//   allow it, before any call.
//   Each declares the level of the role it needs and the agent's tool it serves (`ExpeditionSocketOp`, slice 15):
//   `admit` refuses one the verified config's level does not allow (`level_not_allowed`, with
//   `EXPEDITION_LEVEL_REFUSED_TEXT`), after the row, the pause and the operation's name, and the refusal is written
//   to `policy-decisions.jsonl` with surface `expedition` (expedition-level.ts). The level is read for every request,
//   so a config sync that changes it takes effect at once.
// - The model rule (slice 17, F26's with its own list): every request carries the route the plugin's hook admitted
//   (`HpcSocketRequest.route`: the address and the model of the model request that asked for it). `admit` refuses
//   it, after the pause and before the operation is looked up, unless the route is a model the verified config allows
//   for Expedition (`expeditionConfig(...).allowedModels`: `expedition.allowed_models`, or the role's local models when
//   it is left out), by the HPC's own check (hpc-model-route.ts `routeModelOf`, with the bridge forwards main holds
//   and the Profile's gateway address). A request with no route or a wrong one (a program that is not the plugin) is
//   refused `model_not_allowed`, and so is the plugin's own notice of a call its hook refused (`model_refused`). Each
//   refusal is recorded with surface `expedition` as `model_not_allowed:<op>` (`call` for the notice), under the
//   agent's tool.
// - A chat that used Expedition stays on allowed models (slice 44, decision 17; expedition-chats.ts): an admitted
//   request that reaches the workbench marks its chat in `expedition-chats.json` (a hash of its id), the plugin's
//   `forget_chat` removes the mark of a deleted chat (it reaches nothing: no model check, level `read`), and a request
//   refused for its model is told to the windows, which open the model dialog.
//
// To add an operation (a later slice): write it as an `HpcSocketOp`, and add it to `expeditionSocketOps` with its
// `level` (`read` for what only reads, `full` for what writes, submits or stops) and its `tool` (the plugin's tool
// name), e.g. `files: { ...expeditionFilesOp(expedition), level: 'full', tool: 'expedition_files' }`.

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import {
  type ExpeditionAgentSessions,
  expeditionChatOf,
  expeditionSessionGate,
  type ExpeditionSocketCall
} from './expedition-agent-session'
import { expeditionCancelOps } from './expedition-cancel'
import type { ExpeditionChatMarks } from './expedition-chats'
import { expeditionConfig } from './expedition-config'
import { expeditionFilesOps } from './expedition-files'
import { expeditionJobsOp, type ExpeditionJobsOptions } from './expedition-jobs'
import {
  EXPEDITION_LEVEL_REFUSED_TEXT,
  type ExpeditionLevel,
  expeditionLevelAllows,
  expeditionLevelOf,
  expeditionRefusalRecorder
} from './expedition-level'
import { ExpeditionOverview } from './expedition-overview'
import { expeditionProjectGate } from './expedition-project-gate'
import { expeditionProposer } from './expedition-project-runs'
import { expeditionProjectsOp } from './expedition-projects'
import { expeditionRunOutputReader } from './expedition-runs'
import type { ExpeditionSessionNeed } from './expedition-session-types'
import { expeditionStatusOp } from './expedition-status-op'
import type { ExpeditionSubmits } from './expedition-submit'
import { expeditionTransferOps, type ExpeditionTransferOptions } from './expedition-transfer'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { type HpcModelRoute, type HpcModelRouteState, profileGatewayUrl, routeModelOf } from './hpc-model-route'
import { HpcSocketServer, type HpcSocketTimings } from './hpc-socket'
import type { HpcSocketErrorTexts, HpcSocketFiles, HpcSocketOp, HpcSocketRequest } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'
import type { ProjectQuestion } from './project-ask-types'
import { projectAsks } from './project-asks'
import { expeditionProjectReads, PROJECT_PRINTS_OP } from './project-reads'
import { projectRules } from './project-rules'
import { ProjectStops } from './project-stops'

/** The Expedition socket's files: `expedition-socket.json` and `expedition.sock`, and the stem of the others. */
export const EXPEDITION_SOCKET_FILES: HpcSocketFiles = Object.freeze({
  pointer: 'expedition-socket.json',
  socket: 'expedition.sock',
  stem: 'expedition'
})

/** What the plugin is told with each word. Fixed texts: nothing of the request or of an exception is in them. */
export const EXPEDITION_SOCKET_ERRORS: HpcSocketErrorTexts = Object.freeze({
  bad_request: 'Athena could not read this Expedition request.',
  failed: 'Athena could not carry out this Expedition request.',
  level_not_allowed: EXPEDITION_LEVEL_REFUSED_TEXT,
  model_not_allowed:
    'The Expedition tools do not work with the model this chat is on: the administrator allows them only for certain models. Nothing was sent to the workbench. Stop working on the workbench. Tell the user to switch this chat to a model that may use Expedition, and do not try to reach the workbench another way.',
  paused:
    "The user has paused Athena's access to Expedition, so nothing was done. Stop working on the workbench and do not try again: tell the user that Expedition access is paused. They turn it back on in Settings › Expedition.",
  timeout:
    'Athena did not finish this Expedition request in time. It may not have finished: check before repeating it.',
  too_large: 'The answer to this Expedition request was too large to return.',
  unauthorized: 'This Expedition request did not prove it came from this Athena, so it was refused.',
  unavailable: 'The Expedition tools are turned off in this Athena.',
  unknown_op: 'This version of the Athena Desktop app does not know this Expedition request. Update Athena.'
})

/** One operation of the Expedition socket: the HPC's operation, with what it needs and whom it serves (slice 15). */
export interface ExpeditionSocketOp extends HpcSocketOp {
  /**
   * Slice 24: a question the plugin's hook asks before a call runs (`files_ask`: is the user asked first on a card?).
   * The level refuses it as it refuses the call, and then no card is shown; that refusal is not recorded, as the
   * call's own is.
   */
  ask?: true
  /** The level of the role it needs: `read`, or `full` for what writes, submits or stops on the workbench. */
  level: ExpeditionLevel
  /**
   * Slice 21: an operation that works in the session's project declares what the user's permission there must allow
   * (`read`, `operate` or `write`). The socket puts it behind `expeditionSessionGate`: with no accepted session for the
   * chat it answers `session_required`, and where the permission does not allow it `session_read_only`, before it
   * runs. It is then given the session (`call.session`). An operation that declares none needs no session.
   */
  session?: ExpeditionSessionNeed
  /**
   * It writes to the workbench, or may (`args` say): in a chat of an Athena project the project's level holds it, and
   * main asks the user first (F39 slice 05, expedition-project-gate.ts).
   */
  writes?: 'upload' | true
  /** It starts work there: not while the user has paused the chat's Athena project (F39 slice 11). */
  starts?: true
  /** Where the project's level refuses it, what it asked for is put on the project's page (F39 slice 18). */
  suggests?: true
  /** What the user is asked before such a write; null when the call will be refused, or changes nothing. */
  question?: ExpeditionQuestion
  /** The agent's tool it serves, as the plugin names it: what a refusal is recorded under. */
  tool: `expedition_${string}`
  run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
}

export type ExpeditionQuestion = (
  args: Record<string, unknown>,
  call: ExpeditionSocketCall
) => Promise<null | ProjectQuestion>

export type ExpeditionSocketOps = Readonly<Record<string, ExpeditionSocketOp>>

/** What the operations tell main beside their answer: a refusal of the file tool's rules (slice 23). */
export interface ExpeditionSocketOpsOptions {
  /**
   * Slice 27: `$HERMES_HOME/athena`, which names the Profile, a folder the transfer never reads or writes on this
   * computer, and (slice 28) holds the ids of Athena's jobs. Without it (tests of other rules) there is no `transfer`
   * and no `jobs` operation.
   */
  athenaDir?: string
  /**
   * Slice 29: the overview `jobs` answers with no project (expedition-overview.ts), the one main holds so the window's
   * page shares it. Without it (tests of other rules) the operations make their own.
   */
  overview?: ExpeditionOverview
  /**
   * Slice 30: the jobs the agent proposes (`installAthenaExpeditionSubmits`): the `submit` operation. Without it
   * (tests of other rules) there is none.
   */
  submits?: Pick<ExpeditionSubmits, 'op'>
  /** Slice 46: the end of a run's output for `jobs` (expedition-jobs.ts `ExpeditionJobsOptions.output`). */
  runOutput?: ExpeditionJobsOptions['output']
  /** F39 slice 05: whether main asks the user before a run is stopped. */
  stops?: ProjectStops
  onRefused?: (tool: ExpeditionSocketOp['tool'], refusal: { code: string; subject: string }) => void
  /** Tests only: the transfer's limits (expedition-transfer.ts). */
  transfer?: Partial<Omit<ExpeditionTransferOptions, 'athenaDir' | 'onRefused'>>
}

/** The socket's operations over `expedition`, each with its level and its tool. */
export function expeditionSocketOps(
  expedition: InstallExpeditionSocketOptions['expedition'],
  sessions: ExpeditionAgentSessions | null = null,
  options: ExpeditionSocketOpsOptions = {}
): ExpeditionSocketOps {
  // Slice 23: the file tool, one operation per action, each in the session's project only.
  const files = expeditionFilesOps(expedition, {
    onRefused: refusal => options.onRefused?.('expedition_files', refusal)
  })

  // Slice 34: stop one of the user's runs; and the hook's question before it.
  const cancel = options.athenaDir
    ? expeditionCancelOps(expedition, {
        athenaDir: options.athenaDir,
        onRefused: refusal => options.onRefused?.('expedition_cancel', refusal),
        stops: options.stops
      })
    : null

  // Slice 29: the overview `jobs` answers with no project, the one main holds (shared with the Expedition page).
  const overview = options.athenaDir
    ? (options.overview ?? new ExpeditionOverview(expedition, { athenaDir: options.athenaDir }))
    : null

  // Slice 35: after a stop, a new job, a new run or a change, the overview kept for a minute is forgotten, so neither
  // the agent's next overview nor the page shows the old state.
  const forgetting = <T extends HpcSocketOp>(op: T): T =>
    overview
      ? ({
          ...op,
          run: async (args: Record<string, unknown>, call: ExpeditionSocketCall) => {
            try {
              return await op.run(args, call)
            } finally {
              overview.forget()
            }
          }
        } as T)
      : op

  // Slice 27: one file between the chat's working folder on this computer and the session's project.
  const transfer = options.athenaDir
    ? expeditionTransferOps(expedition, {
        ...options.transfer,
        athenaDir: options.athenaDir,
        onRefused: refusal => options.onRefused?.('expedition_transfer', refusal)
      })
    : null

  return {
    // Where Expedition stands: not configured, no key, key refused, unreachable or connected (as whom), and the chat's
    // session or its open dialog (slice 21).
    status: { ...expeditionStatusOp(expedition, sessions), level: 'read', tool: 'expedition_status' },
    // The projects the key's user can see, cut at a cap, with what the user may do in each (slice 20). No session.
    projects: { ...expeditionProjectsOp(expedition), level: 'read', tool: 'expedition_projects' },
    // Slice 21: propose the chat's session; only the user's answer in the Athena window accepts it. Accepting changes
    // nothing on the workbench, so it needs `read`. With no session store (tests of other rules) there is none.
    ...(sessions ? { session: { ...sessions.op(), level: 'read', tool: 'expedition_session' } } : {}),
    // Slice 23: list one folder and read a file of the session's project; `.athena` is closed to both.
    files_list: { ...files.list, level: 'read', session: 'read', tool: 'expedition_files' },
    files_read: { ...files.read, level: 'read', session: 'read', tool: 'expedition_files' },
    // Slice 24: write a file into the project, where the session allows writing. Over a file that exists the
    // plugin's hook shows a card first, when `files_ask` says so; the card is not a boundary.
    files_write: { ...files.write, level: 'full', session: 'write', tool: 'expedition_files', writes: true },
    files_ask: { ...files.ask, ask: true, level: 'full', session: 'write', tool: 'expedition_files', writes: true },
    // Slice 25: delete moves an item to the project's trash (a card first, the hook's), restore moves it back where
    // the trash recorded. No operation empties the trash: only the user does, from the window.
    files_delete: { ...files.delete, level: 'full', session: 'write', tool: 'expedition_files', writes: true },
    files_restore: { ...files.restore, level: 'full', session: 'write', tool: 'expedition_files', writes: true },
    // Slice 27: copy one file up or down, up to 100 MB, where the session allows writing. Over a file that exists the
    // plugin's hook shows a card first, when `transfer_ask` says so; the card is not a boundary.
    ...(transfer
      ? {
          transfer: { ...transfer.transfer, level: 'full', session: 'write', tool: 'expedition_transfer', writes: 'upload' },
          transfer_ask: { ...transfer.ask, ask: true, level: 'full', session: 'write', tool: 'expedition_transfer', writes: 'upload' }
        }
      : {}),
    // Slice 28: a project's jobs and runs, one job, or one run with its failure reason; Athena's jobs marked. Level
    // `read`, no session, as `hpc_jobs`. Slice 29: with no project, the overview across the user's projects, kept a
    // minute and shared with the window.
    ...(options.athenaDir && overview
      ? {
          jobs: {
            ...expeditionJobsOp(expedition, { athenaDir: options.athenaDir, output: options.runOutput, overview }),
            level: 'read',
            tool: 'expedition_jobs'
          }
        }
      : {}),
    // Slice 30: propose a new job and its first run; only the user's Submit in the Athena window creates it. Level
    // `full`, in a project the session lets the agent write.
    ...(options.submits
      ? { submit: { ...forgetting(options.submits.op()), level: 'full', session: 'write', starts: true, suggests: true, tool: 'expedition_submit', writes: true } }
      : {}),
    // Slice 34: stop one of the user's runs, confirmed on the workbench; a run of a job Athena created goes with no
    // card, any other after the plugin's hook's card, when `cancel_ask` says so. Level `full`; no session, as
    // `hpc_cancel` needs none: the run is named by its project, its job and its id.
    ...(cancel
      ? {
          cancel: { ...forgetting(cancel.cancel), level: 'full', tool: 'expedition_cancel' },
          cancel_ask: { ...cancel.ask, ask: true, level: 'full', tool: 'expedition_cancel' }
        }
      : {})
  }
}

/** The notice the plugin's hook sends when it refuses a call (athena `MODEL_REFUSED_OP`); no operation runs. */
export const EXPEDITION_MODEL_REFUSED_OP = 'model_refused'

/** The notice the plugin sends when hermes deletes a chat (athena `FORGET_CHAT_OP`, slice 44): its mark goes. */
export const EXPEDITION_FORGET_CHAT_OP = 'forget_chat'

/**
 * The id of the model allowed for Expedition that `route` is a request to, or null (slice 17): the HPC's check
 * (`routeModelOf`) with the verified config's `expedition.allowed_models`. A section Athena refuses allows none.
 */
export function expeditionRouteModel(route: HpcModelRoute | null, state: HpcModelRouteState): null | string {
  return routeModelOf(route, state, expeditionConfig(state.snapshot)?.allowedModels ?? [])
}

export interface InstallExpeditionSocketOptions {
  /** `on('will-quit')`: the socket and its pointer file go with the app. */
  app: { on: (event: 'will-quit', listener: () => void) => unknown }
  athenaDir: string
  /**
   * Slice 44: the chats that used Expedition (`installAthenaExpeditionChats`, expedition-chats.ts). An admitted request
   * that reaches the workbench marks its chat; `forget_chat` removes a deleted chat's mark; a request refused for its
   * model is told to the windows. Without it (tests of other rules) nothing is marked and there is no `forget_chat`.
   */
  chats?: ExpeditionChatMarks
  /** The running client-config source: its snapshot says whether row F28 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /** Expedition in main (`installAthenaExpedition`): the key, the workbench, the connection and the pause. */
  expedition: Pick<
    Expedition,
    'call' | 'download' | 'downloadTo' | 'onPause' | 'paused' | 'readConnection' | 'scrubber' | 'state'
  >
  log: (line: string) => void
  /**
   * Whether the model that asked for a request may use Expedition (slice 17). Default: the route the request carries
   * is a model the verified config allows (`expeditionRouteModel`). Tests of other rules stand it aside with
   * `everyModel` (hpc-socket.test-helper.ts); main never passes it.
   */
  modelAllowed?: (request: HpcSocketRequest) => boolean
  /**
   * Tests only: operations added to `expeditionSocketOps`'s (a stand-in operation declared `full`, or one that
   * declares `session`, before a later slice adds a real one). Main never passes it.
   */
  ops?: ExpeditionSocketOps
  /** Slice 29: the overview main holds (`installAthenaExpeditionOverview`), shared with the Expedition page. */
  overview?: ExpeditionOverview
  /** Slice 30: the jobs the agent proposes, created only by the window's Submit (`installAthenaExpeditionSubmits`). */
  submits?: ExpeditionSubmits
  /**
   * Slice 46: the end of a run's output for `jobs`. Default: `expeditionRunOutputReader` over the same `Expedition`,
   * which main uses; a test may give another.
   */
  runOutput?: ExpeditionSocketOpsOptions['runOutput']
  /**
   * The agents' sessions (slice 21, `installAthenaExpeditionSessions`): the `session` operation, and the gate of every
   * operation that declares `session`. Without it (tests of other rules) such an operation answers `session_required`.
   */
  sessions?: ExpeditionAgentSessions
  platform?: NodeJS.Platform
  runtimeDir?: string
  timings?: Partial<HpcSocketTimings>
  /** Tests only: the transfer's limits (a smaller largest file, a shorter time). Main never passes it. */
  transfer?: ExpeditionSocketOpsOptions['transfer']
}

export function installAthenaExpeditionSocket(options: InstallExpeditionSocketOptions): HpcSocketServer {
  // The socket is row F28's: with the row off, or in a stock build, main does not listen and writes no pointer file.
  const enabled = () => {
    const snapshot = options.clientConfig()?.snapshot() ?? null

    return Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(EXPEDITION_FEATURE))
  }

  // Slice 15: the role's level, from the verified config at each request. A refusal is a policy decision.
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  // F39 slice 05: the level of the chat's Athena project, and what main asks the user itself there.
  const rules = projectRules(options)
  const asks = projectAsks(options.athenaDir)
  const proposed = expeditionProposer(options)

  const declared: ExpeditionSocketOps = {
    ...expeditionSocketOps(options.expedition, options.sessions ?? null, {
      athenaDir: options.athenaDir,
      onRefused: recordRefusal,
      overview: options.overview,
      // Slice 46: the end of a run's output file, for a run of a job Athena created with its wrapper.
      runOutput: options.runOutput ?? expeditionRunOutputReader(options.expedition),
      stops: new ProjectStops({ asks, athenaDir: options.athenaDir, rules }),
      submits: options.submits,
      transfer: options.transfer
    }),
    // Slice 44: a deleted chat is no Expedition chat any more: the plugin tells main from hermes's on_session_delete.
    // It names the chat and nothing else, and reaches nothing, so any role and any model's chat may send it.
    ...(options.chats
      ? {
          forget_chat: {
            deadlineMs: 5000,
            level: 'read',
            run: async (args: Record<string, unknown>) => ({ forgotten: options.chats!.forget(args.chat) }),
            tool: 'expedition_status'
          } satisfies ExpeditionSocketOp
        }
      : {}),
    // What a plan may learn of the files of a project (F39 slice 10): they only read, and no session is asked for.
    ...Object.fromEntries(
      Object.entries(expeditionProjectReads(options)).map(([name, op]) => [
        name,
        { ...op, level: 'read', tool: 'expedition_files' } satisfies ExpeditionSocketOp
      ])
    ),
    ...options.ops
  }

  // Slice 21: what works in a project runs only with the chat's accepted session, and only what its permission allows.
  // F39 slice 05: and before that, only what the level of the chat's Athena project allows.
  const ops: ExpeditionSocketOps = Object.fromEntries(
    Object.entries(declared).map(([name, op]) => [
      name,
      expeditionProjectGate(op, {
        asks,
        rules,
        session: inner =>
          inner.session ? { ...inner, ...expeditionSessionGate(inner, inner.session, options.sessions ?? null) } : inner,
        suggest: args => proposed(args, options.sessions?.session(expeditionChatOf(args)) ?? null)
      })
    ])
  )

  const opOf = (name: string): ExpeditionSocketOp | undefined => (Object.hasOwn(ops, name) ? ops[name] : undefined)

  // Slice 17: only a model the verified config allows for Expedition, read anew for every request. Slice 44:
  // `forget_chat` only removes a deleted chat's mark: it reaches nothing, so any model's chat may send it. No model asks
  // for `project_prints`, and it answers no text of the workbench (F39 slice 10, project-reads.ts).
  const modelAllowed =
    options.modelAllowed ??
    ((request: HpcSocketRequest) =>
      request.op === EXPEDITION_FORGET_CHAT_OP ||
      request.op === PROJECT_PRINTS_OP ||
      expeditionRouteModel(request.route, {
        gatewayUrl: profileGatewayUrl(options.athenaDir),
        snapshot: options.clientConfig()?.snapshot() ?? null
      }) !== null)

  // The agent's tool a refused request is recorded under: the one the hook's notice names, if it is one of ours, or
  // the operation's (asked before the operation is known, so an unknown one is `expedition_status`'s).
  const toolOf = (request: HpcSocketRequest): ExpeditionSocketOp['tool'] => {
    const named = request.op === EXPEDITION_MODEL_REFUSED_OP ? request.args.tool : undefined
    const known = Object.values(ops).find(op => op.tool === named)

    return known?.tool ?? opOf(request.op)?.tool ?? 'expedition_status'
  }

  const server = new HpcSocketServer({
    athenaDir: options.athenaDir,
    enabled,
    errors: EXPEDITION_SOCKET_ERRORS,
    files: EXPEDITION_SOCKET_FILES,
    label: 'expedition socket',
    levelAllowed: request =>
      expeditionLevelAllows(expeditionLevelOf(options.clientConfig()?.snapshot() ?? null), opOf(request.op)?.level),
    log: options.log,
    modelAllowed,
    // Slice 44: an admitted request that reaches the workbench marks its chat (expedition-chats.ts).
    onAdmitted: request =>
      options.chats?.admitted(request, {
        ask: Boolean(opOf(request.op)?.ask),
        connected: options.expedition.state().connection?.state === 'connected'
      }),
    onModelRefused: request => {
      recordRefusal(toolOf(request), {
        code: 'model_not_allowed',
        subject: request.op === EXPEDITION_MODEL_REFUSED_OP ? 'call' : request.op
      })
      // Slice 44: the windows open the model dialog for that chat (hpc-model-dialog.tsx).
      options.chats?.modelRefused(request)
    },
    // The operation was found before the level is asked: it names the tool. The hook's question is not recorded: the
    // call it asks about is refused, and recorded, in its turn.
    onLevelRefused: request => {
      if (!opOf(request.op)?.ask) {
        recordRefusal(opOf(request.op)?.tool ?? 'expedition_status', {
          code: 'level_not_allowed',
          subject: request.op
        })
      }
    },
    ops,
    paused: () => options.expedition.paused,
    platform: options.platform,
    runtimeDir: options.runtimeDir,
    timings: options.timings
  })

  // "Pause Expedition access" (slice 16). From here on `admit` refuses every request; the ones under way are answered
  // now. The agent's dialogs (a later slice's session and job dialogs) close on the same news, by their own
  // `Expedition.onPause`. Runs on the workbench, the key and the connection are not touched.
  const unpause = options.expedition.onPause(now => {
    if (now) {
      server.pause()
    }
  })

  const reconcile = () => {
    if (enabled()) {
      void server.start()
    } else {
      server.stop()
    }
  }

  const unsubscribe = onMainPoliciesChanged(reconcile)

  // A config that arrives while the app is quitting must not open the socket again.
  const quit = () => {
    unsubscribe()
    unpause()
    server.stop()
  }

  reconcile()

  options.app.on('will-quit', quit)
  // `app.exit()` skips will-quit; the pointer file must not outlive the app either way.
  process.once('exit', quit)

  return server
}
