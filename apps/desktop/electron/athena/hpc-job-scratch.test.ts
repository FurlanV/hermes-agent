// F23 slice 04: a job asks for local scratch through `hpc_submit`. With row F23 on (the default), `scratch` is one
// more number: read like the memory, shown in the dialog where the user can change it, sent as `--tmp` on the
// cluster's dry run and on the real submission, counted by "Do not ask again", refused in a script's `#SBATCH` lines
// (`--tmp`, and a `--gres` that asks for `localhd` even for a GPU job), and not taken by a workflow run. A job without
// it sends no flag. Row F23 off is in hpc-facts.test.ts.
// Main is installed as main installs it (socket, window IPC, the client config's row), over the stand-in cluster of
// hpc-facts.test-helper.ts with a stand-in `sbatch` that writes down how it was called.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { factsNode, installFacts, jobScript, sbatchCalls } from './hpc-facts.test-helper'
import { hpcJobTexts } from './hpc-job-types'
import { realHomeTouched, type ShellHarness } from './hpc-shell.test-helper'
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

/** A node, and main with row F23 at the build's default (on), a window, and a session accepted for chat-1. */
async function setUp() {
  const h = await factsNode()

  open.push(h)

  const main = await installFacts(h, { window: true })

  closers.push(main.close)
  await main.accept()

  return { h, main }
}

describe.skipIf(!posix)('local scratch for a job (F23 slice 04)', () => {
  test('the agent`s amount is in the dialog and the dry run; the job runs with the amount the user approved', async () => {
    const { h, main } = await setUp()
    const file = jobScript(h)
    const asked = main.submit({ script: 'job.sh', ...RESOURCES, scratch: '100G' })
    const shown = await main.waitForJob()

    expect(shown.offersScratch).toBe(true)
    expect(shown.values.scratchMb).toBe(100 * 1024)
    expect(hpcJobTexts(shown.values).scratch).toBe('100G')

    // The cluster's dry run had the agent's amount.
    expect(sbatchCalls(h)).toHaveLength(1)
    expect(sbatchCalls(h)[0]).toEqual(expect.arrayContaining(['--test-only', '--tmp=100G']))

    // The user asks for more.
    expect(
      main.answerJob({ action: 'submit', id: shown.id, values: { ...hpcJobTexts(shown.values), scratch: '150G' } })
    ).toEqual({
      ok: true
    })

    const result = await asked

    expect(result).toMatchObject({
      changed: ['scratch'],
      script: file,
      status: 'submitted',
      totals: 'One job: up to 4 CPUs, 16G of memory, 150G of local scratch for up to 02:00:00, at most 8 CPU-hours.',
      values: expect.objectContaining({ memory: '16G', scratch: '150G', time: '02:00:00' })
    })

    const submitted = sbatchCalls(h)[1]!

    expect(submitted[0]).toBe('--parsable')
    expect(submitted).toContain('--tmp=150G')
    expect(submitted).not.toContain('--tmp=100G')
    // After the wall time, before the script.
    expect(submitted.indexOf('--tmp=150G')).toBe(submitted.indexOf('--time=02:00:00') + 1)
    expect(submitted.at(-1)).toBe(file)
  })

  test('a job without scratch sends no flag; the dialog offers the line, and an amount typed there is sent', async () => {
    const { h, main } = await setUp()

    jobScript(h)

    const asked = main.submit({ script: 'job.sh', ...RESOURCES })
    const shown = await main.waitForJob()

    expect(shown.offersScratch).toBe(true)
    expect(shown.values).not.toHaveProperty('scratchMb')
    expect(sbatchCalls(h)[0]!.some(arg => arg.startsWith('--tmp'))).toBe(false)

    // Submitted as proposed: no flag, and the answer has no scratch.
    expect(main.answerJob({ action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })).toEqual({ ok: true })

    const result = await asked

    expect(result).toMatchObject({ changed: [], status: 'submitted' })
    expect(result.values).not.toHaveProperty('scratch')
    expect(sbatchCalls(h)[1]!.some(arg => arg.startsWith('--tmp'))).toBe(false)

    // The user adds an amount in the dialog: it is sent, and the agent is told it changed.
    const again = main.submit({ script: 'job.sh', ...RESOURCES })
    const next = await main.waitForJob()

    expect(
      main.answerJob({ action: 'submit', id: next.id, values: { ...hpcJobTexts(next.values), scratch: '500M' } })
    ).toEqual({
      ok: true
    })
    expect(await again).toMatchObject({ changed: ['scratch'], values: expect.objectContaining({ scratch: '500M' }) })
    expect(sbatchCalls(h).at(-1)).toContain('--tmp=500M')
  })

  test('a bad size is refused before any dialog, by its field', async () => {
    const { h, main } = await setUp()

    jobScript(h)

    for (const [scratch, problem] of [
      ['100 gigs', 'invalid'],
      ['0', 'invalid'],
      ['-5G', 'invalid'],
      ['100T', 'too_large']
    ] as const) {
      expect(await main.submit({ script: 'job.sh', ...RESOURCES, scratch }), scratch).toEqual({
        problems: { scratch: problem },
        status: 'invalid'
      })
    }

    expect(sbatchCalls(h)).toEqual([])
    expect(main.shownJob()).toBeUndefined()

    // The window's amount is checked as well, and the dialog stays.
    const asked = main.submit({ script: 'job.sh', ...RESOURCES })
    const shown = await main.waitForJob()

    expect(
      main.answerJob({ action: 'submit', id: shown.id, values: { ...hpcJobTexts(shown.values), scratch: 'lots' } })
    ).toEqual({
      ok: false,
      problems: { scratch: 'invalid' }
    })
    expect(main.answerJob({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
  })

  test('a script that asks for local scratch itself is refused, even a GPU job`s --gres', async () => {
    const { h, main } = await setUp()

    jobScript(h, ['--tmp=50G'])
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, scratch: '50G' })).toMatchObject({
      options: ['--tmp'],
      problem: 'sbatch_lines',
      status: 'script_refused'
    })

    jobScript(h, ['--gres=gpu:1,localhd:1024'])
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, gpus: 1 })).toMatchObject({
      options: ['--gres'],
      problem: 'sbatch_lines'
    })

    jobScript(h, ['--gres localhd:1024'])
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, gpus: 1 })).toMatchObject({ options: ['--gres'] })
    expect(sbatchCalls(h)).toEqual([])

    // A GPU line alone is covered by main's GPUs, as before.
    jobScript(h, ['--gres=gpu:1'])

    const asked = main.submit({ script: 'job.sh', ...RESOURCES, gpus: 1 })
    const shown = await main.waitForJob()

    expect(main.answerJob({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
  })

  test('"Do not ask again" counts the scratch amount: more than approved asks again', async () => {
    const { h, main } = await setUp()

    jobScript(h)

    const first = main.submit({ script: 'job.sh', ...RESOURCES, scratch: '100G' })
    const shown = await main.waitForJob()

    expect(
      main.answerJob({ action: 'submit', dontAskAgain: true, id: shown.id, values: hpcJobTexts(shown.values) })
    ).toEqual({ ok: true })
    expect(await first).toMatchObject({ asked: true, status: 'submitted' })

    // Less scratch, or none: no dialog.
    expect(await main.submit({ script: 'job.sh', ...RESOURCES, scratch: '50G' })).toMatchObject({
      asked: false,
      status: 'submitted'
    })
    expect(sbatchCalls(h).at(-1)).toContain('--tmp=50G')
    expect(await main.submit({ script: 'job.sh', ...RESOURCES })).toMatchObject({ asked: false, status: 'submitted' })

    // More: the dialog again.
    const larger = main.submit({ script: 'job.sh', ...RESOURCES, scratch: '200G' })
    const again = await main.waitForJob()

    expect(again.values.scratchMb).toBe(200 * 1024)
    expect(main.answerJob({ action: 'decline', id: again.id })).toEqual({ ok: true })
    expect(await larger).toEqual({ status: 'declined' })
  })

  test('a workflow run takes no scratch: its own profile sets it', async () => {
    const { h, main } = await setUp()

    expect(
      await main.submit({
        command: 'snakemake --profile slurm -j 20',
        max_jobs: 20,
        ...RESOURCES,
        scratch: '100G'
      })
    ).toEqual({ problems: { scratch: 'invalid' }, status: 'invalid' })
    expect(main.shownJob()).toBeUndefined()
    expect(sbatchCalls(h)).toEqual([])
  })
})
