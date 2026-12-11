// F25 slice 02: a list a page at a time.
// - `hpcPageOf` cuts one page of a list, and a page that is not there is the nearest one that is.
// - `hpcPagerItems` shows every page number up to 7 pages; beyond, the first, the last, the current one and its
//   neighbours, with an ellipsis for each gap.
// - `HpcPager` says the range, and has Prev, the numbers and Next only with more than one page.
// F25 slice 03: given sizes to choose from, the pager has a picker of how many items a page holds.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { HPC_PAGER, hpcPageOf, HpcPager, hpcPagerItems } from './hpc-pager'

const list = (length: number) => Array.from({ length }, (_, index) => index + 1)

afterEach(cleanup)

describe('one page of a list', () => {
  test('the page asked for', () => {
    expect(hpcPageOf(list(25), 1, 10)).toEqual({ items: list(10), page: 1, pageCount: 3 })
    expect(hpcPageOf(list(25), 2, 10).items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    expect(hpcPageOf(list(25), 3, 10)).toEqual({ items: [21, 22, 23, 24, 25], page: 3, pageCount: 3 })
  })

  test('a page that is not there is the nearest one that is', () => {
    expect(hpcPageOf(list(8), 3, 10)).toEqual({ items: list(8), page: 1, pageCount: 1 })
    expect(hpcPageOf(list(25), 9, 10).page).toBe(3)
    expect(hpcPageOf(list(25), 0, 10).page).toBe(1)
    expect(hpcPageOf(list(25), -2, 10).page).toBe(1)
    expect(hpcPageOf(list(25), Number.NaN, 10).page).toBe(1)
  })

  test('no items: one empty page', () => {
    expect(hpcPageOf([], 1, 10)).toEqual({ items: [], page: 1, pageCount: 1 })
    expect(hpcPageOf([], 4, 10)).toEqual({ items: [], page: 1, pageCount: 1 })
  })

  test('an exact multiple has no empty last page', () => {
    expect(hpcPageOf(list(20), 2, 10)).toEqual({ items: list(20).slice(10), page: 2, pageCount: 2 })
    expect(hpcPageOf(list(10), 2, 10)).toEqual({ items: list(10), page: 1, pageCount: 1 })
  })
})

describe('the page numbers shown', () => {
  test('every number up to 7 pages', () => {
    expect(hpcPagerItems(1, 1)).toEqual([1])
    expect(hpcPagerItems(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(hpcPagerItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(hpcPagerItems(7, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  test('beyond: the first, the last, the current one and its neighbours', () => {
    expect(hpcPagerItems(1, 8)).toEqual([1, 2, 'ellipsis', 8])
    expect(hpcPagerItems(4, 8)).toEqual([1, 'ellipsis', 3, 4, 5, 'ellipsis', 8])
    expect(hpcPagerItems(8, 8)).toEqual([1, 'ellipsis', 7, 8])
    expect(hpcPagerItems(1, 40)).toEqual([1, 2, 'ellipsis', 40])
    expect(hpcPagerItems(20, 40)).toEqual([1, 'ellipsis', 19, 20, 21, 'ellipsis', 40])
    expect(hpcPagerItems(40, 40)).toEqual([1, 'ellipsis', 39, 40])
    // Next to an end there is no gap to mark.
    expect(hpcPagerItems(3, 40)).toEqual([1, 2, 3, 4, 'ellipsis', 40])
    expect(hpcPagerItems(38, 40)).toEqual([1, 'ellipsis', 37, 38, 39, 40])
  })
})

describe('the pager', () => {
  const range = () => screen.getByTestId('athena-hpc-pager-range').textContent

  test('the range, Prev, the numbers and Next; the current page is marked and each button is named', () => {
    const onPageChange = vi.fn()

    render(<HpcPager onPageChange={onPageChange} page={2} pageSize={10} total={25} />)

    expect(range()).toBe('11-20 of 25')
    expect(screen.getByRole('navigation', { name: 'pagination' })).not.toBeNull()
    expect(screen.getByRole('button', { name: HPC_PAGER.goToPage(2) }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: HPC_PAGER.goToPage(1) }).getAttribute('aria-current')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }))
    fireEvent.click(screen.getByRole('button', { name: 'Go to previous page' }))
    fireEvent.click(screen.getByRole('button', { name: HPC_PAGER.goToPage(3) }))
    expect(onPageChange.mock.calls).toEqual([[3], [1], [3]])
  })

  test('Prev is off on the first page and Next on the last', () => {
    const { rerender } = render(<HpcPager onPageChange={() => {}} page={1} pageSize={10} total={25} />)

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Go to previous page' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Go to next page' }).disabled).toBe(false)

    rerender(<HpcPager onPageChange={() => {}} page={3} pageSize={10} total={25} />)
    expect(range()).toBe('21-25 of 25')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Go to next page' }).disabled).toBe(true)
  })

  test('with sizes: a named picker that marks the size in use and tells of another one chosen', () => {
    const onPageSizeChange = vi.fn()

    render(
      <HpcPager
        onPageChange={() => {}}
        onPageSizeChange={onPageSizeChange}
        page={1}
        pageSize={15}
        sizes={[10, 15, 25]}
        total={12}
      />
    )

    const picker = screen.getByRole('group', { name: HPC_PAGER.perPage })
    const sizes = [...picker.querySelectorAll('button')]

    expect(sizes.map(size => size.textContent)).toEqual(['10', '15', '25'])
    expect(sizes.map(size => size.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    // One page: the range and the picker, with no Prev, numbers or Next.
    expect(range()).toBe('1-12 of 12')
    expect(screen.queryByRole('navigation')).toBeNull()

    fireEvent.click(sizes[2]!)
    // The size in use is not chosen again.
    fireEvent.click(sizes[1]!)
    expect(onPageSizeChange.mock.calls).toEqual([[25]])
  })

  test('one page: the range and no buttons', () => {
    render(<HpcPager onPageChange={() => {}} page={1} pageSize={25} total={12} />)

    expect(range()).toBe('1-12 of 12')
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryAllByRole('button')).toEqual([])
  })
})
