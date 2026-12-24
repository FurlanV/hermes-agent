// F37: the columns of numbers of a table in an answer are at the right.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { ResizableMarkdownTable } from '@/components/assistant-ui/markdown-table'

import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'
import { isNumberColumn } from './number-columns'

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
})

describe('a column of numbers', () => {
  test.each([[['38', '1,204', '2']], [['1.2e-8', '< 0.001', '−3.5']], [['12%', '—', 'n/a', '']], [['$4.50', '± 0.2']]])(
    '%j',
    cells => expect(isNumberColumn(cells)).toBe(true)
  )

  test.each([[['38', 'SHANK3']], [['chr22', 'chr7']], [['2026-12-23']], [['12 min']], [['', '—']], [[]]])(
    'not %j',
    cells => expect(isNumberColumn(cells)).toBe(false)
  )
})

const table = (rows: string[][], align?: 'center') => (
  <ResizableMarkdownTable>
    <thead>
      <tr>
        {rows[0]!.map((cell, column) => (
          <th key={column} style={column === 2 ? { textAlign: align } : undefined}>
            {cell}
          </th>
        ))}
      </tr>
    </thead>
    <tbody>
      {rows.slice(1).map((row, index) => (
        <tr key={index}>
          {row.map((cell, column) => (
            <td key={column}>{cell}</td>
          ))}
        </tr>
      ))}
    </tbody>
  </ResizableMarkdownTable>
)

const marked = () => [...document.querySelectorAll('[data-number]')].map(cell => cell.textContent)

const ROWS = [
  ['Chromosome', 'Gene', 'Samples'],
  ['22', 'SHANK3', '38'],
  ['7', 'CNTNAP2', '21']
]

test('its heading and cells are marked; the first column and one the answer aligned are not', () => {
  render(table(ROWS))
  expect(marked()).toEqual(['Samples', '38', '21'])
  cleanup()

  render(table(ROWS, 'center'))
  expect(marked()).toEqual([])
})

test('it follows the table as the answer is written, and the look', () => {
  const { rerender } = render(table(ROWS))

  rerender(table([...ROWS, ['2', 'NRXN1', 'not known']]))
  expect(marked()).toEqual([])
  cleanup()

  $clientConfig.set(lookConfig('off'))
  render(table(ROWS))
  expect(marked()).toEqual([])
})
