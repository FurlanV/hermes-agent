import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { $sidebarShowArchived } from '@/store/layout'
import { $activeGatewayProfile, $profiles, setShowAllProfiles } from '@/store/profile'

import { applyFoldersConfig, type FoldersConfigOptions } from '../folders/folders-fixture'

import { $panelSectionsOn } from './layout'

let restore = () => {}

const withConfig = (features: Record<string, 'off' | 'on'> = {}, options?: FoldersConfigOptions) => {
  restore()
  restore = applyFoldersConfig(features, options)

  return $panelSectionsOn.get()
}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  $profiles.set([])
  setShowAllProfiles(false)
  $sidebarShowArchived.set(false)
})

afterEach(() => {
  restore()

  restore = () => {}
  setShowAllProfiles(false)
  $profiles.set([])
  $sidebarShowArchived.set(false)
})

describe('when the left panel has the three sections (F24)', () => {
  it('has them by default, with or without the look', () => {
    expect(withConfig()).toBe(true)
    expect(withConfig({ F37: 'off' })).toBe(true)
  })

  it("has upstream's sections with its row off, with folders off, or with projects off", () => {
    expect(withConfig({ F24: 'off' })).toBe(false)
    expect(withConfig({ F18: 'off' })).toBe(false)
    expect(withConfig({ F18p: 'off' })).toBe(false)
  })

  it('never has them in a stock build or without a client config', () => {
    expect(withConfig({}, { variant: 'stock' })).toBe(false)
    expect(withConfig({}, { snapshot: false })).toBe(false)
  })

  it('leaves the archived list and the all-profiles view to upstream', () => {
    withConfig()
    $sidebarShowArchived.set(true)
    expect($panelSectionsOn.get()).toBe(false)
    $sidebarShowArchived.set(false)

    $profiles.set([{ name: 'default' }, { name: 'work' }] as never)
    expect($panelSectionsOn.get()).toBe(true)
    setShowAllProfiles(true)
    expect($panelSectionsOn.get()).toBe(false)
  })
})
