// F39 slice 05, findings 5 to 8: what an agent can change on this computer, project-rules.json, projects.db, state.db and a
// `.git` file, never lets it do more. Each test changes one behind main's back and starts the app again.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { HpcCredentialCipher } from './hpc-credential'
import { PROJECT_NOTE_FILE, PROJECT_NOTE_KEY_FILE, sealProjectNote } from './project-note'
import type { ProjectLevel } from './project-rule-types'
import { forgetProjectRules, PROJECT_RULES_FILE, ProjectBindings, ProjectRules } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'

let athenaDir = ''
let at: Places
let open = true

/** A secret store that answers while `open`. */
const cipher: HpcCredentialCipher = {
  backend: () => 'darwin',
  decrypt: data => Buffer.from(data).reverse().toString('utf8'),
  encrypt: text => Buffer.from(text, 'utf8').reverse(),
  isAvailable: () => open
}

const rules = () => new ProjectRules({ athenaDir, max: () => 'small', on: () => true })
const inDir = (name: string) => path.join(athenaDir, name)
const read = (name: string) => JSON.parse(readFileSync(inDir(name), 'utf8'))
const set = (project: string, level: ProjectLevel) => expect(rules().set({ level, project }).status).toBe('ok')

/** The app starts again. */
const start = () => forgetProjectRules(athenaDir)

/** Something else than main writes the levels. */
const forge = (levels: Record<string, string>) =>
  writeFileSync(
    inDir(PROJECT_RULES_FILE),
    JSON.stringify({ projects: Object.fromEntries(Object.entries(levels).map(([id, level]) => [id, { level }])), v: 1 })
  )

beforeEach(() => {
  athenaDir = path.join(mkdtempSync('/tmp/apnt-'), 'athena')
  mkdirSync(athenaDir)
  open = true
  sealProjectNote(athenaDir, cipher)
  at = hermesPlaces(athenaDir)
  at.project('p_1', 'Careful', [at.folder('careful')])
  at.project('p_2', 'Open', [at.folder('open')])
  at.chat('one', at.folder('careful'))
  at.chat('two', at.folder('open'))
  at.chat('none', at.folder('other'))
})

afterEach(() => {
  forgetProjectRules(athenaDir)
  rmSync(path.dirname(athenaDir), { force: true, recursive: true })
})

describe('the levels', () => {
  test('a file that says more than main wrote changes nothing, and the page says so until the user sets a level', () => {
    set('p_1', 'suggests')
    forge({ p_1: 'asks' })
    start()
    expect(rules().view({ project: 'p_1' })).toMatchObject({ level: 'suggests', problem: 'changed' })
    expect(rules().view({ project: 'p_2' })).not.toHaveProperty('problem')
    set('p_1', 'suggests')
    start()
    expect(rules().view({ project: 'p_1' })).toEqual({ level: 'suggests', off: { small: 'not_yet' }, status: 'ok' })
  })

  test('a file that says less counts, and one that is gone leaves what main wrote', () => {
    set('p_1', 'asks')
    set('p_2', 'suggests')
    forge({ p_1: 'suggests', p_2: 'suggests' })
    start()
    expect(rules().view({ project: 'p_1' })).toMatchObject({ level: 'suggests', problem: 'changed' })
    rmSync(inDir(PROJECT_RULES_FILE))
    start()
    expect(rules().view({ project: 'p_2' })).toMatchObject({ level: 'suggests', problem: 'changed' })
  })

  test.each([
    ['the file is broken', () => writeFileSync(inDir(PROJECT_RULES_FILE), '{ "v": 1, "pro')],
    ['the note says more', () => writeFileSync(inDir(PROJECT_NOTE_FILE), readFileSync(inDir(PROJECT_NOTE_FILE), 'utf8').replace('suggests', 'asks'))],
    ['the note has no signature', () => writeFileSync(inDir(PROJECT_NOTE_FILE), JSON.stringify({ ...read(PROJECT_NOTE_FILE), sig: undefined }))],
    ['the note is no text of a note', () => writeFileSync(inDir(PROJECT_NOTE_FILE), '[]')],
    ['the note is gone', () => rmSync(inDir(PROJECT_NOTE_FILE))],
    ['the key is gone', () => rmSync(inDir(PROJECT_NOTE_KEY_FILE))],
    ['the key is another one', () => writeFileSync(inDir(PROJECT_NOTE_KEY_FILE), 'APRJNOTE\u0001nothing')]
  ])('%s: every project only suggests, and says so, until the user sets its level', (_name, change) => {
    set('p_1', 'suggests')
    set('p_2', 'asks')
    change()
    start()

    for (const project of ['p_1', 'p_2', 'p_3']) {
      expect(rules().level(project)).toBe('suggests')
    }

    expect(rules().view({ project: 'p_2' })).toMatchObject({ level: 'suggests', problem: 'unreadable' })
    set('p_2', 'asks')

    for (let times = 0; times < 2; times += 1) {
      expect(rules().view({ project: 'p_2' })).toEqual({ level: 'asks', off: { small: 'not_yet' }, status: 'ok' })
      // Setting one says nothing about the other.
      expect(rules().view({ project: 'p_1' })).toMatchObject({ level: 'suggests', problem: 'unreadable' })
      start()
    }

    set('p_1', 'asks')
    expect(rules().view({ project: 'p_1' })).not.toHaveProperty('problem')
  })

  test('going back to "asks" after a cancelled job does not raise a level that only the note, or no one, knows', () => {
    set('p_1', 'suggests')
    forge({ p_1: 'asks' })
    start()
    rules().fallBack('p_1', '2001')
    expect(rules().view({ project: 'p_1' })).toMatchObject({ level: 'suggests', problem: 'changed' })
    writeFileSync(inDir(PROJECT_RULES_FILE), 'broken')
    start()
    rules().fallBack('p_2', '2002')
    expect(rules().view({ project: 'p_2' })).toMatchObject({ level: 'suggests', problem: 'unreadable' })
  })

  test('the admin`s highest level does not write over a file that cannot be read', () => {
    writeFileSync(inDir(PROJECT_RULES_FILE), '{')
    new ProjectRules({ athenaDir, max: () => 'asks', on: () => true }).tellMax()
    expect(readFileSync(inDir(PROJECT_RULES_FILE), 'utf8')).toBe('{')
  })

  test('a project main never saw is asked for each job', () => {
    set('p_1', 'suggests')
    at.project('p_9', 'New', [at.folder('new')])
    start()
    expect(rules().view({ project: 'p_9' })).toEqual({ level: 'asks', off: { small: 'not_yet' }, status: 'ok' })
  })

  test('the key is asked for only when there is something to sign or to check, and is in no file as it is', () => {
    rules().level('p_1')
    rules().forChat('none')
    expect(existsSync(inDir(PROJECT_NOTE_KEY_FILE))).toBe(false)
    set('p_1', 'suggests')
    expect(readFileSync(inDir(PROJECT_NOTE_KEY_FILE), 'latin1').startsWith('APRJNOTE')).toBe(true)
    expect(read(PROJECT_NOTE_FILE)).toEqual({
      chats: {},
      projects: { p_1: { level: 'suggests', name: 'Careful' } },
      sig: expect.stringMatching(/^[0-9a-f]{64}$/),
      v: 1
    })
  })

  test('while the secret store is locked every project only suggests, no level is set, and nothing is lost', () => {
    set('p_1', 'asks')
    start()
    open = false
    expect(rules().level('p_1')).toBe('suggests')
    expect(rules().set({ level: 'asks', project: 'p_1' })).toEqual({ status: 'not_saved' })
    open = true
    expect(rules().view({ project: 'p_1' })).toEqual({ level: 'asks', off: { small: 'not_yet' }, status: 'ok' })
  })

  test('without a secret store the note has no signature, and still says what the file does not', () => {
    const other = path.join(mkdtempSync('/tmp/apnt-'), 'athena')

    mkdirSync(other)

    const places = hermesPlaces(other)
    const plain = () => new ProjectRules({ athenaDir: other, max: () => 'small', on: () => true })

    places.project('p_1', 'Careful', [places.folder('careful')])
    plain().set({ level: 'suggests', project: 'p_1' })
    expect(JSON.parse(readFileSync(path.join(other, PROJECT_NOTE_FILE), 'utf8'))).not.toHaveProperty('sig')
    rmSync(path.join(other, PROJECT_RULES_FILE))
    forgetProjectRules(other)
    expect(plain().level('p_1')).toBe('suggests')
    rmSync(path.dirname(other), { force: true, recursive: true })
  })
})

describe('a chat main cannot place', () => {
  test('gets the lowest level any project has', () => {
    expect(rules().forChat('nobody')).toEqual({ level: 'asks', project: null })
    set('p_1', 'suggests')
    expect(rules().forChat('nobody')).toEqual({ level: 'suggests', project: null })
    expect(rules().forbids('nobody', 'large_job')).toEqual({ level: 'suggests', project: null })
    expect(rules().forChat(null)).toEqual({ level: 'suggests', project: null })
    rmSync(path.join(path.dirname(athenaDir), 'state.db'))
    expect(rules().forChat('two')).toEqual({ level: 'suggests', project: null })
  })

  test('is also one that is over, but not one that only was made shorter', () => {
    at.chat('two', at.folder('open'), { ended: 'closed' })
    expect(rules().forChat('two')).toEqual({ level: 'asks', project: null })
    expect(rules().shown('two')).toEqual({ chat: { known: false, title: null } })
    at.chat('two', at.folder('open'), { ended: 'compression', title: 'Align' })
    expect(rules().forChat('two')?.project?.id).toBe('p_2')
    expect(rules().shown('two')).toEqual({ chat: { known: true, title: 'Align' }, chatProject: 'Open' })
  })

  test('is every chat when the file of the projects is gone while a level is written down', () => {
    rmSync(path.join(path.dirname(athenaDir), 'projects.db'))
    // There never was one.
    expect(rules().forChat('none')).toBeNull()
    expect(rules().any()).toBe(false)
    at.project('p_1', 'Careful', [at.folder('careful')])
    set('p_1', 'suggests')
    rmSync(path.join(path.dirname(athenaDir), 'projects.db'))

    for (let times = 0; times < 2; times += 1) {
      expect(rules().forChat('none')).toEqual({ level: 'suggests', project: null })
      expect(rules().any()).toBe(true)
      start()
    }
  })
})

describe('a chat that is somewhere else', () => {
  const repository = (folder: string, of: string) => {
    mkdirSync(path.join(of, '.git'), { recursive: true })
    writeFileSync(path.join(folder, '.git'), `gitdir: ${folder}\n`)
    writeFileSync(path.join(folder, 'commondir'), path.join(of, '.git'))
  }

  test('through a .git file that names the repository of another project: the lower level of the two', () => {
    set('p_1', 'suggests')
    at.project('p_2', 'Open', [at.folder('open/much/deeper')])
    repository(at.folder('careful'), at.folder('open/much/deeper'))
    expect(rules().forChat('one')).toMatchObject({ level: 'suggests' })
    // Main never saw this one before.
    at.chat('fresh', at.folder('careful'))
    expect(rules().forChat('fresh')).toMatchObject({ level: 'suggests' })
    expect(rules().forbids('fresh', 'large_job')).not.toBeNull()
  })

  test.each([
    ['its row says another folder', () => at.chat('one', at.folder('open'))],
    ['its row says a folder of no project', () => at.chat('one', at.folder('other'))],
    ['the folder is in another project', () => at.project('p_2', 'Open', [path.join(at.folder('careful'))])],
    ['the project has the folder no more', () => at.project('p_1', 'Careful', [])]
  ])('%s: it keeps the lower level until the user accepts a session that says so', (_name, move) => {
    set('p_1', 'suggests')
    expect(rules().forChat('one')).toEqual({ level: 'suggests', project: { id: 'p_1', name: 'Careful' } })
    move()

    if (rules().projectOf('one') !== null && (rules().projectOf('one') as { id: string }).id === 'p_1') {
      // On a tie the project that was there first has the folder: make it the other one's alone.
      at.project('p_1', 'Careful', [])
    }

    start()

    const bindings = new ProjectBindings(rules())

    expect(rules().forChat('one')).toMatchObject({ level: 'suggests', moved: true })
    // Not refused for good: a new session is asked for, and its dialog says what changes.
    expect(rules().forbids('one', 'large_job')).toBeNull()
    expect(bindings.holds('k', 'one')).toBe(false)

    const shown = bindings.show('k', 'one')

    expect(shown.shown).toMatchObject({ projectBefore: 'Careful', projectMore: true })
    bindings.accept('k', shown)
    start()
    expect(rules().forChat('one')?.moved).toBeUndefined()
    expect(rules().forChat('one')?.level).not.toBe('suggests')
  })

  test('to where Athena may do less, the new level counts at once, and going back is a move too', () => {
    set('p_1', 'suggests')

    const bindings = new ProjectBindings(rules())

    bindings.accept('k', bindings.show('k', 'two'))
    expect(bindings.holds('k', 'two')).toBe(true)
    at.chat('two', at.folder('careful'))
    expect(rules().forChat('two')).toEqual({ level: 'suggests', project: { id: 'p_1', name: 'Careful' } })
    at.chat('two', at.folder('open'))
    expect(rules().forChat('two')).toMatchObject({ level: 'suggests', moved: true })
    // The session it had there is over, though nobody asked for it meanwhile.
    expect(bindings.holds('k', 'two')).toBe(false)
    expect(bindings.toldMoved('k')).toBe(true)
  })

  test('to a project where Athena may do the same, nothing is asked', () => {
    rules().forChat('one')
    at.chat('one', at.folder('open'))
    expect(rules().forChat('one')).toEqual({ level: 'asks', project: { id: 'p_2', name: 'Open' } })
  })
})
