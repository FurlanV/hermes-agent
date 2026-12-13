// F28 slice 11: the user's workbench key, saved when it is entered (decision 14), encrypted into
// `expedition-credential.bin` with the HPC's store, shown to the window only as `{saved, canSave, reason, refused}`
// (decision 13), replaced by another key and removed. With no secret store the key is held in memory until Athena
// quits and no file is written. A refused key is kept and marked refused (decision 11). The key here is a made-up
// one; the test cipher stands in for Electron's `safeStorage`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { EXPEDITION_CREDENTIAL_FILE, ExpeditionCredential } from './expedition-credential'
import { EXPEDITION_SETTINGS_FILE } from './expedition-settings'
import { checkExpeditionKey, EXPEDITION_CHANNELS, type ExpeditionState } from './expedition-types'
import { installExpeditionForTest } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const KEY = 'fake-expedition-key-for-tests-0000-not-real-7c4d'
const OTHER_KEY = 'fake-expedition-key-for-tests-1111-not-real-2a9f'
const posix = process.platform !== 'win32'

let home: string
let athenaDir: string
let cipher: TestCipher

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-key-'))
  athenaDir = path.join(home, 'athena')
  cipher = testCipher()
})

afterEach(() => {
  rmSync(home, { force: true, recursive: true })
})

const credentialFile = () => path.join(athenaDir, EXPEDITION_CREDENTIAL_FILE)
const settingsFile = () => path.join(athenaDir, EXPEDITION_SETTINGS_FILE)

/** Main with row F28 on: started again by calling it again, with the same Profile and the same secret store. */
const start = () => installExpeditionForTest({ athenaDir, cipher, features: { F28: 'on' } })

/** Every file under the test's home, with its bytes. */
function filesUnder(dir: string): { bytes: Buffer; file: string }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name)

      return { bytes: readFileSync(file), file }
    })
}

/** The key, and pieces of it a careless mask would show. */
const pieces = (key: string) => [key, key.slice(0, 8), key.slice(-8), key.slice(12, 24)]

function holdsNoPiece(text: string, key = KEY): void {
  for (const piece of pieces(key)) {
    expect(text.includes(piece), `holds ${piece}`).toBe(false)
  }
}

describe('the rule a key must pass', () => {
  test('one line of visible characters, trimmed; empty is required, anything else invalid', () => {
    expect(checkExpeditionKey(`  ${KEY}\n`)).toEqual({ key: KEY })
    expect(checkExpeditionKey('')).toEqual({ problem: 'required' })
    expect(checkExpeditionKey('   ')).toEqual({ problem: 'required' })
    expect(checkExpeditionKey(undefined)).toEqual({ problem: 'required' })
    expect(checkExpeditionKey(42)).toEqual({ problem: 'required' })
    expect(checkExpeditionKey('two words')).toEqual({ problem: 'invalid' })
    expect(checkExpeditionKey('line\nbreak')).toEqual({ problem: 'invalid' })
    expect(checkExpeditionKey('clé')).toEqual({ problem: 'invalid' })
    expect(checkExpeditionKey('x'.repeat(4097))).toEqual({ problem: 'invalid' })
    expect(checkExpeditionKey('x'.repeat(4096))).toEqual({ key: 'x'.repeat(4096) })
  })
})

describe('saving the key from Settings › Expedition', () => {
  test('a saved key is in no file but expedition-credential.bin, which does not hold it in clear', () => {
    const app = start()
    const result = app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    expect(result).toEqual({
      ok: true,
      state: { baseUrl: 'https://research.apps.dap.sickkids.ca', key: { canSave: true, saved: true } }
    })

    const holding = filesUnder(home).filter(({ bytes }) => pieces(KEY).some(piece => bytes.includes(piece)))
    expect(holding).toEqual([])

    const files = filesUnder(athenaDir).map(({ file }) => path.basename(file))
    expect(files).toContain(EXPEDITION_CREDENTIAL_FILE)

    const data = readFileSync(credentialFile())
    expect(data.subarray(0, 9)).toEqual(Buffer.concat([Buffer.from('AEXPCRED', 'latin1'), Buffer.from([1])]))

    if (posix) {
      expect(statSync(credentialFile()).mode & 0o777).toBe(0o600)
    }

    expect(app.expedition.credential.key()).toBe(KEY)
  })

  test('no answer, no push and no log line holds the key or a part of it', () => {
    const app = start()

    const answers = [
      app.invoke(EXPEDITION_CHANNELS.status),
      app.invoke(EXPEDITION_CHANNELS.save, { key: KEY }),
      app.invoke(EXPEDITION_CHANNELS.status),
      app.invoke(EXPEDITION_CHANNELS.save, { key: `${KEY} with a space` }),
      app.invoke(EXPEDITION_CHANNELS.remove)
    ]

    holdsNoPiece(JSON.stringify(answers))
    holdsNoPiece(JSON.stringify(app.sent))
    holdsNoPiece(app.log.join('\n'))
    expect(app.sent.map(([channel]) => channel)).toEqual([EXPEDITION_CHANNELS.changed, EXPEDITION_CHANNELS.changed])
  })

  test('a key that does not pass is refused, and nothing is saved', () => {
    const app = start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: '' })).toEqual({ ok: false, problem: 'required' })
    expect(app.invoke(EXPEDITION_CHANNELS.save, {})).toEqual({ ok: false, problem: 'required' })
    expect(app.invoke(EXPEDITION_CHANNELS.save, 'not an object')).toEqual({ ok: false, problem: 'required' })
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: 'two words' })).toEqual({ ok: false, problem: 'invalid' })
    expect(existsSync(credentialFile())).toBe(false)
    expect(app.sent).toEqual([])
  })

  test('the spaces around a pasted key are taken off', () => {
    const app = start()

    app.invoke(EXPEDITION_CHANNELS.save, { key: `\t${KEY} \n` })
    expect(start().expedition.credential.key()).toBe(KEY)
  })

  test('a saved key survives a restart; another key overwrites it', () => {
    start().invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    const again = start()
    expect((again.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState).key).toEqual({ canSave: true, saved: true })
    expect(again.expedition.credential.key()).toBe(KEY)

    again.invoke(EXPEDITION_CHANNELS.save, { key: OTHER_KEY })
    expect(readdirSync(athenaDir).filter(name => name.endsWith('.bin'))).toEqual([EXPEDITION_CREDENTIAL_FILE])
    expect(start().expedition.credential.key()).toBe(OTHER_KEY)
  })

  test('a removed key does not survive a restart; whoever asked is told', () => {
    const app = start()
    let told = 0

    app.expedition.onRemoved(() => (told += 1))
    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    expect(app.invoke(EXPEDITION_CHANNELS.remove)).toMatchObject({ key: { canSave: true, saved: false } })
    expect(told).toBe(1)
    expect(existsSync(credentialFile())).toBe(false)
    expect(app.expedition.credential.key()).toBeNull()

    const again = start()
    expect((again.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState).key).toEqual({ canSave: true, saved: false })
    expect(again.expedition.credential.key()).toBeNull()
  })
})

describe('with no secret store', () => {
  test('Linux without a secret service: the key is held in memory until Athena quits, and no file is written', () => {
    cipher.name = 'basic_text'
    const app = start()

    expect((app.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState).key).toEqual({
      canSave: false,
      reason: 'no_secret_store',
      saved: false
    })
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({
      ok: true,
      state: { key: { canSave: false, reason: 'no_secret_store', saved: true } }
    })
    expect(app.expedition.credential.key()).toBe(KEY)
    expect(filesUnder(home).filter(({ bytes }) => bytes.includes(KEY))).toEqual([])
    expect(existsSync(credentialFile())).toBe(false)

    // Quit and start again: nothing was kept.
    expect(start().expedition.credential.key()).toBeNull()
  })

  test('a secret store that cannot encrypt: the same, and the window learns why from the save', () => {
    cipher.available = false
    const app = start()

    expect((app.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState).key).toEqual({ canSave: true, saved: false })
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({
      state: { key: { canSave: false, reason: 'unavailable', saved: true } }
    })
    expect(existsSync(credentialFile())).toBe(false)
    expect(app.expedition.credential.key()).toBe(KEY)
  })

  test('a key that cannot be written removes the one saved before, so it cannot come back after a restart', () => {
    const app = start()

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    cipher.encrypt = () => {
      throw Object.assign(new Error('the store failed'), { code: 'EFAILED' })
    }

    app.invoke(EXPEDITION_CHANNELS.save, { key: OTHER_KEY })

    expect(existsSync(credentialFile())).toBe(false)
    expect(app.expedition.credential.key()).toBe(OTHER_KEY)
    holdsNoPiece(app.log.join('\n'), OTHER_KEY)
  })
})

describe('a key the workbench refused (decision 11)', () => {
  test('is kept and marked refused, also after a restart; it is not sent by itself until another is saved', () => {
    const app = start()

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    app.expedition.credential.markRefused()

    expect(app.expedition.state().key).toEqual({ canSave: true, refused: true, saved: true })
    expect(app.expedition.credential.usableKey()).toBeNull()
    expect(app.expedition.credential.key()).toBe(KEY)
    expect(existsSync(credentialFile())).toBe(true)
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ keyRefused: true, v: 1 })

    const again = start()
    expect((again.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState).key).toMatchObject({ refused: true })
    expect(again.expedition.credential.usableKey()).toBeNull()

    again.invoke(EXPEDITION_CHANNELS.save, { key: OTHER_KEY })
    expect(again.expedition.state().key).toEqual({ canSave: true, saved: true })
    expect(again.expedition.credential.usableKey()).toBe(OTHER_KEY)
    expect(existsSync(settingsFile())).toBe(false)
  })

  test('remove forgets the mark with the key; other settings in the file stay', () => {
    mkdirSync(athenaDir, { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify({ later: 'kept', v: 1 }))
    const app = start()

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    app.expedition.credential.markRefused()
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ keyRefused: true, later: 'kept', v: 1 })

    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ later: 'kept', v: 1 })
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: false })
  })
})

describe('with row F28 off', () => {
  test('nothing is saved or read, and a file that is there is left alone', () => {
    const on = new ExpeditionCredential({ athenaDir, cipher, enabled: () => true })
    on.save(KEY)
    const before = readFileSync(credentialFile())

    const off = new ExpeditionCredential({ athenaDir, cipher, enabled: () => false })
    expect(off.state()).toEqual({ canSave: false, saved: false })
    expect(off.save(OTHER_KEY)).toBeNull()
    expect(off.key()).toBeNull()
    expect(readFileSync(credentialFile())).toEqual(before)
    expect(new ExpeditionCredential({ athenaDir, cipher, enabled: () => true }).key()).toBe(KEY)
  })
})
