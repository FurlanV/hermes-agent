// F23 slice 07: a job's dialog gets the cluster's wall-time tiers and default partition, read on this connection
// (hpc-tiers.ts), so it can say which tier the wall time falls in. Only for a job script, only while row F23 is on
// (the build default here) and only when they are known: a read that failed or is slow costs the dialog nothing but
// the line, and it is the same read `hpc_status` uses, once per connection. Row F23 off is in hpc-facts.test.ts; the
// line itself is the renderer's (src/athena/managed/hpc-job-dialog.test.tsx).
// Main is installed as main installs it, over the stand-in cluster of hpc-facts.test-helper.ts.
import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import {
  factsNode,
  installFacts,
  jobScript,
  PARTITIONS,
  partitions,
  QOS,
  qos,
  sacctmgrCalls,
  sbatchCalls
} from './hpc-facts.test-helper'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
import { hpcTiersOf } from './hpc-tier-types'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'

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

const RESOURCES = { cpus_per_task: 4, memory: '16G', time: '2:00:00' }

/** A node with the stand-in QoS list and partitions, and main with a window and a session accepted for chat-1. */
async function setUp() {
  const h = await factsNode()

  open.push(h)
  qos(h, QOS)
  partitions(h, PARTITIONS)

  const main = await installFacts(h, { window: true })

  closers.push(main.close)
  await main.accept()
  jobScript(h)

  return { h, main }
}

/** Propose the job, wait for its dialog, decline it; answers what the dialog was sent and how long it took to open. */
async function proposed(main: Awaited<ReturnType<typeof setUp>>['main'], args: Record<string, unknown> = {}) {
  const started = Date.now()
  const asked = main.submit({ script: 'job.sh', ...RESOURCES, ...args })
  const shown = await main.waitForJob()
  const took = Date.now() - started

  expect(main.answerJob({ action: 'decline', id: shown.id })).toEqual({ ok: true })
  expect(await asked).toEqual({ status: 'declined' })

  return { shown, took }
}

describe.skipIf(!posix)('the wall-time tiers in the job dialog (F23 slice 07)', () => {
  test('the dialog of a job script gets the tiers and the default partition the cluster gave', async () => {
    const { main } = await setUp()
    const { shown } = await proposed(main)

    expect(shown.tiers).toEqual({ defaultPartition: 'main', tiers: hpcTiersOf(QOS) })
    expect(shown.tiers?.tiers.map(tier => tier.name)).toEqual(['short', 'medium', 'long', 'extralong'])
  })

  test('the same read as hpc_status: once per connection', async () => {
    const { h, main } = await setUp()

    expect((await main.status()).tiers).toBeDefined()
    expect((await proposed(main)).shown.tiers).toBeDefined()
    expect((await proposed(main, { partition: 'gpu_part' })).shown.tiers).toBeDefined()
    expect(sacctmgrCalls(h)).toHaveLength(1)
    expect(h.node.commands.filter(command => command.includes('sacctmgr'))).toHaveLength(1)
  })

  test('a read that fails: the dialog opens without them, and the job is as before', async () => {
    const { h, main } = await setUp()

    writeFileSync(path.join(h.clusterHome, 'qos.fail'), '')

    const { shown } = await proposed(main)

    expect(shown).not.toHaveProperty('tiers')
    expect(sacctmgrCalls(h)).toHaveLength(1)
    // The dry run went as before: the tiers are not a value of the job.
    expect(sbatchCalls(h)).toHaveLength(1)
  })

  test('a slow read: the dialog opens without waiting for it, and without them', async () => {
    const { h, main } = await setUp()

    writeFileSync(path.join(h.clusterHome, 'qos.sleep'), '8')

    const { shown, took } = await proposed(main)

    expect(shown).not.toHaveProperty('tiers')
    expect(took).toBeLessThan(5000)
  })

  test('a workflow run gets no tiers, and starts no read', async () => {
    const { h, main } = await setUp()
    const asked = main.submit({ command: 'snakemake --profile slurm -j 20', max_jobs: 20, ...RESOURCES })
    const shown = await main.waitForJob()

    expect(shown.workflow).not.toBeNull()
    expect(shown).not.toHaveProperty('tiers')
    expect(main.answerJob({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
    expect(sacctmgrCalls(h)).toEqual([])
  })
})
