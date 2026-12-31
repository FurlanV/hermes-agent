// F18 slice 01: the two feature rows of project folders. F18p is upstream's Projects (the project RPCs, the project
// tree in the left panel, the project dialog, the palette's Projects group, "Open folder as project"); F18 is
// Athena's folders, which later slices fill. Both are keep rows before P10, on by default, and an admin's flag turns
// either off. Neither reaches an entry another row lists, so with both on the Desktop answers as before.
import { describe, expect, test } from 'vitest'

import { rpcEntries } from './backend-policy'
import {
  exportedFeatureRegistry,
  FEATURE_ROWS,
  featureEntryFilter,
  featureStates,
  rowsForEntry
} from './feature-registry'
import {
  FOLDERS_FEATURE,
  OPEN_FOLDER_KEYBIND_ENTRY,
  PROJECT_DIALOG_ENTRY,
  PROJECT_TREE_ENTRY,
  PROJECTS_ENTRIES,
  PROJECTS_FEATURE,
  PROJECTS_PALETTE_ENTRY,
  PROJECTS_TREE_REST_ENTRY
} from './project-folders-types'

const PROJECT_RPCS = [
  'projects.add_folder',
  'projects.create',
  'projects.delete',
  'projects.discover_repos',
  'projects.list',
  'projects.project_sessions',
  'projects.record_repos',
  'projects.set_active',
  'projects.tree',
  'projects.update'
]

describe('feature rows F18p and F18, project folders', () => {
  test('are keep rows, in that order, just before P10', () => {
    const ids = FEATURE_ROWS.map(row => row.id)

    expect([PROJECTS_FEATURE, FOLDERS_FEATURE]).toEqual(['F18p', 'F18'])
    expect(ids.slice(ids.indexOf('F18p'), ids.indexOf('P10'))).toEqual([
      'F18p',
      'F18',
      'F24',
      'F39',
      'F39b',
      'F39c',
      'F39d',
      'F39e',
      'F39f',
      'F39g'
    ])
    expect(FEATURE_ROWS.find(row => row.id === 'F18p')).toMatchObject({
      area: 'Projects',
      entries: [...PROJECTS_ENTRIES],
      mark: 'keep'
    })
    expect(FEATURE_ROWS.find(row => row.id === 'F18')).toMatchObject({ area: 'Projects', mark: 'keep' })
    expect(exportedFeatureRegistry().features.filter(row => row.id.startsWith('F18'))).toEqual([
      {
        id: 'F18p',
        mark: 'keep',
        default: 'on',
        area: 'Projects',
        title: 'Projects: project tree, project dialog and project RPCs',
        config_keys: []
      },
      { id: 'F18', mark: 'keep', default: 'on', area: 'Projects', title: 'Projects: page, files and instructions', config_keys: [] }
    ])
  })

  test('are on by default, and each is off by its own flag', () => {
    expect(featureStates({}).flag('F18p')).toBe(true)
    expect(featureStates({}).flag('F18')).toBe(true)
    expect(featureStates({ features: { F18p: 'off' } }).flag('F18p')).toBe(false)
    expect(featureStates({ features: { F18p: 'off' } }).flag('F18')).toBe(true)
    expect(featureStates({ features: { F18: 'off' } }).flag('F18')).toBe(false)
    expect(featureStates({ features: { F18: 'off' } }).flag('F18p')).toBe(true)
  })

  test("every project JSON-RPC, the tree, the dialog, the palette rows and ⌘O are F18p's alone", () => {
    const on = featureEntryFilter({})
    const off = featureEntryFilter({ features: { F18p: 'off' } })

    const probes = [
      ...PROJECT_RPCS.map(method => `rpc:${method}`),
      PROJECTS_TREE_REST_ENTRY,
      PROJECT_TREE_ENTRY,
      PROJECT_DIALOG_ENTRY,
      'palette:project-open-folder',
      'palette:project-p_0123abcd',
      OPEN_FOLDER_KEYBIND_ENTRY
    ]

    expect(PROJECTS_PALETTE_ENTRY).toBe('palette:project-*')

    for (const entry of probes) {
      expect(rowsForEntry(entry), entry).toEqual(['F18p'])
      expect(on(entry), entry).toBe(true)
      expect(off(entry), entry).toBe(false)
    }

    // The JSON-RPC seam asks the method's own entry (backend-policy.ts).
    for (const method of PROJECT_RPCS) {
      expect(rpcEntries(method).every(off), method).toBe(false)
      expect(rpcEntries(method).every(on), method).toBe(true)
    }
  })

  test('report and off master switches hide nothing of Projects', () => {
    const config = (mode: string) => ({ features: { F18p: 'off' }, managed: { features: mode } })

    expect(featureEntryFilter(config('report'))(PROJECT_TREE_ENTRY)).toBe(true)
    expect(featureEntryFilter(config('off'))('rpc:projects.create')).toBe(true)
  })

  test('nothing else is theirs: session moves, Settings › Sessions and the workspace pages answer as before', () => {
    const others = [...new Set(FEATURE_ROWS.filter(row => !row.id.startsWith('F18')).flatMap(row => row.entries))]

    const probes = [
      ...others,
      'rpc:session.workspace.move',
      'rpc:session.cwd.set',
      'settings:sessions/default-directory',
      'palette:nav-new'
    ]

    const answers = (config: unknown) => probes.map(featureEntryFilter(config))

    for (const entry of PROJECTS_ENTRIES) {
      expect(others).not.toContain(entry)
    }

    expect(answers({ features: { F18p: 'off', F18: 'off' } })).toEqual(answers({}))
  })
})
