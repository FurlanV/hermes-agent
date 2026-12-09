// F19: the feature row of the HPC cluster skill. It is in the registry, on by default, and an admin's flag turns it
// off. Since slice 13 it has entries: the "HPC cluster" settings form and the `athena:hpc:*` IPC channels behind it.
// The channels of the session dialog (slice 19, `athena:hpc:session:*`) are among them. Since slice 45 the form has
// a Settings page of its own, `settings:hpc`.
import { describe, expect, test } from 'vitest'

import { appPathAllowed, deepLinkEntries } from './app-locations'
import { exportedFeatureRegistry, FEATURE_ROWS, featureEntryFilter, featureStates } from './feature-registry'

const OWN = [
  'settings:hpc',
  'settings-control:hpc-cluster',
  'ipc:athena:hpc:status',
  'ipc:athena:hpc:save',
  'ipc:athena:hpc:delete',
  'ipc:athena:hpc:session:pending',
  'ipc:athena:hpc:session:answer'
]

describe('feature row F19, the HPC cluster skill', () => {
  test('is a keep row, after the rows earlier plans added; its entries are the settings page, its form and its channels', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F19')).toMatchObject({
      area: 'HPC cluster',
      entries: ['settings:hpc', 'settings-control:hpc-cluster', 'ipc:athena:hpc:*'],
      id: 'F19',
      mark: 'keep'
    })
    expect(exportedFeatureRegistry().features.find(row => row.id === 'F19')).toEqual({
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

  test('the page, the form and its channels follow the row', () => {
    expect(OWN.map(featureEntryFilter({}))).toEqual(OWN.map(() => true))
    expect(OWN.map(featureEntryFilter({ features: { F19: 'on' } }))).toEqual(OWN.map(() => true))
    expect(OWN.map(featureEntryFilter({ features: { F19: 'off' } }))).toEqual(OWN.map(() => false))
  })

  test('a link to Settings › HPC cluster reaches the page`s entry, and is refused with the row off', () => {
    expect(deepLinkEntries({ kind: 'open', name: 'settings', params: { tab: 'hpc' } })).toEqual(['settings:hpc'])
    expect(appPathAllowed('/settings?tab=hpc', featureEntryFilter({}))).toBe(true)
    expect(appPathAllowed('/settings?tab=hpc', featureEntryFilter({ features: { F19: 'off' } }))).toBe(false)
    expect(appPathAllowed('/settings?tab=config:model', featureEntryFilter({ features: { F19: 'off' } }))).toBe(true)
  })

  test('no other row lists them: the bridge`s channels and every other entry answer the same with the row on or off', () => {
    const others = [...new Set(FEATURE_ROWS.filter(row => row.id !== 'F19').flatMap(row => row.entries))]
    const answers = (config: unknown) => [...others, 'ipc:athena:hpc-bridge:status'].map(featureEntryFilter(config))

    expect(others).not.toContain('settings-control:hpc-cluster')
    expect(others).not.toContain('settings:hpc')
    expect(answers({ features: { F19: 'off' } })).toEqual(answers({}))
    expect(answers({ features: { F19: 'on' } })).toEqual(answers({}))
  })
})
