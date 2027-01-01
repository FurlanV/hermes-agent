/**
 * The script a Submit would send (F39 slice 11), as main read it on the HPC: its text, or the lines that differ from the
 * script it takes the place of. The words say how the user knows it: approved, run before, changed since, written by
 * Athena, or one whose approval main could not confirm. An added and a removed line have a sign and a word, not only a colour.
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { LogView } from '@/components/ui/log-view'
import { cn } from '@/lib/utils'

import { type LineKind, scriptDiff } from './script-diff'
import type { ShownScript } from './slice-store'
import { SLICE_TEXT } from './slice-words'
import { plural } from './words'

const SIGNS: Readonly<Record<LineKind, { look: string; name: string; sign: string }>> = {
  added: { look: 'bg-(--ui-diff-add-background) text-(--ui-diff-add-foreground)', name: 'Added: ', sign: '+' },
  removed: { look: 'bg-(--ui-diff-remove-background) text-(--ui-diff-remove-foreground)', name: 'Removed: ', sign: '−' },
  same: { look: '', name: '', sign: ' ' },
  skipped: { look: 'text-(--ui-text-tertiary)', name: '', sign: '⋯' }
}

/** The changed lines. */
function Changes({ after, before }: { after: string; before: string }) {
  return (
    <LogView aria-label={SLICE_TEXT.changedLines} className="max-h-72" data-testid="athena-script-changes" role="group" tabIndex={0}>
      {scriptDiff(before, after).map(({ kind, text }, at) => (
        <div className={cn('flex gap-2 whitespace-pre-wrap', SIGNS[kind].look)} data-line={kind} key={at}>
          <span aria-hidden className="w-2 shrink-0 select-none">
            {SIGNS[kind].sign}
          </span>
          <span className="min-w-0 break-words">
            {SIGNS[kind].name ? <span className="sr-only">{SIGNS[kind].name}</span> : null}
            {kind === 'skipped' ? `${plural(Number(text), 'line')} did not change` : text}
          </span>
        </div>
      ))}
    </LogView>
  )
}

const STATES: Readonly<Record<ShownScript['state'], string>> = {
  approved: SLICE_TEXT.asIs,
  changed: SLICE_TEXT.changedScript,
  new: SLICE_TEXT.newScript,
  planned: SLICE_TEXT.asPlanned,
  ran: SLICE_TEXT.asRan,
  unconfirmed: SLICE_TEXT.unconfirmed
}

/** The user knows it: it needs no reading before a Submit. */
const KNOWN: ReadonlySet<ShownScript['state']> = new Set(['approved', 'planned', 'ran'])
const WARNS: ReadonlySet<ShownScript['state']> = new Set(['changed', 'unconfirmed'])

/** `shown.text` stays closed for a script the user knows, and open for one they have to read; `opened`: that is this one. */
export function ScriptShown({ opened = false, shown }: { opened?: boolean; shown: ShownScript }) {
  const [open, setOpen] = useState(opened || (!KNOWN.has(shown.state) && shown.before === undefined))

  return (
    <div className="grid min-w-0 gap-2" data-testid="athena-script">
      <p className={cn('text-body', WARNS.has(shown.state) ? 'text-(--status-warning)' : 'text-(--ui-text-secondary)')}>
        {STATES[shown.state]}
      </p>
      {shown.copiesTo ? <p className="text-label text-(--ui-text-tertiary)">{SLICE_TEXT.copies(shown.copiesTo)}</p> : null}
      {shown.before === undefined ? null : <Changes after={shown.text} before={shown.before} />}
      <div>
        <Button
          aria-expanded={open}
          className="-ml-2 text-label text-primary hover:text-primary"
          onClick={() => setOpen(!open)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {open ? 'Hide the whole script' : 'Show the whole script'}
        </Button>
      </div>
      {open ? (
        <LogView aria-label={SLICE_TEXT.script} className="max-h-72" role="group" tabIndex={0}>
          {shown.text}
        </LogView>
      ) : null}
    </div>
  )
}
