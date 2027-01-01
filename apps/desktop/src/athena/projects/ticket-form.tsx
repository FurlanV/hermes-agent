/** The dialog of the forms about a ticket (F39 slice 07): its fields, what went wrong, Cancel and the main button. */

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { FORM_TEXT, refusalWords } from './backlog-words'

/** One line of a field of several lines each, without the empty ones. */
export const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

/** The longest time a ticket may say, as the plugin has it: a week. */
export const MOST_MINUTES = 7 * 24 * 60

const two = (part: number): string => String(part).padStart(2, '0')

/** "2027-03-31", in the user's own time. */
export function dateText(seconds: number): string {
  const date = new Date(seconds * 1000)

  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** The end of the day that is written, in seconds; undefined when it is no day. */
export function dayOf(text: string): number | undefined {
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)?.slice(1).map(Number)

  if (!parts) {
    return undefined
  }

  const date = new Date(parts[0]!, parts[1]! - 1, parts[2]!, 23, 59)

  // The 31st of a month without one is another day.
  return date.getMonth() === parts[1]! - 1 && date.getDate() === parts[2]! ? Math.floor(date.getTime() / 1000) : undefined
}

export function TicketFormDialog({
  children,
  onClose,
  onSubmit,
  submit,
  title
}: {
  children: (busy: boolean) => ReactNode
  onClose: () => void
  /** Null when a field has a problem. Rejects when the plugin refused. */
  onSubmit: () => null | Promise<void>
  submit: string
  title: string
}) {
  const form = useRef<HTMLFormElement>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  /** How many times the main button did not close the dialog. */
  const [back, setBack] = useState(0)

  // To the first field to correct, else to the button, which lost the focus while it was busy.
  useEffect(() => {
    if (back > 0) {
      const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')

      ;(wrong ?? form.current?.querySelector<HTMLElement>('[type="submit"]'))?.focus()
    }
  }, [back])

  const run = async (event: FormEvent) => {
    event.preventDefault()

    if (busy) {
      return
    }

    const saving = onSubmit()

    if (saving) {
      setBusy(true)
      setFailure(null)

      try {
        await saving
        onClose()

        return
      } catch (error) {
        setFailure(refusalWords(error))
        setBusy(false)
      }
    }

    setBack(count => count + 1)
  }

  return (
    <Dialog onOpenChange={next => !next && !busy && onClose()} open>
      <DialogContent
        aria-describedby={undefined}
        bodyClassName="gap-0"
        className="max-w-[32rem]"
        onInteractOutside={event => event.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form className="mt-4 grid gap-4" noValidate onSubmit={event => void run(event)} ref={form}>
          {children(busy)}
          {failure ? (
            <p className="text-label break-words text-(--status-danger)" role="alert">
              {failure}
            </p>
          ) : null}
          <DialogFooter className="mt-1">
            <Button disabled={busy} onClick={onClose} size="lg" type="button" variant="secondary">
              {FORM_TEXT.cancel}
            </Button>
            <Button disabled={busy} size="lg" type="submit">
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
