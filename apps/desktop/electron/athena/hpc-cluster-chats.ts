// Athena HPC cluster (F26 slice 16): the chats that used the cluster.
//
// A chat becomes a *cluster chat* when main first admits one of its HPC requests that reaches the cluster: any of
// the agent's operations except the two the plugin's hook asks about a command or a job (`ask_first`,
// `cancel_ask`), the plugin's refusal notice (`model_refused`), and `status` while main is not signed in (it then
// says only that the cluster is not connected). What the agent read there may be in the chat from then on, so the
// chat stays on models allowed to use the HPC cluster (athena `client/athena_hpc/src/athena_hpc/cluster_chats.py`,
// the plugin's half; the window's picker, hpc-model-dialog.tsx).
//
// The mark is kept in `$HERMES_HOME/athena/hpc-cluster-chats.json` (0600, written atomically), so it outlives the app
// and the backend. The chat's id is not written (as F20 keeps it out of every file): its key is, a hash of it
// (`hpcClusterChatKey`, which the plugin computes the same way):
//
//   {"version": 1, "chats": ["<32 hex: sha256 of 'athena-hpc-cluster-chat:' and hermes's session id>", …]}
//
// It is never removed by time. Deleting the chat removes it: the plugin tells main (`forget_chat`, from hermes's
// `on_session_delete`). The file holds chat keys only, at most `MAX_CLUSTER_CHATS` (the oldest drop first). The agent
// cannot write it: the guard refuses writes into the Profile's `athena` folder.

import { createHash } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const HPC_CLUSTER_CHATS_FILE = 'hpc-cluster-chats.json'
export const MAX_CLUSTER_CHATS = 10_000

/** The operations whose admission does not make a chat a cluster chat. */
const NOT_THE_CLUSTER = new Set(['ask_first', 'cancel_ask', 'forget_chat', 'model_refused'])

/** A chat id as hermes gives one: a short word. */
const chatId = (value: unknown): null | string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null

/** What the file keeps of a chat: a hash of its id (athena's `cluster_chat_key`). */
export const hpcClusterChatKey = (chat: string): string =>
  createHash('sha256').update(`athena-hpc-cluster-chat:${chat}`).digest('hex').slice(0, 32)

const KEY = /^[0-9a-f]{32}$/

export class HpcClusterChats {
  private chats: string[] | null = null

  constructor(private readonly athenaDir: string) {}

  get file(): string {
    return path.join(this.athenaDir, HPC_CLUSTER_CHATS_FILE)
  }

  /** The keys of the cluster chats, oldest first. */
  list(): readonly string[] {
    if (this.chats === null) {
      this.chats = this.read()
    }

    return this.chats
  }

  has(chat: null | string): boolean {
    const id = chatId(chat)

    return id !== null && this.list().includes(hpcClusterChatKey(id))
  }

  /** Which of `chats` (hermes's ids) are cluster chats. */
  which(chats: unknown): string[] {
    return Array.isArray(chats) ? chats.filter((chat): chat is string => this.has(chatId(chat))) : []
  }

  /** Mark `chat` (once). True when it was not marked before. */
  mark(chat: unknown): boolean {
    const id = chatId(chat)

    if (!id || this.has(id)) {
      return false
    }

    this.write([...this.list(), hpcClusterChatKey(id)].slice(-MAX_CLUSTER_CHATS))

    return true
  }

  /** Remove `chat`'s mark (the chat was deleted). True when it had one. */
  forget(chat: unknown): boolean {
    const id = chatId(chat)

    if (!id || !this.has(id)) {
      return false
    }

    const key = hpcClusterChatKey(id)

    this.write(this.list().filter(candidate => candidate !== key))

    return true
  }

  /**
   * Whether an admitted request makes its chat a cluster chat: an operation that reaches the cluster, with a chat.
   * `signedIn`: whether main is signed in to the cluster now (a `status` before that reads nothing of it).
   */
  static reachesCluster(op: string, signedIn: boolean): boolean {
    return !NOT_THE_CLUSTER.has(op) && (op !== 'status' || signedIn)
  }

  private read(): string[] {
    try {
      const data: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      const listed = data && typeof data === 'object' ? (data as { chats?: unknown }).chats : null

      return Array.isArray(listed)
        ? listed.filter((key): key is string => typeof key === 'string' && KEY.test(key))
        : []
    } catch {
      return []
    }
  }

  private write(chats: string[]): void {
    const tmp = `${this.file}.tmp`

    writeFileSync(tmp, `${JSON.stringify({ chats, version: 1 })}\n`, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.file)
    this.chats = chats
  }
}
