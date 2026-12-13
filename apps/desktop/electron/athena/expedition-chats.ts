// Athena Expedition (F28 slice 44, decision 17): the chats that used Expedition. F26's second stage, for the workbench.
//
// A chat becomes an *Expedition chat* when main first admits one of its Expedition requests that reaches the workbench:
// any of the agent's operations except the questions the plugin's hook asks before a call (an operation declared
// `ask`: `files_ask`, `transfer_ask`, `cancel_ask`), the plugin's refusal notice (`model_refused`), the notice that a
// chat was deleted (`forget_chat`), and `status` while main is not connected to the workbench (it then says only that
// it is not connected). What the agent read there may be in the chat from then on, so the chat stays on models the
// administrator allows for Expedition (athena `client/athena_expedition/src/athena_expedition/cluster_chats.py`, the
// plugin's half; the window's picker and dialog, src/athena/managed/hpc-cluster-chat.ts and hpc-model-dialog.tsx).
//
// The file is F26's (hpc-cluster-chats.ts, `AthenaMarkedChats`), with its own name and key: the chat's id is not
// written, a hash of it is (`expeditionChatKey`, which the plugin computes the same way):
//
//   $HERMES_HOME/athena/expedition-chats.json (0600, written atomically)
//   {"version": 1, "chats": ["<32 hex: sha256 of 'athena-expedition-chat:' and hermes's session id>", …]}
//
// It is never removed by time. Deleting the chat removes it: the plugin tells main (`forget_chat`, from hermes's
// `on_session_delete`). A chat that used both the cluster and the workbench is in both files, and takes only a model
// that is on both lists.
//
// The window asks which of its open chats are Expedition chats (`athena:expedition:view:chats`) and is told when that
// may have changed; it is also told of a chat's request refused for its model, to open the model dialog. Row F28's
// channels, the user's own: they work while the agent is paused.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { expeditionWindowChannel } from './expedition'
import { EXPEDITION_FEATURE } from './expedition-types'
import { EXPEDITION_VIEW_CHANNELS } from './expedition-view-types'
import { featureStates } from './feature-registry'
import { AthenaMarkedChats, markedChatKey } from './hpc-cluster-chats'
import type { HpcSocketRequest } from './hpc-socket-types'

export const EXPEDITION_CHATS_FILE = 'expedition-chats.json'

/** What the file keeps of a chat: a hash of its id (athena's `EXPEDITION_MARKS` key). */
export const expeditionChatKey = (chat: string): string => markedChatKey('athena-expedition-chat:', chat)

/** The operations whose admission does not make a chat an Expedition chat, beside the hook's questions. */
const NOT_THE_WORKBENCH = new Set(['forget_chat', 'model_refused'])

/** The chats that used Expedition (`expedition-chats.json`). */
export class ExpeditionChats extends AthenaMarkedChats {
  constructor(athenaDir: string) {
    super(athenaDir, { file: EXPEDITION_CHATS_FILE, key: expeditionChatKey })
  }

  /**
   * Whether an admitted request makes its chat an Expedition chat: an operation that reaches the workbench. `ask`: the
   * operation is a question of the plugin's hook; `connected`: main is connected to the workbench now (a `status`
   * before that reads nothing of it).
   */
  static reachesWorkbench(op: string, options: { ask: boolean; connected: boolean }): boolean {
    return !options.ask && !NOT_THE_WORKBENCH.has(op) && (op !== 'status' || options.connected)
  }
}

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

/** The marks as the socket uses them (installAthenaExpeditionSocket's `chats`). */
export interface ExpeditionChatMarks {
  readonly chats: ExpeditionChats
  /** An admitted request: mark its chat when it reaches the workbench, and tell the windows. */
  admitted: (request: HpcSocketRequest, options: { ask: boolean; connected: boolean }) => void
  /** A deleted chat (`forget_chat`): remove its mark. True when it had one. */
  forget: (chat: unknown) => boolean
  /** A chat's request was refused for its model: tell the windows which chat, for the model dialog. */
  modelRefused: (request: HpcSocketRequest) => void
}

export interface InstallExpeditionChatsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** The running client-config source: row F28. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
}

export function installAthenaExpeditionChats(options: InstallExpeditionChatsOptions): ExpeditionChatMarks {
  const chats = new ExpeditionChats(options.athenaDir)
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const rowOn = (): boolean => {
    const current = options.clientConfig()?.snapshot() ?? null

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(EXPEDITION_FEATURE))
  }

  const tell = (channel: string, payload: unknown) => {
    if (rowOn()) {
      for (const win of live()) {
        win.webContents.send(channel, payload)
      }
    }
  }

  // Which of the window's chats are Expedition chats: names only, behind row F28's checks, at level `read`.
  const guarded = expeditionWindowChannel(options.clientConfig, live)

  options.ipcMain.handle(
    EXPEDITION_VIEW_CHANNELS.chats,
    guarded(EXPEDITION_VIEW_CHANNELS.chats, payload =>
      chats.which(payload && typeof payload === 'object' ? (payload as { chats?: unknown }).chats : null)
    )
  )

  return {
    admitted: (request, reach) => {
      // No ids: the window asks again which of its chats are Expedition chats.
      if (ExpeditionChats.reachesWorkbench(request.op, reach) && chats.mark(request.args.chat)) {
        tell(EXPEDITION_VIEW_CHANNELS.chatsChanged, null)
      }
    },
    chats,
    forget: chat => {
      const forgotten = chats.forget(chat)

      if (forgotten) {
        tell(EXPEDITION_VIEW_CHANNELS.chatsChanged, null)
      }

      return forgotten
    },
    modelRefused: request => {
      const chat = typeof request.args.chat === 'string' && request.args.chat ? request.args.chat : null

      tell(EXPEDITION_VIEW_CHANNELS.modelRefused, { chat })
    }
  }
}
