// F26 slice 02: which models may call the HPC tools (`hpc.allowed_models`). The cases are athena's
// (`tests/client/fixtures/hpc-allowed-models.json`, copied byte for byte): athena's resolver passes the same ones.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { hpcAllowedModelIds, hpcAllowedModelIdsOf } from './hpc-allowed-models'

interface Case {
  config: unknown
  expect: string[]
  name: string
}

const CASES = (
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'hpc-allowed-models.json'), 'utf8')) as { cases: Case[] }
).cases

describe('hpcAllowedModelIdsOf', () => {
  test.each(CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(hpcAllowedModelIdsOf(c.config)).toEqual(c.expect)
  })
})

describe('hpcAllowedModelIds', () => {
  test('no snapshot: no model', () => {
    expect(hpcAllowedModelIds(null)).toEqual([])
  })

  test('reads the snapshot each time', () => {
    const config = {
      hpc: { allowed_models: ['a'] },
      models: { allowed: [{ id: 'a' }, { id: 'b', provider: 'bridge' }] }
    }

    expect(hpcAllowedModelIds({ config })).toEqual(['a'])
    expect(hpcAllowedModelIds({ config: { ...config, hpc: {} } })).toEqual(['b'])
  })
})
