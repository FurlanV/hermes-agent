// F19 slice 01: the feature row of the HPC cluster skill. It is in the registry, on by default, and an admin's flag
// turns it off. No entry reaches it yet, so every surface answers the same with the row on or off.
import { describe, expect, test } from 'vitest'

import { exportedFeatureRegistry, FEATURE_ROWS, featureEntryFilter, featureStates } from './feature-registry'

describe('feature row F19, the HPC cluster skill', () => {
  test('is a keep row with no entries, after the rows earlier plans added', () => {
    expect(FEATURE_ROWS.at(-1)).toMatchObject({ area: 'HPC cluster', entries: [], id: 'F19', mark: 'keep' })
    expect(exportedFeatureRegistry().features.at(-1)).toEqual({
      id: 'F19',
      mark: 'keep',
      default: 'on',
      area: 'HPC cluster',
      title: 'HPC cluster skill',
      config_keys: []
    })
  })

  test('is on by default, and off by its own flag', () => {
    expect(featureStates({}).flag('F19')).toBe(true)
    expect(featureStates({ features: { F19: 'off' } }).flag('F19')).toBe(false)
    expect(featureStates({ features: { F19: 'on' } }).flag('F19')).toBe(true)
  })

  test('with the row on or off, every entry of every row is answered as before', () => {
    const entries = [...new Set(FEATURE_ROWS.flatMap(row => row.entries)), 'ipc:athena:hpc:status', 'settings:hpc']
    const answers = (config: unknown) => entries.map(featureEntryFilter(config))

    expect(answers({ features: { F19: 'off' } })).toEqual(answers({}))
    expect(answers({ features: { F19: 'on' } })).toEqual(answers({}))
  })
})
