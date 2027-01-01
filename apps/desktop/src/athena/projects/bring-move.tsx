/** F39 slice 13: the question before a file or a folder is moved out of scratch, with where it goes and what happens. */

import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import { move } from './bring-store'
import { MOVE_TEXT } from './bring-words'
import type { FileAt, FileRow } from './file-store'
import { FILE_TEXT, rowName, shownName, sizeWords } from './file-words'
import { isProjectSpace, type Location } from './locations'

export interface Moving {
  at: FileAt
  /** From the place's folder. */
  path: string
  row: FileRow
}

const NAME = 'text-label text-(--ui-text-tertiary)'

export function MoveDialog({
  locations,
  moving: { at, path, row },
  onClose,
  projectId
}: {
  locations: readonly Location[]
  moving: Moving
  onClose: () => void
  projectId: string
}) {
  const field = useId()
  const targets = locations.filter(place => isProjectSpace(place) && place.id !== at.location_id && place.state !== 'read_only')
  const [to, setTo] = useState((targets.find(({ is_main }) => is_main) ?? targets[0])?.id)
  const [starting, setStarting] = useState(false)
  const [problem, setProblem] = useState<null | string>(null)
  const chosen = targets.find(({ id }) => id === to)

  const newPath = (place: Location) => `${place.path.replace(/\/$/, '')}/${path.split('/').at(-1)}`

  const start = async () => {
    setStarting(true)
    setProblem(null)

    const why = await move(projectId, at, path, to!).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))

    setStarting(false)

    if (why === null) {
      onClose()
    } else {
      setProblem(why)
    }
  }

  return (
    <Dialog onOpenChange={open => !open && !starting && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{MOVE_TEXT.title(rowName(row))}</DialogTitle>
          <DialogDescription>{chosen ? MOVE_TEXT.how : MOVE_TEXT.nowhere}</DialogDescription>
        </DialogHeader>
        {chosen ? (
          <div className="grid gap-3 text-body text-(--ui-text-secondary)">
            <dl className="grid gap-2">
              <div>
                <dt className={NAME}>{MOVE_TEXT.from}</dt>
                <dd className="font-mono text-label break-all">{shownName(at.path)}</dd>
              </div>
              <div>
                <dt className={NAME} id={field}>
                  {MOVE_TEXT.to}
                </dt>
                <dd className="font-mono text-label break-all">
                  {targets.length > 1 ? (
                    <Select onValueChange={setTo} value={to}>
                      <SelectTrigger aria-labelledby={field} className="w-full" size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {targets.map(place => (
                          <SelectItem key={place.id} value={place.id}>
                            {shownName(newPath(place))}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    shownName(newPath(chosen))
                  )}
                </dd>
              </div>
              <div>
                <dt className={NAME}>{MOVE_TEXT.size}</dt>
                <dd>{sizeWords(row) || MOVE_TEXT.sizeUnknown}</dd>
              </div>
            </dl>
            <p>
              {MOVE_TEXT.scripts}
              {row.needed_by.length > 0 ? ` ${FILE_TEXT.neededBy(row.needed_by.map(({ title }) => title))}.` : ''}
            </p>
          </div>
        ) : null}
        <p className="text-body text-(--status-danger) empty:hidden" role="alert">
          {problem}
        </p>
        <DialogFooter>
          <Button disabled={starting} onClick={onClose} type="button" variant="ghost">
            {chosen ? MOVE_TEXT.cancel : FILE_TEXT.close}
          </Button>
          {chosen ? (
            <Button disabled={starting} onClick={() => void start()} type="button">
              {starting ? MOVE_TEXT.starting : MOVE_TEXT.go}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
