// F18 slice 06: in the Athena build, with rows F18 and F18p on, a Profile that never chose a grouping opens the left
// panel grouped by folder (upstream's Project grouping). A stored choice wins. Switching to date is remembered across
// a restart, and "Reset view" goes back to folders. With row F18 off, Projects off, in a stock build or with no
// snapshot, a fresh Profile opens grouped by date, as upstream ships. Chats outside any folder are filed under
// upstream's "Home". A restart is a fresh load of the store modules over the same localStorage.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { SessionInfo } from '@/hermes'

import type { FoldersConfigOptions } from './folders-fixture'

const GROUPED_KEY = 'hermes.desktop.agentsGroupedByWorkspace'
const GROUPING_KEY = 'hermes.desktop.sidebarGrouping'

let restore: () => void = () => {}

/** Load the store as a new window does, under this build and config. */
async function launch(features: Record<string, 'off' | 'on'> = {}, options: FoldersConfigOptions = {}) {
  restore()
  vi.resetModules()
  const fixture = await import('./folders-fixture')
  const layout = await import('@/store/layout')
  const profile = await import('@/store/profile')
  profile.$showAllProfiles.set(false)
  restore = fixture.applyFoldersConfig(features, options)

  return { ...layout, applyFoldersConfig: fixture.applyFoldersConfig }
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  restore()

  restore = () => {}
  window.localStorage.clear()
})

describe('a fresh Profile', () => {
  test('in the Athena build opens grouped by folder, and that is the view as it ships', async () => {
    const { $sidebarGrouping, $sidebarViewCustomized } = await launch()

    expect($sidebarGrouping.get()).toBe('project')
    expect($sidebarViewCustomized.get()).toBe(false)
    expect(window.localStorage.getItem(GROUPED_KEY)).toBeNull()
  })

  test.each([
    ['row F18 off', { F18: 'off' }, {}],
    ['Projects (row F18p) off', { F18p: 'off' }, {}],
    ['a stock build', {}, { variant: 'stock' }],
    ['no client-config snapshot', {}, { snapshot: false }]
  ] as const)('with %s opens grouped by date', async (_name, features, options) => {
    const { $sidebarGrouping, $sidebarViewCustomized } = await launch(features, options)

    expect($sidebarGrouping.get()).toBe('date')
    expect($sidebarViewCustomized.get()).toBe(false)
  })

  test('follows a config change: row F18 switched off goes back to date, and on again to folders', async () => {
    const { $sidebarGrouping, applyFoldersConfig } = await launch()

    restore()
    restore = applyFoldersConfig({ F18: 'off' })
    expect($sidebarGrouping.get()).toBe('date')
    restore()
    restore = applyFoldersConfig({})
    expect($sidebarGrouping.get()).toBe('project')
  })
})

describe('a stored grouping choice', () => {
  test('wins over the folder default: a Profile that picked status keeps status', async () => {
    window.localStorage.setItem(GROUPED_KEY, 'false')
    window.localStorage.setItem(GROUPING_KEY, 'status')
    const { $sidebarGrouping } = await launch()

    expect($sidebarGrouping.get()).toBe('status')
  })

  test('a Profile that picked date before keeps date', async () => {
    window.localStorage.setItem(GROUPED_KEY, 'false')
    const { $sidebarGrouping, $sidebarViewCustomized } = await launch()

    expect($sidebarGrouping.get()).toBe('date')
    expect($sidebarViewCustomized.get()).toBe(true)
  })

  test('a Project choice stays a Project choice with row F18 off, as upstream keeps it', async () => {
    window.localStorage.setItem(GROUPED_KEY, 'true')
    const { $sidebarGrouping } = await launch({ F18: 'off' })

    expect($sidebarGrouping.get()).toBe('project')
  })
})

describe('switching', () => {
  test('to date is remembered across a restart, and back to folders too', async () => {
    let store = await launch()

    store.setSidebarGrouping('date')
    expect(store.$sidebarGrouping.get()).toBe('date')
    expect(store.$sidebarViewCustomized.get()).toBe(true)

    store = await launch()
    expect(store.$sidebarGrouping.get()).toBe('date')

    store.setSidebarGrouping('project')
    store = await launch()
    expect(store.$sidebarGrouping.get()).toBe('project')
    expect(store.$sidebarViewCustomized.get()).toBe(false)
  })

  test('"Reset view" goes back to folders and forgets the choice', async () => {
    let store = await launch()

    store.setSidebarGrouping('status')
    store.resetSidebarView()
    expect(store.$sidebarGrouping.get()).toBe('project')
    expect(store.$sidebarViewCustomized.get()).toBe(false)
    expect(window.localStorage.getItem(GROUPED_KEY)).toBeNull()

    store = await launch()
    expect(store.$sidebarGrouping.get()).toBe('project')
  })

  test('the all-profiles view keeps its own date default', async () => {
    const store = await launch()
    const profile = await import('@/store/profile')

    profile.$showAllProfiles.set(true)
    expect(store.$sidebarGrouping.get()).toBe('date')
    expect(store.$sidebarViewCustomized.get()).toBe(false)
    profile.$showAllProfiles.set(false)
    expect(store.$sidebarGrouping.get()).toBe('project')
  })
})

describe('chats outside any folder', () => {
  test('are filed under upstream\'s "Home"; a chat in a folder under that folder', async () => {
    const { NO_PROJECT_ID, sessionBucketId } = await import('@/app/chat/sidebar/projects/workspace-groups')
    const folder = { folders: [{ path: '/Users/r/Documents/Athena/Paper' }], id: 'p_paper', name: 'Paper' }

    const session = (id: string, cwd: null | string) =>
      ({ cwd, id, last_active: 0, message_count: 1, title: id }) as unknown as SessionInfo

    const projects = [folder] as unknown as Parameters<typeof sessionBucketId>[1]

    expect(sessionBucketId(session('solo', null), projects)).toBe(NO_PROJECT_ID)
    expect(sessionBucketId(session('in', '/Users/r/Documents/Athena/Paper'), projects)).toBe('p_paper')
    expect(sessionBucketId(session('home', 'x'), projects, new Map([['home', NO_PROJECT_ID]]))).toBe(NO_PROJECT_ID)
  })
})
