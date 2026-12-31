/**
 * "The file says something new" on a ticket's page (F39 slice 07): what differs, and the user's answer. The ticket
 * changes only when the user takes it over; the file never does.
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'

import { settleFile, type TicketText } from './backlog-store'
import { FILE_TEXT, refusalWords, saysWords } from './backlog-words'
import type { WorkItem } from './work-types'

export function FileNews({ item, text }: { item: WorkItem; text: null | TicketText }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const news = text?.file_says

  if (!news?.sha256 || news.state !== 'new') {
    return null
  }

  const settle = async (take: boolean) => {
    setBusy(true)
    setFailure(null)

    try {
      await settleFile(item, news.sha256!, take)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setBusy(false)
  }

  return (
    <section
      aria-labelledby="athena-file-news"
      className="mt-5 grid justify-items-start gap-2 rounded-lg bg-(--ui-bg-quinary) px-4 py-3.5 text-body"
      data-testid="athena-file-news"
    >
      <h2 className="font-medium text-(--status-warning)" id="athena-file-news">
        {FILE_TEXT.title}
      </h2>
      <ul className="grid gap-1 break-words text-(--ui-text-secondary)">
        {news.says.map(says => (
          <li key={`${says.what} ${says.now}`}>{saysWords(says)}</li>
        ))}
      </ul>
      {failure ? (
        <p className="text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void settle(true)} size="sm" type="button" variant="outline">
          {FILE_TEXT.take}
        </Button>
        <Button disabled={busy} onClick={() => void settle(false)} size="sm" type="button" variant="ghost">
          {FILE_TEXT.keep}
        </Button>
      </div>
    </section>
  )
}
