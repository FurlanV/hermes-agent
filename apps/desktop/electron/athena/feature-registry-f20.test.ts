// F20: the feature row of "HPC see and steer". It is in the registry after F19, on by default, and an admin's flag
// turns it off. Its entries are the HPC item in the status bar (slice 01) and the HPC page's path (slice 05). No
// other row's entry follows it, so with the row off the Desktop is as F19 left it.
import { describe, expect, test } from 'vitest'

import { appPathAllowed, appPathEntries, deepLinkEntries } from './app-locations'
import {
  exportedFeatureRegistry,
  FEATURE_ROWS,
  featureEntryFilter,
  featureStates,
  rowsForEntry
} from './feature-registry'
import {
  HPC_PAGE_ENTRY,
  HPC_PAGE_ROUTE,
  HPC_STATUS_ITEM_ENTRY,
  HPC_STATUS_ITEM_ID,
  HPC_VIEW_FEATURE
} from './hpc-view-types'

describe('feature row F20, HPC see and steer', () => {
  test('is a keep row after F19; its entries are the status-bar item and the page', () => {
    expect(HPC_VIEW_FEATURE).toBe('F20')
    expect(HPC_STATUS_ITEM_ENTRY).toBe(`statusbar:${HPC_STATUS_ITEM_ID}`)
    expect(FEATURE_ROWS.map(row => row.id).slice(-2)).toEqual(['F19', 'F20'])
    expect(FEATURE_ROWS.at(-1)).toMatchObject({
      area: 'HPC cluster',
      entries: [HPC_STATUS_ITEM_ENTRY, HPC_PAGE_ENTRY],
      id: 'F20',
      mark: 'keep'
    })
    expect(exportedFeatureRegistry().features.at(-1)).toEqual({
      id: 'F20',
      mark: 'keep',
      default: 'on',
      area: 'HPC cluster',
      title: 'HPC see and steer',
      config_keys: []
    })
  })

  test('is on by default, and off by its own flag', () => {
    expect(featureStates({}).flag('F20')).toBe(true)
    expect(featureStates({ features: { F20: 'off' } }).flag('F20')).toBe(false)
    expect(featureStates({ features: { F20: 'on' } }).flag('F20')).toBe(true)
  })

  test('the status-bar item follows the row, and only this row', () => {
    expect(rowsForEntry(HPC_STATUS_ITEM_ENTRY)).toEqual(['F20'])
    expect(featureEntryFilter({})(HPC_STATUS_ITEM_ENTRY)).toBe(true)
    expect(featureEntryFilter({ features: { F20: 'off' } })(HPC_STATUS_ITEM_ENTRY)).toBe(false)
    // Row F19 off does not hide the item: local models alone can be what is set up.
    expect(featureEntryFilter({ features: { F19: 'off' } })(HPC_STATUS_ITEM_ENTRY)).toBe(true)
  })

  test('the HPC page follows the row: in-app paths and OS deep links to /hpc are judged by its entry', () => {
    const on = featureEntryFilter({})
    const off = featureEntryFilter({ features: { F20: 'off' } })
    const link = { kind: 'open', name: 'hpc', params: {} }

    expect(HPC_PAGE_ROUTE).toBe('/hpc')
    expect(HPC_PAGE_ENTRY).toBe('route:/hpc')
    expect(rowsForEntry(HPC_PAGE_ENTRY)).toEqual(['F20'])
    expect(appPathEntries(HPC_PAGE_ROUTE)).toEqual([HPC_PAGE_ENTRY])
    expect(appPathEntries('#/hpc?section=jobs')).toEqual([HPC_PAGE_ENTRY])
    expect(deepLinkEntries(link)).toEqual([HPC_PAGE_ENTRY])
    expect(appPathAllowed(HPC_PAGE_ROUTE, on)).toBe(true)
    expect(appPathAllowed(HPC_PAGE_ROUTE, off)).toBe(false)
    expect(deepLinkEntries(link).every(off)).toBe(false)
    // Row F19 has no entry for the page: the renderer asks it (managed/hpc-page.tsx).
    expect(appPathAllowed(HPC_PAGE_ROUTE, featureEntryFilter({ features: { F19: 'off' } }))).toBe(true)
  })

  test('with the row off every other entry answers as before: the Desktop is as F19 left it', () => {
    const others = [...new Set(FEATURE_ROWS.filter(row => row.id !== 'F20').flatMap(row => row.entries))]
    const probes = [...others, 'ipc:athena:hpc:status', 'ipc:athena:hpc:view:jobs', 'ipc:athena:hpc-bridge:status']
    const answers = (config: unknown) => probes.map(featureEntryFilter(config))

    expect(others).not.toContain(HPC_STATUS_ITEM_ENTRY)
    expect(others).not.toContain(HPC_PAGE_ENTRY)
    expect(answers({ features: { F20: 'off' } })).toEqual(answers({}))
    // The channels F20 will add are F19's to register (its wildcard), whatever row F20 says.
    expect(rowsForEntry('ipc:athena:hpc:view:jobs')).toEqual(['F19'])
  })
})
