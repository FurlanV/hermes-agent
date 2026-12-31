// @vitest-environment node
// F39 slice 11: main's record of what the user approved of a plan: what it takes from a window, and what it says of a file
// that is not its own. How it holds a job is in project-slices.test.ts and expedition-project-runs.test.ts.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { APPROVALS_FILE, comparedWith, forgetApprovals, ProjectApprovals } from './project-approvals'
import type { SliceWork } from './project-slices'

const SHA = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)
const MOST = { cpus: 4, gpus: 0, memoryMb: 8192, minutes: 60 }

let athenaDir = ''
let key: null | string = 'k'
let slice: SliceWork

const record = () =>
  new ProjectApprovals({ athenaDir, sign: text => key && createHash('sha256').update(key + text).digest('hex') })

const given = (more: object = {}, its: object = {}) => ({
  item: 'w_1', plan: 'n_1', project: 'p_1', slices: [{ most: MOST, sha256: SHA, slice: 's_1', ...its }], ...more
})

const sliceOf = (id: string) => (id === slice.id ? slice : null)
const approve = (approvals: ProjectApprovals, input: unknown = given()) => approvals.approve(input, sliceOf)

beforeEach(() => {
  athenaDir = mkdtempSync('/tmp/aapr-')
  key = 'k'
  slice = {
    confirmed: false,
    id: 's_1',
    item: 'w_1',
    most: MOST,
    names: [],
    over: false,
    place: 'hpc',
    plan: 'in_review',
    planId: 'n_1',
    planned: MOST,
    position: 1,
    project: 'p_1',
    script: { file: 'one.sh', folder: '/p', location: 'l_1', place: 'hpc', sha256: SHA },
    startedAt: 0,
    status: 'waiting',
    title: 'Align'
  }
})

afterEach(() => {
  forgetApprovals(athenaDir)
  rmSync(athenaDir, { force: true, recursive: true })
})

describe('an approval', () => {
  test('is kept, and is known after a start of the app', () => {
    expect(approve(record())).toEqual({ approved: ['s_1'], status: 'ok' })
    forgetApprovals(athenaDir)
    expect(record().of(slice)).toEqual({ most: MOST, plan: 'n_1', project: 'p_1', sha256: SHA, slice: 's_1' })
    expect(comparedWith(slice, record().of(slice)).confirmed).toBe(true)

    if (process.platform !== 'win32') {
      expect(statSync(path.join(athenaDir, APPROVALS_FILE)).mode & 0o777).toBe(0o600)
    }
  })

  test('is of one version of the plan', () => {
    approve(record())
    expect(record().of({ ...slice, planId: 'n_2' })).toBeNull()
    expect(record().of({ ...slice, project: 'p_2' })).toBeNull()
  })

  test.each<[string, object, object]>([
    ['another ticket', { item: 'w_2' }, {}],
    ['another version', { plan: 'n_2' }, {}],
    ['another project', { project: 'p_2' }, {}],
    ['no slice of it', {}, { slice: 's_2' }],
    ['another script than the plan has now', {}, { sha256: OTHER }],
    ['no script, where the plan has one', {}, { sha256: null }],
    ['another worst case than the plan has now', {}, { most: { ...MOST, minutes: 30 } }]
  ])('that names %s is left out', (_name, more, its) => {
    expect(approve(record(), given(more, its))).toEqual({ approved: [], status: 'ok' })
    expect(record().of(slice)).toBeNull()
  })

  test.each<[string, unknown]>([
    ['nothing', null],
    ['another field', { ...given(), level: 'small' }],
    ['no list', given({ slices: {} })],
    ['a hash that is none', given({}, { sha256: 'x' })],
    ['a worst case that is none', given({}, { most: { ...MOST, cpus: -1 } })],
    ['a path for an id', given({ item: '../x' })]
  ])('with %s is no request', (_name, input) => {
    expect(approve(record(), input)).toEqual({ status: 'bad_request' })
  })

  test('of a version that was approved before needs the script main showed', () => {
    const approvals = record()

    slice.plan = 'approved'
    expect(approve(approvals)).toEqual({ approved: [], status: 'ok' })
    approvals.showed('s_1', OTHER)
    expect(approve(approvals)).toEqual({ approved: [], status: 'ok' })
    approvals.showed('s_1', SHA)
    expect(approve(approvals)).toEqual({ approved: ['s_1'], status: 'ok' })
    slice.plan = 'superseded'
    expect(approve(approvals)).toEqual({ approved: [], status: 'ok' })
  })

  test('takes the place of the one before', () => {
    approve(record())
    slice = { ...slice, planned: { ...MOST, minutes: 90 } }
    expect(approve(record(), given({}, { most: slice.planned }))).toMatchObject({ status: 'ok' })
    expect(record().of(slice)!.most.minutes).toBe(90)
    expect(JSON.parse(readFileSync(path.join(athenaDir, APPROVALS_FILE), 'utf8')).approved).toHaveLength(1)
  })
})

describe('a plan that has something else than the record', () => {
  test.each<[string, (plan: SliceWork) => SliceWork, number]>([
    ['another script', plan => ({ ...plan, script: { ...plan.script!, sha256: OTHER } }), 60],
    ['no script', plan => ({ ...plan, script: null }), 60],
    ['a higher worst case', plan => ({ ...plan, planned: { ...MOST, minutes: 9999 } }), 60],
    ['a lower worst case', plan => ({ ...plan, planned: { ...MOST, minutes: 10 } }), 10]
  ])('%s: it is not confirmed, and the smaller worst case counts', (_name, change, minutes) => {
    approve(record())
    expect(comparedWith(change(slice), record().of(slice))).toMatchObject({ confirmed: false, most: { ...MOST, minutes } })
  })
})

describe('the file', () => {
  const change = (next: (data: { approved: object[] }) => unknown) => {
    const file = path.join(athenaDir, APPROVALS_FILE)

    writeFileSync(file, JSON.stringify(next(JSON.parse(readFileSync(file, 'utf8')))))
  }

  test.each<[string, () => void]>([
    ['is gone', () => rmSync(path.join(athenaDir, APPROVALS_FILE))],
    ['is no JSON', () => writeFileSync(path.join(athenaDir, APPROVALS_FILE), '{')],
    ['has no signature', () => change(data => ({ ...data, sig: undefined }))],
    ['has another script', () => change(data => ({ ...data, approved: [{ ...data.approved[0], sha256: OTHER }] }))],
    ['has another worst case', () => change(data => ({ ...data, approved: [{ ...data.approved[0], most: { ...MOST, gpus: 8 } }] }))],
    ['is of another version', () => change(data => ({ ...data, v: 2 }))]
  ])('that %s confirms nothing, and the next approval makes it anew', (_name, damage) => {
    approve(record())
    damage()
    forgetApprovals(athenaDir)
    expect(record().of(slice)).toBeNull()
    expect(approve(record())).toEqual({ approved: ['s_1'], status: 'ok' })
    expect(record().of(slice)).not.toBeNull()
  })

  test('is not made without a key, and is not lost while the secret store is locked', () => {
    key = null
    expect(approve(record())).toEqual({ status: 'not_saved' })
    key = 'k'
    approve(record())
    forgetApprovals(athenaDir)
    key = null
    expect(record().of(slice)).toBeNull()
    expect(approve(record())).toEqual({ status: 'not_saved' })
    key = 'k'
    expect(record().of(slice)).not.toBeNull()
  })
})
