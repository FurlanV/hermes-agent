/**
 * For tests: what a colour of the app really looks like, in one skin and mode.
 *
 * jsdom has no `color-mix()`, so this reads the variables where they are written (styles.css, and what the theme
 * provider paints on <html>) and works the mixes out as the browser does. Nothing is copied here, so a test on top
 * of it fails when the theme or the stylesheet goes back to a value that cannot be read.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { contrastRatio, parseColor, toHex } from '@hermes/shared/color'
import { vi } from 'vitest'

import { oklchToHex } from '@/themes/color'

export type Mode = 'dark' | 'light'

/** Channels 0 to 255, and alpha 0 to 1. */
interface Paint {
  alpha: number
  rgb: [number, number, number]
}

type Variables = Record<string, string>

const desktop = path.resolve(import.meta.dirname, '../..')
export const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const stylesheet = withoutComments(readFileSync(path.join(desktop, 'src/styles.css'), 'utf8'))

const tailwindTheme = withoutComments(
  readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('tailwindcss')), '../theme.css'), 'utf8')
)

/** The custom properties a stylesheet declares for exactly `selector`, the last one winning. */
export function declared(css: string, selector: string): Variables {
  const found: Variables = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  for (const [, body] of css.matchAll(new RegExp(`(?:^|[{};])\\s*${escaped}\\s*\\{([^{}]*)\\}`, 'g'))) {
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      found[name] = value.trim()
    }
  }

  return found
}

/** Splits at the commas (or spaces) that are not inside brackets. */
function split(text: string, separator: RegExp): string[] {
  const parts: string[] = []
  let depth = 0
  let part = ''

  for (const char of text) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0

    if (depth === 0 && separator.test(char)) {
      parts.push(part)
      part = ''
    } else {
      part += char
    }
  }

  return [...parts, part].map(value => value.trim()).filter(Boolean)
}

/** `92%`, `calc(18% * 1.3)` or `calc(54% + 4%)`, as 0 to 1. */
function percentage(text: string): null | number {
  const calc = /^calc\((.*)\)$/.exec(text)

  if (calc) {
    return calc[1]
      .split(' + ')
      .map(term =>
        term.split('*').reduce((product, factor) => product * (percentage(factor.trim()) ?? Number(factor)), 1)
      )
      .reduce((sum, term) => sum + term, 0)
  }

  const plain = /^([\d.]+)%$/.exec(text)

  return plain ? Number(plain[1]) / 100 : null
}

/** `top` as it is seen over an opaque `base`. */
const over = (top: Paint, base: Paint): Paint => ({
  alpha: 1,
  rgb: top.rgb.map((channel, i) => channel * top.alpha + base.rgb[i] * (1 - top.alpha)) as Paint['rgb']
})

export class PaintedTheme {
  constructor(
    readonly mode: Mode,
    private readonly variables: Variables
  ) {}

  /** The same page with more variables declared, over what it has. */
  with(more: Variables): PaintedTheme {
    return new PaintedTheme(this.mode, { ...this.variables, ...more })
  }

  /** The text of a variable or expression with every `var()` filled in. */
  value(expression: string): string {
    const start = expression.search(/var\(/)

    if (start < 0) {
      return expression.trim()
    }

    let depth = 0
    let end = start + 3

    do {
      depth += expression[end] === '(' ? 1 : expression[end] === ')' ? -1 : 0
      end += 1
    } while (depth > 0)

    const [name, ...fallback] = split(expression.slice(start + 4, end - 1), /,/)
    const found = this.variables[name] ?? (fallback.length ? fallback.join(', ') : undefined)

    if (found === undefined) {
      throw new Error(`${name} is not declared`)
    }

    return this.value(expression.slice(0, start) + found + expression.slice(end))
  }

  private paint(expression: string): Paint {
    const text = this.value(expression)

    if (text === 'transparent') {
      return { alpha: 0, rgb: [0, 0, 0] }
    }

    const oklch = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)$/.exec(text)

    const plain = parseColor(
      oklch ? oklchToHex({ c: Number(oklch[2]), h: Number(oklch[3]), l: Number(oklch[1]) / 100 }) : text
    )

    if (plain) {
      return { alpha: 1, rgb: [...plain] }
    }

    const mixed = /^color-mix\((.*)\)$/s.exec(text)
    const [space, first, second] = mixed ? split(mixed[1], /,/) : []

    if (space !== 'in srgb') {
      throw new Error(`cannot read the colour "${text}"`)
    }

    const [a, b] = [first, second].map(side => {
      const parts = split(side, /\s/)
      const share = parts.map(percentage).find(value => value !== null)

      return { paint: this.paint(parts.filter(part => percentage(part) === null).join(' ')), share }
    })

    const shareA = a.share ?? 1 - (b.share ?? 0.5)
    const shareB = b.share ?? 1 - shareA
    const total = shareA + shareB
    // As CSS does it: the channels are mixed premultiplied, and shares under 100% leave the rest transparent.
    const alpha = (a.paint.alpha * shareA + b.paint.alpha * shareB) / total

    return {
      alpha: alpha * Math.min(1, total),
      rgb: a.paint.rgb.map((channel, i) =>
        alpha === 0 ? 0 : (channel * a.paint.alpha * shareA + b.paint.rgb[i] * b.paint.alpha * shareB) / total / alpha
      ) as Paint['rgb']
    }
  }

  private stack(layers: string[]): Paint {
    const paints = layers.map(layer => this.paint(layer))

    if (paints[0].alpha < 1) {
      throw new Error(`the lowest layer "${layers[0]}" is not opaque`)
    }

    return paints.reduce((base, top) => over(top, base))
  }

  /** The colour on screen of layers painted on top of each other, the lowest first. */
  hex(...layers: string[]): string {
    return toHex(this.stack(layers).rgb)
  }

  /** The contrast of `ink` at `opacity` on a stack of surfaces, the lowest first. */
  contrast(ink: string, surfaces: string[], opacity = 1): number {
    const base = this.stack(surfaces)
    const top = this.paint(ink)

    return contrastRatio(toHex(over({ ...top, alpha: top.alpha * opacity }, base).rgb), toHex(base.rgb))!
  }

  /**
   * The colour an element's classes give its text (`prefix` picks another part, `placeholder:` or `border`), with the
   * opacity its classes put on top.
   */
  ink(className: string, { prefix = '', utility = 'text' } = {}): { color: string; opacity: number } {
    const classes = className.split(/\s+/)
    const modes = this.mode === 'dark' ? ['', 'dark:'] : ['']

    const colors = modes.flatMap(mode =>
      classes
        .filter(name => name.startsWith(`${mode}${prefix}${utility}-`))
        .map(name => this.utilityColor(name.slice(`${mode}${prefix}${utility}-`.length)))
        .filter(color => color !== null)
    )

    const color = colors.at(-1)

    if (!color) {
      throw new Error(`no ${prefix}${utility} colour in "${className}"`)
    }

    const faded = classes.map(name => /^opacity-(\d+)$/.exec(name)).find(Boolean)

    return { color, opacity: faded ? Number(faded[1]) / 100 : 1 }
  }

  /** `muted-foreground/80`, `(--ui-red)`, `[color-mix(…)]` or `emerald-600` as a CSS colour; null for a size. */
  private utilityColor(name: string): null | string {
    const [, base, alpha] = /^(.*?)(?:\/(\d+))?$/.exec(name)!
    const arbitrary = /^\[(.*)\]$/.exec(base)
    const variable = /^\((--.*)\)$/.exec(base)

    const color = arbitrary
      ? arbitrary[1].replaceAll('_', ' ')
      : variable
        ? `var(${variable[1]})`
        : this.variables[`--color-${base}`]

    if (!color || /^(length:|[\d.]+(rem|px)$)/.test(color)) {
      return null
    }

    return alpha ? `color-mix(in srgb, ${color} ${alpha}%, transparent)` : color
  }
}

/** `skin` as the app paints it at start in `mode`. Loads the theme module afresh, so it is slow: call it once. */
export async function paintedTheme(skin: string, mode: Mode): Promise<PaintedTheme> {
  const root = document.documentElement

  localStorage.setItem('hermes-desktop-theme-v2', skin)
  localStorage.setItem('hermes-desktop-mode-v1', mode)
  vi.resetModules()
  await import('@/themes/context')

  const inline = Object.fromEntries(
    [...root.style].filter(name => name.startsWith('--')).map(name => [name, root.style.getPropertyValue(name)])
  )

  const theme = /@theme inline\s*\{([^{}]*)\}/.exec(stylesheet)![1]

  return new PaintedTheme(root.classList.contains('dark') ? 'dark' : 'light', {
    ...declared(
      `:root {${/@theme default\s*\{([\s\S]*?)\n\}/.exec(tailwindTheme)![1].replace(/@keyframes[\s\S]*/, '')}}`,
      ':root'
    ),
    ...declared(`:root {${theme}}`, ':root'),
    ...declared(stylesheet, ':root'),
    ...(root.classList.contains('dark') ? declared(stylesheet, ':root.dark') : {}),
    ...inline
  })
}
