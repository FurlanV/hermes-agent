// F19 slice 15: the password saved on this computer. The store writes what the secret store made of the password
// to `hpc-credential.bin`, reads it back for the same user name, and removes a file it cannot use. The secret store
// is a stand-in (hpc-cluster.test-helper.ts `testCipher`): no test asks the real Keychain, DPAPI or keyring.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { electronCredentialCipher, HPC_CREDENTIAL_FILE, HpcCredentialStore } from './hpc-credential'

const USER = 'researcher1'
const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
const posix = process.platform !== 'win32'

let athenaDir: string
let cipher: TestCipher
let log: string[]
let on: boolean

const file = () => path.join(athenaDir, HPC_CREDENTIAL_FILE)

const store = (using: TestCipher = cipher) =>
  new HpcCredentialStore({ athenaDir, cipher: using, enabled: () => on, log: line => log.push(line) })

/** The five forms a password is looked for in (the leak sweep of hpc-bridge-password.test.ts). */
const forms = (secret: string) => [
  secret,
  Buffer.from(secret).toString('base64'),
  Buffer.from(secret).toString('hex'),
  encodeURIComponent(secret),
  JSON.stringify(secret).slice(1, -1)
]

beforeEach(() => {
  // The folder does not exist yet: the first save makes it.
  athenaDir = path.join(mkdtempSync(path.join(tmpdir(), 'athena-hpc-credential-')), 'athena')
  cipher = testCipher()
  log = []
  on = true
})

afterEach(() => {
  rmSync(path.dirname(athenaDir), { force: true, recursive: true })
})

describe('saving and reading', () => {
  test('a saved password is read back for its user name, by this computer`s secret store', () => {
    expect(store().state()).toEqual({ canSave: true, saved: false })
    expect(store().save(USER, MARKER)).toBe(true)

    expect(store().state()).toEqual({ canSave: true, saved: true })
    // Another store object: the next launch.
    expect(store().load(USER)).toBe(MARKER)
    expect(log).toEqual([])
  })

  test.skipIf(!posix)('the file is the user`s only, and nothing else is left beside it', () => {
    store().save(USER, MARKER)

    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(readdirSync(athenaDir)).toEqual([HPC_CREDENTIAL_FILE])
  })

  test('the file is a versioned envelope around what the secret store made', () => {
    store().save(USER, MARKER)
    const data = readFileSync(file())

    expect(data.subarray(0, 8).toString('latin1')).toBe('AHPCCRED')
    expect(data[8]).toBe(1)
    expect(JSON.parse(cipher.decrypt(data.subarray(9)))).toEqual({ password: MARKER, username: USER })
  })

  test('the file holds the password in no form: plain, base64, hex, URI or JSON; nor the user name', () => {
    store().save(USER, MARKER)
    const data = readFileSync(file())

    for (const text of [data.toString('utf8'), data.toString('latin1')]) {
      for (const secret of [...forms(MARKER), USER]) {
        expect(text.includes(secret)).toBe(false)
      }
    }
  })

  test('a second save replaces the first', () => {
    store().save(USER, 'the old one')
    store().save(USER, MARKER)

    expect(store().load(USER)).toBe(MARKER)
  })

  test('forget removes the file; forgetting nothing is not an error', () => {
    const saved = store()
    saved.save(USER, MARKER)
    saved.forget()

    expect(existsSync(file())).toBe(false)
    expect(saved.state()).toEqual({ canSave: true, saved: false })
    expect(saved.load(USER)).toBeNull()
    saved.forget()
    expect(log).toEqual([])
  })
})

describe('a file that cannot be used is treated as absent and removed', () => {
  const unusable = (why: string) => {
    expect(existsSync(file())).toBe(false)
    expect(log).toEqual([`[athena] hpc: the saved password cannot be used (${why}); removed`])
  }

  test('saved for another user name', () => {
    store().save('someone-else', MARKER)

    expect(store().load(USER)).toBeNull()
    unusable('saved for another user name')
  })

  test('copied from another computer or user: the secret store here cannot open it', () => {
    store(testCipher()).save(USER, MARKER)

    expect(store().load(USER)).toBeNull()
    unusable('not readable on this computer')
  })

  test('damaged', () => {
    store().save(USER, MARKER)
    const data = readFileSync(file())
    data[data.length - 1] ^= 0xff
    writeFileSync(file(), data)

    expect(store().load(USER)).toBeNull()
    unusable('not readable on this computer')
  })

  test('another format version', () => {
    store().save(USER, MARKER)
    const data = readFileSync(file())
    data[8] = 2
    writeFileSync(file(), data)

    expect(store().load(USER)).toBeNull()
    unusable('another format version')
  })

  test.each([
    ['empty', Buffer.alloc(0)],
    ['the header alone', Buffer.from('AHPCCRED\u0001', 'latin1')],
    ['some other file', Buffer.from(JSON.stringify({ password: MARKER, username: USER }))]
  ])('not a saved password: %s', (_name, data) => {
    store().save(USER, 'placeholder')
    writeFileSync(file(), data)

    expect(store().load(USER)).toBeNull()
    unusable('not a saved password')
  })

  test('encrypted, but not a user name and a password', () => {
    store().save(USER, 'placeholder')
    writeFileSync(file(), Buffer.concat([Buffer.from('AHPCCRED\u0001', 'latin1'), cipher.encrypt('{"username":"x"}')]))

    expect(store().load(USER)).toBeNull()
    unusable('not a saved password')
  })

  test('no log line says anything of what the file held', () => {
    store().save('someone-else', MARKER)
    store().load(USER)

    for (const secret of [...forms(MARKER), 'someone-else']) {
      expect(log.join('\n').includes(secret)).toBe(false)
    }
  })
})

describe('where the secret store protects nothing, nothing is saved', () => {
  test.each(['basic_text', 'unknown'])(
    'Linux with no secret service (%s): not offered, and nothing is written',
    name => {
      cipher.name = name

      expect(store().state()).toEqual({ canSave: false, reason: 'no_secret_store', saved: false })
      expect(store().save(USER, MARKER)).toBe(false)
      expect(existsSync(athenaDir)).toBe(false)
      // The store was not even asked.
      expect(cipher.asked).toBe(0)
    }
  )

  test('a secret store that cannot encrypt: nothing is written, and it is not offered again in this run', () => {
    cipher.available = false
    const saved = store()

    // Not known before the first save: asking is itself an access to the secret store.
    expect(saved.state()).toEqual({ canSave: true, saved: false })
    expect(saved.save(USER, MARKER)).toBe(false)
    expect(existsSync(athenaDir)).toBe(false)
    expect(saved.state()).toEqual({ canSave: false, reason: 'unavailable', saved: false })
    expect(log).toEqual(["[athena] hpc: this computer's secret store cannot encrypt; the password was not saved"])
  })

  test('a secret store that fails while encrypting: nothing is written, and the log holds no password', () => {
    cipher.encrypt = text => {
      throw new Error(`could not encrypt ${text}`)
    }

    expect(store().save(USER, MARKER)).toBe(false)
    expect(existsSync(file())).toBe(false)
    expect(log).toEqual(['[athena] hpc: the password could not be saved (Error)'])
  })

  test('saying what is offered never asks the secret store', () => {
    store().save(USER, MARKER)
    cipher.asked = 0
    store().state()

    expect(cipher.asked).toBe(0)
  })

  test('a saved password the secret store cannot open yet is left for later, not removed', () => {
    store().save(USER, MARKER)
    cipher.available = false

    expect(store().load(USER)).toBeNull()
    expect(existsSync(file())).toBe(true)

    cipher.available = true
    expect(store().load(USER)).toBe(MARKER)
  })
})

describe('with feature row F19 off', () => {
  test('nothing is offered, saved or read, and a file that is there is left alone', () => {
    store().save(USER, MARKER)
    const before = readFileSync(file())
    on = false
    cipher.asked = 0

    expect(store().state()).toBeUndefined()
    expect(store().save(USER, 'another')).toBe(false)
    expect(store().load(USER)).toBeNull()
    expect(store().load('someone-else')).toBeNull()
    expect(readFileSync(file()).equals(before)).toBe(true)
    expect(cipher.asked).toBe(0)

    // Back on: it is still the user's saved password.
    on = true
    expect(store().load(USER)).toBe(MARKER)
  })

  test('forgetting still removes the file: a sign-out forgets whatever the row says', () => {
    store().save(USER, MARKER)
    on = false
    store().forget()

    expect(existsSync(file())).toBe(false)
  })
})

describe('Electron`s safeStorage as the secret store', () => {
  const safeStorage = (backend?: string) => {
    const calls: string[] = []

    return {
      calls,
      storage: {
        decryptString: (data: Buffer) => {
          calls.push('decrypt')

          return data.toString('utf8').split('').reverse().join('')
        },
        encryptString: (text: string) => {
          calls.push('encrypt')

          return Buffer.from(text.split('').reverse().join(''), 'utf8')
        },
        ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
        isEncryptionAvailable: () => {
          calls.push('available')

          return true
        }
      }
    }
  }

  test('it is not asked before the app is ready', () => {
    const { calls, storage } = safeStorage()
    let ready = false
    const electron = electronCredentialCipher({ isReady: () => ready }, storage, 'darwin')

    expect(electron.isAvailable()).toBe(false)
    expect(calls).toEqual([])

    ready = true
    expect(electron.isAvailable()).toBe(true)
    expect(electron.decrypt(electron.encrypt('abc'))).toBe('abc')
    expect(calls).toEqual(['available', 'encrypt', 'decrypt'])
  })

  test('macOS and Windows have a store of the user`s own; Linux says which one it has', () => {
    const ready = { isReady: () => true }

    expect(electronCredentialCipher(ready, safeStorage().storage, 'darwin').backend()).toBe('darwin')
    expect(electronCredentialCipher(ready, safeStorage().storage, 'win32').backend()).toBe('win32')
    expect(electronCredentialCipher(ready, safeStorage('kwallet6').storage, 'linux').backend()).toBe('kwallet6')
    expect(electronCredentialCipher(ready, safeStorage('basic_text').storage, 'linux').backend()).toBe('basic_text')
    expect(electronCredentialCipher(ready, safeStorage().storage, 'linux').backend()).toBe('unknown')
  })

  test('Linux with no secret service: the store offers nothing', () => {
    const electron = electronCredentialCipher({ isReady: () => true }, safeStorage('basic_text').storage, 'linux')
    const saved = new HpcCredentialStore({ athenaDir, cipher: electron, enabled: () => true })

    expect(saved.state()).toEqual({ canSave: false, reason: 'no_secret_store', saved: false })
    expect(saved.save(USER, MARKER)).toBe(false)
    expect(existsSync(athenaDir)).toBe(false)
  })
})
