/**
 * The field layout of the HPC cluster settings and of the session dialog (F19 slices 46 and 47): one look for
 * both, so a field reads the same wherever the user meets it.
 *
 * - `HpcField`: the label above the field, a problem directly under it, then the hint, then a note that must stand
 *   out. "Optional" is a tag beside the label; a field that must be filled has a mark and `aria-required`. The label
 *   is a real `<label>` for the field, and the hint and the problem are its description (`aria-describedby`).
 * - A field is a box the user can see when it is empty: it has a border and a background of its own (the app's own
 *   surface and stroke tokens), a placeholder with an example, and a width that fits what goes in it. `name` fields
 *   (a user name, an account) are about 18rem; `full` fields (a path, a list of folders) take the row.
 * - `HpcFieldGroup`: a short heading over a panel that holds fields that belong together.
 * - `HpcFieldRow`: fields side by side while there is room, one under the other in a narrow pane.
 * - `HpcCallout`: a note that stands out from the hints (what the agent reads goes to the model).
 *
 * Nothing here knows what a field means: the settings (hpc-settings.tsx) and the dialog (hpc-session-dialog.tsx)
 * keep their own words, rules and test ids.
 */

import { type ReactNode, useId } from 'react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { AlertTriangle } from '@/lib/icons'
import { cn } from '@/lib/utils'

export const HPC_FIELD = {
  optional: 'Optional',
  required: 'Required'
} as const

/**
 * The box of a field. The shared input style draws a very faint border and no background, which the user could not
 * tell from the page; these are the app's own stroke and surface, so the box shows in every skin. The focus ring and
 * the red border of a problem stay the shared style's.
 */
const FIELD_BOX =
  'not-focus:not-aria-invalid:border-(--ui-stroke-secondary)! bg-(--ui-chat-surface-background)! placeholder:text-(--ui-text-tertiary)'

const WIDTHS = {
  full: 'w-full',
  name: 'w-full max-w-[18rem]'
} as const

export interface HpcFieldProps {
  /** A note under the hint that must stand out (an `HpcCallout`). */
  callout?: ReactNode
  disabled?: boolean
  hint?: ReactNode
  label: string
  /** A field of several lines (a list of folders, a setup script): three lines high. */
  lines?: boolean
  /** Paths and commands read better in the monospace font. */
  mono?: boolean
  name: string
  onChange: (value: string) => void
  /** Said beside the label as a tag. */
  optional?: boolean
  /** An example of what goes in the field, shown while it is empty. */
  placeholder?: string
  /** What is wrong with the value, shown directly under the field. */
  problem?: null | string
  problemTestId?: string
  required?: boolean
  value: string
  width?: keyof typeof WIDTHS
}

export function HpcField({
  callout,
  disabled,
  hint,
  label,
  lines = false,
  mono = false,
  name,
  onChange,
  optional = false,
  placeholder,
  problem,
  problemTestId,
  required = false,
  value,
  width = 'full'
}: HpcFieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const problemId = `${id}-problem`
  const calloutId = `${id}-note`

  const describedBy =
    [problem ? problemId : null, hint ? hintId : null, callout ? calloutId : null].filter(Boolean).join(' ') ||
    undefined

  const control = {
    'aria-describedby': describedBy,
    'aria-invalid': problem ? (true as const) : undefined,
    'aria-required': required ? (true as const) : undefined,
    autoComplete: 'off',
    className: cn(FIELD_BOX, WIDTHS[width], mono && 'font-mono', lines && 'min-h-[4.25rem] resize-y'),
    disabled,
    id,
    name,
    placeholder,
    spellCheck: false,
    value
  }

  return (
    <div className="grid min-w-0 content-start justify-items-start gap-1.5" data-athena-hpc-field={name}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label
          className="text-[length:var(--conversation-text-font-size)] font-medium leading-4 text-foreground"
          htmlFor={id}
        >
          {label}
        </label>
        {required ? (
          <span className="-ml-1 text-destructive" title={HPC_FIELD.required}>
            <span aria-hidden>*</span>
            <span className="sr-only">{HPC_FIELD.required}</span>
          </span>
        ) : null}
        {optional ? (
          <Badge size="xs" variant="outline">
            {HPC_FIELD.optional}
          </Badge>
        ) : null}
      </div>
      {lines ? (
        <Textarea {...control} onChange={event => onChange(event.target.value)} rows={3} />
      ) : (
        <Input {...control} onChange={event => onChange(event.target.value)} />
      )}
      {problem ? (
        <p className="text-xs leading-4 text-destructive" data-testid={problemTestId} id={problemId} role="alert">
          {problem}
        </p>
      ) : null}
      {hint ? (
        <p
          className="max-w-prose text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)"
          id={hintId}
        >
          {hint}
        </p>
      ) : null}
      {callout ? (
        <div className="min-w-0" id={calloutId}>
          {callout}
        </div>
      ) : null}
    </div>
  )
}

/** Fields that belong together: a short heading over a panel. */
export function HpcFieldGroup({
  children,
  className,
  title,
  ...props
}: {
  children: ReactNode
  className?: string
  'data-testid'?: string
  title: string
}) {
  const id = useId()

  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-2" {...props}>
      <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-(--ui-text-secondary)" id={id}>
        {title}
      </h3>
      <div
        className={cn(
          '@container grid min-w-0 gap-4 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quinary) p-4',
          className
        )}
      >
        {children}
      </div>
    </section>
  )
}

/** Short fields side by side while the panel has room for them; one under the other when it has not. */
export function HpcFieldRow({ children }: { children: ReactNode }) {
  return <div className="grid min-w-0 gap-4 @md:grid-cols-[repeat(2,minmax(0,18rem))]">{children}</div>
}

/** A note that stands out from the hints. */
export function HpcCallout({ children, ...props }: { children: ReactNode; 'data-testid'?: string }) {
  return (
    <div
      className="flex max-w-prose items-start gap-2 rounded-lg border border-(--status-warning)/30 bg-(--status-warning-soft) px-3 py-2 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-foreground"
      role="note"
      {...props}
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-(--status-warning)" />
      <span>{children}</span>
    </div>
  )
}
