// Athena HPC cluster (F19 slice 16): the `status` operation of the local socket (hpc-socket.ts), which is what the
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

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcCluster } from './hpc-cluster'
import type { HpcTestFailure } from './hpc-cluster-types'
import { hpcExec, shellQuote } from './hpc-exec'
import type { HpcSocketOp } from './hpc-socket-types'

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

/** The `result` of a `status` request. */
export type HpcStatusResult =
  | ({
      configured: true
      connected: false
      status: Exclude<HpcStatusWord, 'connected' | 'not_configured'>
    } & HpcStatusSettings)
  | ({
      configured: true
      connected: true
      /** The node that answered (`hostname` there); null when it did not say. */
      login_node: null | string
      status: 'connected'
    } & HpcStatusSettings)
  | { configured: false; connected: false; status: 'not_configured' }

export interface HpcStatusOptions {
  /** How long `hostname` may take on the login node. */
  commandTimeoutMs?: number
  /** The whole request: the sign-in (hpc-cluster.ts `signInTimeoutMs`) and `hostname`, with room. */
  deadlineMs?: number
}

const COMMAND_TIMEOUT_MS = 10_000
const DEADLINE_MS = 40_000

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
async function askLoginNode(client: Client, timeoutMs: number): Promise<null | string> {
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
    run: async (): Promise<HpcStatusResult> => {
      const failure = await cluster.signInQuietly()

      if (failure === 'not_configured') {
        return { configured: false, connected: false, status: 'not_configured' }
      }

      const { host, settings } = cluster.state()

      const saved: HpcStatusSettings = {
        account: settings.account,
        host,
        partition: settings.partition,
        project_folder: settings.projectFolder,
        username: settings.username
      }

      const client = cluster.client

      if (failure || !client) {
        return { ...saved, configured: true, connected: false, status: statusOf(failure ?? 'unreachable') }
      }

      return { ...saved, configured: true, connected: true, login_node: await loginNode(client), status: 'connected' }
    }
  }
}
