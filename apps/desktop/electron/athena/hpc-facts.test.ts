// F23: whether the cluster facts are on (`hpcFactsOn`), and what the Desktop does with row F23 off.
// - Slice 01: on in the Athena build by default; off by its own flag, with row F19 off whatever F23 says, and in a
//   stock build.
// - With row F23 off, what the row gates is as before F23. Each slice that puts something behind the row adds its
//   case to the last `describe`.
import { describe, expect, test } from 'vitest'

import type { ClientConfigSnapshot } from './client-config-types'
import { HPC_FACTS_FEATURE, hpcFactsOn } from './hpc-facts'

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

describe('with row F23 off, what it gates is as before', () => {
  test('nothing asks the row as on', () => {
    expect(hpcFactsOn(athena({ F23: 'off' }))).toBe(false)
    expect(hpcFactsOn(athena({ F19: 'on', F20: 'on', F23: 'off' }))).toBe(false)
  })
})
