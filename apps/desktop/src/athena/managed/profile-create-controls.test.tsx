// F36 slice 10: a profile can be created or imported from the rail, its condensed menu, the status bar's profile
// menu, the sidebar's filter menu, Manage profiles, the palette and `/import`. With row S122 off none of them is
// there, and no menu keeps an empty group; with it on all of them are. Manage profiles is there in both cases.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SidebarFilterMenu } from '@/app/chat/sidebar/filter-menu'
import { ProfileSwitcher } from '@/app/chat/sidebar/profile-dropdown-switcher'
import { ProfileRail } from '@/app/chat/sidebar/profile-switcher'
import { ProfilesView } from '@/app/profiles'
import { $interfaceMode } from '@/store/interface-mode'
import { $profiles, $showAllProfiles } from '@/store/profile'
import type { ProfileInfo } from '@/types/hermes'

import { featureEntryFilter } from '../../../electron/athena/feature-registry'

import { allowedPaletteGroups, isSlashCommandOffered } from './entry-points'
import { setFeatureFilter } from './features'

const profile = (name: string): ProfileInfo => ({
  has_env: false,
  is_default: name === 'default',
  model: null,
  name,
  path: `/p/${name}`,
  provider: null,
  skill_count: 0
})

const backend = vi.hoisted(() => ({ profiles: [] as unknown[] }))

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getActiveProfile: vi.fn(async () => ({ active: 'default', current: 'default' })),
  getProfiles: vi.fn(async () => ({ profiles: backend.profiles })),
  getProfileSoul: vi.fn(async () => ({ content: '', exists: true }))
}))

vi.mock('@/components/chat/code-editor', () => ({ CodeEditor: () => null }))

const NEW = 'New profile'
const IMPORT = 'Import profile…'
const MANAGE = 'Manage profiles…'
const GATEWAYS = 'Manage gateways…'

const setProfiles = (...names: string[]) => {
  backend.profiles = names.map(profile)
  $profiles.set(names.map(profile))
}

const show = (ui: ReactNode) => act(async () => void render(<MemoryRouter>{ui}</MemoryRouter>))

async function openMenu(trigger: HTMLElement): Promise<HTMLElement> {
  await act(async () => void fireEvent.keyDown(trigger, { key: 'Enter' }))

  return screen.findByRole('menu')
}

/** No separator first, last, or beside another one. */
function expectTidy(menu: HTMLElement) {
  const roles = [...menu.children].map(child => child.getAttribute('role'))

  expect(roles.length).toBeGreaterThan(0)
  expect(roles[0]).not.toBe('separator')
  expect(roles.at(-1)).not.toBe('separator')
  expect(roles.some((role, i) => role === 'separator' && roles[i + 1] === 'separator')).toBe(false)
}

beforeEach(() => {
  $interfaceMode.set('advanced')
  setProfiles('default', 'work')
})

afterEach(() => {
  cleanup()
  setFeatureFilter(null)
  $showAllProfiles.set(false)
})

describe.each([
  ['off', false],
  ['on', true]
] as const)('with S122 %s', (flag, shown) => {
  const count = shown ? 1 : 0

  beforeEach(() => setFeatureFilter(featureEntryFilter({ features: { S122: flag } })))

  test('the rail', async () => {
    await show(<ProfileRail />)

    expect(screen.queryAllByRole('button', { name: NEW })).toHaveLength(count)
    expect(screen.queryAllByRole('button', { name: IMPORT })).toHaveLength(count)
    expect(screen.getByRole('button', { name: MANAGE })).toBeTruthy()
  })

  test('the condensed rail menu', async () => {
    const names = Array.from({ length: 40 }, (_, i) => `p${i}`)
    setProfiles('default', ...names)
    await show(<ProfileRail />)
    const menu = await openMenu(screen.getByRole('button', { name: 'Profiles' }))

    expect(within(menu).queryAllByText(NEW)).toHaveLength(count)
    expect(within(menu).queryAllByText(IMPORT)).toHaveLength(count)
    expect(within(menu).getByText('p0')).toBeTruthy()
    expectTidy(menu)
  })

  test("the status bar's profile menu", async () => {
    await show(<ProfileSwitcher />)
    const menu = await openMenu(screen.getByRole('button', { name: /^Profiles: / }))

    expect(within(menu).queryAllByText(NEW)).toHaveLength(count)
    expect(within(menu).queryAllByText(IMPORT)).toHaveLength(count)
    expect(within(menu).getByText(MANAGE)).toBeTruthy()
    expectTidy(menu)
  })

  test("the filter menu's Profile group is there only when it holds something", async () => {
    await show(<SidebarFilterMenu />)
    const menu = await openMenu(screen.getByRole('button', { name: 'Filters' }))

    expect(within(menu).queryAllByRole('menuitem', { name: 'Profile' })).toHaveLength(count)
  })

  test("the filter menu's Profile group still narrows by profile", async () => {
    $showAllProfiles.set(true)
    await show(<SidebarFilterMenu />)
    const menu = await openMenu(screen.getByRole('button', { name: 'Filters' }))
    await act(async () => void fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Profile' }), { key: 'ArrowRight' }))
    const sub = screen.getAllByRole('menu').at(-1)!

    expect(within(sub).getByRole('menuitemcheckbox', { name: 'work' })).toBeTruthy()
    expect(within(sub).queryAllByText(NEW)).toHaveLength(count)
    expect(within(sub).queryAllByText(IMPORT)).toHaveLength(count)
    expectTidy(sub)
  })

  test('Manage profiles lists the profiles', async () => {
    await show(<ProfilesView onClose={() => undefined} />)

    expect(screen.getAllByRole('button', { name: 'work' }).length).toBeGreaterThan(0)
    expect(screen.queryAllByRole('button', { name: NEW })).toHaveLength(count)
  })

  test('the palette row and /import', () => {
    expect(allowedPaletteGroups([{ items: [{ id: 'profile.import' }] }])).toHaveLength(count)
    expect(allowedPaletteGroups([{ items: [{ id: 'profile.export' }] }])).toHaveLength(1)
    expect(isSlashCommandOffered(['/import'])).toBe(shown)
  })
})

describe('Manage gateways on the rail', () => {
  test.each([
    ['every connection mode off', {}, 0],
    ['S83 on', { S83: 'on' }, 1],
    ['S85 on', { S85: 'on' }, 1],
    ['S86 on', { S86: 'on' }, 1]
  ])('%s', async (_name, features, count) => {
    setFeatureFilter(featureEntryFilter({ features }))
    await show(<ProfileRail />)

    expect(screen.queryAllByRole('button', { name: GATEWAYS })).toHaveLength(count)
  })
})
