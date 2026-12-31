// F39 slice 04: the words for a project's folders, and the guess of what a folder holds.
import { describe, expect, test } from 'vitest'

import { gitWords, placeLine, placeStatus, type Reach } from './location-words'
import { guessHolds } from './locations'
import { GIT, homeFolder, onHpc } from './locations-fixture'

const reach: Reach = {
  expedition: { baseUrl: 'https://workbench.example.org', key: { canSave: true, saved: true } },
  hpc: 'connected'
}

const NO_REPOSITORY_NAMES: [string[], string][] = [
  [['align.py', 'plot.R', 'src/'], 'code'],
  [['README.md', 'counts.csv', 'reads.fastq.gz', 'raw/'], 'data'],
  [['Protocol.docx', 'methods.pdf', 'samples.xlsx'], 'documents'],
  [['align.py', 'counts.csv', 'notes.md'], 'mixed'],
  [['holiday.jpg'], 'mixed'],
  [[], 'mixed']
]

test.each(NO_REPOSITORY_NAMES)('%j holds: %s', (names, holds) => {
  expect(guessHolds(names, false)).toBe(holds)
})

test('a repository holds code, whatever is in it', () => {
  expect(guessHolds(['counts.csv'], true)).toBe('code')
})

describe('the line on a place', () => {
  test('a folder that is a repository, and one that is not', () => {
    const home = homeFolder()
    const hpc = onHpc()

    expect(placeLine(home, [home, hpc])).toBe('Documents · main folder')
    expect(placeLine(hpc, [home, hpc])).toBe('Code · Git repository, branch main')
    expect(gitWords({ ...GIT, branch: '' })).toBe('Git repository')
  })

  test('copies of one repository say which is the main one', () => {
    const home = homeFolder({ git: GIT, holds: 'code', is_main: false })
    const hpc = onHpc({ same_as: home.id })

    expect(placeLine(hpc, [home, hpc])).toBe('Code · Git repository, branch main · main copy')
    expect(placeLine(home, [home, hpc])).toBe(
      'Code · Git repository, branch main · copy of the one on the HPC · main folder'
    )
  })
})

describe('how a place is', () => {
  const hpc = { place: 'hpc', state: 'ok' } as const
  const expedition = { place: 'expedition', state: 'read_only' } as const

  test('a place that can be reached is as it was found', () => {
    expect(placeStatus(hpc, reach)).toEqual({ look: 'good', text: 'Connected' })
    expect(placeStatus({ ...hpc, state: 'missing' }, reach).text).toBe('Not found')
    expect(placeStatus({ ...hpc, state: 'unknown' }, reach).text).toBe('Cannot be read')
    expect(placeStatus(expedition, reach).text).toBe('Read only')
  })

  test.each([
    ['not_connected', 'Not connected', 'connect'],
    ['waiting', 'Waiting for sign-in', undefined],
    ['not_set_up', 'Not set up', 'hpc'],
    ['off', 'Not available', undefined]
  ] as const)('the HPC %s: %s', (state, text, action) => {
    expect(placeStatus(hpc, { ...reach, hpc: state })).toMatchObject({ text, ...(action ? { action } : {}) })
    expect(placeStatus({ place: 'laptop', state: 'ok' }, { ...reach, hpc: state }).text).toBe('Connected')
  })

  test('Expedition off for the role, without a key, with a refused one, and paused', () => {
    const at = (state: null | Partial<NonNullable<Reach['expedition']>>) =>
      placeStatus(expedition, { ...reach, expedition: state && { ...reach.expedition!, ...state } })

    expect(at(null)).toEqual({ look: 'quiet', text: 'Not available' })
    expect(at({ key: { canSave: true, saved: false } })).toMatchObject({ action: 'expedition', text: 'Not set up' })
    expect(at({ key: { canSave: true, refused: true, saved: true } })).toMatchObject({ text: 'Key refused' })
    expect(at({ paused: true }).text).toBe('Paused')
  })
})
