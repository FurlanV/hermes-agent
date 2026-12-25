/**
 * The header of the HPC and Expedition pages in the Athena look (F37): the name, one line that says who is connected
 * behind a coloured dot, and "Pause agent" and "Settings" at the right. The address connected to is the line's
 * tooltip. With the look off each page draws its own.
 */

import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import { Pause, Play, Settings } from '@/lib/icons'
import { cn } from '@/lib/utils'

export const PAGE_HEADER = { connectedAs: 'Connected as', settings: 'Settings' } as const

export interface PageHeaderProps {
  /** What it is connected to, with the name of that. */
  address?: { label: string; testId: string; value: string }
  /** The user, said with the address while the state line does not name them. */
  user?: { name: string; testId: string }
  /** The colour of the dot, as a class. */
  dot: string
  /** Something went wrong here. */
  error?: null | string
  hint?: null | string
  pause?: { busy: boolean; label: string; paused: boolean; testId: string; toggle: () => void }
  settings: { label: string; open: () => void }
  /** The state in words. */
  state: ReactNode
  /** Attributes of the line with the state. */
  stateProps: Record<`data-${string}`, string>
  title: string
}

/** "Connected as researcher1". */
export const ConnectedAs = ({ testId, username }: { testId: string; username: string }) => (
  <>
    {PAGE_HEADER.connectedAs} <span data-testid={testId}>{username}</span>
  </>
)

export function PageHeader({
  address,
  dot,
  error,
  hint,
  pause,
  settings,
  state,
  stateProps,
  title,
  user
}: PageHeaderProps) {
  const line = <span className="min-w-0 truncate">{state}</span>
  const PauseIcon = pause?.paused ? Play : Pause

  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3" data-slot="athena-page-header">
      <div className="grid min-w-0 gap-1">
        <div className="grid min-w-0 gap-[0.1875rem]">
          <h1 className="text-page-title text-foreground">{title}</h1>
          <p className="flex min-w-0 items-center gap-1.75 text-body text-(--ui-text-secondary)" {...stateProps}>
            <span aria-hidden className={cn('size-1.75 shrink-0 rounded-full', dot)} />
            {address ? (
              <Tip label={`${user ? `${user.name} · ` : ''}${address.label}: ${address.value}`}>{line}</Tip>
            ) : (
              line
            )}
          </p>
          {address ? (
            <p className="sr-only">
              {user ? (
                <>
                  <span data-testid={user.testId}>{user.name}</span> ·{' '}
                </>
              ) : null}
              {address.label}: <span data-testid={address.testId}>{address.value}</span>
            </p>
          ) : null}
        </div>
        {hint ? <p className="text-label text-(--ui-text-tertiary)">{hint}</p> : null}
        {error ? (
          <p className="text-label text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {pause ? (
          <Button
            data-testid={pause.testId}
            disabled={pause.busy}
            onClick={pause.toggle}
            type="button"
            variant="secondary"
          >
            <PauseIcon aria-hidden />
            {pause.label}
          </Button>
        ) : null}
        <Button aria-label={settings.label} onClick={settings.open} type="button" variant="secondary">
          <Settings aria-hidden />
          {PAGE_HEADER.settings}
        </Button>
      </div>
    </header>
  )
}
