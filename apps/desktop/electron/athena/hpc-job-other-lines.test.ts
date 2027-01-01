// @vitest-environment node
// F39 slice 17: a job script that still has lines of another scheduler (`#PBS`, `#BSUB`), which Slurm takes as options too,
// and lines for Slurm that Athena did not read before F39. With row F39 off, and in a chat of no project, such a script goes
// as it always did. In a project `sbatch` is told not to read the others' lines. A small job without a dialog is in
// project-small-jobs-main.test.ts. POSIX only: the login node runs real commands with a stand-in Slurm.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { forgetProjectRules } from './project-rules'
import { hermesPlaces } from './project-rules.test-helper'
import { type App, main, node, posix, runsHooks, script, submissions } from './project-runs.test-helper'

runsHooks()

const PROJECT = 'p_00000001'
const JOB = { memory: '1G', reason: 'A small test.', script: 'job.sh', time: '1:00:00' }
const BOTH = '#!/bin/bash\n#PBS -l nodes=4:ppn=8\n#SBATCH --mem=2G\n./align.sh\n#BSUB -n 64\n'
const SLASH = '#!/bin/bash\n#SBATCH --job-name=a\\b --mem=2G\n./align.sh\n'
const OTHER = '#!/bin/bash\n  # about\n#SLURM --nodes=4\n./align.sh\n'

let h: ShellHarness

beforeEach(async () => {
  if (posix) {
    h = await node()

    const at = hermesPlaces(h.athenaDir)

    at.project(PROJECT, 'Pilot', [at.folder('pilot')])
    at.chat('inside', at.folder('pilot'))
    at.chat('outside', at.folder('other'))
  }
})

afterEach(() => h && forgetProjectRules(h.athenaDir))

/** The arguments of each `sbatch`, those of the dry run too. */
const calls = () => readFileSync(path.join(h.clusterHome, 'sbatch.log'), 'utf8')

const dialogs = (on: App) => on.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

/** The agent asks for the job in a chat, and the user submits it. `before`: what happens while the dialog is open. */
async function submitted(on: App, chat: string, before?: () => void) {
  expect(await on.chat(chat)).toMatchObject({ ok: true })

  const asked = request(readPointer(on.athenaDir), 'submit', { chat, ...JOB })

  const shown = await vi.waitFor(
    () => {
      expect(dialogs(on)).toHaveLength(1)

      return dialogs(on)[0]!
    },
    { timeout: 15_000 }
  )

  before?.()
  on.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

  return { answer: (await asked).result?.result as Record<string, unknown>, shown }
}

describe.skipIf(!posix)('a script with lines that Athena does not check', () => {
  test.each([
    ['with row F39 off', 'off', 'inside'],
    ['in a chat of no project', 'on', 'outside']
  ] as const)('%s goes as before, and the dialog says that Slurm reads them', async (_name, F39, chat) => {
    const on = await main(h, { features: { F39 } })

    for (const text of [BOTH, SLASH, OTHER]) {
      script(h, 'job.sh', text)

      const { answer, shown } = await submitted(on, chat)

      expect(shown.otherLines).toBe('read')
      expect(answer).toMatchObject({ job_id: expect.any(String) })
    }

    expect(submissions(h)).toHaveLength(3)
    expect(calls()).not.toContain('--ignore-pbs')

    script(h, 'job.sh')
    expect((await submitted(on, chat)).shown).not.toHaveProperty('otherLines')
  }, 60_000)

  test('in a project goes too, with Slurm told not to read those of another scheduler, and the dialog says so', async () => {
    const on = await main(h)

    script(h, 'job.sh', BOTH)

    const { answer, shown } = await submitted(on, 'inside')

    expect(shown.otherLines).toBe('ignored')
    expect(answer).toMatchObject({ job_id: expect.any(String) })
    expect(submissions(h)).toHaveLength(1)
    expect(submissions(h)[0]!.args).toEqual(expect.arrayContaining(['--ignore-pbs', '--mem=1G', '--ntasks=1']))
    // The dry run is asked about the same job.
    expect(calls().match(/--ignore-pbs/g)).toHaveLength(2)
  }, 60_000)

  test('in a project a note that begins like a line of Slurm goes, and the dialog says when Slurm reads it', async () => {
    const on = await main(h)

    for (const [text, said] of [['#SBATCHES are fun', undefined], ['#SBATCH-old --nodes=4', 'read']] as const) {
      script(h, 'job.sh', `#!/bin/bash\n${text}\n./align.sh\n`)

      const { answer, shown } = await submitted(on, 'inside')

      expect(shown.otherLines).toBe(said)
      expect(answer).toMatchObject({ job_id: expect.any(String) })
    }
  }, 60_000)

  test('what the dialog said of a project`s job holds when the row goes off while it is open', async () => {
    const on = await main(h)

    script(h, 'job.sh', BOTH)

    const { answer } = await submitted(on, 'inside', () => on.rows({ F39: 'off' }))

    expect(answer).toMatchObject({ job_id: expect.any(String) })
    expect(submissions(h)[0]!.args).toContain('--ignore-pbs')
  }, 60_000)

  test('in a project a line of Slurm`s own that asks for more is refused, in any form', async () => {
    const on = await main(h)

    expect(await on.chat('inside')).toMatchObject({ ok: true })

    for (const [text, options] of [[SLASH, ['--job-name']], [OTHER, ['--nodes']]] as const) {
      script(h, 'job.sh', text)
      expect((await request(readPointer(on.athenaDir), 'submit', { chat: 'inside', ...JOB })).result?.result).toMatchObject({
        options,
        problem: 'sbatch_lines',
        status: 'script_refused'
      })
    }

    expect(submissions(h)).toEqual([])
  }, 60_000)
})
