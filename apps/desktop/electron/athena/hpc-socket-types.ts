// Athena HPC cluster (F19 slice 16): the protocol of the local socket between Electron main and the `athena_hpc`
// hermes plugin (athena `client/athena_hpc/src/athena_hpc/client.py` speaks the other half), and what an operation
// of the socket looks like to the server (hpc-socket.ts).
//
// One connection per request, one JSON object per line (UTF-8, at most `HPC_SOCKET_MAX_LINE_BYTES` a line):
//
//   plugin → main   { "v": 1, "type": "hello", "nonce": "<hex>" }
//   main → plugin   { "v": 1, "type": "hello", "nonce": "<hex>", "proof": hmac("server", plugin's nonce) }
//   plugin → main   { "type": "request", "id": "<id>", "op": "<name>", "args": { … }, "route": { … }?, "proof": hmac("client", main's nonce) }
//   main → plugin   { "type": "ping" }                                   every `pingMs` while the request is worked on
//   main → plugin   { "type": "result", "id": "<id>", "ok": true, "result": { … } }
//                or { "type": "result", "id": "<id>", "ok": false, "error": "<code>", "message": "<fixed text>" }
//
// `hmac(label, nonce)` is HMAC-SHA256, keyed with the launch's token as written in the pointer file, over
// `<label>:<nonce>`, in hex. Each side proves it read the pointer file before the other acts: the plugin sends its
// request only to a listener that proved itself, and main runs only a request that did. Main closes after the
// result. The plugin closing first means that nobody waits for the result: the operation's signal aborts.
//
// Nothing on this socket is a credential of the cluster, in either direction: no operation takes or answers one.
//
// `route` (F26) is where the model request that asked for this one went: `{ "base_url", "model" }`. Main admits a
// request only when that is a model the signed client config allows to use the HPC tools (hpc-model-route.ts).

import type { HpcModelRoute } from './hpc-model-route'

export const HPC_SOCKET_VERSION = 1

/** In `$HERMES_HOME/athena`: where the plugin reads how to reach main. It never computes a path itself. */
export const HPC_SOCKET_POINTER_FILE = 'hpc-socket.json'

/** In `$HERMES_HOME/athena`: the Unix socket, when that path is short enough to bind. */
export const HPC_SOCKET_FILE = 'hpc.sock'

/**
 * The names of one socket server's files (F28 slice 05: a second server, with its own pointer file, can listen beside
 * the HPC's). The protocol, the handshake and the limits are the same for every server; only these names differ.
 */
export interface HpcSocketFiles {
  /** In `$HERMES_HOME/athena`: the pointer file the plugin reads (`hpc-socket.json`). */
  pointer: string
  /** In `$HERMES_HOME/athena`: the Unix socket, when that path is short enough (`hpc.sock`). */
  socket: string
  /**
   * The word in the other names (`hpc`): the short socket path `<stem>-<12 hex>.sock`, when the Profile's path is too
   * long, and the Windows named pipe `athena-<stem>-<16 hex>`.
   */
  stem: string
}

/** The HPC socket's files: `hpc-socket.json` and `hpc.sock`. */
export const HPC_SOCKET_FILES: HpcSocketFiles = Object.freeze({
  pointer: HPC_SOCKET_POINTER_FILE,
  socket: HPC_SOCKET_FILE,
  stem: 'hpc'
})

export const HPC_SOCKET_MAX_LINE_BYTES = 8 * 1024 * 1024

/**
 * No request is worked on for longer: hermes ends a plugin's tool call after 420 s, and the answer must be back
 * before that. An operation that needs longer answers "still running" and is asked again.
 */
export const HPC_SOCKET_MAX_DEADLINE_MS = 360_000

/** The pointer file: `{ "v": 1, "transport", "path", "token", "pid" }`, mode 0600, there only while main listens. */
export interface HpcSocketPointer {
  /** A Unix socket path, or a Windows named pipe (`\\.\pipe\athena-hpc-<16 hex>`). */
  path: string
  /** Main's process id. */
  pid: number
  /** 64 hex characters, new at every launch. Not a credential of the cluster; never logged all the same. */
  token: string
  transport: 'pipe' | 'unix'
  v: typeof HPC_SOCKET_VERSION
}

/**
 * Why a request got no result, as a stable word:
 * - `unauthorized`: the request's proof was not made with this launch's token;
 * - `bad_request`: not a request this protocol knows (no id, no operation name, arguments that are not an object),
 *   or arguments the operation cannot use;
 * - `unavailable`: feature row F19 is off;
 * - `paused`: the user paused the agent's cluster access in the settings (slice 36). Every operation gets it, also
 *   one that was being worked on when the switch was turned;
 * - `model_not_allowed`: the request's route is not a model the client config allows to use the HPC tools, or it
 *   names none (F26, hpc-model-route.ts);
 * - `unknown_op`: this build has no such operation (a newer plugin);
 * - `level_not_allowed`: the operation needs more than the level the client config gives the user's role (F28 slice
 *   15: only a server given `levelAllowed` answers it; the HPC's never does);
 * - `timeout`: the operation's deadline passed;
 * - `too_large`: the result does not fit a line;
 * - `failed`: the operation threw.
 */
export type HpcSocketErrorCode =
  | 'bad_request'
  | 'failed'
  | 'level_not_allowed'
  | 'model_not_allowed'
  | 'paused'
  | 'timeout'
  | 'too_large'
  | 'unauthorized'
  | 'unavailable'
  | 'unknown_op'

/** A text for each word: what a server tells its plugin (F28 slice 05: each server has its own). */
export type HpcSocketErrorTexts = Readonly<Record<HpcSocketErrorCode, string>>

/** What the plugin is told with each word. Fixed texts: nothing of the request or of an exception is in them. */
export const HPC_SOCKET_ERRORS: HpcSocketErrorTexts = {
  bad_request: 'Athena could not read this HPC request.',
  failed: 'Athena could not carry out this HPC request.',
  // Never answered by the HPC's server, which has no levels (F28 slice 15); here because every server has a text.
  level_not_allowed: 'The administrator does not let your role make this HPC request in Athena, so nothing was done.',
  // The same text as the plugin's own refusal (athena `constants.MODEL_NOT_ALLOWED_TEXT`): it names no model.
  model_not_allowed:
    'The HPC cluster tools do not work with the model this chat is on: the administrator allows them only for certain models. Nothing was sent to the cluster. Stop working on the cluster. Tell the user to switch this chat to a model that may use the HPC cluster, and do not try to reach the cluster another way.',
  paused:
    "The user has paused Athena's access to the HPC cluster, so nothing was done. Stop working on the cluster and do not try again: tell the user that cluster access is paused. They turn it back on in Settings › HPC cluster.",
  timeout: 'Athena did not finish this HPC request in time. It may not have finished: check before repeating it.',
  too_large: 'The answer to this HPC request was too large to return.',
  unauthorized: 'This HPC request did not prove it came from this Athena, so it was refused.',
  unavailable: 'The HPC cluster tools are turned off in this Athena.',
  unknown_op: 'This version of the Athena Desktop app does not know this HPC request. Update Athena.'
}

/** Thrown by an operation (or the server) to answer with one of the fixed errors. */
export class HpcSocketError extends Error {
  constructor(readonly code: HpcSocketErrorCode) {
    super(code)
  }
}

/** A request that proved itself, as the server hands it on. */
export interface HpcSocketRequest {
  args: Record<string, unknown>
  id: string
  op: string
  /** Where the model request that asked for this one went (F26); null when the request carries none it can read. */
  route: HpcModelRoute | null
}

/** What an operation is given beside its arguments. */
export interface HpcSocketCall {
  /**
   * Aborts when the plugin closed the connection (the tool call was cancelled) and when the deadline passed:
   * nobody waits for the answer any more. It means "stop waiting", not "undo": a command the operation started on
   * the cluster goes on (hpc-shell.ts), and only a request to interrupt it stops it.
   */
  signal: AbortSignal
}

/** One operation of the socket. The server's table (`HpcSocketOps`) maps a request's `op` to one. */
export interface HpcSocketOp {
  /** How long the operation may take, in ms; asked for each request when it is a function. Capped at `HPC_SOCKET_MAX_DEADLINE_MS`. */
  deadlineMs: (() => number) | number
  /**
   * Do it and answer the `result` object. The arguments are whatever the request carried: check them, and throw
   * `HpcSocketError('bad_request')` for ones that cannot be used. Any other throw is answered as `failed`.
   */
  run: (args: Record<string, unknown>, call: HpcSocketCall) => Promise<Record<string, unknown>>
}

/** How long an operation may take now, in ms. */
export const hpcDeadlineOf = ({ deadlineMs }: Pick<HpcSocketOp, 'deadlineMs'>): number =>
  typeof deadlineMs === 'number' ? deadlineMs : deadlineMs()

export type HpcSocketOps = Readonly<Record<string, HpcSocketOp>>
