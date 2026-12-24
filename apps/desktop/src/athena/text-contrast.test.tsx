// Every ratio here is worked out from the theme and the stylesheet (painted-theme-fixture.ts), so putting a fainter
// value back in either one fails.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { contrastRatio, parseColor } from '@hermes/shared/color'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { Pill } from '@/app/settings/primitives'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { SearchField } from '@/components/ui/search-field'
import { ANNOTATE_PILL_BG } from '@/lib/preview-annotate/tokens'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import { getBaseColors } from '@/themes/context'
import { BUILTIN_THEMES } from '@/themes/presets'

import { declared, type Mode, type PaintedTheme, paintedTheme, withoutComments } from './painted-theme-fixture'
import { lookSurfaces } from './theme'

const AA = 4.5
const PAGE = 'var(--dt-background)'

/** The surfaces words sit on, the lowest layer first. */
const SURFACES: Record<string, string[]> = {
  page: [PAGE],
  card: ['var(--dt-card)'],
  sidebar: ['var(--dt-sidebar-bg)'],
  popover: [PAGE, 'var(--dt-popover)'],
  'faint panel': [PAGE, 'var(--ui-bg-quinary)'],
  'grey button': [PAGE, 'var(--ui-bg-quaternary)'],
  'grey panel': [PAGE, 'var(--ui-bg-tertiary)'],
  'grey panel on a card': ['var(--dt-card)', 'var(--ui-bg-tertiary)'],
  'row under the pointer': ['var(--dt-sidebar-bg)', 'var(--ui-row-hover-background)']
}

const src = path.resolve(import.meta.dirname, '..')

/** Every `placeholder:text-…` class in the app, with the file it is in. */
const placeholders = readdirSync(src, { encoding: 'utf8', recursive: true })
  .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .flatMap(file =>
    [...readFileSync(path.join(src, file), 'utf8').matchAll(/(?<![\w:-])placeholder:text-[^\s'"`]+/g)].map(
      ([className]) => [file, className] as const
    )
  )

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(cleanup)

describe.each(['light', 'dark'] as const)('Athena text in %s mode', mode => {
  let painted: PaintedTheme

  beforeAll(async () => {
    painted = await paintedTheme('athena', mode)
  })

  const readable = (color: string, surfaces: string[], opacity = 1) =>
    expect(painted.contrast(color, surfaces, opacity), `${color} on ${surfaces.join(' + ')}`).toBeGreaterThanOrEqual(AA)

  test.each(Object.entries(SURFACES))('secondary text is readable on the %s', (_name, surfaces) => {
    readable('var(--ui-text-tertiary)', surfaces)
    readable('var(--ui-text-quaternary)', surfaces)
    readable('var(--dt-muted-foreground)', surfaces)
  })

  test('placeholders are readable', () => {
    expect(placeholders.length).toBeGreaterThan(5)

    for (const [file, className] of placeholders) {
      const { color } = painted.ink(className, { prefix: 'placeholder:' })
      const surfaces = file.endsWith('preview-annotate-card.tsx') ? [ANNOTATE_PILL_BG] : [PAGE]

      expect(painted.contrast(color, surfaces), `${className} in ${file}`).toBeGreaterThanOrEqual(AA)
    }
  })

  test('an empty search field is not dimmed', () => {
    render(<SearchField onChange={() => {}} placeholder="Search" value="" />)

    const input = screen.getByPlaceholderText('Search')
    const { color } = painted.ink(input.className, { prefix: 'placeholder:' })
    const { opacity } = painted.ink(`text-foreground ${input.parentElement!.className}`)

    readable(color, SURFACES.page, opacity)
    readable(color, SURFACES.sidebar, opacity)
  })

  test.each(['default', 'ghost'] as const)('a %s key cap is readable', variant => {
    const { container } = render(<Kbd variant={variant}>N</Kbd>)
    const { className } = container.querySelector('[data-slot=kbd]')!
    const cap = painted.ink(className, { utility: 'bg' }).color

    for (const surfaces of [SURFACES.page, SURFACES.sidebar, SURFACES['grey button']]) {
      readable(painted.ink(className).color, [...surfaces, cap])
    }
  })

  test('the "Connected" pill is readable on its panel', () => {
    render(<Pill tone="success">Connected</Pill>)

    const { className } = screen.getByText('Connected')
    const fill = painted.ink(className, { utility: 'bg' }).color

    readable(painted.ink(className).color, [...SURFACES.page, fill])
    readable(painted.ink(className).color, [...SURFACES['faint panel'], fill])
  })

  test('"ready" in the status bar is readable', () => {
    render(
      <MemoryRouter>
        <StatusbarControls items={[{ detail: 'ready', id: 'gateway-health', label: 'Gateway', variant: 'action' }]} />
      </MemoryRouter>
    )

    const { color, opacity } = painted.ink(screen.getByText('ready').className)

    readable(color, SURFACES.page, opacity)
    readable(color, SURFACES.sidebar, opacity)
  })

  test('error text is readable, and so are the words on a red button', () => {
    const error = 'var(--dt-destructive)'

    for (const name of ['page', 'card', 'sidebar', 'popover', 'faint panel']) {
      readable(error, SURFACES[name])
    }

    readable(error, [PAGE, `color-mix(in srgb, ${error} 10%, transparent)`])
    readable('var(--ui-red)', SURFACES.page)
    readable('var(--dt-destructive-foreground)', [error])

    render(<Button variant="destructive">Delete</Button>)

    const { className } = screen.getByRole('button')

    readable(painted.ink(className).color, [PAGE, painted.ink(className, { utility: 'bg' }).color])
  })

  test('a disabled field and a disabled button are still fainter than live ones', () => {
    render(
      <>
        <Input disabled placeholder="Off" />
        <Button disabled variant="ghost">
          Off
        </Button>
      </>
    )

    for (const element of [screen.getByPlaceholderText('Off'), screen.getByRole('button')]) {
      const faded = Number(/(?:^|\s)disabled:opacity-(\d+)/.exec(element.className)![1]) / 100
      const live = painted.contrast('var(--ui-text-tertiary)', SURFACES.page)

      expect(painted.contrast('var(--ui-text-tertiary)', SURFACES.page, faded)).toBeLessThan(live * 0.6)
    }
  })
})

test('light mode secondary text is readable on plain white', async () => {
  const painted = await paintedTheme('athena', 'light')

  expect(painted.contrast('var(--ui-text-tertiary)', ['#ffffff'])).toBeGreaterThanOrEqual(AA)
})

test.each(['light', 'dark'] as Mode[])('other skins keep their own text strengths in %s mode', async mode => {
  const painted = await paintedTheme('nous', mode)
  const ink = (share: number) => `color-mix(in srgb, var(--ui-base) ${share}%, transparent)`
  const cap = (share: number) => `color-mix(in srgb, var(--dt-foreground) ${share}%, transparent)`
  const caps = { default: 58, ghost: 38 }

  expect(painted.hex(PAGE, 'var(--ui-text-tertiary)')).toBe(painted.hex(PAGE, ink(54)))
  expect(painted.hex(PAGE, 'var(--ui-text-quaternary)')).toBe(painted.hex(PAGE, ink(36)))

  for (const variant of ['default', 'ghost'] as const) {
    const { container } = render(<Kbd variant={variant}>N</Kbd>)
    const { color } = painted.ink(container.querySelector('[data-slot=kbd]')!.className)

    expect(painted.hex(PAGE, color)).toBe(painted.hex(PAGE, cap(caps[variant])))
    cleanup()
  }
})

describe.each(['light', 'dark'] as const)('the frame and the sheet of the look (F37) in %s mode', mode => {
  const css = ['sheet.css', 'colors.css']
    .map(file =>
      withoutComments(readFileSync(path.join(src, 'athena/look', file), 'utf8')).replaceAll(' !important', '')
    )
    .join('\n')

  const look = async (skin: string) => {
    const painted = await paintedTheme(skin, mode)
    const roots = mode === 'dark' ? [':root', ':root.dark'] : [':root']
    const selectors = ['', `[data-hermes-theme='${skin}']`].flatMap(own =>
      roots.map(r => `${r}[data-athena-look]${own}`)
    )

    return painted.with(Object.assign({}, ...selectors.map(selector => declared(css, selector))))
  }

  const FRAME = 'var(--athena-frame)'
  const SHEET = 'var(--athena-sheet)'

  test('every step of text is readable on both, and on a row under the pointer or selected', async () => {
    const painted = await look('athena')

    const surfaces = [
      [FRAME],
      [SHEET],
      [FRAME, 'var(--ui-row-hover-background)'],
      [FRAME, 'var(--ui-row-active-background)'],
      [FRAME, 'var(--ui-control-active-background)']
    ]

    for (const layers of surfaces) {
      for (const ink of ['foreground', 'text-secondary', 'text-tertiary', 'text-quaternary']) {
        const color = ink === 'foreground' ? 'var(--dt-foreground)' : `var(--ui-${ink})`

        expect(painted.contrast(color, layers), `${ink} on ${layers.join(' + ')}`).toBeGreaterThanOrEqual(AA)
      }
    }
  })

  test('Athena has the colours of the wireframes', async () => {
    const painted = await look('athena')

    const wireframe: [layers: string[], light: string, dark: string][] = [
      [[FRAME], '#f1f4f8', '#081828'],
      [[SHEET], '#ffffff', '#0d2238'],
      [[SHEET, 'var(--ui-text-primary)'], '#0b1f33', '#e8f1fa'],
      [[SHEET, 'var(--ui-text-secondary)'], '#4c5d6f', '#b3c3d3'],
      [[SHEET, 'var(--ui-text-tertiary)'], '#637385', '#93a6b9'],
      [[SHEET, 'var(--ui-stroke-tertiary)'], '#e3e8ee', '#1e3852'],
      [[SHEET, 'var(--ui-bg-quaternary)'], '#f5f7fa', '#122a43'],
      [[FRAME, 'var(--ui-row-active-background)'], '#e1e8f0', '#17324c'],
      [[SHEET, 'var(--ui-accent-secondary)'], '#005ba8', '#2cc0ea'],
      [[SHEET, 'var(--theme-bubble-seed)'], '#e8f1f9', '#143653']
    ]

    for (const [layers, light, dark] of wireframe) {
      const want = parseColor(mode === 'dark' ? dark : light)!
      const got = parseColor(painted.hex(...layers))!

      expect(
        Math.max(...want.map((channel, i) => Math.abs(channel - got[i]!))),
        layers.join(' + ')
      ).toBeLessThanOrEqual(5)
    }
  })

  test('the panel is painted as the frame, and the chat as the sheet', async () => {
    const painted = await look('athena')

    expect(painted.hex('var(--ui-sidebar-surface-background)')).toBe(painted.hex(FRAME))
    expect(painted.hex('var(--ui-chat-surface-background)')).toBe(painted.hex(SHEET))
    expect(painted.hex(PAGE)).toBe(painted.hex(SHEET))
  })

  test.each(Object.keys(BUILTIN_THEMES))('they are two colours in the theme %s', skin => {
    const { frame, sheet } = lookSurfaces(getBaseColors(skin, mode), mode === 'dark')

    expect(contrastRatio(frame, sheet)).toBeGreaterThan(1.05)
  })
})
