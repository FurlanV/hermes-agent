// Athena HPC cluster facts (F23 slice 06): main reads the cluster's wall-time tiers once per connection
// (hpc-tier-types.ts says what a tier is).
//
// - One command, as its own `exec` on the connection that is up: `sacctmgr -nP show qos
//   format=name,maxwall,maxjobspu,maxsubmitpu` for the tiers' numbers, then `sinfo -h -o %P` for the default partition
//   (marked `*`), where the tiers hold. A plain `sh`, no login shell: on the cluster both are on the path without one,
//   and a login shell costs some 4 s where the read takes 0.2 to 0.4 s (the cluster check of 2026-12-10).
// - Once per connection: the first that asks starts it, and every later ask of that connection gets its outcome. A
//   new connection (another `Client`, which may be another login node) reads again. A read that failed, ran out of
//   time or named no tier is "not known" for the rest of that connection: it is not sent again.
// - Who asks: `hpc_status` (hpc-status.ts), and later the job dialog. Each waits only a little for a read under way,
//   and goes on without the tiers when it has not ended: nothing waits for the cluster's answer. The sign-in, the
//   connection test and the connection itself are not touched: nothing is read for a user who never uses the agent's
//   tools.
// - Only while row F23 is on (`on`, asked at each ask): with it off nothing is sent, and nothing is known.
// - Each answer line starts with a mark made for this read, so what the shell's profile prints is not taken as one.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { hpcExec, shellQuote } from './hpc-exec'
import { type HpcClusterTiers, hpcDefaultPartitionOf, hpcTiersOf } from './hpc-tier-types'

export interface HpcTierReaderOptions {
  /** Whether row F23 is on now (`hpcFactsOn`). Off: nothing is read. */
  on: () => boolean
  /** How long the read may take on the login node. Past it, the tiers are not known on that connection. */
  timeoutMs?: number
}

/** Short: the read takes well under a second on the cluster. */
const TIMEOUT_MS = 5000

/** The lines of an output that carry this read's mark and this word (`<mark>:<word>:<line>`), without them. */
function marked(stdout: string, mark: string, word: string): string[] {
  const start = `${mark}:${word}:`

  return stdout
    .split('\n')
    .filter(line => line.startsWith(start))
    .map(line => line.slice(start.length))
}

/** The command line of one read, with its mark. */
export function hpcTiersCommand(mark: string): string {
  const script = [
    `q=$(sacctmgr -nP show qos format=name,maxwall,maxjobspu,maxsubmitpu 2>/dev/null) || exit 0`,
    `printf '%s\\n' "$q" | sed 's/^/${mark}:qos:/'`,
    // The list ended: a read cut off in `sinfo` still has all of it.
    `echo ${mark}:qos-end:`,
    `p=$(sinfo -h -o %P 2>/dev/null) && printf '%s\\n' "$p" | sed 's/^/${mark}:partition:/'`,
    'exit 0'
  ].join('\n')

  return `sh -c ${shellQuote(script)}`
}

/** One read on this connection: the tiers and the default partition, or null when they are not known. */
export async function readHpcTiers(client: Client, timeoutMs: number): Promise<HpcClusterTiers | null> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  try {
    const result = await hpcExec(client, hpcTiersCommand(mark), { timeoutMs })

    if (marked(result.stdout, mark, 'qos-end').length === 0) {
      return null
    }

    const tiers = hpcTiersOf(marked(result.stdout, mark, 'qos'))

    return tiers.length > 0
      ? { defaultPartition: hpcDefaultPartitionOf(marked(result.stdout, mark, 'partition')), tiers }
      : null
  } catch {
    // The command could not be started: the connection went. The next one reads again.
    return null
  }
}

/** Resolves with null after `ms`; the timer does not keep the app alive. */
const after = (ms: number): Promise<null> =>
  new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms)

    timer.unref?.()
  })

/** The wall-time tiers of the connection that is up, read once for it. */
export class HpcTierReader {
  /** The read of the latest connection: one at a time, since main holds one connection to the cluster. */
  private current: { client: Client; read: Promise<HpcClusterTiers | null> } | null = null

  constructor(private readonly options: HpcTierReaderOptions) {}

  /**
   * The tiers of this connection: started here if nothing asked on it before, and waited for at most `waitMs`. Null
   * when they are not known (yet, or on this connection), and at once with row F23 off, which sends nothing.
   */
  async within(client: Client, waitMs: number): Promise<HpcClusterTiers | null> {
    if (!this.options.on()) {
      return null
    }

    if (this.current?.client !== client) {
      this.current = { client, read: readHpcTiers(client, this.options.timeoutMs ?? TIMEOUT_MS) }
    }

    return Promise.race([this.current.read, after(waitMs)])
  }
}
