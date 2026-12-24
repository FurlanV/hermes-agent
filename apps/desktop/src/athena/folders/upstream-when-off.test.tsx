// F18 slice 01: with row F18 off the left panel and the new-chat actions are upstream's. The checks are in
// `upstream-when-off.tsx`; later F18 slices add theirs there. They run in the Athena build with row F18 off, in a
// stock build (whatever its config says), and with no client-config snapshot (no Electron bridge). Projects (row
// F18p) stays on in each: it is upstream's own feature, and row F18 alone must give it back unchanged.
// The last block checks the opposite once: with the build defaults in the Athena build, the folders are active.
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { resetSidebarView } from '@/store/layout'
import { $showAllProfiles } from '@/store/profile'
import { closeProjectDialog } from '@/store/projects'

import { applyFoldersConfig, type FoldersConfigOptions } from './folders-fixture'
import { $athenaFoldersOn, athenaFoldersActive } from './gate'
import { UPSTREAM_WHEN_OFF_CHECKS } from './upstream-when-off'

const OFF_BUILDS: readonly (readonly [string, Record<string, 'off' | 'on'>, FoldersConfigOptions])[] = [
  ['the Athena build with row F18 off', { F18: 'off' }, {}],
  ['a stock build with the build defaults', {}, { variant: 'stock' }],
  ['no client-config snapshot', {}, { snapshot: false }]
]

let restore: () => void = () => {}

beforeEach(() => {
  $showAllProfiles.set(false)
  resetSidebarView()
})

afterEach(() => {
  cleanup()
  closeProjectDialog()
  restore()
  resetSidebarView()
})

describe.each(OFF_BUILDS)('%s: the left panel and the new-chat actions are upstream’s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test.each(UPSTREAM_WHEN_OFF_CHECKS.map(check => [check.name, check] as const))('%s', async (_check, { run }) => {
    await run()
  })
})

describe('when folders are active', () => {
  test('only the Athena build with rows F18 and F18p on', () => {
    restore = applyFoldersConfig({})
    expect(athenaFoldersActive()).toBe(true)
    restore()
    restore = applyFoldersConfig({ F18p: 'off' })
    expect(athenaFoldersActive()).toBe(false)
    restore()
    restore = applyFoldersConfig({ F18: 'on' }, { variant: 'stock' })
    expect($athenaFoldersOn.get()).toBe(false)
  })
})
