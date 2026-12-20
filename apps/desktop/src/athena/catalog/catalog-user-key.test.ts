// @vitest-environment node
// F34 slice 03: a gateway package can say it needs the user's own key; the page reads it only when it is well formed.
import { describe, expect, test } from 'vitest'

import { BUNDLED_CATALOG, type CatalogEntry, type CatalogUserKey, userKeyOf } from './catalog'

const KEY: CatalogUserKey = { check_tool: 'echo', help_url: 'https://stub.example.org/keys', label: 'Stub API key' }

const withKey = (id: string, key: unknown) => ({ ...BUNDLED_CATALOG.entries[id]!, user_key: key }) as CatalogEntry

describe('userKeyOf', () => {
  test('no bundled package asks for a key', () => {
    expect(Object.values(BUNDLED_CATALOG.entries).filter(entry => userKeyOf(entry) !== null)).toEqual([])
  })

  test('a gateway package that asks for one', () => {
    expect(userKeyOf(withKey('stub-echo', { ...KEY, later: 1 }))).toEqual(KEY)
  })

  test.each([
    ['not a gateway package', 'python', KEY],
    ['a tool it does not list', 'stub-echo', { ...KEY, check_tool: 'shout' }],
    ['a help page that is not https', 'stub-echo', { ...KEY, help_url: 'http://stub.example.org/keys' }],
    ['a script as the help page', 'stub-echo', { ...KEY, help_url: 'javascript:alert(1)' }],
    ['a user name in the address', 'stub-echo', { ...KEY, help_url: 'https://me@stub.example.org/' }],
    ['no label', 'stub-echo', { ...KEY, label: '' }],
    ['not an object', 'stub-echo', 'key']
  ])('%s is read as none', (_why, id, key) => {
    expect(userKeyOf(withKey(id, key))).toBeNull()
  })
})
