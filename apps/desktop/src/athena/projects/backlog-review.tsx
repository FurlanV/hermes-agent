/**
 * The review before an import (F39 slice 07): each file of the backlog folder with the group its words put it in and
 * those words. The user corrects a group, takes the tick from what should not come in, and imports. The files are only
 * read; one that changed while the user looked is left, and said.
 */

import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import {
  type BacklogFile,
  type BacklogFolder,
  type BacklogImported,
  type BacklogPick,
  importBacklog
} from './backlog-store'
import {
  BACKLOG_GROUPS,
  BACKLOG_TEXT,
  GROUP_NAMES,
  guessWords,
  notReadWords,
  refusalWords,
  REVIEW_TEXT
} from './backlog-words'
import type { BacklogGroup } from './work-types'

/** What the user changed about a file. */
interface Choice {
  group?: BacklogGroup
  out?: boolean
  waits?: string
}

const hasBlocker = (file: BacklogFile): boolean => file.waits_for.length > 0 || file.outside.length > 0

function FileRow({
  choice,
  disabled,
  file,
  onChange
}: {
  choice: Choice
  disabled: boolean
  file: BacklogFile
  onChange: (choice: Choice) => void
}) {
  const id = useId()
  const group = choice.group ?? file.group
  const chosen = group !== file.group

  return (
    <li
      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-(--ui-stroke-tertiary) py-3 @min-[34rem]/review:grid-cols-[auto_minmax(0,1fr)_10.5rem]"
      data-testid="athena-backlog-file"
    >
      <Checkbox
        aria-describedby={`${id}-why`}
        aria-labelledby={`${id}-title`}
        checked={!choice.out}
        className="mt-0.5"
        disabled={disabled}
        onCheckedChange={checked => onChange({ ...choice, out: checked !== true })}
      />
      <div className="grid min-w-0 gap-0.5 text-body">
        <p className="flex items-baseline gap-2">
          <span className="min-w-0 font-medium break-words text-foreground" id={`${id}-title`}>
            {file.title}
          </span>
          {file.ref ? <span className="shrink-0 text-label text-(--ui-text-tertiary)">{file.ref}</span> : null}
        </p>
        <div className="grid gap-0.5 text-label break-words text-(--ui-text-secondary)" id={`${id}-why`}>
          <p>{guessWords(file)}</p>
          {chosen ? <p className="text-(--ui-text-tertiary)">{REVIEW_TEXT.youChose}</p> : null}
          {file.notes.map(note => (
            <p className="text-(--status-warning)" key={note}>
              {note}
            </p>
          ))}
        </div>
        {chosen && group === 'blocked' && !hasBlocker(file) ? (
          <div className="mt-2 grid max-w-sm gap-1">
            <label className="text-label text-(--ui-text-secondary)" htmlFor={`${id}-waits`}>
              {REVIEW_TEXT.waitsFor}
            </label>
            <Input
              disabled={disabled}
              id={`${id}-waits`}
              maxLength={200}
              onChange={event => onChange({ ...choice, waits: event.target.value })}
              placeholder={REVIEW_TEXT.waitsForHint}
              value={choice.waits ?? ''}
            />
          </div>
        ) : null}
      </div>
      <div className="col-start-2 @min-[34rem]/review:col-start-3">
        <Select
          disabled={disabled}
          onValueChange={value => onChange({ ...choice, group: value as BacklogGroup })}
          value={group}
        >
          <SelectTrigger aria-label={REVIEW_TEXT.group(file.title)} className="w-42">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BACKLOG_GROUPS.map(name => (
              <SelectItem key={name} value={name}>
                {GROUP_NAMES[name]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </li>
  )
}

/** The files that are no rows, and why. Nothing when every file was read. */
export function NotRead({ folder }: { folder: BacklogFolder }) {
  const [open, setOpen] = useState(false)
  const { left_out, more, most } = folder

  return (
    <>
      {more ? <p className="text-label text-(--status-warning)">{REVIEW_TEXT.more(most)}</p> : null}
      {left_out.length > 0 ? (
        <div className="text-label text-(--ui-text-tertiary)">
          <button
            aria-expanded={open}
            className="flex cursor-pointer items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => setOpen(!open)}
            type="button"
          >
            <DisclosureCaret open={open} />
            {BACKLOG_TEXT.notRead(left_out.length)}
          </button>
          {open ? (
            <ul className="mt-1.5 grid gap-1 ps-4.5">
              {left_out.map(({ path, why }) => (
                <li className="break-words" key={path}>
                  <span className="font-mono">{path}</span>
                  <br />
                  {notReadWords(why)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

/** What the user picks of the files, and changes about them. */
export interface BacklogPicks {
  change: (path: string, choice: Choice) => void
  choices: Readonly<Record<string, Choice>>
  /** What an import is asked for: the files with a tick. */
  rows: readonly BacklogPick[]
  tick: (all: boolean) => void
}

/** `files`: those that have no ticket. All are picked until the user takes a tick. */
export function useBacklogPicks(files: readonly BacklogFile[]): BacklogPicks {
  /** By path: a new look at the folder keeps what the user chose. */
  const [choices, setChoices] = useState<Readonly<Record<string, Choice>>>({})

  return {
    change: (path, choice) => setChoices(last => ({ ...last, [path]: choice })),
    choices,
    rows: files
      .filter(({ path }) => !choices[path]?.out)
      .map(({ group, path, sha256 }): BacklogPick => {
        const choice = choices[path]
        const waits = choice?.group === 'blocked' && choice.waits?.trim()

        return { group: choice?.group ?? group, path, sha256, ...(waits ? { waits_for: waits } : {}) }
      }),
    tick: all => setChoices(last => Object.fromEntries(files.map(({ path }) => [path, { ...last[path], out: !all }])))
  }
}

/** The files to pick from, under one tick for all of them. */
export function BacklogPickList({
  disabled,
  files,
  picks: { change, choices, rows, tick }
}: {
  disabled: boolean
  files: readonly BacklogFile[]
  picks: BacklogPicks
}) {
  const all = useId()

  return (
    <div>
      <div className="flex items-center gap-3 border-b border-(--ui-stroke-tertiary) pt-2 pb-2.5">
        <Checkbox
          checked={rows.length === files.length ? true : rows.length > 0 ? 'indeterminate' : false}
          disabled={disabled}
          id={all}
          onCheckedChange={checked => tick(checked === true)}
        />
        <label className="text-label text-(--ui-text-secondary)" htmlFor={all}>
          {REVIEW_TEXT.all}
        </label>
      </div>
      <ul>
        {files.map(file => (
          <FileRow
            choice={choices[file.path] ?? {}}
            disabled={disabled}
            file={file}
            key={file.path}
            onChange={choice => change(file.path, choice)}
          />
        ))}
      </ul>
    </div>
  )
}

export function BacklogReview({
  files,
  folder,
  onClose,
  onImported,
  projectId
}: {
  /** The files that have no ticket. */
  files: readonly BacklogFile[]
  folder: BacklogFolder
  onClose: () => void
  onImported: (answer: BacklogImported) => void
  projectId: string
}) {
  const title = useId()
  const picks = useBacklogPicks(files)
  const { rows } = picks
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const submit = useRef<HTMLButtonElement>(null)

  // It lost the focus while it was busy.
  useEffect(() => {
    if (failure) {
      submit.current?.focus()
    }
  }, [failure])

  const run = async () => {
    setBusy(true)
    setFailure(null)

    try {
      onImported(await importBacklog(projectId, rows))
    } catch (error) {
      setFailure(refusalWords(error))
      setBusy(false)
    }
  }

  return (
    <section
      aria-labelledby={title}
      className="@container/review grid max-w-3xl gap-3"
      data-testid="athena-backlog-review"
    >
      <h2 className="text-section text-foreground" id={title}>
        {REVIEW_TEXT.title(files.length, folder.folder)}
      </h2>
      <p className="max-w-prose text-body text-(--ui-text-secondary)">{REVIEW_TEXT.hint}</p>
      <BacklogPickList disabled={busy} files={files} picks={picks} />
      <NotRead folder={folder} />
      {/* Always in sight: the list is longer than the page. */}
      <div className="sticky bottom-0 -mb-7 grid gap-2 bg-(--ui-chat-surface-background) pt-3 pb-5">
        {failure ? (
          <p className="text-label break-words text-(--status-danger)" role="alert">
            {failure}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || rows.length === 0} onClick={() => void run()} ref={submit} type="button">
            {busy ? REVIEW_TEXT.importing : REVIEW_TEXT.import(rows.length)}
          </Button>
          <Button disabled={busy} onClick={onClose} type="button" variant="ghost">
            {REVIEW_TEXT.cancel}
          </Button>
        </div>
      </div>
    </section>
  )
}
