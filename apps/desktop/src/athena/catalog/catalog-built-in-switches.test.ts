// @vitest-environment node
// F03 slice 05 (decision 1, a testing default): every built-in is on by default for every role, with its own switch.
// An admin lock still wins and shows Managed; an entry taken away from a role is not listed; with Files off, the
// cards that need it say so without turning it on.
import { describe, expect, test } from 'vitest'

import { BUNDLED_CATALOG, catalogCards, worksBestWithLine } from './catalog'

// F39 slice 01: feature row F39 switches the project-work plugin. No role lists it and it has no switch of its own.
const ALL = Object.keys(BUNDLED_CATALOG.entries).filter(id => id !== 'project-work')

// Gateway packages (stub-echo, EAGLE) are off by default and live in the catalog beside the built-ins.
// F28 slice 14: the Expedition plugin is experimental and off by default, so a new chat does not get its tool (as
// athena's tests/client/test_built_in_switches.py leaves it out).
const BUILT_INS = Object.values(BUNDLED_CATALOG.entries).filter(
  entry => entry.category === 'built-in' && entry.id !== 'expedition' && ALL.includes(entry.id)
)

const ROLES = ['researcher', 'clinician', 'trainee', 'admin']

// The compose seed's tools section for every role (athena deploy/compose/dev/client-config.roles.yaml).
const SEED = {
  available: ALL,
  default_on: ALL,
  experimental: ['browser', 'summarise-paper', 'data-cleaning-pandas'],
  locked_on: [] as string[]
}

const config = (tools: object) => ({ managed: { tools: 'enforce' }, tools })

describe('built-in switches', () => {
  test('every built-in is on by default, switchable and for every role', () => {
    for (const entry of BUILT_INS) {
      expect([entry.id, entry.default_on, entry.user_toggle, entry.roles]).toEqual([entry.id, true, true, ROLES])
    }

    const cards = catalogCards(config(SEED)).filter(card => card.entry.category === 'built-in')
    // With the seed listing every entry on, the Expedition card is on too.
    expect(cards).toHaveLength(15)
    expect(cards.filter(card => !card.on || card.managed)).toEqual([])
  })

  test('an entry that a feature row switches is not listed', () => {
    expect(BUNDLED_CATALOG.entries['project-work']).toMatchObject({ default_on: false, user_toggle: false })
    expect(catalogCards(config(SEED)).map(card => card.entry.id)).not.toContain('project-work')
  })

  test.each(ALL)('switching %s off turns off only its card', id => {
    const off = catalogCards(config(SEED), { [id]: false }).filter(card => !card.on)
    expect(off.map(card => card.entry.id)).toEqual([id])
  })

  test('an admin lock ignores the switch and shows Managed; an entry taken away is not listed', () => {
    const locked = catalogCards(config({ ...SEED, locked_on: ['files'] }), { files: false })
    expect(locked.find(card => card.entry.id === 'files')).toMatchObject({ managed: true, on: true })

    const removed = catalogCards(config({ ...SEED, available: ALL.filter(id => id !== 'terminal') }), { terminal: true })
    expect(removed.map(card => card.entry.id)).not.toContain('terminal')
  })

  test('with Files off, python and the curated skills say "Works best with Files" without forcing it on', () => {
    const cards = catalogCards(config(SEED), { files: false })
    const notes = Object.fromEntries(cards.map(card => [card.entry.id, worksBestWithLine(card)]))

    expect(Object.entries(notes).filter(([, note]) => note)).toEqual([
      ['data-cleaning-pandas', 'Works best with Files'],
      ['python', 'Works best with Files'],
      ['summarise-paper', 'Works best with Files']
    ].sort())
    expect(cards.find(card => card.entry.id === 'files')?.on).toBe(false)
    expect(catalogCards(config(SEED)).every(card => worksBestWithLine(card) === null)).toBe(true)

    const noFiles = catalogCards(config({ ...SEED, available: ALL.filter(id => id !== 'files') }))
    expect(worksBestWithLine(noFiles.find(card => card.entry.id === 'python')!)).toBe('Works best with Files')
  })
})
