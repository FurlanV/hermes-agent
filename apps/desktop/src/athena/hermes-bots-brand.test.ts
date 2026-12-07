// F14: Bot Mode's own text names Athena in the Athena build, through the plugin SDK's `brandText`.
import { afterEach, describe, expect, test } from 'vitest'

import { brandText as botBrandText } from '@/plugins/hermes-bots/brand'
import { displayName } from '@/plugins/hermes-bots/labels'

import { setAthenaBrandForTests } from './brand-text'

afterEach(() => setAthenaBrandForTests(null))

describe('Bot Mode text', () => {
  test('the Athena build names Athena', () => {
    setAthenaBrandForTests(true)

    expect(botBrandText('Update Hermes Desktop to open another bot chat.')).toBe(
      'Update Athena to open another bot chat.'
    )
    expect(displayName({ name: 'default' } as Parameters<typeof displayName>[0])).toBe('Athena')
  })

  test('a stock build keeps the text as written', () => {
    setAthenaBrandForTests(false)

    expect(botBrandText('Update Hermes Desktop to open another bot chat.')).toBe(
      'Update Hermes Desktop to open another bot chat.'
    )
    expect(displayName({ name: 'default' } as Parameters<typeof displayName>[0])).toBe('Hermes')
  })
})
