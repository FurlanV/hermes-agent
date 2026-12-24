// @vitest-environment node
// F37 slice 06: Athena's own files use five text sizes, none below 11px, and cn() keeps them beside a colour.
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { expect, test } from 'vitest'

import { cn } from '@/lib/utils'

const here = import.meta.dirname
const css = readFileSync(path.join(here, 'text-sizes.css'), 'utf8')
const SIZES = ['small-print', 'label', 'body', 'section', 'page-title']

/** Tailwind's own sizes, one-off sizes in classes, and sizes set in a style. */
const OTHER_SIZE =
  /\btext-(?:xs|sm|base|lg|xl|\dxl)(?![\w-])|\btext-\[(?:length:|calc|clamp|[\d.]+(?:rem|px|em|%))[^\]]*\]|\btext-\(length:[^)]*\)|\bfontSize\s*[:=]/g

test('no file in src/athena uses another size', () => {
  const files = globSync('**/*.{ts,tsx}', { cwd: here }).filter(file => !/\.test\.tsx?$|-fixture\.tsx?$/.test(file))

  expect(files.length).toBeGreaterThan(50)

  expect(
    files.flatMap(file => [...readFileSync(path.join(here, file), 'utf8').matchAll(OTHER_SIZE)].map(m => [file, m[0]]))
  ).toEqual([])
})

test('names the order of the layers before its own, so it may load before the page styles', () => {
  expect(css.indexOf('@layer theme, base, components, utilities;')).toBeGreaterThan(-1)
  expect(css.indexOf('@layer theme, base, components, utilities;')).toBeLessThan(css.indexOf('@layer components {'))
})

test('the five sizes are 11, 12.5, 13, 15 and 22 pixels at the default text size, in rem', () => {
  const look = /:root\[data-athena-look\] \{([^}]*)\}/.exec(css)![1]!

  const pixels = SIZES.map(size => {
    const value = new RegExp(`\\.text-${size} \\{\\s*font-size: ([^;]+);`).exec(css)![1]!
    const variable = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
    const rem = variable ? new RegExp(`${variable}: ([^;]+);`).exec(look)![1]! : value

    return Number(/^([\d.]+)rem$/.exec(rem)![1]) * 16
  })

  expect(pixels).toEqual([11, 12.5, 13, 15, 22])
})

test.each(SIZES)('cn() keeps text-%s beside a colour, and it replaces another size', size => {
  expect(cn(`text-${size} text-(--ui-text-tertiary)`)).toBe(`text-${size} text-(--ui-text-tertiary)`)
  expect(cn('text-xs', `text-${size}`, 'text-foreground')).toBe(`text-${size} text-foreground`)
  expect(cn(`text-${size}`, 'text-sm')).toBe('text-sm')
})
