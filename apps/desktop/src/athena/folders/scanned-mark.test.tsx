// F18 slice 16: the folder page's file list marks a PDF with pages that have no text (scanned) and names the pages; a
// PDF with text on every page gets no mark. The page itself is only there with Athena's folders on
// (`file-text.test.tsx`, `folder-page.test.tsx`), and the backend sends the pages only then.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { FILE_TEXT, FileTextMark, pageList } from './file-text'

afterEach(cleanup)

describe('the scanned mark', () => {
  test('a PDF with pages that have no text is marked with those pages', () => {
    render(
      <FileTextMark text={{ markdown: '.athena/text/scan.pdf.md', no_text_pages: [2, 3, 4, 9], status: 'ready' }} />
    )

    expect(screen.getByText(FILE_TEXT.scanned('2-4, 9'))).toBeTruthy()
    expect(screen.getByRole('note', { name: FILE_TEXT.scannedHint('2-4, 9') })).toBeTruthy()
  })

  test('a PDF with text on every page has no mark', () => {
    render(<FileTextMark text={{ markdown: '.athena/text/paper.pdf.md', no_text_pages: [], status: 'ready' }} />)

    expect(screen.queryByTestId('athena-file-text')).toBeNull()
  })

  test('page lists are short', () => {
    expect(pageList([3, 7])).toBe('3, 7')
    expect(pageList([1, 2, 3])).toBe('1-3')
    expect(pageList([10, 9, 1, 2, 3, 5])).toBe('1-3, 5, 9-10')
  })
})
