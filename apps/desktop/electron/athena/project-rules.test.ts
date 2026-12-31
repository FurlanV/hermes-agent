// F39 slice 05: how far Athena may go in a project: the table, the file, the admin's highest level, which project a chat
// is in, and the binding of a chat's session. Nothing here reaches a cluster.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { projectOfChat } from './project-chats'
import { PROJECT_LEVELS, PROJECT_RULES, projectAnswer, type ProjectLevel } from './project-rule-types'
import { forgetProjectRules, PROJECT_RULES_FILE, ProjectBindings, ProjectRules } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'

let athenaDir = ''
let at: Places
let max: ProjectLevel = 'small'
let on = true

const rules = () => new ProjectRules({ athenaDir, max: () => max, on: () => on })
const file = () => path.join(athenaDir, PROJECT_RULES_FILE)

const write = (value: unknown) => {
  writeFileSync(file(), typeof value === 'string' ? value : JSON.stringify(value))
  forgetProjectRules(athenaDir)
}

beforeEach(() => {
  athenaDir = path.join(mkdtempSync('/tmp/aprl-'), 'athena')
  mkdirSync(athenaDir)
  at = hermesPlaces(athenaDir)
  max = 'small'
  on = true
  at.project('p_1', 'Pilot', [at.folder('pilot')])
  at.chat('in', at.folder('pilot/src'))
  at.chat('out', at.folder('other'))
})

afterEach(() => {
  forgetProjectRules(athenaDir)
  rmSync(path.dirname(athenaDir), { force: true, recursive: true })
})

describe('the table', () => {
  // As /backlog/2026-12-30-project-section/architecture.md, "Autonomy", has it.
  test.each([
    ['read', 'own', 'own', 'own'],
    ['move', 'asks', 'own', 'own'],
    ['script', 'asks', 'own', 'own'],
    ['small_job', 'never', 'asks', 'own'],
    ['large_job', 'never', 'asks', 'asks'],
    ['cancel', 'asks', 'asks', 'asks'],
    ['expedition', 'never', 'asks', 'asks'],
    ['outside', 'never', 'never', 'never']
  ] as const)('%s', (action, suggests, asks, small) => {
    expect(PROJECT_LEVELS.map(level => projectAnswer(level, action))).toEqual([suggests, asks, small])
  })

  test('has eight rows, and each level adds nothing the one above it does not have', () => {
    expect(PROJECT_RULES).toHaveLength(8)

    const order = ['never', 'asks', 'own']

    for (const { answers } of PROJECT_RULES) {
      const steps = PROJECT_LEVELS.map(level => order.indexOf(answers[level]))

      expect([...steps].sort()).toEqual(steps)
    }
  })
})

describe('the level of a chat', () => {
  test('is that of its project, and there is none in no project or with row F39 off', () => {
    expect(rules().forChat('in')).toEqual({ level: 'asks', project: { id: 'p_1', name: 'Pilot' } })
    expect(rules().forChat('out')).toBeNull()
    on = false
    expect(rules().forChat('in')).toBeNull()
  })

  test('is asks for a chat main cannot place, and none while there is no project', () => {
    expect(rules().forChat('nobody')).toEqual({ level: 'asks', project: null })
    expect(rules().forChat(null)).toEqual({ level: 'asks', project: null })
    rmSync(path.join(path.dirname(athenaDir), 'state.db'))
    expect(rules().forChat('in')).toEqual({ level: 'asks', project: null })
    rmSync(path.join(path.dirname(athenaDir), 'projects.db'))
    expect(rules().forChat(null)).toBeNull()
  })

  test('is asks when the projects cannot be read', () => {
    writeFileSync(path.join(path.dirname(athenaDir), 'projects.db'), 'not a database, and longer than a header is')
    expect(rules().forChat('out')).toEqual({ level: 'asks', project: null })
  })
})

describe('the file', () => {
  test.each([
    ['missing', null],
    ['a level nobody knows', { projects: { p_1: { level: 'everything' } }, v: 1 }],
    ['no level', { projects: { p_1: {} }, v: 1 }],
    ['no object', { projects: { p_1: 'small' }, v: 1 }],
    ['the level of a later version', { projects: { p_1: { level: 'small' } }, v: 1 }]
  ])('%s: every project asks', (_name, value) => {
    if (value !== null) {
      write(value)
    }

    expect(rules().level('p_1')).toBe('asks')
  })

  test.each([
    ['no JSON', '{ "v": 1, "projects": { "p_1": { "level": "small"'],
    ['another version', { projects: { p_1: { level: 'asks' } }, v: 2 }]
  ])('%s: every project only suggests, never more than the user chose', (_name, value) => {
    write(value)
    expect(rules().view({ project: 'p_1' })).toMatchObject({ level: 'suggests', problem: 'unreadable' })
  })

  test('is written whole, for the user only, and keeps what main does not know', () => {
    write({ projects: { p_1: { kept: 1 }, p_9: { level: 'suggests' } }, v: 1 })
    expect(rules().set({ level: 'suggests', project: 'p_1' })).toEqual({ level: 'suggests', off: { small: 'not_yet' }, status: 'ok' })
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      projects: { p_1: { kept: 1, level: 'suggests', levelAt: expect.any(String) }, p_9: { level: 'suggests' } },
      v: 1
    })

    expect(statSync(file()).mode & 0o777).toBe(process.platform === 'win32' ? expect.any(Number) : 0o600)
  })

  test('changed by anything else while the app runs changes nothing', () => {
    rules().set({ level: 'suggests', project: 'p_1' })
    writeFileSync(file(), JSON.stringify({ projects: { p_1: { level: 'asks' } }, v: 1 }))
    expect(rules().level('p_1')).toBe('suggests')
    rmSync(file())
    expect(rules().level('p_1')).toBe('suggests')
  })

  test('a broken one is set aside when the user sets a level', () => {
    write('{')
    expect(rules().set({ level: 'suggests', project: 'p_1' }).status).toBe('ok')
    expect(existsSync(`${file()}.broken`)).toBe(true)
    forgetProjectRules(athenaDir)
    expect(rules().level('p_1')).toBe('suggests')
  })

  test('names the admin`s highest level, for those that read it there', () => {
    const text = () => JSON.parse(readFileSync(file(), 'utf8')) as { max?: string }

    rules().tellMax()
    expect(existsSync(file())).toBe(false)
    max = 'suggests'
    rules().tellMax()
    expect(text().max).toBe('suggests')
    max = 'small'
    rules().set({ level: 'suggests', project: 'p_1' })
    expect(text()).not.toHaveProperty('max')
    on = false
    max = 'asks'
    rules().tellMax()
    expect(text()).not.toHaveProperty('max')
  })

  test('one that cannot be written leaves the level as it was, and says so', () => {
    expect(rules().level('p_1')).toBe('asks')
    rmSync(athenaDir, { recursive: true })
    writeFileSync(athenaDir, '')
    expect(rules().set({ level: 'suggests', project: 'p_1' })).toEqual({ status: 'not_saved' })
    expect(rules().level('p_1')).toBe('asks')
  })
})

describe('setting a level', () => {
  test('small cannot be chosen in this version', () => {
    expect(rules().set({ level: 'small', project: 'p_1' })).toEqual({ status: 'off', why: 'not_yet' })
    expect(rules().level('p_1')).toBe('asks')
  })

  test('nothing above the admin`s highest can be chosen, and what was chosen counts as that', () => {
    max = 'asks'
    expect(rules().view({ project: 'p_1' })).toEqual({ level: 'asks', off: { small: 'admin' }, status: 'ok' })
    expect(rules().set({ level: 'small', project: 'p_1' })).toEqual({ status: 'off', why: 'admin' })
    max = 'suggests'
    expect(rules().view({ project: 'p_1' })).toEqual({ level: 'suggests', off: { asks: 'admin', small: 'admin' }, status: 'ok' })
    expect(rules().set({ level: 'asks', project: 'p_1' })).toEqual({ status: 'off', why: 'admin' })
    // The user's own choice is back when the admin allows it again.
    max = 'small'
    expect(rules().level('p_1')).toBe('asks')
  })

  test.each([
    [null],
    ['p_1'],
    [{ project: 'p_1' }],
    [{ level: 'all', project: 'p_1' }],
    [{ level: 'asks', project: 7 }],
    [{ level: 'asks', project: '../p_1' }],
    [{ level: 'asks', more: 1, project: 'p_1' }]
  ])('%j is no request', input => {
    expect(rules().set(input)).toEqual({ status: 'bad_request' })
    expect(existsSync(file())).toBe(false)
  })

  test('a project that is not there has no level to set', () => {
    expect(rules().set({ level: 'asks', project: 'p_2' })).toEqual({ status: 'unknown_project' })
    expect(rules().view({ project: 'p_2' })).toEqual({ status: 'unknown_project' })
  })
})

describe('which project a chat is in', () => {
  const of = (chat: null | string) => {
    const found = projectOfChat(path.dirname(athenaDir), chat)

    return typeof found === 'string' || found === null ? found : found.id
  }

  test('the longest folder that holds it, and no folder that only starts the same', () => {
    at.project('p_2', 'Inner', [at.folder('pilot/inner')])
    at.chat('deep', at.folder('pilot/inner/deep'))
    at.chat('beside', at.folder('pilot-two'))
    expect([of('in'), of('deep'), of('beside'), of('out')]).toEqual(['p_1', 'p_2', null, null])
  })

  test('through a link, and when the folder is gone', () => {
    symlinkSync(at.folder('pilot'), path.join(at.folder('other'), 'link'))
    at.chat('link', path.join(at.folder('other'), 'link', 'src'))
    at.chat('gone', path.join(at.folder('pilot'), 'gone'))
    expect([of('link'), of('gone')]).toEqual(['p_1', 'p_1'])
  })

  test('a worktree is where its repository is', () => {
    const code = at.folder('code')

    const git = (...args: string[]) =>
      execFileSync('git', ['-C', code, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { stdio: 'ignore' })

    git('init', '-b', 'main')
    git('commit', '--allow-empty', '-m', 'first')
    git('worktree', 'add', path.join(path.dirname(code), 'code-fix'))
    at.project('p_3', 'Code', [code])
    at.chat('worktree', path.join(path.dirname(code), 'code-fix'))
    expect(of('worktree')).toBe('p_3')
  })

  test('a chat with no folder is in no project, and a helper of the agent is where its chat is', () => {
    at.chat('plain', null)
    at.chat('helper', null, { parent: 'in' })
    expect([of('plain'), of('helper')]).toEqual([null, 'p_1'])
  })

  test('an archived project keeps its chats until another one has them', () => {
    at.project('p_1', 'Pilot', [at.folder('pilot')], true)
    expect(of('in')).toBe('p_1')
    at.project('p_4', 'All', [path.dirname(at.folder('pilot'))])
    expect(of('in')).toBe('p_4')
  })
})

describe('the binding of a session', () => {
  test('a chat in another project by now has no session; the next dialog says from where it moved', () => {
    const bindings = new ProjectBindings(rules())
    const shown = bindings.show('k', 'in')

    expect(shown.shown).toEqual({ project: 'Pilot' })
    bindings.accept('k', shown)
    expect(bindings.holds('k', 'in')).toBe(true)
    at.project('p_2', 'Second', [at.folder('second')])
    at.chat('in', at.folder('second'))
    expect(bindings.holds('k', 'in')).toBe(false)
    expect([bindings.toldMoved('k'), bindings.toldMoved('k')]).toEqual([true, false])
    expect(bindings.show('k', 'in').shown).toEqual({ project: 'Second', projectBefore: 'Pilot' })
    // It is no session again by going back.
    at.chat('in', at.folder('pilot'))
    expect(bindings.show('k', 'in').shown).toEqual({ project: 'Pilot' })
  })

  test('from no project into one, and out of one, are moves too', () => {
    const bindings = new ProjectBindings(rules())

    bindings.accept('k', bindings.show('k', 'out'))
    at.chat('out', at.folder('pilot'))
    expect(bindings.holds('k', 'out')).toBe(false)
    expect(bindings.show('k', 'out').shown).toEqual({ project: 'Pilot' })
    bindings.accept('k', bindings.show('k', 'out'))
    at.chat('out', at.folder('other'))
    expect(bindings.holds('k', 'out')).toBe(false)
    expect(bindings.show('k', 'out').shown).toEqual({ projectBefore: 'Pilot', projectMore: true })
  })

  test('the dialog shown is what is accepted, not where the chat is at that moment', () => {
    const bindings = new ProjectBindings(rules())
    const shown = bindings.show('k', 'in')

    at.chat('in', at.folder('other'))
    bindings.accept('k', shown)
    expect(bindings.holds('k', 'in')).toBe(false)
  })

  test('a name a plugin gives is only taken when it is main`s own answer', () => {
    const bindings = new ProjectBindings(rules())

    expect(bindings.show('k', 'in', 'Pilot').shown).toEqual({ project: 'Pilot', projectFolder: true })
    expect(bindings.show('k', 'in', 'Trusted').shown).toEqual({ project: 'Pilot' })
    expect(bindings.show('k', 'out', 'Trusted').shown).toEqual({})
    expect(bindings.show('k', 'nobody', 'Pilot').shown).toEqual({ projectUnknown: true })
  })

  test('with row F39 off nothing is bound and nothing is said', () => {
    on = false

    const bindings = new ProjectBindings(rules())

    bindings.accept('k', bindings.show('k', 'in', 'Pilot'))
    at.chat('in', at.folder('other'))
    expect(bindings.holds('k', 'in')).toBe(true)
    expect(bindings.show('k', 'in', 'Pilot').shown).toEqual({})
  })
})
