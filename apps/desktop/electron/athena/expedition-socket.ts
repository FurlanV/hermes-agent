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
// - The operations (one per tool of the plugin): `status` (expedition-status-op.ts). The
//   model rule (slice 17) is not here yet: every model's request is admitted.

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import { expeditionStatusOp } from './expedition-status-op'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { HpcSocketServer, type HpcSocketTimings } from './hpc-socket'
import type { HpcSocketErrorTexts, HpcSocketFiles } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'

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

export interface InstallExpeditionSocketOptions {
  /** `on('will-quit')`: the socket and its pointer file go with the app. */
  app: { on: (event: 'will-quit', listener: () => void) => unknown }
  athenaDir: string
  /** The running client-config source: its snapshot says whether row F28 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /** Expedition in main (`installAthenaExpedition`): the key, the workbench, the connection and the pause. */
  expedition: Pick<Expedition, 'onPause' | 'paused' | 'readConnection' | 'state'>
  log: (line: string) => void
  platform?: NodeJS.Platform
  runtimeDir?: string
  timings?: Partial<HpcSocketTimings>
}

export function installAthenaExpeditionSocket(options: InstallExpeditionSocketOptions): HpcSocketServer {
  // The socket is row F28's: with the row off, or in a stock build, main does not listen and writes no pointer file.
  const enabled = () => {
    const snapshot = options.clientConfig()?.snapshot() ?? null

    return Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(EXPEDITION_FEATURE))
  }

  const server = new HpcSocketServer({
    athenaDir: options.athenaDir,
    enabled,
    errors: EXPEDITION_SOCKET_ERRORS,
    files: EXPEDITION_SOCKET_FILES,
    label: 'expedition socket',
    log: options.log,
    ops: {
      // Where Expedition stands: not configured, no key, key refused, unreachable or connected (as whom).
      status: expeditionStatusOp(options.expedition)
    },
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
