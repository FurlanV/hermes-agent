/**
 * The setup card of the HPC and Expedition pages (F37 slice 08): what a page shows until it is set up. One card with
 * the steps, those done ticked, and one button, for the first step that is not done. The header has the title alone
 * (`SetupHeader`). It is the same with row F37 on or off.
 *
 * The page works out the steps from what main already sends. A lost connection and a refused key are not setup steps:
 * the page keeps its own message for them.
 */

import { useId } from 'react'

import { Button } from '@/components/ui/button'
import { Check } from '@/lib/icons'
import { cn } from '@/lib/utils'

export interface SetupStep {
  /** The words on the button while this is the step to do. */
  action: string
  /** The step is under way: the button waits. */
  busy?: boolean
  done: boolean
  hint: string
  label: string
  run: () => void
}

interface SetupCardProps {
  /** Why the last try did not work. */
  error?: null | string
  /** A line for all the steps, e.g. which network is needed. */
  note?: string
  steps: readonly SetupStep[]
  title: string
}

/** The page's header while the card shows: no state, no settings button, no pause. */
export function SetupHeader({ title }: { title: string }) {
  return (
    <header className="px-6 pb-4 pt-[calc(var(--titlebar-height)+1.5rem)]" data-slot="athena-page-header">
      <h1 className="text-page-title text-foreground">{title}</h1>
    </header>
  )
}

export function SetupCard({ error, note, steps, title }: SetupCardProps) {
  const titleId = useId()
  const next = steps.find(step => !step.done)

  return (
    <section
      aria-labelledby={titleId}
      className="grid max-w-xl gap-4 rounded-lg border border-(--ui-stroke-tertiary) p-5"
      data-testid="athena-setup-card"
    >
      <h2 className="text-section text-foreground" id={titleId}>
        {title}
      </h2>
      <ol className="grid gap-3">
        {steps.map((step, index) => (
          <li
            aria-current={step === next ? 'step' : undefined}
            className="flex gap-3"
            data-done={step.done}
            key={step.label}
          >
            <span
              aria-hidden
              className={cn(
                'grid size-5 shrink-0 place-items-center rounded-full text-small-print font-medium',
                step.done
                  ? 'bg-(--status-success-soft) text-(--status-success)'
                  : 'text-(--ui-text-secondary) shadow-[inset_0_0_0_1px_var(--ui-stroke-secondary)]'
              )}
            >
              {step.done ? <Check className="size-3.5" /> : index + 1}
            </span>
            <div className="grid min-w-0 gap-0.5">
              <p className={cn('text-body font-medium', step.done ? 'text-(--ui-text-secondary)' : 'text-foreground')}>
                {step.label}
                {step.done ? <span className="sr-only"> (done)</span> : null}
              </p>
              {step.done ? null : <p className="text-label text-(--ui-text-secondary)">{step.hint}</p>}
            </div>
          </li>
        ))}
      </ol>
      {note ? <p className="text-label text-(--ui-text-secondary)">{note}</p> : null}
      {error ? (
        <p className="text-label text-(--status-danger)" role="alert">
          {error}
        </p>
      ) : null}
      {next ? (
        <Button className="justify-self-start" disabled={next.busy} onClick={next.run}>
          {next.action}
        </Button>
      ) : null}
    </section>
  )
}
