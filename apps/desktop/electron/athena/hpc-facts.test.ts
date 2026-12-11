// F23: whether the cluster facts are on (`hpcFactsOn`), and what the Desktop does with row F23 off.
// - Slice 01: on in the Athena build by default; off by its own flag, with row F19 off whatever F23 says, and in a
//   stock build.
// - With row F23 off, what the row gates is as before F23. Each slice that puts something behind the row adds its
//   case to the last `describe`. Slice 08: the HPC page's list and `hpc_jobs` give a waiting job no sentence, and
//   are what main answered without the sentences, on the stand-in cluster (hpc-facts.test-helper.ts).
//   Slice 04: `hpc_submit` with a scratch amount is answered `scratch_unavailable` before anything runs, rather than
//   submitted without it (the plugin's schema is fixed when hermes loads it, so the field is always there); without
//   one it is as with the row on, byte for byte, and the dialog is offered no scratch line.
//   Slice 06: `hpc_status` reads no QoS list and tells no tiers: byte for byte what main answered before.
//   Slice 07: the job dialog is sent no tiers, so it has no tier line, and no QoS list is read for it.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import type { ClientConfigSnapshot } from './client-config-types'
import { HPC_FACTS_FEATURE, hpcFactsOn } from './hpc-facts'
import {
  factsNode,
  installFacts,
  jobScript,
  PARTITIONS,
  partitions,
  QOS,
  qos,
  QUEUE,
  queue,
  sacctmgrCalls,
  sbatchCalls
} from './hpc-facts.test-helper'
import { hpcJobsOp } from './hpc-job-list'
import { hpcJobTexts } from './hpc-job-types'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
import { hpcStatusOp } from './hpc-status'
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

  // Slice 04: local scratch for a job.
  /** A node and main with row F23 as given, a window, and a session accepted for chat-1. */
  async function submitting(f23: 'off' | 'on') {
    const h = await factsNode()

    open.push(h)

    const main = await installFacts(h, { f23, window: true })

    closers.push(main.close)
    await main.accept()

    return { h, main }
  }

  const RESOURCES = { cpus_per_task: 4, memory: '16G', time: '2:00:00' }

  test.skipIf(!posix)('`hpc_submit` with a scratch amount is refused before anything runs, never dropped', async () => {
    const { h, main } = await submitting('off')

    jobScript(h)
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, scratch: '100G' })).toEqual({
      status: 'scratch_unavailable'
    })
    // Even a wrong amount: the row is the first thing said.
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, scratch: 'lots' })).toEqual({
      status: 'scratch_unavailable'
    })
    expect(sbatchCalls(h)).toEqual([])
    expect(main.shownJob()).toBeUndefined()
  })

  test.skipIf(!posix)(
    '`hpc_submit` without one, and the dialog, are as with the row on, byte for byte, with no scratch line',
    async () => {
      const runs: { answer: Record<string, unknown>; calls: string[][]; request: unknown }[] = []

      for (const f23 of ['on', 'off'] as const) {
        const { h, main } = await submitting(f23)

        // A script whose GPU line also asks for localhd: covered by main's GPUs before F23, so with the row off too.
        jobScript(h, f23 === 'off' ? ['--gres=gpu:1,localhd:1024'] : ['--gres=gpu:1'])

        const asked = main.submit({ script: 'job.sh', ...RESOURCES, gpus: 1 })
        const shown = await main.waitForJob()

        // A window that sent a scratch amount anyway: with the row off it is not taken.
        expect(
          main.answerJob({ action: 'submit', id: shown.id, values: { ...hpcJobTexts(shown.values), scratch: '50G' } })
        ).toEqual({
          ok: true
        })
        const answer = await asked
        // Each node has its own folder and chat key: the script's path and the tag are set aside.
        const calls = sbatchCalls(h).map(call => call.slice(0, -1).filter(arg => !arg.startsWith('--comment=')))

        runs.push({ answer, calls, request: shown })
      }

      const [on, off] = runs as [(typeof runs)[0], (typeof runs)[0]]

      // The dialog was offered no scratch line, and its job has no scratch amount: the request of before F23.
      expect(on.request).toHaveProperty('offersScratch', true)
      expect(Object.keys(off.request as object).sort()).toEqual([
        'id',
        'reason',
        'script',
        'values',
        'workflow',
        'workingDirectory'
      ])
      expect(Object.keys((off.request as { values: object }).values).sort()).toEqual([
        'account',
        'array',
        'arrayParallel',
        'cpusPerTask',
        'gpus',
        'memoryMb',
        'partition',
        'tasks',
        'timeSeconds'
      ])

      // The same flags on the dry run, and no scratch on the real one: the window's 50G was not taken with the row off.
      expect(off.calls[0]).toEqual(on.calls[0])
      expect(off.calls[1]!.some(arg => arg.startsWith('--tmp'))).toBe(false)
      expect(on.calls[1]).toContain('--tmp=50G')
      expect(off.calls[1]).toEqual(on.calls[1]!.filter(arg => arg !== '--tmp=50G'))

      // The answer of the row off: as the row on would give for a job without scratch, and nothing names it.
      expect(off.answer).toMatchObject({ asked: true, changed: [], status: 'submitted' })
      expect(JSON.stringify(off.answer)).not.toContain('scratch')
      expect(Object.keys(off.answer.values as object).sort()).toEqual([
        'account',
        'array',
        'array_parallel',
        'cpus_per_task',
        'gpus',
        'memory',
        'partition',
        'tasks',
        'time'
      ])
    }
  )

  // Slice 06: the wall-time tiers.
  test.skipIf(!posix)('`hpc_status` reads no QoS list and tells no tiers, byte for byte as before', async () => {
    const h = await factsNode()

    open.push(h)
    qos(h, QOS)
    partitions(h, PARTITIONS)

    const main = await installFacts(h, { f23: 'off' })

    closers.push(main.close)

    // What main answered before F23: the operation with no tiers to tell.
    const before = await hpcStatusOp(h.cluster).run({ chat: 'chat-1' }, { signal: new AbortController().signal })

    for (let i = 0; i < 2; i++) {
      const answer = await main.status()

      expect(answer).toMatchObject({ connected: true, status: 'connected' })

      // The chat's session is the socket's to add (no session is accepted here); the rest is the operation's own.
      const { session: _session, session_dialog_open: _open, ...rest } = answer

      expect(JSON.stringify(rest)).toBe(JSON.stringify(before))
      expect(JSON.stringify(answer)).not.toContain('tiers')
    }

    expect(sacctmgrCalls(h)).toEqual([])
    expect(h.node.commands.filter(command => command.includes('sacctmgr') || command.includes('sinfo'))).toEqual([])
  })

  // Slice 07: the tier line of the job dialog.
  test.skipIf(!posix)('the job dialog is sent no tiers, and no QoS list is read for it', async () => {
    const { h, main } = await submitting('off')

    qos(h, QOS)
    partitions(h, PARTITIONS)
    jobScript(h)

    const asked = main.submit({ script: 'job.sh', ...RESOURCES })
    const shown = await main.waitForJob()

    expect(shown).not.toHaveProperty('tiers')
    expect(JSON.stringify(shown)).not.toContain('tiers')
    expect(main.answerJob({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
    expect(sacctmgrCalls(h)).toEqual([])
    expect(h.node.commands.filter(command => command.includes('sacctmgr'))).toEqual([])
  })
})
