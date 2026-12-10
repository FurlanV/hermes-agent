// F23 slice 06: the cluster's wall-time tiers, read once per connection and told by `hpc_status` while row F23 is on.
// - What a tier is (hpc-tier-types.ts): the QoSes a wall time chooses, by name, with the numbers `sacctmgr` gives;
//   every other QoS is left out, and so is a tier the read does not give whole.
// - End to end over main's socket, on the stand-in cluster (hpc-facts.test-helper.ts): the tiers its `sacctmgr`
//   gives; one read per connection, not per call, in a plain shell; a read that fails or is slow costs `hpc_status`
//   nothing but the tiers. Row F23 off is in hpc-facts.test.ts.
import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { factsNode, installFacts, PARTITIONS, partitions, QOS, qos, sacctmgrCalls } from './hpc-facts.test-helper'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
import { hpcStatusOp } from './hpc-status'
import { HPC_WALL_TIME_TIERS, hpcDefaultPartitionOf, hpcTiersOf, hpcTiersWire } from './hpc-tier-types'
import { HpcTierReader } from './hpc-tiers'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'

describe('the tiers in what sacctmgr lists', () => {
  test('only the QoSes a wall time chooses, the shortest first, with the numbers as listed', () => {
    expect(hpcTiersOf(QOS)).toEqual([
      { maxRunning: 120, maxSeconds: 4 * 3600, maxSubmitted: 900, name: 'short' },
      { maxRunning: 80, maxSeconds: 2 * 86_400, maxSubmitted: 600, name: 'medium' },
      { maxRunning: 60, maxSeconds: 4 * 86_400, maxSubmitted: 400, name: 'long' },
      { maxRunning: 7, maxSeconds: 12 * 86_400, maxSubmitted: 35, name: 'extralong' }
    ])
    expect(HPC_WALL_TIME_TIERS).toEqual(['short', 'medium', 'long', 'extralong'])
  })

  test('a QoS no wall time chooses is never a tier, whatever its numbers', () => {
    const others = ['normal|||', 'gen_gpu_q|5-00:00:00|4|20', 'gen_bigmem_q|5-00:00:00|3|9', 'interactive|08:00:00|2|8']
    const more = ['interactive_gpu|08:00:00|1|2', 'priority_lab|30-00:00:00|9|99', 'tcag_q|20-00:00:00|9|99']

    expect(hpcTiersOf([...others, ...more, 'reserved_gpu_q|1-00:00:00|1|1', 'dragenv4||5|10'])).toEqual([])
  })

  test('a tier the list leaves out, or gives no longest time, is not among them', () => {
    expect(hpcTiersOf(['short|04:00:00|120|900', 'medium||80|600', 'long|UNLIMITED|60|400']).map(t => t.name)).toEqual([
      'short'
    ])
    expect(hpcTiersOf(['long|4-00:00:00|60|400', 'short|04:00:00|120|900']).map(t => t.name)).toEqual(['short', 'long'])
  })

  test('an empty limit is none; a line that cannot be read is left out', () => {
    expect(hpcTiersOf(['short|04:00:00||'])).toEqual([
      { maxRunning: null, maxSeconds: 4 * 3600, maxSubmitted: null, name: 'short' }
    ])
    expect(hpcTiersOf(['short|04:00:00|lots|900', 'medium|2-00:00:00|80|600|extra'])).toEqual([])
    // `sacctmgr -p` ends each line with one more `|`, and a second line of a name is not taken.
    expect(hpcTiersOf(['short|04:00:00|120|900|', 'short|09:00:00|1|1'])).toEqual([
      { maxRunning: 120, maxSeconds: 4 * 3600, maxSubmitted: 900, name: 'short' }
    ])
  })

  test('the default partition is the one sinfo marks', () => {
    expect(hpcDefaultPartitionOf(PARTITIONS)).toBe('main')
    expect(hpcDefaultPartitionOf(['gpu_part', 'other'])).toBeNull()
    expect(hpcDefaultPartitionOf([])).toBeNull()
  })

  test('the agent is told each tier`s longest time as hpc_submit takes a time', () => {
    expect(hpcTiersWire(hpcTiersOf(QOS))).toEqual([
      { max_running_per_user: 120, max_submitted_per_user: 900, max_time: '04:00:00', name: 'short' },
      { max_running_per_user: 80, max_submitted_per_user: 600, max_time: '2-00:00:00', name: 'medium' },
      { max_running_per_user: 60, max_submitted_per_user: 400, max_time: '4-00:00:00', name: 'long' },
      { max_running_per_user: 7, max_submitted_per_user: 35, max_time: '12-00:00:00', name: 'extralong' }
    ])
  })
})

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** A stand-in cluster with this QoS list, and main with row F23 on (its build default). */
async function cluster(list: readonly string[] = QOS) {
  const h = await factsNode()

  open.push(h)
  qos(h, list)
  partitions(h, PARTITIONS)

  const main = await installFacts(h)

  closers.push(main.close)

  return { h, main }
}

const STAND_IN_TIERS = hpcTiersWire(hpcTiersOf(QOS))

describe.skipIf(!posix)('hpc_status while connected, with row F23 on', () => {
  test('reports the tiers the cluster`s sacctmgr gives, and nothing of the other QoSes', async () => {
    const { main } = await cluster()
    const answer = await main.status()

    expect(answer).toMatchObject({ connected: true, status: 'connected', tiers: STAND_IN_TIERS })
    expect(Object.keys(answer).at(-1)).toBe('tiers')

    for (const other of ['normal', 'gen_gpu_q', 'interactive', 'priority_lab']) {
      expect(JSON.stringify(answer)).not.toContain(other)
    }
  })

  test('reads once per connection, in a plain shell, and reads again on the next connection', async () => {
    const { h, main } = await cluster()

    for (let i = 0; i < 3; i++) {
      expect((await main.status()).tiers).toEqual(STAND_IN_TIERS)
    }

    expect(sacctmgrCalls(h)).toEqual(['-nP show qos format=name,maxwall,maxjobspu,maxsubmitpu'])

    const reads = h.node.commands.filter(command => command.includes('sacctmgr'))

    expect(reads).toHaveLength(1)
    // No login shell of its own: on the cluster one costs seconds, the read a fraction of one.
    expect(reads[0]).toMatch(/^sh -c '/)
    expect(reads[0]).not.toMatch(/bash -l|sh -l|--login/)

    // The cluster changed its limits: the connection that is up keeps what it read; the next one reads them again.
    qos(h, ['short|03:00:00|11|22', 'medium|1-12:00:00|9|18', 'normal|||'])
    expect((await main.status()).tiers).toEqual(STAND_IN_TIERS)
    h.node.drop()
    await vi.waitFor(
      async () =>
        expect((await main.status()).tiers).toEqual([
          { max_running_per_user: 11, max_submitted_per_user: 22, max_time: '03:00:00', name: 'short' },
          { max_running_per_user: 9, max_submitted_per_user: 18, max_time: '1-12:00:00', name: 'medium' }
        ]),
      { timeout: 10_000 }
    )
    expect(sacctmgrCalls(h)).toHaveLength(2)
  })

  test('a read that fails leaves the tiers out, with no error, and is not sent again on that connection', async () => {
    const { h, main } = await cluster()

    h.node.commands.length = 0
    writeFile(h, 'qos.fail', '')

    for (let i = 0; i < 2; i++) {
      const answer = await main.status()

      expect(answer).toMatchObject({ connected: true, login_node: expect.any(String), status: 'connected' })
      expect(answer).not.toHaveProperty('tiers')
      expect(answer).not.toHaveProperty('error')
    }

    expect(sacctmgrCalls(h)).toHaveLength(1)
  })

  test('a cluster that lists no tier: none are told', async () => {
    const { main } = await cluster(['normal|||', 'gen_gpu_q|5-00:00:00|4|20'])

    expect(await main.status()).not.toHaveProperty('tiers')
  })

  test('a slow read: hpc_status answers in its usual time, without the tiers', async () => {
    const { h, main } = await cluster()

    writeFile(h, 'qos.sleep', '8')

    const started = Date.now()
    const answer = await main.status()
    const took = Date.now() - started

    expect(answer).toMatchObject({ connected: true, status: 'connected' })
    expect(answer).not.toHaveProperty('tiers')
    // It waited at most its little while for the read, beside `hostname`: never for the read's own time limit.
    expect(took).toBeLessThan(4000)
    expect(sacctmgrCalls(h)).toHaveLength(1)
  })
})

describe('the reader', () => {
  test('with row F23 off it sends nothing and knows nothing', async () => {
    const exec = vi.fn()
    const reader = new HpcTierReader({ on: () => false })

    expect(await reader.within({ exec } as never, 1000)).toBeNull()
    expect(exec).not.toHaveBeenCalled()
  })

  test('hpc_status whose tiers are not known is as with no reader, as before F23', async () => {
    const cluster = {
      client: {} as never,
      signInQuietly: async () => null,
      state: () => ({
        host: 'login.example',
        settings: { account: null, partition: null, projectFolder: '/p', username: 'u' }
      })
    }

    const tiers = { within: vi.fn(async () => null) }
    const op = hpcStatusOp(cluster as never, { commandTimeoutMs: 10 })

    // The login node is asked on a client that cannot run anything: it answers null, as when it did not say.
    const before = await op.run({}, { signal: new AbortController().signal })

    const unknown = await hpcStatusOp(cluster as never, { commandTimeoutMs: 10, tiers }).run(
      {},
      { signal: new AbortController().signal }
    )

    expect(JSON.stringify(unknown)).toBe(JSON.stringify(before))
    expect(tiers.within).toHaveBeenCalledTimes(1)
  })
})

/** A file in the user's home on the stand-in node. */
function writeFile(h: ShellHarness, name: string, text: string): void {
  writeFileSync(path.join(h.clusterHome, name), text)
}
