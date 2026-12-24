// @vitest-environment node
// CSS that matches nothing fails silently, so a Hermes merge could undo a part of the look with no conflict (F37).
// Every rule must be behind the row's attribute, and every name a rule asks for must still be in the app's source.
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../..')
const files = globSync('*.css', { cwd: import.meta.dirname }).sort()

/** The selector lists of a stylesheet: what stands before each `{`, at-rules left out. */
function selectors(css: string): string[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;/g, '')

  return [...bare.matchAll(/([^{};]+)\{/g)].map(match => match[1]!.trim()).filter(s => s && !s.startsWith('@'))
}

/** Split a selector list at its own commas, not at those inside `:is(…)`. */
function parts(list: string): string[] {
  let depth = 0
  let current = ''
  const out: string[] = []

  for (const char of list) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0

    if (char === ',' && depth === 0) {
      out.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }

  return [...out, current.trim()]
}

const all = files.flatMap(file =>
  selectors(readFileSync(path.join(import.meta.dirname, file), 'utf8')).flatMap(list =>
    parts(list).map(selector => ({ file, selector }))
  )
)

describe('the stylesheets of the look', () => {
  test('every rule is behind the attribute', () => {
    const loose = all.filter(({ selector }) => !/^:root(\.dark)?\[data-athena-look\]/.test(selector))

    expect(loose.filter(({ selector }) => !/^(from|to|\d+%)$/.test(selector))).toEqual([])
  })

  test('look.css imports every other file here', () => {
    const imports = [...readFileSync(path.join(import.meta.dirname, 'look.css'), 'utf8').matchAll(/@import '\.\/(.+?)'/g)]

    expect(imports.map(match => match[1]).sort()).toEqual(files.filter(file => file !== 'look.css'))
  })

  test('every data-slot it asks for is still in the app', () => {
    const slots = [...new Set(all.flatMap(({ selector }) => [...selector.matchAll(/data-slot='([^']+)'/g)].map(m => m[1]!)))]

    const code = globSync('**/*.{ts,tsx}', { cwd: src })
      .filter(file => !/\.test\.tsx?$/.test(file))
      .map(file => readFileSync(path.join(src, file), 'utf8'))
      .join('\n')

    expect(slots.filter(slot => !new RegExp(`['"\`]${slot}['"\`]`).test(code))).toEqual([])
  }, 60_000)
})
