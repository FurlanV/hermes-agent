// F37 slice 02: the corners of the look, read from the stylesheet as the browser would match it.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SearchField } from '@/components/ui/search-field'
import { SplitButton } from '@/components/ui/split-button'
import { Textarea } from '@/components/ui/textarea'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

const root = document.documentElement
const css = readFileSync(path.join(import.meta.dirname, 'shape.css'), 'utf8')

const corners = (element: Element) => {
  const style = getComputedStyle(element)

  return {
    all: style.getPropertyValue('border-radius'),
    left: style.getPropertyValue('border-start-start-radius'),
    right: style.getPropertyValue('border-start-end-radius')
  }
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
})

beforeEach(() => root.setAttribute('data-athena-look', ''))
afterEach(cleanup)

const sizes = ['default', 'xs', 'sm', 'lg', 'icon', 'icon-xs', 'icon-sm', 'icon-lg', 'icon-titlebar'] as const

describe('the corners of the look', () => {
  test.each(sizes)('a %s button is 6px', size => {
    render(<Button size={size}>Go</Button>)
    expect(corners(screen.getByRole('button')).all).toBe('6px')
  })

  test('fields are 6px, the boxed search field too', () => {
    render(
      <>
        <Input aria-label="One line" />
        <Textarea aria-label="Many lines" />
        <SearchField onChange={() => {}} placeholder="Search" value="" variant="box" />
      </>
    )
    expect(corners(screen.getByLabelText('One line')).all).toBe('6px')
    expect(corners(screen.getByLabelText('Many lines')).all).toBe('6px')
    expect(corners(screen.getByPlaceholderText('Search').parentElement!).all).toBe('6px')
  })

  test('a pill stays round, and the underlined search field has no corners', () => {
    render(
      <>
        <Button className="rounded-full">Pill</Button>
        <Button size="grip">Grip</Button>
        <SearchField onChange={() => {}} placeholder="Search" value="" />
      </>
    )
    expect(corners(screen.getByText('Pill')).all).not.toBe('6px')
    expect(corners(screen.getByText('Grip')).all).not.toBe('6px')
    expect(corners(screen.getByPlaceholderText('Search').parentElement!).all).not.toBe('6px')
  })

  test('the two halves of a split button meet square', () => {
    render(
      <SplitButton actions={[{ id: 'a', label: 'Commit' }]} onTrigger={() => {}} onValueChange={() => {}} value="a" />
    )
    const [main, more] = screen.getAllByRole('button')

    expect(corners(main!).right).toBe('0px')
    expect(corners(main!).left).not.toBe('0px')
    expect(corners(more!).left).toBe('0px')
    expect(corners(more!).right).not.toBe('0px')
  })

  test('nothing changes without the look', () => {
    root.removeAttribute('data-athena-look')
    render(<Button>Go</Button>)
    expect(corners(screen.getByRole('button')).all).not.toBe('6px')
  })
})

describe('focus and the outline button', () => {
  test.each([
    'default',
    'destructive',
    'outline',
    'secondary',
    'chip',
    'ghost',
    'floating',
    'link',
    'text',
    'textStrong'
  ] as const)('the %s button draws the ring, and an outline where colours are forced', variant => {
    render(<Button variant={variant}>Go</Button>)
    const classes = screen.getByRole('button').className

    expect(classes).toContain('focus-visible:ring-[0.1875rem]')
    // Tailwind's `outline-hidden` is a transparent outline, which a contrast theme paints. `outline-none` is not.
    expect(classes).toContain('focus-visible:outline-hidden')
  })

  // `box-shadow` holds the ring and the line together, so a rule that sets it would take the ring away.
  test('no rule here sets box-shadow or outline', () => {
    expect(css).not.toMatch(/^\s*(box-shadow|outline)\s*:/m)
  })
})
