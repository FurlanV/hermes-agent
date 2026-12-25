/** The name of a Settings page in the Athena look (F37), after the entry it is under, which is a button. */

import { Fragment } from 'react'

import type { OverlayNavGroup, OverlayNavLink } from '@/app/overlays/overlay-split-layout'
import { ChevronRight } from '@/lib/icons'

export function SettingsPageHeading({
  child,
  grandchild,
  group
}: {
  child?: OverlayNavLink
  grandchild?: OverlayNavLink
  group: OverlayNavGroup
}) {
  const path: OverlayNavLink[] = [group, child, grandchild].filter(link => link !== undefined)
  const current = path.pop()

  return (
    <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-1.5" data-slot="athena-settings-heading">
      {path.map(link => (
        <Fragment key={link.id}>
          <button
            className="cursor-pointer rounded-sm text-(--ui-text-tertiary) outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={link.onSelect}
            type="button"
          >
            {link.label}
          </button>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-(--ui-text-tertiary)" />
        </Fragment>
      ))}
      <h2 className="min-w-0 truncate text-foreground">{current?.label}</h2>
    </header>
  )
}
