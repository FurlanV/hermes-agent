// F39 slice 05: the user's jobs in a project's folders on the HPC, over a login node that runs real commands in a
// throwaway home, through the window's channel as main installs it.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { installProjectFolderJobs } from './project-folder-jobs'
import { PROJECT_RULE_CHANNELS } from './project-rule-types'
import { bundled, flag, node, posix, runsHooks, S } from './project-runs.test-helper'

runsHooks()

/** `squeue -o '%A\x1f%Z'` over a list of our own, written down so a test sees that nothing else was asked. */
const SQUEUE = `#!/bin/bash
echo "squeue $*" >> "$HOME/slurm.log"
[ -e "$HOME/squeue.down" ] && exit 1
cat "$HOME/folders.txt"
`

async function asker(jobs: (home: string) => Record<string, string>, features: Record<string, string> = {}) {
  const h = await node()
  const window = fakeAthenaWindow()

  writeFileSync(path.join(h.clusterHome, 'bin', 'squeue'), SQUEUE)
  writeFileSync(
    path.join(h.clusterHome, 'folders.txt'),
    // As Slurm says it: with every link followed.
    Object.entries(jobs(realpathSync(h.clusterHome)))
      .map(([id, at]) => `${id}${S}${at}\n`)
      .join('')
  )

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on', F39: 'on', ...features },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config })

  installProjectFolderJobs({
    allWindows: window.allWindows,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
    cluster: h.cluster,
    ipcMain: window.ipcMain
  })

  return {
    ask: async (...folders: unknown[]) => window.invoke(PROJECT_RULE_CHANNELS.folderJobs, { folders }),
    connect: () => h.cluster.signInQuietly(),
    h
  }
}

describe.runIf(posix)('the jobs in a project’s folders', () => {
  test('are those that run in one of them or below, by whatever path the folder is named', async () => {
    const { ask, connect, h } = await asker(home => ({
      11: `${home}/lab/pilot`,
      12: `${home}/lab/pilot/runs/a b`,
      13: `${home}/lab/pilot-2`,
      14: `${home}/lab`,
      15: `${home}/gone/now`
    }))

    mkdirSync(path.join(h.clusterHome, 'lab', 'pilot'), { recursive: true })
    symlinkSync(path.join(h.clusterHome, 'lab', 'pilot'), path.join(h.clusterHome, 'short'))

    // Nothing signs in for this.
    expect(await ask(`${h.clusterHome}/lab/pilot`)).toEqual({ status: 'not_connected' })
    await connect()
    expect(await ask(`${h.clusterHome}/lab/pilot`)).toEqual({ jobs: ['11', '12'], status: 'ok' })
    expect(await ask(`${h.clusterHome}/short`, `${realpathSync(h.clusterHome)}/gone`)).toEqual({ jobs: ['11', '12', '15'], status: 'ok' })
    expect(await ask()).toEqual({ jobs: [], status: 'ok' })
    // No answer is not "no jobs".
    flag(h, 'squeue.down')
    expect(await ask(`${h.clusterHome}/lab/pilot`)).toEqual({ status: 'no_answer' })
  }, 30_000)

  test.each([['relative'], [7], ['/'], ['/lab/../etc'], ['/lab\n/etc']])('%j is no folder', async folder => {
    const { ask, connect } = await asker(() => ({}))

    await connect()
    expect(await ask(folder)).toEqual({ status: 'bad_request' })
  })

  test.each([[{ F39: 'off' }], [{ F19: 'off' }]])('with %j the channel does not answer', async features => {
    const { ask, h } = await asker(() => ({ 11: '/lab' }), features)

    await expect(ask(h.clusterHome)).rejects.toThrow()
  })
})
