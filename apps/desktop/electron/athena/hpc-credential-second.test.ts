// F28 slice 06: the encrypted credential file is not the HPC password's alone. `HpcSecretStore` takes the file name,
// the marker and what is held; the HPC store is it with `HPC_PASSWORD_FORMAT`, and reads a file written before the
// change. A second store, holding a key and no user name, works beside the HPC's in the same Profile. The HPC
// store's own rules are tested in hpc-credential.test.ts, which this slice left as it was.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import {
  HPC_CREDENTIAL_FILE,
  HPC_PASSWORD_FORMAT,
  type HpcCredentialCipher,
  type HpcCredentialFormat,
  HpcCredentialStore,
  HpcSecretStore
} from './hpc-credential'

const USER = 'researcher1'
const PASSWORD = 'Old-f0rmat p@ss "w0rd" \\ é 51c2'
const KEY = 'fake-key-for-tests-0000-not-real-9b1e'
const posix = process.platform !== 'win32'

const OTHER_FILE = 'other-credential.bin'

/** A second kind of secret: a key alone, no user name. */
const OTHER_FORMAT: HpcCredentialFormat<{ key: string }> = {
  decode: held => (typeof held.key === 'string' && held.key ? { secret: { key: held.key } } : { unusable: 'not a saved key' }),
  encode: ({ key }) => ({ key }),
  file: OTHER_FILE,
  label: 'other',
  magic: 'AOTHCRED',
  noun: 'key'
}

let athenaDir: string
let cipher: TestCipher
let log: string[]

const hpcStore = (using: HpcCredentialCipher = cipher) =>
  new HpcCredentialStore({ athenaDir, cipher: using, enabled: () => true, log: line => log.push(line) })

const otherStore = (using: HpcCredentialCipher = cipher) =>
  new HpcSecretStore({ athenaDir, cipher: using, enabled: () => true, format: OTHER_FORMAT, log: line => log.push(line) })

beforeEach(() => {
  athenaDir = path.join(mkdtempSync(path.join(tmpdir(), 'athena-credential-second-')), 'athena')
  cipher = testCipher()
  log = []
})

afterEach(() => {
  rmSync(path.dirname(athenaDir), { force: true, recursive: true })
})

describe('the HPC password, as it was saved before', () => {
  test('a file written the way F19 slice 15 wrote it is read after the change', () => {
    // Built byte by byte as the store built it before: "AHPCCRED", the version 1, and what the secret store made of
    // the JSON text with the password first and the user name second.
    const plain = `{"password":${JSON.stringify(PASSWORD)},"username":"${USER}"}`

    mkdirSync(athenaDir, { recursive: true })
    writeFileSync(
      path.join(athenaDir, 'hpc-credential.bin'),
      Buffer.concat([Buffer.from([0x41, 0x48, 0x50, 0x43, 0x43, 0x52, 0x45, 0x44, 0x01]), cipher.encrypt(plain)]),
      { mode: 0o600 }
    )

    expect(hpcStore().state()).toEqual({ canSave: true, saved: true })
    expect(hpcStore().load(USER)).toBe(PASSWORD)
    expect(log).toEqual([])
  })

  test('what the store writes now is what it wrote before, byte for byte around the secret store`s part', () => {
    const handed: string[] = []

    // A secret store that changes nothing, so the file can be compared whole.
    const plainCipher: HpcCredentialCipher = {
      backend: () => 'darwin',
      decrypt: data => data.toString('utf8'),
      encrypt: text => {
        handed.push(text)

        return Buffer.from(text, 'utf8')
      },
      isAvailable: () => true
    }

    expect(hpcStore(plainCipher).save(USER, PASSWORD)).toBe(true)

    const expected = Buffer.concat([
      Buffer.from('AHPCCRED', 'latin1'),
      Buffer.from([1]),
      Buffer.from(JSON.stringify({ password: PASSWORD, username: USER }), 'utf8')
    ])

    expect(handed).toEqual([JSON.stringify({ password: PASSWORD, username: USER })])
    expect(readFileSync(path.join(athenaDir, HPC_CREDENTIAL_FILE)).equals(expected)).toBe(true)
    expect(HPC_PASSWORD_FORMAT).toMatchObject({ file: 'hpc-credential.bin', label: 'hpc', magic: 'AHPCCRED' })
  })
})

describe('a second store beside the HPC`s', () => {
  test('it saves and reads its key in its own file, with its own marker; the HPC password is untouched', () => {
    expect(hpcStore().save(USER, PASSWORD)).toBe(true)
    expect(otherStore().state()).toEqual({ canSave: true, saved: false })
    expect(otherStore().saveSecret({ key: KEY })).toBe(true)

    expect(readdirSync(athenaDir).sort()).toEqual([HPC_CREDENTIAL_FILE, OTHER_FILE])
    expect(otherStore().state()).toEqual({ canSave: true, saved: true })
    expect(otherStore().loadSecret()).toEqual({ key: KEY })
    expect(hpcStore().load(USER)).toBe(PASSWORD)

    const data = readFileSync(path.join(athenaDir, OTHER_FILE))

    expect(data.subarray(0, 8).toString('latin1')).toBe('AOTHCRED')
    expect(data[8]).toBe(1)
    expect(JSON.parse(cipher.decrypt(data.subarray(9)))).toEqual({ key: KEY })
    expect(log).toEqual([])
  })

  test.skipIf(!posix)('its file is the user`s only, and holds the key in no plain form', () => {
    otherStore().saveSecret({ key: KEY })

    const file = path.join(athenaDir, OTHER_FILE)

    expect(statSync(file).mode & 0o777).toBe(0o600)

    for (const text of [readFileSync(file).toString('utf8'), readFileSync(file).toString('latin1')]) {
      expect(text.includes(KEY)).toBe(false)
      expect(text.includes(Buffer.from(KEY).toString('base64'))).toBe(false)
    }
  })

  test('forgetting one leaves the other', () => {
    hpcStore().save(USER, PASSWORD)
    otherStore().saveSecret({ key: KEY })
    otherStore().forget()

    expect(existsSync(path.join(athenaDir, OTHER_FILE))).toBe(false)
    expect(hpcStore().load(USER)).toBe(PASSWORD)
  })

  test('each refuses the other`s file: another marker is not one of its own, and is removed', () => {
    hpcStore().save(USER, PASSWORD)
    copyFileSync(path.join(athenaDir, HPC_CREDENTIAL_FILE), path.join(athenaDir, OTHER_FILE))

    expect(otherStore().loadSecret()).toBeNull()
    expect(existsSync(path.join(athenaDir, OTHER_FILE))).toBe(false)
    expect(log).toEqual(['[athena] other: the saved key cannot be used (not a saved key); removed'])
    // The HPC's own is still there.
    expect(hpcStore().load(USER)).toBe(PASSWORD)
  })

  test('what it decrypts but cannot use is removed, and the log names neither the key nor the content', () => {
    mkdirSync(athenaDir, { recursive: true })
    writeFileSync(
      path.join(athenaDir, OTHER_FILE),
      Buffer.concat([Buffer.from('AOTHCRED\u0001', 'latin1'), cipher.encrypt(JSON.stringify({ username: KEY }))])
    )

    expect(otherStore().loadSecret()).toBeNull()
    expect(existsSync(path.join(athenaDir, OTHER_FILE))).toBe(false)
    expect(log).toEqual(['[athena] other: the saved key cannot be used (not a saved key); removed'])
  })

  test('where the secret store protects nothing, nothing is saved, as for the HPC', () => {
    cipher.name = 'basic_text'

    expect(otherStore().state()).toEqual({ canSave: false, reason: 'no_secret_store', saved: false })
    expect(otherStore().saveSecret({ key: KEY })).toBe(false)
    expect(existsSync(athenaDir)).toBe(false)
    expect(cipher.asked).toBe(0)
  })

  test('a secret store that cannot encrypt: the log speaks of the key, and holds none', () => {
    cipher.available = false

    expect(otherStore().saveSecret({ key: KEY })).toBe(false)
    expect(log).toEqual(["[athena] other: this computer's secret store cannot encrypt; the key was not saved"])
  })
})
