/**
 * The brief on the page a project opens on once (F39 slice 15): the lines of the project's overview, each with where it
 * comes from under it. A click on a line opens the overview's editor. What the user writes is theirs.
 */

import { type Ref, useState } from 'react'

import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { cn } from '@/lib/utils'

import { OVERVIEW_PARTS, type OverviewLine, type OverviewPart, type ProjectOverview } from '../folders/overview'
import { OverviewEditor } from '../folders/overview-editor'
import { LineSources, PlaceMark } from '../folders/overview-sources'
import { OVERVIEW_TEXT } from '../folders/overview-text'
import { Heading, Quiet } from '../folders/project-parts'

import { START_TEXT } from './start-words'

const LINE =
  '-mx-1.5 cursor-text rounded-md px-1.5 text-left break-words hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:outline-ring'

function From({ folder, line }: { folder: null | string; line: OverviewLine }) {
  const kind = line.sources[0]?.kind

  return (
    <p className="flex flex-wrap items-baseline gap-x-1.5 text-label text-(--ui-text-tertiary)">
      {line.owner === 'user' ? (
        START_TEXT.yours
      ) : (
        <LineSources
          folder={folder}
          lead={kind === 'file' ? START_TEXT.fromFile : kind === 'chat' ? START_TEXT.fromChat : START_TEXT.from}
          sources={line.sources}
        />
      )}
      <PlaceMark places={line.places} />
    </p>
  )
}

/** The files the draft was made from, by their names. */
function FilesRead({ files }: { files: readonly string[] }) {
  const [open, setOpen] = useState(false)

  return files.length > 0 ? (
    <div className="mt-3 text-label text-(--ui-text-tertiary)">
      <button
        aria-expanded={open}
        className="flex cursor-pointer items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <DisclosureCaret open={open} />
        {START_TEXT.filesRead(files.length)}
      </button>
      {open ? (
        <ul className="mt-1.5 grid gap-1 ps-4.5 font-mono" data-testid="athena-start-files">
          {files.map(path => (
            <li className="break-words" key={path}>
              {path}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null
}

export function StartBrief({
  edit,
  files,
  onWrite,
  overview,
  projectId,
  writing
}: {
  /** The button that is always there while nobody writes. */
  edit: Ref<HTMLButtonElement>
  files: readonly string[]
  onWrite: (part: null | OverviewPart) => void
  overview: ProjectOverview
  projectId: string
  /** The part the editor opened with; null while it is closed. */
  writing: null | OverviewPart
}) {
  return (
    <section aria-label={START_TEXT.brief} className="min-w-0" data-testid="athena-start-brief">
      <Heading title={START_TEXT.brief}>
        {writing ? null : (
          <Quiet label={START_TEXT.briefEditLabel} onClick={() => onWrite('question')} ref={edit}>
            {START_TEXT.briefEdit}
          </Quiet>
        )}
      </Heading>
      {writing ? (
        <OverviewEditor first={writing} onDone={() => onWrite(null)} overview={overview} projectId={projectId} />
      ) : (
        <>
          <dl className="mt-1.5">
            {OVERVIEW_PARTS.map(part => (
              <div
                className="grid grid-cols-[5.25rem_minmax(0,1fr)] border-t border-(--ui-stroke-tertiary) last:border-b"
                key={part}
              >
                <dt className="py-3 text-body text-(--ui-text-tertiary)">{OVERVIEW_TEXT.label[part]}</dt>
                <dd className="m-0 grid grid-cols-[minmax(0,1fr)] justify-items-start gap-2.5 py-3 text-body">
                  {overview[part].map(line => (
                    <div className="grid grid-cols-[minmax(0,1fr)] justify-items-start gap-0.5" key={line.id}>
                      <button className={cn(LINE, 'text-foreground')} onClick={() => onWrite(part)} type="button">
                        {line.text}
                      </button>
                      <From folder={overview.folder} line={line} />
                    </div>
                  ))}
                  {overview[part].length === 0 ? (
                    <button
                      aria-label={OVERVIEW_TEXT.write(OVERVIEW_TEXT.label[part])}
                      className={cn(LINE, 'text-(--ui-text-tertiary) hover:text-(--ui-text-secondary)')}
                      onClick={() => onWrite(part)}
                      type="button"
                    >
                      {OVERVIEW_TEXT.empty[part]}
                    </button>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
          <FilesRead files={files} />
        </>
      )}
    </section>
  )
}
