/** What the sections of a project's page share (F37 slice 23): the heading, the quiet control in it, an empty state. */

import type { ReactNode, Ref } from 'react'

import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'

/** A quiet control at the right of a heading. */
export function Quiet({
  children,
  label,
  onClick,
  ref,
  title
}: {
  children: string
  /** What a screen reader says, where the word alone does not say of what. */
  label?: string
  onClick: () => void
  ref?: Ref<HTMLButtonElement>
  title?: string
}) {
  const button = (
    <Button
      aria-label={label}
      className="-mr-2 text-label font-normal text-(--ui-text-tertiary) hover:text-foreground"
      onClick={onClick}
      ref={ref}
      size="xs"
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  )

  return title ? <Tip label={title}>{button}</Tip> : button
}

export function Heading({ children, note, title }: { children?: ReactNode; note?: ReactNode; title: string }) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 className="text-section text-foreground">{title}</h2>
        {note ? <span className="contents text-label text-(--ui-text-tertiary)">{note}</span> : null}
      </div>
      {children}
    </div>
  )
}

/** What a section says while it has nothing: that there is nothing, and what comes there. */
export function EmptyPart({ children, title }: { children: string; title: string }) {
  return (
    <div className="mt-1.5 border-t border-(--ui-stroke-tertiary) pt-2.5 text-body" data-slot="athena-project-empty">
      <p className="text-(--ui-text-secondary)">{title}</p>
      <p className="mt-0.5 text-label text-(--ui-text-tertiary)">{children}</p>
    </div>
  )
}
