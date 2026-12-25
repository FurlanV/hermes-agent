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

/** What `pattern` finds in the selectors, each once. */
const asked = (pattern: RegExp, of: (file: string) => boolean = () => true): string[] => [
  ...new Set(
    all.filter(({ file }) => of(file)).flatMap(({ selector }) => [...selector.matchAll(pattern)].map(m => m[1]!))
  )
]

/** Radix sets it on the open and the closed. */
const BY_RADIX = ['data-state']

let read = ''

/** The app's source, without its tests. */
const code = () =>
  (read ||= globSync('**/*.{ts,tsx}', { cwd: src })
    .filter(file => !/\.test\.tsx?$/.test(file))
    .map(file => readFileSync(path.join(src, file), 'utf8'))
    .join('\n'))

describe('the stylesheets of the look', () => {
  test('every rule is behind the attribute', () => {
    const loose = all.filter(({ selector }) => !/^:root(\.dark)?\[data-athena-look\]/.test(selector))

    expect(loose.filter(({ selector }) => !/^(from|to|\d+%)$/.test(selector))).toEqual([])
  })

  test('look.css imports every other file here', () => {
    const imports = [
      ...readFileSync(path.join(import.meta.dirname, 'look.css'), 'utf8').matchAll(/@import '\.\/(.+?)'/g)
    ]

    expect(imports.map(match => match[1]).sort()).toEqual(files.filter(file => file !== 'look.css'))
  })

  test('every data-slot it asks for is still in the app', () => {
    const slots = asked(/data-slot='([^']+)'/g)

    expect(slots.filter(slot => !new RegExp(`['"\`]${slot}['"\`]`).test(code()))).toEqual([])
  }, 60_000)

  // The panel's rows have no slot of their own (a tooltip or a menu has it), so its rules ask for more than slots.
  test('so are the classes and the other attributes that the left panel asks for', () => {
    const panel = (pattern: RegExp) => asked(pattern, file => /^(nav|panel|panel-rows)\.css$/.test(file))
    const classes = [...panel(/\.([a-z](?:[\w-]|\\\/)+)/g), ...panel(/class~='([^']+)'/g)]
    const attributes = panel(/\[(data-[\w-]+)/g).filter(name => !BY_RADIX.includes(name))

    expect(classes.length).toBeGreaterThan(5)
    expect(attributes.length).toBeGreaterThan(8)

    // `data-marquee` can also be written `dataset.marquee`.
    const inScript = (name: string) =>
      name.replace(/^data-/, 'dataset.').replace(/-(\w)/g, (_, letter) => letter.toUpperCase())

    const names = [...classes.map(name => name.replace('\\', '')), ...attributes]

    expect(names.filter(name => !code().includes(name) && !code().includes(inScript(name)))).toEqual([])
  }, 60_000)
})
