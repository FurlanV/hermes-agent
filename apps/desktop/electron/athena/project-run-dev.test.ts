// F39 slice 02: the switch for development that makes a submission wait at one step. It changes nothing in a packaged
// release, whatever the environment says.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig, devOverridesFromEnv } from './client-config'
import { RUN_STOP_ENV, RUN_STOP_SECONDS, RUN_STOP_STEPS, runStopFromEnv } from './project-run-dev'

const AT = ['before_write', 'after_write', 'after_sbatch'] as const

let home: string

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-run-stop-'))
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(home, { force: true, recursive: true })
})

/** The switch as main has it, for a build with this stamp and this environment. */
function switched(env: Record<string, string>, stamp: null | Record<string, unknown>) {
  const file = path.join(home, 'overrides.json')
  const log: string[] = []

  writeFileSync(file, JSON.stringify({ features: { F39: 'on' } }))

  const config = new AthenaClientConfig({
    athenaDir: home,
    bundledDefault: { ...BUNDLED_DEFAULT_CONFIG },
    devOverrides: devOverridesFromEnv({ ...env, ATHENA_DEV_OVERRIDES_FILE: file }, stamp, home)
  })

  return { log, stop: runStopFromEnv(env, () => config.snapshot(), line => log.push(line)) }
}

/** The steps this switch waits at. */
async function waitsAt({ stop }: ReturnType<typeof switched>): Promise<string[]> {
  const waits: string[] = []

  for (const step of AT) {
    let gone = false

    const done = stop.at(step).then(() => {
      gone = true
    })

    await vi.advanceTimersByTimeAsync(0)

    if (!gone) {
      waits.push(step)
    }

    await vi.advanceTimersByTimeAsync(RUN_STOP_SECONDS * 1000)
    await done
  }

  return stop.secondsBeforeId() > 0 ? [...waits, 'before_id'] : waits
}

describe('ATHENA_RUN_STOP', () => {
  test.each(RUN_STOP_STEPS)('%s: with the overrides of development a submission waits there, and only there', async step => {
    const dev = switched({ ATHENA_DEV_OVERRIDES: '1', [RUN_STOP_ENV]: step }, null)

    expect(await waitsAt(dev)).toEqual([step])
    expect(dev.log).toEqual([expect.stringContaining(step)])
  })

  test.each([
    ['a managed release, with the overrides asked for', { ATHENA_DEV_OVERRIDES: '1' }, { athenaManagedRelease: true }],
    ['a build with no overrides', {}, null]
  ])('%s: nothing waits', async (_name, env, stamp) => {
    for (const step of RUN_STOP_STEPS) {
      const release = switched({ ...env, [RUN_STOP_ENV]: step }, stamp)

      expect(await waitsAt(release)).toEqual([])
      expect(release.log).toEqual([])
    }
  })

  test('no step, or a word that is none: nothing waits', async () => {
    expect(await waitsAt(switched({ ATHENA_DEV_OVERRIDES: '1' }, null))).toEqual([])
    expect(await waitsAt(switched({ ATHENA_DEV_OVERRIDES: '1', [RUN_STOP_ENV]: 'everywhere' }, null))).toEqual([])
  })
})
