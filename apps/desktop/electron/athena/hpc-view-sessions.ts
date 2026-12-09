// Athena HPC see and steer (F20 slice 08): the agent's sessions on the cluster, as the windows are shown them, and
// the user's three acts on one. It reads from the sessions (hpc-agent-session.ts) and the agent's shell
// (hpc-shell.ts), and owns no connection.
//
// - **One list** (`athena:hpc:view:sessions`; sent to every window on `athena:hpc:view:changed` after each change).
//   One entry per chat that has an accepted session, a proposal that waits in a window, or a command that runs: the
//   chat's id as hermes gave it, the session's values, where its shell stands with the session, whether a dialog is
//   open, the running command's text and start time, and the login node of the connection.
//   - The chat's id is kept in main's memory only. It is in no file and is never sent to the cluster.
//   - A command's text has passed the password scrubber (hpc-shell.ts), and only its start is sent.
//   - The list is sent only while rows F19 and F20 are on in the Athena build.
// - **Three acts** (`interrupt`, `end`, `edit`), each the user's own in the window: no card, and not stopped by the
//   pause of the agent's access. Each takes `{ chat }` and nothing else. The window names the chat; main makes the
//   key of its shell (`hpcChatKey`). A window never sends a key: one sent as a chat names no chat main knows.
//   - `interrupt` stops the chat's command. The agent's `hpc_run` that waits for it, or reads how it ended, is
//     answered `interrupted` with `by: 'user'`.
//   - `end` removes the session, stops a running command and removes the state of the chat's shell on the cluster.
//     The agent's next request in that chat is answered `session_required` with `ended_by: 'user'`, once.
//   - `edit` opens the session dialog with the session's values, as a request main made itself. Accept replaces
//     the session as an accepted proposal does; Decline leaves it.
// - Nothing here is logged with a value, a command or a chat's id.

import type { Client } from 'ssh2'

import type { HpcAgentSessions } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { hpcChatKey } from './hpc-run'
import type { HpcShell } from './hpc-shell'
import { askLoginNode } from './hpc-status'
import {
  HPC_VIEW_COMMAND_CHARS,
  type HpcViewCommand,
  type HpcViewSession,
  type HpcViewSessionActionResult,
  type HpcViewSessionEndResult
} from './hpc-view-types'

/** The longest chat id taken, as for the socket's requests (hpc-run.ts). */
const MAX_CHAT_LENGTH = 256

const NODE_TIMEOUT_MS = 10_000

export interface HpcViewSessionsOptions {
  athenaDir: string
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>
  /** How long the login node has to give its name (tests). */
  nodeTimeoutMs?: number
  sessions: Pick<HpcAgentSessions, 'edit' | 'end' | 'onViewChange' | 'view'>
  shell: Pick<HpcShell, 'idle' | 'interruptByUser' | 'onChange' | 'reset' | 'runningCommands'>
}

/**
 * The chat a window's request names: `{ chat }` with hermes's id of the chat, or null for the Profile's shell.
 * Anything else (a `key`, another field, an empty or overlong id) is no request.
 */
export function hpcViewChatOf(input: unknown): { chat: null | string } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null
  }

  const names = Object.keys(input)
  const { chat } = input as { chat?: unknown }

  if (names.length !== 1 || names[0] !== 'chat') {
    return null
  }

  if (chat === null) {
    return { chat: null }
  }

  return typeof chat === 'string' && chat !== '' && chat.length <= MAX_CHAT_LENGTH ? { chat } : null
}

const BAD_REQUEST = { failure: 'bad_request', ok: false } as const

export class HpcViewSessions {
  /** The node that answered on the connection that is up. A new connection may reach another node. */
  private node: { client: Client; name: Promise<null | string> } | null = null
  private readonly listeners = new Set<() => void>()
  private readonly unfollow: (() => void)[]

  constructor(private readonly options: HpcViewSessionsOptions) {
    const changed = () => {
      for (const listener of this.listeners) {
        listener()
      }
    }

    this.unfollow = [options.sessions.onViewChange(changed), options.shell.onChange(changed)]
  }

  /** Tell `listener` when the list changed (a session, a dialog or a command). Returns the removal. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Stop following the sessions and the shell (tests). */
  close(): void {
    for (const off of this.unfollow.splice(0)) {
      off()
    }

    this.listeners.clear()
  }

  /** The list as it is now. It never signs in: not connected, `node` is null. */
  async list(): Promise<HpcViewSession[]> {
    const node = await this.loginNode()
    const running = this.options.shell.runningCommands()

    const commandOf = (key: string): HpcViewCommand | null => {
      const command = running.find(entry => entry.key === key)

      return command ? { startedAt: command.startedAt, text: command.text.slice(0, HPC_VIEW_COMMAND_CHARS) } : null
    }

    const views = this.options.sessions.view()

    const list: HpcViewSession[] = views.map(view => ({
      chat: view.chat,
      command: commandOf(view.key),
      dialogOpen: view.dialogOpen,
      environment: view.environment,
      node,
      values: view.values
    }))

    // A command of a chat that has no session any more (it ended while the command ran): listed while main knows
    // whose it is.
    for (const command of running) {
      if (command.chat !== undefined && !views.some(view => view.key === command.key)) {
        list.push({
          chat: command.chat,
          command: commandOf(command.key),
          dialogOpen: false,
          environment: null,
          node,
          values: null
        })
      }
    }

    return list
  }

  /** The user stops the command a chat is running. */
  interrupt(input: unknown): HpcViewSessionActionResult {
    const request = hpcViewChatOf(input)

    if (!request) {
      return BAD_REQUEST
    }

    return this.options.shell.interruptByUser(this.keyOf(request.chat))
      ? { ok: true }
      : { failure: 'no_command', ok: false }
  }

  /** The user ends a chat's session: no session, no running command, and no state of its shell on the cluster. */
  async end(input: unknown): Promise<HpcViewSessionEndResult> {
    const request = hpcViewChatOf(input)

    if (!request) {
      return BAD_REQUEST
    }

    const key = this.keyOf(request.chat)

    // First, so nothing of the chat's starts while its command is being stopped.
    if (!this.options.sessions.end(key)) {
      return { failure: 'no_session', ok: false }
    }

    this.options.shell.interruptByUser(key)
    await this.options.shell.idle(key)

    // Main signs in with what it holds and never asks from here. Not connected, the state stays on the cluster
    // until a session is next accepted for the chat, which starts its shell afresh.
    const failure = await this.options.cluster.signInQuietly()
    const client = this.options.cluster.client

    if (failure || !client) {
      return { ok: true, shellReset: false }
    }

    return { ok: true, shellReset: (await this.options.shell.reset(client, key, { own: true })) === 'ok' }
  }

  /** The user asks to change a chat's session: the dialog opens with its values. */
  edit(input: unknown): HpcViewSessionActionResult {
    const request = hpcViewChatOf(input)

    return request ? this.options.sessions.edit(this.keyOf(request.chat)) : BAD_REQUEST
  }

  private keyOf(chat: null | string): string {
    return hpcChatKey(this.options.athenaDir, chat)
  }

  private loginNode(): Promise<null | string> {
    const client = this.options.cluster.client

    if (!client) {
      this.node = null

      return Promise.resolve(null)
    }

    if (this.node?.client !== client) {
      const asked = { client, name: askLoginNode(client, this.options.nodeTimeoutMs ?? NODE_TIMEOUT_MS) }

      this.node = asked
      // A node that gave no name is asked again with the next list.
      void asked.name.then(name => {
        if (name === null && this.node === asked) {
          this.node = null
        }
      })
    }

    return this.node.name
  }
}
