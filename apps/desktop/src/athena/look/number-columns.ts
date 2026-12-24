/**
 * F37: the columns of numbers in a table of an answer, so that conversation.css puts them at the right as the
 * wireframes do. A model seldom writes the `---:` that asks for it. A column it did align stays as written, and so does
 * the first one, which names the rows.
 */

import { type RefObject, useLayoutEffect } from 'react'

import { useAthenaLook } from './look'

const NUMBER = /^[<>≤≥~≈±+\-−]?\s?[$€£]?\d[\d.,\s]*(?:e[+\-−]?\d+)?\s?[%‰×x]?$/i
const NOTHING = /^(?:|-|–|—|n\/?a)$/i

/** Whether a column with these cells is one of numbers. */
export function isNumberColumn(cells: readonly string[]): boolean {
  const said = cells.map(cell => cell.trim()).filter(cell => !NOTHING.test(cell))

  return said.length > 0 && said.every(cell => NUMBER.test(cell))
}

/** `content` is what the table is drawn from: it is looked at again when that changes. */
export function useNumberColumns(table: RefObject<HTMLTableElement | null>, content: unknown): void {
  const look = useAthenaLook()

  useLayoutEffect(() => {
    const rows = Array.from(table.current?.rows ?? [])
    const [head, ...body] = rows

    Array.from(head?.cells ?? []).forEach((cell, column) => {
      const numbers =
        look &&
        column > 0 &&
        !cell.style.textAlign &&
        isNumberColumn(body.map(row => row.cells[column]?.textContent ?? ''))

      rows.forEach(row => row.cells[column]?.toggleAttribute('data-number', numbers))
    })
  }, [content, look, table])
}
