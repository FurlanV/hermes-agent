// F14: the Desktop's naming rules are the engine's. `hermes_cli/data/athena_brand_rules.json` is the one table;
// this test fails when the lists in hermes-names.ts differ from it, and runs its examples through `renameHermes`.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { classifyMentions, KEEP_PATTERNS, PROTECT_PATTERNS, renameHermes, REPLACEMENTS } from './hermes-names'

interface Rules {
  examples: Array<{ in: string; locale?: string; out: string }>
  keep: Array<{ pattern: string; why: string }>
  name: string
  product: string
  protect: Array<{ pattern: string; why: string }>
  replacements: Array<{ from: string; to: string; why: string }>
}

const RULES = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../../hermes_cli/data/athena_brand_rules.json'), 'utf8')
) as Rules

describe('the shared naming rules', () => {
  test('the Desktop holds the same lists as the engine', () => {
    expect(RULES.name).toBe('Hermes')
    expect(KEEP_PATTERNS).toEqual(RULES.keep)
    expect(PROTECT_PATTERNS).toEqual(RULES.protect)
    expect(REPLACEMENTS).toEqual(RULES.replacements)
  })

  test.each(RULES.examples)('$in', example => {
    expect(renameHermes(example.in, RULES.product, example.locale ?? 'en')).toBe(example.out)
  })

  test('a mention that every rule keeps is classified keep, any other replace', () => {
    for (const example of RULES.examples.filter(item => /\bHermes\b/.test(item.in))) {
      const unchanged = example.in === example.out

      expect({ action: classifyMentions(example.in, true), text: example.in }).toEqual({
        action: unchanged ? 'keep' : 'replace',
        text: example.in
      })
    }
  })
})
