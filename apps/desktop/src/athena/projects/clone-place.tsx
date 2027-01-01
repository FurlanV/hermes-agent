/**
 * F39 slice 13: a repository cloned from an address into a folder the user chooses, with their own git and its keys, and
 * added to the project. Athena types no password: a server that asks for one is said so.
 */

import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { selectDesktopPaths } from '@/lib/desktop-fs'
import { isSubmitEnter } from '@/lib/ime'

import { addFolderHere, clone, stopClone } from './bring-store'
import { CLONE_TEXT } from './bring-words'
import { LOCATION_TEXT } from './location-words'

const LABEL = 'text-body text-(--ui-text-secondary)'
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function ClonePlace({ onDone, parent: beside, projectId }: { onDone: () => void; parent: string; projectId: string }) {
  const id = useId()
  const [address, setAddress] = useState('')
  const [parent, setParent] = useState(beside)
  const [cloning, setCloning] = useState(false)
  const [problem, setProblem] = useState<null | string>(null)
  const field = useRef<HTMLInputElement>(null)
  const ready = address.trim() !== '' && parent.trim() !== '' && !cloning

  useEffect(() => {
    field.current?.focus()

    // A clone no one waits for is stopped, and leaves nothing.
    return stopClone
  }, [])

  const start = async () => {
    if (!ready) {
      return
    }

    setCloning(true)
    setProblem(null)

    try {
      const path = await clone({ address: address.trim(), parent: parent.trim() })

      await addFolderHere(projectId, path).catch((error: unknown) => {
        throw new Error(CLONE_TEXT.notAdded(path, words(error)))
      })

      onDone()
    } catch (error) {
      setCloning(false)
      setProblem(words(error))
    }
  }

  const browse = async () => {
    const [picked] = await selectDesktopPaths({ directories: true, multiple: false, title: CLONE_TEXT.parentTitle }).catch(() => [])

    if (picked) {
      setParent(picked)
    }
  }

  const onEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isSubmitEnter(event)) {
      event.preventDefault()
      void start()
    }
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mt-3 grid gap-3 rounded-xl bg-(--ui-bg-quinary) px-4 pt-3 pb-4"
      data-testid="athena-project-clone"
      onKeyDown={event => {
        if (event.key === 'Escape' && !cloning) {
          event.stopPropagation()
          onDone()
        }
      }}
    >
      <h3 className="text-body font-medium text-foreground" id={`${id}-title`}>
        {CLONE_TEXT.title}
      </h3>
      <div className="grid gap-1.5">
        <label className={LABEL} htmlFor={`${id}-address`}>
          {CLONE_TEXT.address}
        </label>
        <Input
          aria-describedby={`${id}-hint`}
          autoComplete="off"
          className="min-w-0 font-mono"
          disabled={cloning}
          id={`${id}-address`}
          onChange={event => setAddress(event.target.value)}
          onKeyDown={onEnter}
          ref={field}
          spellCheck={false}
          value={address}
        />
        <p className="text-label text-(--ui-text-tertiary)" id={`${id}-hint`}>
          {CLONE_TEXT.addressHint}
        </p>
      </div>
      <div className="grid gap-1.5">
        <label className={LABEL} htmlFor={`${id}-parent`}>
          {CLONE_TEXT.folder}
        </label>
        <div className="flex items-center gap-2">
          <Input
            autoComplete="off"
            className="min-w-0 flex-1 font-mono"
            disabled={cloning}
            id={`${id}-parent`}
            onChange={event => setParent(event.target.value)}
            onKeyDown={onEnter}
            spellCheck={false}
            value={parent}
          />
          <Button disabled={cloning} onClick={() => void browse()} type="button" variant="secondary">
            {LOCATION_TEXT.browse}
          </Button>
        </div>
      </div>
      <div className="text-label break-words empty:hidden" role="status">
        {cloning ? <p className="text-(--ui-text-secondary)">{CLONE_TEXT.busy}</p> : null}
        {problem ? <p className="text-(--status-danger)">{problem}</p> : null}
      </div>
      <div className="flex gap-2">
        <Button disabled={!ready} onClick={() => void start()} size="sm" type="button">
          {CLONE_TEXT.start}
        </Button>
        <Button onClick={cloning ? stopClone : onDone} size="sm" type="button" variant="ghost">
          {cloning ? CLONE_TEXT.stop : LOCATION_TEXT.cancel}
        </Button>
      </div>
    </section>
  )
}
