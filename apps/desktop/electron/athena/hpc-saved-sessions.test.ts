// F19 slice 20: the file of the sessions last accepted, one per working directory. Written whole, for the user
// only, newest first and bounded; read with the rules an accepted session passes; removed as a whole.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import type { HpcSessionValues } from './hpc-agent-session-types'
import {
  HPC_SAVED_SESSIONS_FILE,
  HPC_SAVED_SESSIONS_MAX,
  readHpcSavedSessions,
  removeHpcSavedSessions,
  savedHpcSession,
  saveHpcSession
} from './hpc-saved-sessions'

const dirs: string[] = []

function athenaDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-hpc-saved-'))

  dirs.push(dir)

  return path.join(dir, 'athena')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true })
  }
})

const session = (name: string, more: Partial<HpcSessionValues> = {}): HpcSessionValues => ({
  account: null,
  environmentSetup: '',
  partition: null,
  workingDirectory: `/hpf/projects/lab/${name}`,
  ...more
})

describe('the saved sessions file', () => {
  test('nothing saved: no file, and nothing read', () => {
    const dir = athenaDir()

    expect(readHpcSavedSessions(dir)).toEqual([])
    expect(savedHpcSession(dir, '/hpf/projects/lab/a')).toBeNull()
    removeHpcSavedSessions(dir)
    expect(existsSync(dir)).toBe(false)
  })

  test('a session is saved for its working directory, in a versioned file only the user can read', () => {
    const dir = athenaDir()
    const a = session('a', { account: 'lab_a', environmentSetup: 'module load R\nexport T=4', partition: 'short' })

    saveHpcSession(dir, a)

    const file = path.join(dir, HPC_SAVED_SESSIONS_FILE)

    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      sessions: [
        {
          account: 'lab_a',
          environmentSetup: 'module load R\nexport T=4',
          partition: 'short',
          workingDirectory: '/hpf/projects/lab/a'
        }
      ],
      v: 1
    })
    expect(savedHpcSession(dir, '/hpf/projects/lab/a')).toEqual(a)
    expect(savedHpcSession(dir, '/hpf/projects/lab/b')).toBeNull()
  })

  test('saving again for a working directory replaces its session; the newest is first', () => {
    const dir = athenaDir()

    saveHpcSession(dir, session('a', { account: 'one' }))
    saveHpcSession(dir, session('b'))
    saveHpcSession(dir, session('a', { account: 'two' }))
    expect(readHpcSavedSessions(dir)).toEqual([session('a', { account: 'two' }), session('b')])
    // What is not set is left out of the file.
    expect(readFileSync(path.join(dir, HPC_SAVED_SESSIONS_FILE), 'utf8')).not.toMatch(/null|environmentSetup/)
  })

  test('the file is bounded: the oldest working directory goes', () => {
    const dir = athenaDir()

    for (let n = 0; n < HPC_SAVED_SESSIONS_MAX + 3; n += 1) {
      saveHpcSession(dir, session(`run${n}`))
    }

    const saved = readHpcSavedSessions(dir)

    expect(saved).toHaveLength(HPC_SAVED_SESSIONS_MAX)
    expect(saved[0]).toEqual(session(`run${HPC_SAVED_SESSIONS_MAX + 2}`))
    expect(savedHpcSession(dir, '/hpf/projects/lab/run0')).toBeNull()
    expect(savedHpcSession(dir, '/hpf/projects/lab/run3')).toEqual(session('run3'))
  })

  test('a file edited by hand is read with the rules of an accepted session; another version reads as empty', () => {
    const dir = athenaDir()
    const file = path.join(dir, HPC_SAVED_SESSIONS_FILE)

    saveHpcSession(dir, session('a'))
    writeFileSync(
      file,
      JSON.stringify({
        sessions: [
          { workingDirectory: '/' },
          { account: 'a; rm -rf ~', workingDirectory: '/hpf/projects/lab/bad-account' },
          { environmentSetup: 'x\u0000y', workingDirectory: '/hpf/projects/lab/bad-setup' },
          'not a session',
          { account: 'kept', password: 'hunter2', username: 'someone', workingDirectory: '/hpf/projects/lab/a/' },
          { account: 'second', workingDirectory: '/hpf/projects/lab/a' }
        ],
        v: 1
      })
    )
    // The entries that pass, as they would be kept: only a session's own values, one per working directory.
    expect(readHpcSavedSessions(dir)).toEqual([session('a', { account: 'kept' })])

    for (const body of ['{"v": 2, "sessions": [{"workingDirectory": "/hpf/projects/lab/a"}]}', '[]', 'not json', '']) {
      writeFileSync(file, body)
      expect(readHpcSavedSessions(dir)).toEqual([])
    }

    // A save over a file that could not be read starts again.
    saveHpcSession(dir, session('b'))
    expect(readHpcSavedSessions(dir)).toEqual([session('b')])
  })

  test('removing takes the whole file', () => {
    const dir = athenaDir()

    saveHpcSession(dir, session('a'))
    saveHpcSession(dir, session('b'))
    removeHpcSavedSessions(dir)
    expect(existsSync(path.join(dir, HPC_SAVED_SESSIONS_FILE))).toBe(false)
    expect(readHpcSavedSessions(dir)).toEqual([])
  })
})
