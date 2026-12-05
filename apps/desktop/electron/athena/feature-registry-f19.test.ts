// F19: the feature row of the HPC cluster skill. It is in the registry, on by default, and an admin's flag turns it
// off. Since slice 13 it has entries: the "HPC cluster" settings form and the `athena:hpc:*` IPC channels behind it.
// The channels of the session dialog (slice 19, `athena:hpc:session:*`) are among them.
import { describe, expect, test } from 'vitest'

import { exportedFeatureRegistry, FEATURE_ROWS, featureEntryFilter, featureStates } from './feature-registry'

const OWN = [
  'settings-control:hpc-cluster',
  'ipc:athena:hpc:status',
  'ipc:athena:hpc:save',
  'ipc:athena:hpc:delete',
  'ipc:athena:hpc:session:pending',
  'ipc:athena:hpc:session:answer'
]

describe('feature row F19, the HPC cluster skill', () => {
  test('is a keep row, after the rows earlier plans added; its entries are the settings form and its channels', () => {
    expect(FEATURE_ROWS.at(-1)).toMatchObject({
      area: 'HPC cluster',
      entries: ['settings-control:hpc-cluster', 'ipc:athena:hpc:*'],
      id: 'F19',
      mark: 'keep'
    })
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

  test('the form and its channels follow the row', () => {
    expect(OWN.map(featureEntryFilter({}))).toEqual(OWN.map(() => true))
    expect(OWN.map(featureEntryFilter({ features: { F19: 'on' } }))).toEqual(OWN.map(() => true))
    expect(OWN.map(featureEntryFilter({ features: { F19: 'off' } }))).toEqual(OWN.map(() => false))
  })

  test('no other row lists them: the bridge`s channels and every other entry answer the same with the row on or off', () => {
    const others = [...new Set(FEATURE_ROWS.filter(row => row.id !== 'F19').flatMap(row => row.entries))]
    const answers = (config: unknown) => [...others, 'ipc:athena:hpc-bridge:status'].map(featureEntryFilter(config))

    expect(others).not.toContain('settings-control:hpc-cluster')
    expect(answers({ features: { F19: 'off' } })).toEqual(answers({}))
    expect(answers({ features: { F19: 'on' } })).toEqual(answers({}))
  })
})
