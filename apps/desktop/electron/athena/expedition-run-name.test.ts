// F39 slice 18: the name of a job on the workbench, which carries its run's token (expedition-run-name.ts).
import { describe, expect, test } from 'vitest'

import { expeditionPlainName, expeditionRunName, expeditionRunTokenOf } from './expedition-run-name'
import { EXPEDITION_JOB_LIMITS } from './expedition-submit-types'

const TOKEN = '0123456789abcdef'
const MAX = EXPEDITION_JOB_LIMITS.maxNameChars

describe('the name of a job', () => {
  test('ends in the token of its run, which is read back', () => {
    const name = expeditionRunName('Yearly table', TOKEN)

    expect(name).toBe(`Yearly table (athena ${TOKEN})`)
    expect(expeditionRunTokenOf(name)).toBe(TOKEN)
    expect(expeditionPlainName(name)).toBe('Yearly table')
  })

  test('a name too long with the token is cut, and the token never is', () => {
    for (const length of [MAX - 26, MAX - 25, MAX - 24, MAX - 1, MAX, MAX + 50]) {
      const name = expeditionRunName('a'.repeat(length), TOKEN)

      expect(name.length, String(length)).toBeLessThanOrEqual(MAX)
      expect(expeditionRunTokenOf(name), String(length)).toBe(TOKEN)
    }

    expect(expeditionRunName('a'.repeat(MAX), TOKEN)).toHaveLength(MAX)
  })

  test('no character is cut in half', () => {
    const name = expeditionRunName(`${'a'.repeat(MAX - 26)}😀 more`, TOKEN)

    expect(name).not.toMatch(/[\uD800-\uDBFF] \(/)
    expect(expeditionRunTokenOf(name)).toBe(TOKEN)
  })

  test('the name of a job that is run again has one token, its own', () => {
    expect(expeditionRunName(`Yearly table (athena ${'f'.repeat(16)})`, TOKEN)).toBe(`Yearly table (athena ${TOKEN})`)
  })

  test('a name a person gave says nothing', () => {
    for (const name of ['', 'Report (athena)', `Report (athena ${TOKEN}) copy`, `Report (athena ${TOKEN.toUpperCase()})`]) {
      expect(expeditionRunTokenOf(name)).toBeNull()
    }
  })
})
