// F23: whether the cluster facts are on (`hpcFactsOn`), and what the Desktop does with row F23 off.
// - Slice 01: on in the Athena build by default; off by its own flag, with row F19 off whatever F23 says, and in a
//   stock build.
// - With row F23 off, what the row gates is as before F23. Each slice that puts something behind the row adds its
//   case to the last `describe`. Slice 08: the HPC page's list and `hpc_jobs` give a waiting job no sentence, and
//   are what main answered without the sentences, on the stand-in cluster (hpc-facts.test-helper.ts).
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import type { ClientConfigSnapshot } from './client-config-types'
import { HPC_FACTS_FEATURE, hpcFactsOn } from './hpc-facts'
import { factsNode, installFacts, QUEUE, queue } from './hpc-facts.test-helper'
import { hpcJobsOp } from './hpc-job-list'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
import { HpcViewJobs } from './hpc-view'
import type { HpcViewJobsResult } from './hpc-view-types'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'

type Snapshot = Pick<ClientConfigSnapshot, 'config' | 'variant'>

const athena = (features?: Record<string, string>): Snapshot =>
  ({ config: features ? { features } : {}, variant: 'athena' }) as Snapshot

describe('hpcFactsOn: the Athena build with rows F19 and F23 on', () => {
  test('on by default', () => {
    expect(hpcFactsOn(athena())).toBe(true)
    expect(hpcFactsOn(athena({ F23: 'on' }))).toBe(true)
  })

  test('off by its own flag', () => {
    expect(hpcFactsOn(athena({ [HPC_FACTS_FEATURE]: 'off' }))).toBe(false)
  })

  test('cannot be on while row F19 is off', () => {
    expect(hpcFactsOn(athena({ F19: 'off' }))).toBe(false)
    expect(hpcFactsOn(athena({ F19: 'off', F23: 'on' }))).toBe(false)
  })

  test('off with no config, and in a stock build', () => {
    expect(hpcFactsOn(null)).toBe(false)
    expect(hpcFactsOn({ ...athena(), variant: 'stock' } as Snapshot)).toBe(false)
  })

  test('row F20 does not decide it', () => {
    expect(hpcFactsOn(athena({ F20: 'off' }))).toBe(true)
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

/** A list without the time it was read, which differs between two reads. */
const untimed = (result: HpcViewJobsResult) => {
  if ('failure' in result) {
    throw new Error(`no list: ${result.failure}`)
  }

  const { at: _at, ...rest } = result

  return rest
}

describe('with row F23 off, what it gates is as before', () => {
  test('nothing asks the row as on', () => {
    expect(hpcFactsOn(athena({ F23: 'off' }))).toBe(false)
    expect(hpcFactsOn(athena({ F19: 'on', F20: 'on', F23: 'off' }))).toBe(false)
  })

  // Slice 08: the sentences on waiting jobs.
  test.skipIf(!posix)('the HPC page`s list and `hpc_jobs` give no sentence, byte for byte as before', async () => {
    const h = await factsNode()

    open.push(h)
    queue(h, QUEUE)

    const main = await installFacts(h, { f23: 'off' })

    closers.push(main.close)

    // What main answered before F23: the list and the operation with nothing asking row F23.
    const viewBefore = untimed(await new HpcViewJobs(h.cluster, { athenaDir: h.athenaDir }).list({ refresh: true }))

    const jobsBefore = await hpcJobsOp(h.cluster, { athenaDir: h.athenaDir }).run(
      { chat: 'chat-1' },
      { signal: new AbortController().signal }
    )

    const view = untimed(await main.view())
    const jobs = await main.jobs()

    expect(view.jobs.filter(job => job.phase === 'waiting')).toHaveLength(6)
    expect(JSON.stringify(view)).toBe(JSON.stringify(viewBefore))
    expect(JSON.stringify(view)).not.toContain('reasonSentence')
    expect((jobs.queue as unknown[]).length).toBe(QUEUE.length)
    expect(JSON.stringify(jobs)).toBe(JSON.stringify(jobsBefore))
    expect(JSON.stringify(jobs)).not.toContain('reason_sentence')
  })
})
