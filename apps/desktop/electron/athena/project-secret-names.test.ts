// F39 slices 09 and 13: main refuses the names that athena's plugin refuses. The examples are those of the shared list;
// athena's tests/client/test_projects_shown.py asks the plugin about the same ones.
import { expect, test } from 'vitest'

import { looksSecret } from './project-secret-names'
import { SECRET_NAMES } from './secret-names-data'

const { ordinary, secret } = SECRET_NAMES.examples

test.each(secret)('%j looks like a password or a key', name => {
  expect(looksSecret(name)).toBe(true)
})

test.each(ordinary)('%j is an ordinary file', name => {
  expect(looksSecret(name)).toBe(false)
})
