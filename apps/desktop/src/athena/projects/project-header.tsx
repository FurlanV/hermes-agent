/**
 * A project's name and its tabs (F39 slice 03), the same on its page and above its open chats.
 *
 * The tabs are a tab list: the arrow keys, Home and End move between them, Enter or Space opens one. A tab does not
 * open by the arrows alone, because the Overview then takes the focus for its message box.
 */

import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import { COMPUTE_TAB } from './compute'
import { levelSentence } from './compute-words'
import { useProjectLevel } from './level'
import { useProjectTabs } from './tabs'

export const PROJECT_TABS_LABEL = 'Project'
export const PROJECT_LEVEL_LINK = (level: string): string => `Athena ${level}. Open what it may do here`

/** The panel under the tabs, and the tab that names it. */
export const PROJECT_PANEL_ID = 'athena-project-panel'
export const projectTabId = (tab: string): string => `athena-project-tab-${tab}`

/** A tab opened by the keyboard above a chat is another element on the page: that one takes the focus. */
let focusOnPage = false

const STEPS: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  ArrowRight: (at, count) => (at + 1) % count,
  End: (_at, count) => count - 1,
  Home: () => 0
}

interface ProjectHeaderProps {
  /** The id of the marked tab. */
  active: string
  name: string
  onOpen: (tab: string) => void
  /** On the project's page the tabs belong to the panel under them; above a chat they lead there. */
  onPage?: boolean
  projectId: string
}

function ProjectTabs({ active, onOpen, onPage = false, projectId }: Omit<ProjectHeaderProps, 'name'>) {
  const list = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState<null | string>(null)
  const tabs = useProjectTabs()
  const entry = focused ?? active

  useEffect(() => {
    if (onPage && focusOnPage) {
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
    }

    focusOnPage = false
  }, [onPage])

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const to = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ? undefined : STEPS[event.key]

    if (to) {
      event.preventDefault()
      list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to(at, tabs.length)]?.focus()
    }
  }

  return (
    <div
      aria-label={PROJECT_TABS_LABEL}
      className="-mx-2 flex gap-2 overflow-x-auto [scrollbar-width:none]"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(null)
        }
      }}
      ref={list}
      role="tablist"
    >
      {tabs.map(({ Count, id, label }, at) => (
        <button
          aria-controls={onPage && id === active ? PROJECT_PANEL_ID : undefined}
          aria-selected={id === active}
          className={cn(
            'group/tab shrink-0 cursor-pointer rounded-sm px-2 text-left text-body outline-none [-webkit-app-region:no-drag] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
            id === active ? 'font-medium text-foreground' : 'text-(--ui-text-secondary) hover:text-foreground'
          )}
          id={onPage ? projectTabId(id) : undefined}
          key={id}
          onClick={event => {
            // A click made with Enter or Space has no pointer.
            focusOnPage = !onPage && event.detail === 0
            onOpen(id)
          }}
          onFocus={() => setFocused(id)}
          onKeyDown={event => onKeyDown(event, at)}
          role="tab"
          tabIndex={id === entry ? 0 : -1}
          type="button"
        >
          <span
            className={cn(
              'flex gap-1.75 border-b-2 pt-2 pb-2.75 whitespace-nowrap',
              id === active ? 'border-primary' : 'border-transparent'
            )}
          >
            {label}
            {Count ? (
              <span className="font-normal text-(--ui-text-tertiary) empty:hidden">
                <Count projectId={projectId} />
              </span>
            ) : null}
          </span>
        </button>
      ))}
    </div>
  )
}

/** How far Athena may go here, on every tab: it leads to where the user sets it (slice 05). */
function LevelLink({ onOpen, projectId }: Pick<ProjectHeaderProps, 'onOpen' | 'projectId'>) {
  const { view } = useProjectLevel(projectId)

  return (
    view && (
      <button
        aria-label={PROJECT_LEVEL_LINK(levelSentence(view.level))}
        className="shrink-0 cursor-pointer rounded-lg border border-(--ui-stroke-secondary) px-3 py-1.5 text-label text-(--ui-text-tertiary) outline-none [-webkit-app-region:no-drag] hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onOpen(COMPUTE_TAB)}
        role="link"
        type="button"
      >
        Athena <span className="ml-1 font-medium text-foreground">{levelSentence(view.level)}</span>
      </button>
    )
  )
}

export function ProjectHeader({ name, ...tabs }: ProjectHeaderProps) {
  return (
    <header className="shrink-0 border-b border-(--ui-stroke-tertiary)" data-slot="athena-project-header">
      <div className="mx-auto w-full max-w-320 ps-8 pe-6">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pe-2">
          <h1 className="min-w-0 text-page-title break-words text-foreground">{name}</h1>
          <LevelLink {...tabs} />
        </div>
        <div className="mt-2">
          <ProjectTabs {...tabs} />
        </div>
      </div>
    </header>
  )
}
