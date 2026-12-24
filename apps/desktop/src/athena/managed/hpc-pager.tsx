/**
 * A list a page at a time (F25): the pager under the Jobs table of the HPC page.
 *
 * - The list is cut in the window: `hpcPageOf` takes the whole list and gives one page of it. Main is asked nothing
 *   more.
 * - `HpcPager` is one line: the range ("11-20 of 137") and, with more than one page, Prev, the page numbers and
 *   Next. It is made of the app's shared pagination parts (`@/components/ui/pagination`), as the Artifacts page's is.
 *   Given sizes to choose from, it has a picker of how many items a page holds, between the two: the app's shared
 *   segmented control (the shared select cannot be driven in the tests' DOM).
 * - `hpcPagerItems` says which page numbers are shown. It is Athena's own copy of what the Artifacts page does
 *   (`paginationItems` in app/artifacts/index.tsx, which that file keeps to itself), so no upstream file is edited.
 */

import {
  Pagination,
  PaginationButton,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationNext,
  PaginationPrevious
} from '@/components/ui/pagination'
import { SegmentedControl } from '@/components/ui/segmented-control'

export const HPC_PAGER = {
  goToPage: (page: number) => `Go to page ${page}`,
  perPage: 'Per page',
  range: (start: number, end: number, total: number) => `${start}-${end} of ${total}`
} as const

/** Up to this many pages, every number is shown. */
export const HPC_PAGER_ALL_UP_TO = 7

export interface HpcPage<T> {
  /** The items of the page. */
  items: T[]
  /** The page shown, from 1: the page asked for, or the nearest there is. */
  page: number
  /** How many pages there are: 1 for an empty list. */
  pageCount: number
}

/** One page of a list. A page that is not there (the list became shorter) is the nearest one that is. */
export function hpcPageOf<T>(items: readonly T[], page: number, pageSize: number): HpcPage<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1)
  const pageCount = Math.max(1, Math.ceil(items.length / size))
  const shown = Math.min(pageCount, Math.max(1, Math.floor(page) || 1))

  return { items: items.slice((shown - 1) * size, shown * size), page: shown, pageCount }
}

/**
 * The page numbers the pager shows: all of them up to 7 pages; beyond, the first, the last, the current one and its
 * neighbours, with an ellipsis for each gap.
 */
export function hpcPagerItems(page: number, pageCount: number): ('ellipsis' | number)[] {
  if (pageCount <= HPC_PAGER_ALL_UP_TO) {
    return Array.from({ length: Math.max(1, pageCount) }, (_, index) => index + 1)
  }

  const items: ('ellipsis' | number)[] = [1]
  const start = Math.max(2, page - 1)
  const end = Math.min(pageCount - 1, page + 1)

  if (start > 2) {
    items.push('ellipsis')
  }

  for (let next = start; next <= end; next += 1) {
    items.push(next)
  }

  if (end < pageCount - 1) {
    items.push('ellipsis')
  }

  items.push(pageCount)

  return items
}

export interface HpcPagerProps<S extends number = number> {
  onPageChange: (page: number) => void
  /** With `sizes`: the user chose another page size. */
  onPageSizeChange?: (size: S) => void
  /** The page shown, from 1. */
  page: number
  pageSize: number
  /** The page sizes the user may choose from; with none there is no picker. */
  sizes?: readonly S[]
  /** How many items the whole list has. */
  total: number
}

/** The pager. The caller leaves it out when the list needs none. */
export function HpcPager<S extends number = number>({
  onPageChange,
  onPageSizeChange,
  page,
  pageSize,
  sizes,
  total
}: HpcPagerProps<S>) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const shown = Math.min(pageCount, Math.max(1, page))
  const start = total === 0 ? 0 : (shown - 1) * pageSize + 1
  const end = Math.min(total, shown * pageSize)

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-1" data-testid="athena-hpc-pager">
      <span className="text-label tabular-nums text-(--ui-text-tertiary)" data-testid="athena-hpc-pager-range">
        {HPC_PAGER.range(start, end, total)}
      </span>
      {sizes && sizes.length > 1 ? (
        <div
          aria-label={HPC_PAGER.perPage}
          className="flex items-center gap-2 text-label text-(--ui-text-tertiary)"
          data-testid="athena-hpc-pager-sizes"
          role="group"
        >
          <span aria-hidden>{HPC_PAGER.perPage}</span>
          <SegmentedControl
            onChange={id => {
              const size = sizes.find(option => String(option) === id)

              if (size !== undefined && size !== pageSize) {
                onPageSizeChange?.(size)
              }
            }}
            options={sizes.map(size => ({ id: String(size), label: String(size) }))}
            value={String(pageSize)}
          />
        </div>
      ) : null}
      {pageCount > 1 ? (
        <Pagination className="mx-0 w-auto min-w-0 justify-end">
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious disabled={shown <= 1} onClick={() => onPageChange(shown - 1)} />
            </PaginationItem>
            {hpcPagerItems(shown, pageCount).map((item, index) => (
              <PaginationItem key={`${item}-${index}`}>
                {item === 'ellipsis' ? (
                  <PaginationEllipsis />
                ) : (
                  <PaginationButton
                    aria-label={HPC_PAGER.goToPage(item)}
                    isActive={item === shown}
                    onClick={() => onPageChange(item)}
                  >
                    {item}
                  </PaginationButton>
                )}
              </PaginationItem>
            ))}
            <PaginationItem>
              <PaginationNext disabled={shown >= pageCount} onClick={() => onPageChange(shown + 1)} />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      ) : null}
    </div>
  )
}
