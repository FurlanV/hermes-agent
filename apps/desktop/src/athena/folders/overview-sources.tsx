/**
 * Where a line of the overview comes from (F37 slice 28), after the line: the chat, the file or "you", and how many
 * more. The words it rests on are in the tooltip, and beside each source in the list of the others.
 *
 * A chat opens as from the left panel, and with row F39b on at the message (F39 slice 16). A file is shown in its
 * folder, as "Open folder" of the page does, and is never run: its path comes from what a chat read. A web address
 * opens in the browser. A source whose chat was deleted says so and opens nothing.
 */

import type { ReactNode } from 'react'

import { sessionRoute } from '@/app/routes'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tip } from '@/components/ui/tooltip'
import { hostPathLabel, openExternalLink } from '@/lib/external-link'
import { cn } from '@/lib/utils'
import { revealPath } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'

import { $suggestionsOn } from '../projects/gate'

import { canAddFiles } from './files'
import { openSource } from './open-source'
import type { OverviewLine, OverviewSource } from './overview'
import { OVERVIEW_TEXT } from './overview-text'

const WEB = /^https?:\/\//i
const OTHER_SCHEME = /^[a-z][a-z\d+.-]+:\/\//i
const FULL_PATH = /^(?:[\\/~]|[a-z]:[\\/])/i
/** The text copy of a document of the project, which is what a chat reads: `.athena/text/2026/a.pdf.md`. */
const TEXT_COPY = /(^|[\\/])\.athena([\\/])text[\\/](.+)\.md$/

const QUOTE_SHOWN = 300

export interface SourceView {
  /** The path or the address, when the name is not all of it. */
  detail?: string
  /** What a screen reader says of the link. */
  label?: string
  name: string
  open?: () => void
}

/** What a source is called and what a click on it does. `folder`: the project's, which a file's path may start from. */
export function sourceView(source: OverviewSource, folder: null | string): SourceView {
  if (source.gone) {
    return { name: OVERVIEW_TEXT.deletedChat }
  }

  if (source.kind === 'chat') {
    const { message, session_id: chat } = source
    const name = source.title?.trim() || OVERVIEW_TEXT.untitled

    if (!chat) {
      return { name }
    }

    return {
      label: OVERVIEW_TEXT.openChat(name),
      name,
      open: () => {
        if (message && $suggestionsOn.get()) {
          void openSource(chat, message)
        } else {
          requestRoute(sessionRoute(chat))
        }
      }
    }
  }

  const { path } = source

  if (source.kind !== 'file' || !path) {
    return { name: OVERVIEW_TEXT.you }
  }

  if (WEB.test(path)) {
    const name = hostPathLabel(path)

    return { detail: path, label: OVERVIEW_TEXT.openPage(name), name, open: () => openExternalLink(path) }
  }

  const file = path.replace(TEXT_COPY, '$1files$2$3')
  const name = file.split(/[\\/]/).findLast(Boolean) ?? file
  const full = FULL_PATH.test(file) ? file : folder && `${folder}${folder.includes('\\') ? '\\' : '/'}${file}`

  // A gateway elsewhere has its files there, and no file manager here can show them.
  return full && !OTHER_SCHEME.test(file) && canAddFiles()
    ? { detail: file, label: OVERVIEW_TEXT.showFile(name), name, open: () => void revealPath(full) }
    : { detail: file, name }
}

const quoted = (quote: string): string =>
  `“${quote.length > QUOTE_SHOWN ? `${quote.slice(0, QUOTE_SHOWN).trimEnd()}…` : quote}”`

export const QUIET_LINK =
  'cursor-pointer rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'

function SourceName({ className, tip, view }: { className?: string; tip?: ReactNode; view: SourceView }) {
  return view.open ? (
    <Tip label={tip}>
      <button
        aria-label={view.label}
        className={cn(QUIET_LINK, 'text-left', className)}
        onClick={view.open}
        type="button"
      >
        {view.name}
      </button>
    </Tip>
  ) : (
    <span className={className}>{view.name}</span>
  )
}

function OtherSources({ folder, sources }: { folder: null | string; sources: readonly OverviewSource[] }) {
  const label = OVERVIEW_TEXT.moreSources(sources.length)

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button aria-label={label} className={cn(QUIET_LINK, 'ms-1.5 shrink-0')} type="button">
          +{sources.length}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-80 p-3">
        <ul className="grid gap-2.5 text-label">
          {sources.map((source, at) => {
            const view = sourceView(source, folder)

            return (
              // The same chat can be there twice, with other words.
              <li className="grid justify-items-start gap-0.5" key={at}>
                <SourceName className="break-words text-foreground" tip={view.detail} view={view} />
                {source.quote ? (
                  <span className="line-clamp-4 break-words text-(--ui-text-tertiary)">{quoted(source.quote)}</span>
                ) : null}
              </li>
            )
          })}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/** "· Annotate both cohorts +2", on one line. `lead`: words before the name, instead of the dot. */
export function LineSources({
  folder,
  lead,
  sources
}: {
  folder: null | string
  lead?: string
  sources: readonly OverviewSource[]
}) {
  const [first, ...others] = sources

  if (!first) {
    return null
  }

  const view = sourceView(first, folder)

  // The line cuts a long name, as of a chat without a title: it has the one the left panel shows.
  const whole = view.detail ?? (first.kind === 'chat' && view.open ? view.name : null)

  const tip = [first.quote && quoted(first.quote), whole].filter(Boolean).map((line, at) => (
    <span className={cn('block', at > 0 && 'mt-1 opacity-80')} key={at}>
      {line}
    </span>
  ))

  return (
    <span className="inline-flex max-w-full items-baseline text-label whitespace-nowrap text-(--ui-text-tertiary)">
      <span aria-hidden={lead ? undefined : true} className="shrink-0 pe-1">
        {lead ?? '·'}
      </span>
      <SourceName className="max-w-56 min-w-0 truncate" tip={tip.length > 0 ? tip : null} view={view} />
      {others.length > 0 ? <OtherSources folder={folder} sources={others} /> : null}
    </span>
  )
}

/** "HPC" after a line that says what came from there: which chats are told it is in the tooltip. */
export function PlaceMark({ places }: Pick<OverviewLine, 'places'>) {
  if (places.length === 0) {
    return null
  }

  const name = places.map(place => OVERVIEW_TEXT.place[place]).join(' and ')
  const hint = OVERVIEW_TEXT.placeHint(places)

  return (
    <Tip label={hint}>
      <span
        aria-label={`${name}. ${hint}`}
        className="ms-0.5 inline-block rounded-sm border border-(--ui-stroke-secondary) px-1 text-small-print whitespace-nowrap text-(--ui-text-tertiary) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        role="note"
        // The tooltip, by keyboard.
        tabIndex={0}
      >
        {name}
      </span>
    </Tip>
  )
}
