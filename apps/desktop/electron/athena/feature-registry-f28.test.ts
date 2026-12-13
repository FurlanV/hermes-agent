// F28: the feature row of Expedition, the agent on the Cloudera AI Workbench. It is in the registry just before F27
// (F27, F23, F19 and F20 stay the last rows), off by default until the walk-through, and an admin's flag turns it on.
// Its entries are the Settings page (slice 10) and the form on it, the `athena:expedition:*` channels, the Expedition
// page and its status bar item. No other row's entry follows it.
import { describe, expect, test } from 'vitest'

import {
  exportedFeatureRegistry,
  FEATURE_ROWS,
  featureEntryFilter,
  featureStates,
  rowsForEntry
} from './feature-registry'

const ENTRIES = [
  'settings:expedition',
  'settings-control:expedition',
  'ipc:athena:expedition:*',
  'route:/expedition',
  'statusbar:athena-expedition'
]

describe('feature row F28, Expedition', () => {
  test('is a disable row just before F27; F27, F23, F19 and F20 stay the last rows', () => {
    expect(FEATURE_ROWS.map(row => row.id).slice(-5)).toEqual(['F28', 'F27', 'F23', 'F19', 'F20'])
    expect(FEATURE_ROWS.find(row => row.id === 'F28')).toMatchObject({
      area: 'Expedition',
      entries: ENTRIES,
      mark: 'disable',
      title: 'Expedition'
    })
    expect(exportedFeatureRegistry().features.find(row => row.id === 'F28')).toEqual({
      id: 'F28',
      mark: 'disable',
      default: 'off',
      area: 'Expedition',
      title: 'Expedition',
      config_keys: []
    })
  })

  test('is off by default, and on by its own flag', () => {
    expect(featureStates({}).flag('F28')).toBe(false)
    expect(featureStates({ features: { F28: 'on' } }).flag('F28')).toBe(true)
  })

  test('its entries follow the row, and only this row', () => {
    const concrete = [
      'settings:expedition',
      'settings-control:expedition',
      'ipc:athena:expedition:status',
      'ipc:athena:expedition:view:jobs',
      'route:/expedition',
      'statusbar:athena-expedition'
    ]

    for (const entry of concrete) {
      expect(rowsForEntry(entry), entry).toEqual(['F28'])
      expect(featureEntryFilter({})(entry), entry).toBe(false)
      expect(featureEntryFilter({ features: { F28: 'on' } })(entry), entry).toBe(true)
    }
  })

  test('the HPC rows keep their own entries', () => {
    expect(rowsForEntry('ipc:athena:hpc:status')).toEqual(['F19'])
    expect(rowsForEntry('route:/hpc')).toEqual(['F20'])
    expect(featureEntryFilter({ features: { F28: 'off' } })('route:/hpc')).toBe(true)
  })
})
