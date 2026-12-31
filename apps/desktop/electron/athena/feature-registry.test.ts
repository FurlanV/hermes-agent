import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  buildDefault,
  exportedFeatureRegistry,
  FEATURE_ROWS,
  featureEntryFilter,
  featureMode,
  featureStates,
  rowsForEntry
} from './feature-registry'

const EXPORT_FILE = path.join(import.meta.dirname, 'features.json')
const sickkids = path.join(homedir(), 'Documents/Projects/sickkids')

const ATHENA_COPY = path.join(
  process.env.ATHENA_REPO ?? path.join(sickkids, 'athena'),
  'shared/athena_schemas/src/athena_schemas/data/features.json'
)

const PLAN = path.join(
  process.env.ATHENA_OKF ?? path.join(sickkids, 'okf'),
  'backlog/2026-11-09-managed-client/overview.md'
)

/** Rows added after the F02 audit, in registry order (the audit table does not list them). */
const LATER_ROWS = [
  'F05',
  'R02',
  'F36',
  'F36b',
  'F37',
  'F37b',
  'F37c',
  'F37d',
  'F18p',
  'F18',
  'F24',
  'F39',
  'F39b',
  'F39c',
  'F39d',
  'F39e',
  'F39f',
  'F39g',
  'P10',
  'F28',
  'F27',
  'F23',
  'F19',
  'F20'
]

const AUDIT_ROWS = FEATURE_ROWS.filter(row => !LATER_ROWS.includes(row.id))

const exported = () => `${JSON.stringify(exportedFeatureRegistry(), null, 2)}\n`

describe('the feature registry', () => {
  test('holds every audit row once: S01–S124 with the a/b splits, then the rows later plans added', () => {
    const ids = FEATURE_ROWS.map(row => row.id)

    const expected = Array.from({ length: 124 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`).flatMap(id =>
      ['S08', 'S70', 'S118'].includes(id) ? [`${id}a`, `${id}b`] : [id]
    )

    expect(ids).toEqual([...expected, ...LATER_ROWS])
  })

  test('has the audit totals: 40 keep, 65 disable, 22 remove', () => {
    const count = (mark: string) => AUDIT_ROWS.filter(row => row.mark === mark).length

    expect([count('keep'), count('disable'), count('remove')]).toEqual([40, 65, 22])
  })

  test('F05, local models over the HPC bridge: off by default, and its IPC channels are its entries', () => {
    const f05 = FEATURE_ROWS.find(row => row.id === 'F05')

    expect(f05).toMatchObject({ area: 'Local models', entries: ['ipc:athena:hpc-bridge:*'], mark: 'disable' })
    expect(rowsForEntry('ipc:athena:hpc-bridge:connect')).toEqual(['F05'])

    const allowed = (config: unknown) => featureEntryFilter(config)('ipc:athena:hpc-bridge:status')

    expect(allowed({})).toBe(false)
    expect(allowed({ features: { F05: 'on' } })).toBe(true)
  })

  test('R02, the upstream setup: off by default, switched on by its own flag, and no entry reaches it', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'R02')).toMatchObject({ area: 'Install', entries: [], mark: 'disable' })
    expect(featureStates({}).flag('R02')).toBe(false)
    expect(featureStates({ features: { R02: 'on' } }).flag('R02')).toBe(true)
  })

  test('F37d, the overview of a project: on by default, and off it refuses the overview RPCs only', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F37d')).toMatchObject({ area: 'Projects', mark: 'keep' })
    expect(rowsForEntry('rpc:overview.set')).toEqual(['F37d'])
    expect(featureEntryFilter({})('rpc:overview.get')).toBe(true)

    const off = featureEntryFilter({ features: { F37d: 'off' } })

    expect([off('rpc:overview.get'), off('rpc:overview.set'), off('rpc:folders.instructions.get')]).toEqual([
      false,
      false,
      true
    ])
  })

  test('F39, the Project section: off by default, on by its flag, with its channels and the calls of its plugin', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39')).toEqual({
      area: 'Projects',
      entries: ['ipc:athena:projects:*', 'rpc:plugin.athena_projects.*'],
      id: 'F39',
      mark: 'disable',
      title: 'The Project section'
    })
    expect(rowsForEntry('ipc:athena:projects:run-submit')).toEqual(['F39'])
    expect(featureStates({}).flag('F39')).toBe(false)
    expect(featureEntryFilter({})('ipc:athena:projects:runs')).toBe(false)
    expect(featureEntryFilter({})('rpc:plugin.athena_projects.work.get')).toBe(false)

    const on = { features: { F39: 'on' } }

    expect(featureStates(on).flag('F39')).toBe(true)
    expect(featureEntryFilter(on)('ipc:athena:projects:runs')).toBe(true)
    expect(featureEntryFilter(on)('rpc:plugin.athena_projects.work.get')).toBe(true)
  })

  test('F39b, tasks picked up from chats: off by default, with only the calls that answer a suggestion', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39b')).toEqual({
      area: 'Projects',
      entries: ['rpc:plugin.athena_projects.suggestion.*'],
      id: 'F39b',
      mark: 'disable',
      title: 'The Project section: tasks picked up from chats'
    })

    const keep = 'rpc:plugin.athena_projects.suggestion.keep'

    expect(rowsForEntry(keep)).toEqual(['F39b'])
    expect(featureEntryFilter({})(keep)).toBe(false)
    expect(featureEntryFilter({ features: { F39: 'on' } })(keep)).toBe(false)
    expect(featureEntryFilter({ features: { F39: 'on', F39b: 'on' } })(keep)).toBe(true)
  })

  test('F39c, a ticket becomes a plan: off by default; a plan that exists can be read with it off', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39c')).toEqual({
      area: 'Projects',
      entries: ['ipc:athena:projects:slice-*', 'rpc:plugin.athena_projects.plan.*', 'rpc:plugin.athena_projects.slice.*'],
      id: 'F39c',
      mark: 'disable',
      title: 'The Project section: a ticket becomes a plan'
    })

    const start = 'rpc:plugin.athena_projects.plan.start'

    expect(rowsForEntry(start)).toEqual(['F39c'])
    expect(featureEntryFilter({ features: { F39: 'on' } })(start)).toBe(false)
    expect(featureEntryFilter({ features: { F39: 'on', F39c: 'on' } })(start)).toBe(true)
    expect(featureEntryFilter({ features: { F39: 'on' } })('rpc:plugin.athena_projects.plans.get')).toBe(true)
  })

  test('F39d, small jobs run without asking: off by default, with only their channels', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39d')).toEqual({
      area: 'Projects',
      entries: ['ipc:athena:projects:small-*'],
      id: 'F39d',
      mark: 'disable',
      title: 'The Project section: small jobs run without asking'
    })

    for (const entry of ['ipc:athena:projects:small-run', 'ipc:athena:projects:small-allow']) {
      expect(rowsForEntry(entry)).toEqual(['F39d'])
      expect(featureEntryFilter({ features: { F39: 'on', F39c: 'on' } })(entry)).toBe(false)
      expect(featureEntryFilter({ features: { F39: 'on', F39c: 'on', F39d: 'on' } })(entry)).toBe(true)
    }

    expect(featureStates({}).flag('F39d')).toBe(false)
  })

  test('F39e, the files of all places: off by default, with only the listing of them', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39e')).toEqual({
      area: 'Projects',
      entries: ['ipc:athena:projects:files-*', 'rpc:plugin.athena_projects.files.*'],
      id: 'F39e',
      mark: 'disable',
      title: 'The Project section: files over all places'
    })

    for (const entry of ['ipc:athena:projects:files-hpc', 'rpc:plugin.athena_projects.files.list']) {
      expect(rowsForEntry(entry)).toEqual(['F39e'])
      expect(featureEntryFilter({ features: { F39: 'on' } })(entry)).toBe(false)
      expect(featureEntryFilter({ features: { F39: 'on', F39e: 'on' } })(entry)).toBe(true)
    }
  })

  test('F39f, the board: off by default, with only the calls that answer a proposal', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39f')).toEqual({
      area: 'Projects',
      entries: ['rpc:plugin.athena_projects.proposal.*'],
      id: 'F39f',
      mark: 'disable',
      title: 'The Project section: the board'
    })

    const answer = 'rpc:plugin.athena_projects.proposal.answer'

    expect(rowsForEntry(answer)).toEqual(['F39f'])
    expect(featureEntryFilter({})(answer)).toBe(false)
    expect(featureEntryFilter({ features: { F39: 'on' } })(answer)).toBe(false)
    expect(featureEntryFilter({ features: { F39: 'on', F39f: 'on' } })(answer)).toBe(true)
  })

  test('F39g, the Inbox of all projects: off by default, with its page; hermes’s own Inbox stays with S113', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'F39g')).toEqual({
      area: 'Projects',
      entries: ['route:/projects-inbox'],
      id: 'F39g',
      mark: 'disable',
      title: 'The Project section: the Inbox of all projects'
    })
    expect(rowsForEntry('route:/inbox')).toEqual(['S113'])
    expect(featureEntryFilter({ features: { F39: 'on' } })('route:/projects-inbox')).toBe(false)

    const on = featureEntryFilter({ features: { F39: 'on', F39g: 'on' } })

    expect([on('route:/projects-inbox'), on('route:/inbox')]).toEqual([true, false])
  })

  test('P10, Backup & Transfer: backup off by default, on by its flag; the transfer to Hermes Cloud stays S84', () => {
    expect(FEATURE_ROWS.find(row => row.id === 'P10')).toMatchObject({ area: 'Backup & Transfer', mark: 'disable' })
    expect(rowsForEntry('settings:backup')).toEqual(['P10'])
    expect(rowsForEntry('palette:set-transfer-to-cloud')).toEqual(['S84'])
    expect(rowsForEntry('rest:/api/ops/transfer/restore')).toEqual(['S84'])

    const off = featureEntryFilter({})
    const on = featureEntryFilter({ features: { P10: 'on' } })

    expect([off('settings:backup'), off('palette:set-backup-agent')]).toEqual([false, false])
    expect([on('settings:backup'), on('palette:set-backup-agent')]).toEqual([true, true])
    expect([off('palette:set-transfer-to-cloud'), on('palette:set-transfer-to-cloud')]).toEqual([false, false])
    expect([on('palette:sp-backup-agent'), off('palette:sp-backup-agent'), on('palette:sp-transfer-to-cloud')]).toEqual([
      true,
      false,
      false
    ])
  })

  // The plan's table is the source; this keeps the registry from drifting from it.
  test.skipIf(!existsSync(PLAN))('matches the marks in the plan audit (section A)', () => {
    const audit = new Map<string, string>()
    const MARKS: Record<string, string> = { disable: 'disable', keep: 'keep', remove: 'remove' }

    for (const line of readFileSync(PLAN, 'utf8').split('\n')) {
      const cells = line.split('|').map(cell => cell.trim())
      const id = cells[1]

      if (/^S\d+[ab]?$/.test(id ?? '')) {
        const rec = cells[4].replace(/\*/g, '').toLowerCase().split(/[ (]/)[0]
        audit.set(id, MARKS[rec] ?? rec)
      }
    }

    expect(Object.fromEntries(AUDIT_ROWS.map(row => [row.id, row.mark]))).toEqual(Object.fromEntries(audit))
  })

  test('build defaults: keep on, disable off, remove has no flag', () => {
    expect([buildDefault('keep'), buildDefault('disable'), buildDefault('remove')]).toEqual(['on', 'off', null])
  })

  test('entry ids are unique within a row and well-formed', () => {
    for (const row of FEATURE_ROWS) {
      expect(new Set(row.entries).size, row.id).toBe(row.entries.length)

      for (const entry of row.entries) {
        expect(entry, row.id).toMatch(
          /^(settings|settings-control|config-field|setting|credential|keybind|route|command-center|palette|statusbar|nav|slash|error-action|deep-link|plugin|pane|dialog|rest|rpc|ipc|env|devtools|slot|composer|message-action):[^*]*\*?$/
        )
      }
    }
  })
})

describe('the exported registry (features.json)', () => {
  test('matches the registry (ATHENA_WRITE_FEATURES=1 rewrites it)', () => {
    if (process.env.ATHENA_WRITE_FEATURES === '1') {
      writeFileSync(EXPORT_FILE, exported())
    }

    expect(readFileSync(EXPORT_FILE, 'utf8'), 'features.json is stale: run with ATHENA_WRITE_FEATURES=1').toBe(
      exported()
    )
  })

  test('has ids, marks and build defaults for the admin API, and the config keys to pin for the applier', () => {
    const doc = exportedFeatureRegistry()

    expect(doc.features.find(row => row.id === 'S82')).toEqual({
      id: 'S82',
      mark: 'disable',
      default: 'off',
      area: 'Providers',
      title: 'Local models (Hugging Face downloads, local server)',
      config_keys: []
    })
    expect(doc.features.find(row => row.id === 'S41')?.config_keys).toEqual(['terminal.persistent_shell'])
    expect(doc.features.find(row => row.id === 'S77')?.default).toBeNull()
  })

  test.skipIf(!existsSync(ATHENA_COPY))('the athena copy is current', () => {
    expect(readFileSync(ATHENA_COPY, 'utf8'), `copy ${EXPORT_FILE} to ${ATHENA_COPY}`).toBe(exported())
  })
})

describe('evaluating flags', () => {
  test('build defaults with no exceptions', () => {
    const states = featureStates({})

    expect(['S06', 'S17', 'S82', 'S77'].map(states.on)).toEqual([true, true, false, false])
  })

  test('config exceptions: "on" opens a disable row, "off" closes a keep row; remove rows stay off', () => {
    const states = featureStates({ features: { S82: 'on', S17: 'off', S77: 'on', S999: 'on', S06: 'maybe' } })

    expect(['S82', 'S17', 'S77', 'S06'].map(states.on)).toEqual([true, false, false, true])
    expect(states.on('S999')).toBe(false)
  })

  test('master switch: report and off mean no filtering (remove rows still off); the flags stay readable', () => {
    expect(featureMode({})).toBe('enforce')
    expect(featureMode({ managed: { features: 'nonsense' } })).toBe('enforce')

    const off = featureStates({ managed: { features: 'off' }, features: { S17: 'off' } })
    expect(off.filtering).toBe(false)
    expect(['S82', 'S17', 'S77'].map(off.on)).toEqual([true, true, false])

    const report = featureStates({ managed: { features: 'report' } })
    expect(report.mode).toBe('report')
    expect(report.filtering).toBe(false)
    expect(['S82', 'S77'].map(report.on)).toEqual([true, false])
    expect(['S82', 'S17'].map(report.flag)).toEqual([false, true])
  })

  test('entries: exact beats a prefix, the longest prefix wins, unlisted entries are left alone', () => {
    expect(rowsForEntry('config-field:stt.provider')).toEqual(['S61'])
    expect(rowsForEntry('config-field:auxiliary.compression.timeout')).toEqual(['S59'])
    expect(rowsForEntry('credential:API_SERVER_KEY')).toEqual(['S99'])
    expect(rowsForEntry('config-field:terminal.docker_image')).toEqual(['S73'])
    expect(rowsForEntry('settings:config:model')).toBeNull()

    const filter = featureEntryFilter({})
    expect(filter('settings:config:model')).toBe(true)
    expect(filter('settings:billing')).toBe(false)
  })

  test('a shared page stays while any row on it is on', () => {
    // Providers holds S79–S82: hidden by default, back with S82 on, Local models only.
    expect(featureEntryFilter({})('settings:providers')).toBe(false)

    const s82 = featureEntryFilter({ features: { S82: 'on' } })
    expect(s82('settings:providers')).toBe(true)
    expect(s82('settings:providers/local')).toBe(true)
    expect(s82('settings:providers/accounts')).toBe(false)
  })
})
