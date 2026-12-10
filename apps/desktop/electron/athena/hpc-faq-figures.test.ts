// F23 slice 06: no limit of the HPC team's FAQ is written into the Desktop's HPC code or texts. The FAQ gives rules,
// the cluster gives numbers: the tiers' longest times and jobs per user are read from the cluster at each connection
// (hpc-tiers.ts), and the FAQ's figures were already out of date when it was read (the plan's "rule the design
// follows"). The figures the cluster reported on 2026-12-10 are searched for too: written down, they would go stale
// the same way.
//
// The search: a tier named with one of its figures in the same sentence, or two of a row's job counts in one
// sentence. A figure on its own is too common to search for. The plugin and the companion skill have the same test
// in athena (tests/client/test_hpc_cluster_texts.py). Tests and test helpers are not searched: they hold made-up
// numbers, and this file holds the figures it searches for.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

interface Row {
  /** The longest wall time, in the forms a text could write it. */
  wall: readonly string[]
  /** Jobs per user: running, then submitted. */
  jobs: readonly string[]
  name: string
}

const WALLS = {
  day: ['1-00:00:00', '24:00:00', '1 day', '24 h'],
  days15: ['15-00:00:00', '15 days', '15 d'],
  days3: ['3-00:00:00', '3 days', '72 h'],
  hours6: ['06:00:00', '6:00:00', '6 h', '6 hours']
}

/** The FAQ's QoS table ("HPC FAQ" on the HPC wiki, read on 2026-12-09). */
const FAQ: readonly Row[] = [
  { jobs: ['400', '2000'], name: 'short', wall: WALLS.hours6 },
  { jobs: ['300', '1500'], name: 'medium', wall: WALLS.day },
  { jobs: ['200', '1000'], name: 'long', wall: WALLS.days3 },
  { jobs: ['50', '250'], name: 'extralong', wall: WALLS.days15 },
  { jobs: ['3', '15'], name: 'gen_gpu', wall: ['10-00:00:00', '10 days'] },
  { jobs: ['2', '10'], name: 'gen_bigmem', wall: ['10-00:00:00', '10 days'] },
  { jobs: ['5', '25'], name: 'interactive', wall: ['2-00:00:00', '2 days'] }
]

/** What the cluster reported on 2026-12-10 (F23 slice 02). */
const CLUSTER: readonly Row[] = [
  { jobs: ['550', '2300'], name: 'short', wall: [] },
  { jobs: ['400', '1700'], name: 'medium', wall: [] },
  { jobs: ['350', '1000'], name: 'long', wall: [] }
]

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Within one sentence (no full stop, semicolon or line between): what this search counts as written together. */
const SAME_SENTENCE = '[^.;\\n]{0,80}?'

/** The places in a text where a row's figures are written, as `<row>: <what matched>`. */
function figuresIn(text: string, rows: readonly Row[] = [...FAQ, ...CLUSTER]): string[] {
  const found: string[] = []

  for (const row of rows) {
    const figures = [...row.wall, ...row.jobs].map(figure => `(?<![\\w:-])${escape(figure)}(?![\\w:])`).join('|')
    const named = new RegExp(`\\b${escape(row.name)}\\w*\\b${SAME_SENTENCE}(?:${figures})`, 'gi')
    const [running, submitted] = row.jobs.map(escape)
    const counts = new RegExp(`(?<![\\w.])${running}(?![\\w.])${SAME_SENTENCE}(?<![\\w.])${submitted}(?![\\w.])`, 'g')

    for (const match of [...text.matchAll(named), ...(running!.length > 1 ? text.matchAll(counts) : [])]) {
      found.push(`${row.name}: ${match[0]}`)
    }
  }

  return found
}

const DESKTOP = path.resolve(__dirname, '../..')

/** The Desktop's HPC sources: main's and the renderer's, without tests, test helpers and fixtures. */
function hpcSources(): string[] {
  const folders = [path.join(DESKTOP, 'electron/athena'), path.join(DESKTOP, 'src/athena/managed')]

  return folders.flatMap(folder =>
    readdirSync(folder)
      .filter(name => /^hpc-.*\.tsx?$/.test(name) && !/\.test(-helper)?\.tsx?$|fixture/.test(name))
      .map(name => path.join(folder, name))
  )
}

describe('no limit of the FAQ, nor one the cluster reported, is written into the Desktop', () => {
  test('the search finds a figure written with its tier, or two counts of a row together', () => {
    expect(figuresIn('The short tier allows 400 jobs at once.')).toHaveLength(1)
    expect(figuresIn('Up to 400 running and 2000 submitted per user.')).toEqual(['short: 400 running and 2000'])
    expect(figuresIn('extralong (15 days)')).toHaveLength(1)
    expect(figuresIn('Jobs in short run for up to 6 h.')).toHaveLength(1)
    expect(
      figuresIn(`Tier \${tier.name} (up to \${time}): up to \${tier.maxRunning} of your jobs run at once.`)
    ).toEqual([])
    // A figure alone, or a tier with another sentence's number, is not one.
    expect(figuresIn('const TIMEOUT_MS = 2000')).toEqual([])
    expect(figuresIn('Short on purpose. 400 ms is enough.')).toEqual([])
  })

  test('in none of the HPC sources of main and the renderer', () => {
    const sources = hpcSources()

    expect(sources.length).toBeGreaterThan(40)
    expect(sources.some(file => file.endsWith('hpc-job-dialog.tsx'))).toBe(true)
    expect(sources.some(file => file.endsWith('hpc-tier-types.ts'))).toBe(true)

    for (const file of sources) {
      expect(figuresIn(readFileSync(file, 'utf8')), path.relative(DESKTOP, file)).toEqual([])
    }
  })
})
