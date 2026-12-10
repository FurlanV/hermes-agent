// F23 slice 01: the feature row of "Cluster facts". It is in the registry before F19 (F19 and F20 stay the last
// two), on by default, and an admin's flag turns it off. It has no entries: main asks it, with row F19, through
// `hpcFactsOn` (hpc-facts.test.ts). So no other row's entry follows it.
import { describe, expect, test } from 'vitest'

import { exportedFeatureRegistry, FEATURE_ROWS, featureEntryFilter, featureStates } from './feature-registry'
import { HPC_FACTS_FEATURE } from './hpc-facts'

describe('feature row F23, cluster facts', () => {
  test('is a keep row with no entries, just before F19; F19 and F20 stay the last two rows', () => {
    expect(HPC_FACTS_FEATURE).toBe('F23')
    expect(FEATURE_ROWS.map(row => row.id).slice(-3)).toEqual(['F23', 'F19', 'F20'])
    expect(FEATURE_ROWS.find(row => row.id === 'F23')).toMatchObject({
      area: 'HPC cluster',
      entries: [],
      id: 'F23',
      mark: 'keep',
      title: 'Cluster facts'
    })
    expect(exportedFeatureRegistry().features.find(row => row.id === 'F23')).toEqual({
      id: 'F23',
      mark: 'keep',
      default: 'on',
      area: 'HPC cluster',
      title: 'Cluster facts',
      config_keys: []
    })
  })

  test('is on by default, and off by its own flag', () => {
    expect(featureStates({}).flag('F23')).toBe(true)
    expect(featureStates({ features: { F23: 'off' } }).flag('F23')).toBe(false)
    expect(featureStates({ features: { F23: 'on' } }).flag('F23')).toBe(true)
  })

  test('on, off or unset, every entry of every row answers the same', () => {
    const entries = [...new Set(FEATURE_ROWS.flatMap(row => row.entries))]

    const probes = [
      ...entries,
      'ipc:athena:hpc:status',
      'ipc:athena:hpc:view:jobs',
      'ipc:athena:hpc:view:job-cancel',
      'ipc:athena:hpc-bridge:status'
    ]

    const answers = (config: unknown) => probes.map(featureEntryFilter(config))

    expect(answers({ features: { F23: 'off' } })).toEqual(answers({}))
    expect(answers({ features: { F23: 'on' } })).toEqual(answers({}))
    expect(answers({ features: { F19: 'off', F23: 'on' } })).toEqual(answers({ features: { F19: 'off' } }))
  })
})
