/**
 * F37: Search in the left panel, the second row. A click does what its shortcut does: it opens the command palette,
 * which finds chats by their name, pages, projects, settings and commands.
 *
 * Hermes's own search of the panel filters the chats while you type, and also reads what was said in them, which the
 * palette does not. It is the same row, turned into a field: with its shortcut (`session.focusSearch`), and from the
 * palette's last row, which brings the words along (`withChatTextSearch`). An empty field that loses the focus is the
 * row again.
 */

import { useStore } from '@nanostores/react'
import { IconSearch } from '@tabler/icons-react'
import { atom } from 'nanostores'
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from 'react'

import type { SidebarNavItem } from '@/app/types'
import { SearchField } from '@/components/ui/search-field'
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { useI18n } from '@/i18n'
import type { IconComponent } from '@/lib/icons'
import { $commandPaletteOpen, openCommandPalette } from '@/store/command-palette'
import { recordAction } from '@/store/desktop-metrics'
import { $bindings } from '@/store/keybinds'
import { requestSessionSearchFocus, SESSION_SEARCH_FOCUS_EVENT } from '@/store/layout'

import { $athenaLook } from './look'
import { NavShortcut, PANEL_ICON_STROKE } from './nav'

const SEARCH_ID = 'athena-search'

export const SEARCH_TEXT = {
  inChats: (words: string) => `Search inside chats for “${words}”`,
  row: 'Search'
} as const

const SEARCH_ROW: SidebarNavItem = { icon: IconSearch, id: SEARCH_ID, label: SEARCH_TEXT.row }

/** The panel's rows with Search after the first one. The same rows while the look is off. */
export const withSearchRow = (rows: SidebarNavItem[], look: boolean): SidebarNavItem[] =>
  look ? [...rows.slice(0, 1), SEARCH_ROW, ...rows.slice(1)] : rows

export const isSearchRow = (row: SidebarNavItem): boolean => row === SEARCH_ROW

/** Words the palette hands to the field, until the field takes them. */
const $handedOver = atom<null | string>(null)

interface PanelSearchProps {
  className?: string
  inputRef: RefObject<HTMLInputElement | null>
  onChange: (words: string) => void
  value: string
}

export function PanelSearch({ inputRef, onChange, value }: PanelSearchProps) {
  const { t } = useI18n()
  const combo = useStore($bindings)['nav.commandPalette']?.[0]
  const [asked, setAsked] = useState(false)
  const rowRef = useRef<HTMLButtonElement>(null)
  const open = asked || Boolean(value)

  useEffect(() => {
    const onAsk = () => {
      const words = $handedOver.get()

      if (words !== null) {
        $handedOver.set(null)
        onChange(words)
      }

      setAsked(true)
      inputRef.current?.focus({ preventScroll: true })
    }

    window.addEventListener(SESSION_SEARCH_FOCUS_EVENT, onAsk)

    return () => window.removeEventListener(SESSION_SEARCH_FOCUS_EVENT, onAsk)
  }, [inputRef, onChange])

  // The field is there from this render on.
  useEffect(() => {
    if (asked) {
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [asked, inputRef])

  const close = () => {
    onChange('')
    setAsked(false)
    // The row is drawn after this.
    requestAnimationFrame(() => rowRef.current?.focus({ preventScroll: true }))
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  if (open) {
    return (
      <SidebarMenuItem
        data-slot="panel-search"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setAsked(false)
          }
        }}
      >
        <SearchField
          aria-label={t.sidebar.searchAria}
          containerClassName="w-full"
          inputRef={inputRef}
          onChange={onChange}
          onClear={close}
          onKeyDown={onKeyDown}
          placeholder={t.sidebar.searchPlaceholder}
          value={value}
        />
      </SidebarMenuItem>
    )
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="flex w-full justify-start text-left text-(--ui-text-secondary) [-webkit-app-region:no-drag]"
        onClick={() => {
          recordAction('nav.commandPalette', 'click')
          openCommandPalette()
        }}
        ref={rowRef}
        type="button"
      >
        <IconSearch aria-hidden className="size-4 shrink-0" stroke={PANEL_ICON_STROKE} />
        <span className="min-w-0 truncate">{SEARCH_TEXT.row}</span>
        <NavShortcut combo={combo} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

interface PaletteGroupLike {
  items: { action?: string; icon: IconComponent; id: string; label: string; run?: () => void }[]
}

/** The palette's results, then a row that looks for the same words in what was said in the chats. */
export function withChatTextSearch<G extends PaletteGroupLike>(groups: G[], search: string): G[] {
  const words = search.trim()

  if (!words || !$athenaLook.get()) {
    return groups
  }

  const row = {
    action: 'session.focusSearch',
    icon: IconSearch,
    id: 'athena-search-chats',
    label: SEARCH_TEXT.inChats(words),
    run: () => {
      $handedOver.set(words)
      // Closed here, and not by the palette after this, which would give the keyboard to the message box.
      $commandPaletteOpen.set(false)
      requestSessionSearchFocus()
    }
  }

  return [...groups, { items: [row] } as unknown as G]
}
