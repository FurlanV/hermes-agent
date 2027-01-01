/**
 * F39 slice 04: the list of a project's folders, as the project's settings and the New project dialog show it. A row
 * has the place, how it is now, its path and one line on what it holds; its options are in a menu at the right.
 *
 * The state is always in words. Where the user can do something about it (connect, set up), the word is a button.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useRef } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { MoreHorizontal } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { $expedition, $expeditionOn } from '../managed/expedition'
import { openExpeditionSettings } from '../managed/expedition-settings-page'
import { $hpcCluster, $hpcClusterOn } from '../managed/hpc-cluster'
import { $hpcConnection, connectToHpc } from '../managed/hpc-connection'
import { openHpcSettings } from '../managed/hpc-settings-page'
import { $localModelsDialog } from '../managed/local-models'

import { CLONE_TEXT } from './bring-words'
import { HOLDS_WORDS, LOCATION_TEXT, PLACE_WORDS, type PlaceAction, type PlaceStatus, type Reach } from './location-words'
import type { Holds, Place } from './locations'

const ACTIONS: Readonly<Record<PlaceAction, { label: string; run: () => void }>> = {
  connect: { label: LOCATION_TEXT.connect, run: connectToHpc },
  expedition: { label: LOCATION_TEXT.setUp, run: openExpeditionSettings },
  hpc: { label: LOCATION_TEXT.setUp, run: openHpcSettings }
}

/** What can be reached now, for `placeStatus`. */
export function useReach(): Reach {
  const { state } = useStore($hpcConnection)
  const clusterOn = useStore($hpcClusterOn)
  const setUp = useStore($hpcCluster)?.saved === true
  const signingIn = useStore($localModelsDialog).open
  const expeditionOn = useStore($expeditionOn)
  const expedition = useStore($expedition)

  const reached = state === 'connected' || state === 'paused'

  return {
    expedition: expeditionOn ? expedition : null,
    hpc: !clusterOn
      ? 'off'
      : !setUp
        ? 'not_set_up'
        : reached
          ? 'connected'
          : signingIn || state === 'connecting'
            ? 'waiting'
            : 'not_connected'
  }
}

/** The button that does something about a place Athena cannot reach. `leave`: what to close before Settings opens. */
export function ActionButton({ action, leave }: { action: PlaceAction; leave?: () => void }) {
  const { label, run } = ACTIONS[action]

  return (
    <Button
      onClick={() => {
        if (action !== 'connect') {
          leave?.()
        }

        run()
      }}
      size="xs"
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  )
}

const LOOKS: Readonly<Record<PlaceStatus['look'], string>> = {
  bad: 'text-(--status-danger)',
  good: 'text-(--status-success)',
  quiet: 'text-(--ui-text-tertiary)'
}

export interface PlaceRowProps {
  holds: Holds
  /** The line under the path. */
  line: string
  /** Leaves the dialog the row is in, before Settings opens. */
  leave?: () => void
  onCheck?: () => void
  onHolds: (holds: Holds) => void
  /** Null: it is the main copy, or there is no other. */
  onMain?: (() => void) | null
  /** Absent: the project's own folder, which stays. */
  onRemove?: () => void
  path: string
  place: Place
  /** What went wrong with the last change of this row. */
  problem?: ReactNode
  status: null | PlaceStatus
}

export function PlaceRow(props: PlaceRowProps) {
  const { leave, line, path, place, problem, status } = props

  return (
    <li className="border-b border-(--ui-stroke-tertiary) py-3" data-place={place} data-testid="athena-project-place">
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="min-w-0 flex-1 text-body font-medium text-foreground">{PLACE_WORDS[place]}</h3>
        {status ? (
          <span className={cn('text-label', LOOKS[status.look])} data-testid="athena-project-place-state">
            {status.text}
          </span>
        ) : null}
        {status?.action ? <ActionButton action={status.action} leave={leave} /> : null}
        <PlaceMenu {...props} />
      </div>
      <p className="pe-8 font-mono text-label break-all text-(--ui-text-secondary)">{path}</p>
      <p className="mt-0.5 pe-8 text-label break-words text-(--ui-text-tertiary)">{line}</p>
      {problem ? (
        <div className="mt-1 text-label text-(--status-danger)" role="alert">
          {problem}
        </div>
      ) : null}
    </li>
  )
}

function PlaceMenu({ holds, onCheck, onHolds, onMain, onRemove, path, place }: PlaceRowProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={LOCATION_TEXT.optionsOf(PLACE_WORDS[place], path)}
          className="-mr-1 text-(--ui-text-tertiary) hover:text-foreground"
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{LOCATION_TEXT.holds}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup onValueChange={value => onHolds(value as Holds)} value={holds}>
              {(Object.keys(HOLDS_WORDS) as Holds[]).map(kind => (
                <DropdownMenuRadioItem key={kind} value={kind}>
                  {HOLDS_WORDS[kind]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {onMain ? <DropdownMenuItem onSelect={onMain}>{LOCATION_TEXT.makeMain}</DropdownMenuItem> : null}
        {onCheck ? <DropdownMenuItem onSelect={onCheck}>{LOCATION_TEXT.checkAgain}</DropdownMenuItem> : null}
        {onRemove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove}>{LOCATION_TEXT.remove}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The heading's "Add", with the places this role may use. `onClone`: a repository can also be cloned (slice 13). */
export function AddMenu({
  disabled,
  onChoose,
  onClone
}: {
  disabled?: boolean
  onChoose: (place: Place) => void
  onClone?: () => void
}) {
  const places: Place[] = [
    'laptop',
    ...(useStore($hpcClusterOn) ? (['hpc'] as const) : []),
    ...(useStore($expeditionOn) ? (['expedition'] as const) : [])
  ]

  /** The form opens once the menu is gone: until then the menu holds the focus, which the form's field needs. */
  const chosen = useRef<(() => void) | null>(null)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={LOCATION_TEXT.addTo}
          className="-mr-2 text-label text-primary hover:text-primary"
          disabled={disabled}
          size="xs"
          type="button"
          variant="ghost"
        >
          {LOCATION_TEXT.add}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={event => {
          if (chosen.current) {
            event.preventDefault()
            chosen.current()
            chosen.current = null
          }
        }}
      >
        {places.map(place => (
          <DropdownMenuItem
            key={place}
            onSelect={() => {
              chosen.current = () => onChoose(place)
            }}
          >
            {PLACE_WORDS[place]}
          </DropdownMenuItem>
        ))}
        {onClone ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                chosen.current = onClone
              }}
            >
              {CLONE_TEXT.menu}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
