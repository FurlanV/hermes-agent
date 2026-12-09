// F18 slice 29: the signed client config's `folders` section as the Desktop reads it (tolerantly).
import { describe, expect, test } from 'vitest'

import { foldersConfig } from './folders-config'

const snap = (folders: unknown) => ({ config: { folders } })

describe('foldersConfig', () => {
  test('a location, locked or not', () => {
    expect(foldersConfig(snap({ location: '~/R', location_locked: true }))).toEqual({ location: '~/R', locked: true })
    expect(foldersConfig(snap({ location: 'D:\\Research' }))).toEqual({ location: 'D:\\Research', locked: false })
    expect(foldersConfig(snap({ location: '\\\\srv\\share' })).location).toBe('\\\\srv\\share')
  })

  test('no snapshot, no section, or a malformed value reads as not set', () => {
    for (const snapshot of [null, { config: {} }, snap('x'), snap({ location: 5 }), snap({ location: 'relative' })]) {
      expect(foldersConfig(snapshot)).toEqual({ location: null, locked: false })
    }
  })

  test('a lock without a location is no lock', () => {
    expect(foldersConfig(snap({ location_locked: true }))).toEqual({ location: null, locked: false })
    expect(foldersConfig(snap({ location: '~/R', location_locked: 'yes' })).locked).toBe(false)
  })
})
