// Athena HPC cluster (F19 slices 16 and 19): the `status` operation of the local socket (hpc-socket.ts), which is what the
// agent's `hpc_status` tool reports: whether the cluster is set up, whether main is signed in to it, as whom, and
// which login node answered.
//
// - Not signed in, main tries by itself first, with what it already holds (`HpcCluster.signInQuietly`: a configured
//   key, the password in memory, one saved on this computer). The user is never asked from here: no dialog opens,
//   and with nothing held the answer is `not_signed_in`, which the plugin turns into "open Settings › HPC cluster
//   and press Test connection". After a sign-in that worked the cluster stays signed in, as after a test.
// - The login node's own name is asked once per connection (`hostname`) and kept until the connection goes: the
//   login host of the config is one name for several nodes.
// - The answer carries the settings and the names, which are not secrets. It never carries what was signed in with.
// - While the cluster is configured the answer also says where the asking chat stands with its session (slice 19,
//   hpc-agent-session.ts): the session the user accepted, or that there is none, and whether a proposed one is
//   waiting in the Athena window. This needs no connection. The chat is named as for `run` (`chat`).
// - While connected and row F23 is on (F23 slice 06), the answer also carries the cluster's wall-time tiers, read once
//   per connection (hpc-tiers.ts). The first status of a connection starts the read beside `hostname` and waits for it
//   a little (`tiersWaitMs`); a read that failed or has not ended leaves them out, and is no error. With the row off
//   nothing is read and the answer is as before.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcSessionReport } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import type { HpcTestFailure } from './hpc-cluster-types'
import { hpcExec, shellQuote } from './hpc-exec'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { hpcTiersWire, type HpcTierWire } from './hpc-tier-types'
import type { HpcTierReader } from './hpc-tiers'

/**
 * Where the cluster stands, as a stable word:
 * - `not_configured`: the settings form was never saved;
 * - `not_signed_in`: main holds nothing the login host takes (nothing at all, a refused password or key, a second
 *   factor): the user signs in from the settings form;
 * - `host_key_unknown`: this build pins no key for the login host, so it was not contacted. Trying again cannot help;
 * - `host_key_mismatch`: the login host answered with another key, so nothing was sent to it;
 * - `unreachable`: the login host did not answer (off the network, or the sign-in ran out of time);
 * - `connected`.
 */
export type HpcStatusWord =
  'connected' | 'host_key_mismatch' | 'host_key_unknown' | 'not_configured' | 'not_signed_in' | 'unreachable'

/** What the form holds, in the answer's own names. Present whenever the cluster is configured. */
export type HpcStatusSettings = {
  account: null | string
  /** The login host the signed client config names. */
  host: string
  partition: null | string
  project_folder: null | string
  username: null | string
}

/** The `result` of a `status` request. The chat's session is there when main was given the sessions to ask. */
export type HpcStatusResult =
  | ({
      configured: true
      connected: false
      status: Exclude<HpcStatusWord, 'connected' | 'not_configured'>
    } & HpcStatusSettings &
      Partial<HpcSessionReport>)
  | ({
      configured: true
      connected: true
      /** The node that answered (`hostname` there); null when it did not say. */
      login_node: null | string
      status: 'connected'
      /** The cluster's wall-time tiers, the shortest first (F23 slice 06): only while row F23 is on and they are known. */
      tiers?: HpcTierWire[]
    } & HpcStatusSettings &
      Partial<HpcSessionReport>)
  | { configured: false; connected: false; status: 'not_configured' }

export interface HpcStatusOptions {
  /** How long `hostname` may take on the login node. */
  commandTimeoutMs?: number
  /** The whole request: the sign-in (hpc-cluster.ts `signInTimeoutMs`) and `hostname`, with room. */
  deadlineMs?: number
  /** What to say of the asking chat's session (`HpcAgentSessions.report`). */
  session?: (chat: null | string) => HpcSessionReport
  /** The cluster's wall-time tiers (F23 slice 06): the reader asks row F23 itself. Without it, none are told. */
  tiers?: Pick<HpcTierReader, 'within'>
  /** How long a status waits for a read of the tiers that has not ended. */
  tiersWaitMs?: number
}

const MAX_CHAT_LENGTH = 256

/** The chat a request names; null when it names none. */
function chatOf(args: Record<string, unknown>): null | string {
  const chat = args.chat ?? null

  if (typeof chat !== 'string') {
    if (chat !== null) {
      throw new HpcSocketError('bad_request')
    }

    return null
  }

  if (chat.length > MAX_CHAT_LENGTH) {
    throw new HpcSocketError('bad_request')
  }

  return chat === '' ? null : chat
}

const COMMAND_TIMEOUT_MS = 10_000
const DEADLINE_MS = 40_000
/** About as long as the read takes on the cluster, with room; it runs beside `hostname`, so most of it is not felt. */
const TIERS_WAIT_MS = 1000

/** A host name as a node reports its own: nothing else is passed on to the agent. */
const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/

/** Why the cluster is not signed in, in the words the agent's tools are answered with. */
export function statusOf(failure: HpcTestFailure): Exclude<HpcStatusWord, 'connected' | 'not_configured'> {
  switch (failure) {
    case 'host_key_mismatch':

    case 'host_key_unknown':
      return failure

    case 'ssh_unavailable':

    case 'unreachable':
      return 'unreachable'

    default:
      return 'not_signed_in'
  }
}

/** The name the login node gives itself, or null when it did not answer with one. */
export async function askLoginNode(client: Client, timeoutMs: number): Promise<null | string> {
  // The answer line carries a mark made for this run: what the login shell's profile prints is not read as one.
  const mark = `athena-${randomBytes(8).toString('hex')}`

  try {
    const result = await hpcExec(client, `sh -c ${shellQuote(`echo "${mark}:$(hostname)"`)}`, { timeoutMs })

    const name = result.stdout
      .split('\n')
      .map(line => line.trim())
      .find(line => line.startsWith(`${mark}:`))
      ?.slice(mark.length + 1)

    return name && NODE_NAME.test(name) ? name : null
  } catch {
    // The connection went under the command: the next request finds that out.
    return null
  }
}

export function hpcStatusOp(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly' | 'state'>,
  options: HpcStatusOptions = {}
): HpcSocketOp {
  /** The node that answered on the connection that is up. A new connection may reach another node. */
  let known: { client: Client; name: string } | null = null

  const loginNode = async (client: Client): Promise<null | string> => {
    if (known?.client !== client) {
      const name = await askLoginNode(client, options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS)

      known = name ? { client, name } : null
    }

    return known?.name ?? null
  }

  return {
    deadlineMs: options.deadlineMs ?? DEADLINE_MS,
    run: async (args): Promise<HpcStatusResult> => {
      const chat = chatOf(args)
      const failure = await cluster.signInQuietly()

      if (failure === 'not_configured') {
        return { configured: false, connected: false, status: 'not_configured' }
      }

      const { host, settings } = cluster.state()

      const saved: HpcStatusSettings & Partial<HpcSessionReport> = {
        account: settings.account,
        host,
        partition: settings.partition,
        project_folder: settings.projectFolder,
        username: settings.username,
        ...options.session?.(chat)
      }

      const client = cluster.client

      if (failure || !client) {
        return { ...saved, configured: true, connected: false, status: statusOf(failure ?? 'unreachable') }
      }

      const [node, known] = await Promise.all([
        loginNode(client),
        options.tiers?.within(client, options.tiersWaitMs ?? TIERS_WAIT_MS) ?? null
      ])

      return {
        ...saved,
        configured: true,
        connected: true,
        login_node: node,
        status: 'connected',
        ...(known ? { tiers: hpcTiersWire(known.tiers) } : {})
      }
    }
  }
}
