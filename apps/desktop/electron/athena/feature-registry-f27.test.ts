// F27: the feature row of "Update Athena while it runs". It is in the registry before F23 (F23, F19 and F20 stay the
// last rows), on by default, and an admin's flag turns it off. Its entries are the update item in the status bar, the
// Athena card in Settings › About and the `athena:update:*` channels. No other row's entry follows it.
import { describe, expect, test } from 'vitest'

import {
  APP_UPDATE_CARD_ENTRY,
  APP_UPDATE_CHANNELS,
  APP_UPDATE_FEATURE,
  APP_UPDATE_STATUS_ITEM_ENTRY,
  APP_UPDATE_STATUS_ITEM_ID
} from './app-update-types'
import { exportedFeatureRegistry, FEATURE_ROWS, featureEntryFilter, featureStates, rowsForEntry } from './feature-registry'

describe('feature row F27, update Athena while it runs', () => {
  test('is a keep row just before F23; F23, F19 and F20 stay the last rows', () => {
    expect(APP_UPDATE_FEATURE).toBe('F27')
    expect(APP_UPDATE_STATUS_ITEM_ENTRY).toBe(`statusbar:${APP_UPDATE_STATUS_ITEM_ID}`)
    expect(FEATURE_ROWS.map(row => row.id).slice(-4)).toEqual(['F27', 'F23', 'F19', 'F20'])
    expect(FEATURE_ROWS.find(row => row.id === 'F27')).toMatchObject({
      area: 'About',
      entries: [APP_UPDATE_STATUS_ITEM_ENTRY, APP_UPDATE_CARD_ENTRY, 'ipc:athena:update:*'],
      mark: 'keep',
      title: 'Update Athena while it runs'
    })
    expect(exportedFeatureRegistry().features.find(row => row.id === 'F27')).toEqual({
      id: 'F27',
      mark: 'keep',
      default: 'on',
      area: 'About',
      title: 'Update Athena while it runs',
      config_keys: []
    })
  })

  test('is on by default, and off by its own flag', () => {
    expect(featureStates({}).flag('F27')).toBe(true)
    expect(featureStates({ features: { F27: 'off' } }).flag('F27')).toBe(false)
  })

  test('its entries follow the row, and only this row', () => {
    const channels = Object.values(APP_UPDATE_CHANNELS).map(channel => `ipc:${channel}`)

    for (const entry of [APP_UPDATE_STATUS_ITEM_ENTRY, APP_UPDATE_CARD_ENTRY, ...channels]) {
      expect(rowsForEntry(entry), entry).toEqual(['F27'])
      expect(featureEntryFilter({})(entry), entry).toBe(true)
      expect(featureEntryFilter({ features: { F27: 'off' } })(entry), entry).toBe(false)
    }
  })

  test('the upstream Updates card and its "Check now" stay as they were', () => {
    expect(rowsForEntry('settings-control:updates-check-now')).toEqual(['S69'])
    expect(featureEntryFilter({ features: { F27: 'on' } })('settings-control:updates-check-now')).toBe(false)
  })
})
