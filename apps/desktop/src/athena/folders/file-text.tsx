/**
 * F18, project folders: a document's text copy on the folder page (slice 15).
 *
 * The backend converts each document added to a folder (PDF, Word, Excel, PowerPoint...) to markdown on this
 * computer, in the background, and keeps it under `.athena/text/` in the folder's disk folder, where chats read it
 * (fork, `hermes_cli/athena_folder_texts.py`). `folders.files.*` answers each document's copy as `file.text`; the
 * backend sends it only in an Athena install with row F18 on, and the page is there only while Athena's folders are
 * on, so a stock build or row F18 off shows nothing of this.
 *
 * - `FileTextMark`: "Making a text copy…" while it converts, "No text copy" (with why, for screen readers too) when the
 *   file could not be converted, and "Scanned: no text on pages …" for a PDF with pages that have no text (slice 16).
 *   Any other file with a copy, or one that needs none (`.csv`, `.txt`), shows nothing.
 * - `useTextCopyRefresh(view, load)`: asks again every few seconds while a file of the page is converting, so the mark
 *   goes when the copy is made.
 */

import { useEffect } from 'react'

import { Badge } from '@/components/ui/badge'

import type { FolderFilesView, FolderTextInfo } from './files'
import { useAthenaFolders } from './gate'

export const FILE_TEXT = {
  converting: 'Making a text copy…',
  failed: 'No text copy',
  failedHint: (reason: string) =>
    `Athena could not make a text copy of this file${reason ? ` (${reason})` : ''}. Chats can still see it, but cannot read it.`,
  scanned: (pages: string) => `Scanned: no text on pages ${pages}`,
  scannedHint: (pages: string) =>
    `Pages ${pages} of this file are scanned images or pictures with no text. Chats cannot read them and will say so.`
} as const

/** `[1, 2, 3, 5]` → `1-3, 5` (as the backend's context file writes it). */
export function pageList(pages: readonly number[]): string {
  const runs: [number, number][] = []

  for (const page of [...new Set(pages)].sort((a, b) => a - b)) {
    const last = runs.at(-1)

    if (last && page === last[1] + 1) {
      last[1] = page
    } else {
      runs.push([page, page])
    }
  }

  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')
}

/** How often the page asks again while a file converts, in milliseconds. */
export const TEXT_REFRESH_MS = 2000

export function FileTextMark({ text }: { text?: FolderTextInfo | null }) {
  if (text?.status === 'converting') {
    return (
      <Badge data-testid="athena-file-text" size="xs" variant="muted">
        {FILE_TEXT.converting}
      </Badge>
    )
  }

  if (text?.status === 'failed') {
    return (
      <Badge
        aria-label={FILE_TEXT.failedHint(text.reason ?? '')}
        data-testid="athena-file-text"
        role="note"
        size="xs"
        variant="warn"
      >
        {FILE_TEXT.failed}
      </Badge>
    )
  }

  if (text?.status === 'ready' && text.no_text_pages?.length) {
    const pages = pageList(text.no_text_pages)

    return (
      <Badge
        aria-label={FILE_TEXT.scannedHint(pages)}
        data-testid="athena-file-text"
        role="note"
        size="xs"
        variant="muted"
      >
        {FILE_TEXT.scanned(pages)}
      </Badge>
    )
  }

  return null
}

/** Whether a file of `view` is being converted. */
export function converting(view: FolderFilesView | undefined): boolean {
  return Boolean(view?.files.some(file => file.text?.status === 'converting'))
}

/** Ask again (`load`) every `TEXT_REFRESH_MS` while a file of `view` converts, and only while Athena's folders are on. */
export function useTextCopyRefresh(view: FolderFilesView | undefined, load: () => void): void {
  const busy = useAthenaFolders() && converting(view)

  useEffect(() => {
    if (!busy) {
      return
    }

    const timer = window.setTimeout(load, TEXT_REFRESH_MS)

    return () => window.clearTimeout(timer)
  }, [busy, load, view])
}
