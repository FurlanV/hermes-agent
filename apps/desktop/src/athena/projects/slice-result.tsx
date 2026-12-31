/**
 * What a slice made, beside how the user knows that it works (F39 slice 11). Only the files the slice named in the plan
 * are here: a small text or a picture whole, of the others the size. One on the HPC is read there by main, and says so.
 *
 * One that did not come to this computer by itself (slice 13) says why, such as one that is in no folder of the project.
 *
 * Which files of the project changed since the slice started is told too: an agent can do more than its slice says.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { LogView } from '@/components/ui/log-view'

import { $projectResults, loadResults } from './bring-store'
import { waitWords } from './bring-words'
import { $broughtFiles } from './file-store'
import { $projectFilesOn } from './gate'
import type { PlanSlice, SliceFile } from './plan-store'
import { PLACES } from './plan-words'
import { readResult, type SliceResult } from './slice-store'
import { fileFacts, SLICE_TEXT } from './slice-words'
import { readResultFile } from './store'

/** What main shows whole, as project-results.ts has it. */
const SHOWN_BYTES = 64 * 1024
const PICTURE_BYTES = 2 * 1024 * 1024

const isPicture = (name: string): boolean => /\.(jpe?g|png)$/i.test(name)
const isSmall = ({ name, size }: SliceFile): boolean => size !== null && size <= (isPicture(name) ? PICTURE_BYTES : SHOWN_BYTES)

/** A file on the HPC or on Expedition, read when it is shown. */
function useContent(file: SliceFile, token: null | string): { failed: boolean; file: SliceFile } {
  const { name, place, size } = file
  const reads = place !== 'laptop' && token !== null && isSmall(file)
  const [read, setRead] = useState<Partial<SliceFile> | { failed: true } | null>(null)

  useEffect(() => {
    if (!reads) {
      return
    }

    let there = true

    void readResultFile({ name, token: token! }).then(answer => {
      if (there) {
        setRead('text' in answer ? { text: answer.text } : 'picture' in answer ? { picture: answer.picture } : { failed: true })
      }
    })

    return () => {
      there = false
    }
  }, [name, reads, size, token])

  return read && !('failed' in read) ? { failed: false, file: { ...file, ...read } } : { failed: read !== null, file }
}

function Content({ file, token }: { file: SliceFile; token: null | string }) {
  const { failed, file: shown } = useContent(file, token)

  if (shown.picture) {
    return (
      <img
        alt={shown.name}
        className="max-h-80 w-auto max-w-full justify-self-start rounded-lg border border-(--ui-stroke-tertiary) bg-white"
        src={shown.picture}
      />
    )
  }

  if (shown.text !== undefined) {
    return shown.text === '' ? (
      <p className="text-label text-(--ui-text-tertiary)">{SLICE_TEXT.empty}</p>
    ) : (
      <LogView aria-label={SLICE_TEXT.file(shown.name)} className="max-h-64" role="group" tabIndex={0}>
        {shown.text}
      </LogView>
    )
  }

  return !isSmall(shown) || failed ? (
    <p className="text-label text-(--ui-text-tertiary)">{failed ? 'Athena cannot show it now.' : SLICE_TEXT.tooLarge}</p>
  ) : null
}

/** Why a file of this job did not come to this computer by itself, by main's record; null for one that did. */
function useNotCopied(project: string, token: null | string): (file: SliceFile) => null | string {
  const on = useStore($projectFilesOn)
  const brought = useStore($broughtFiles)[project]
  const view = useStore($projectResults)[project]

  useEffect(() => {
    if (on && token) {
      void loadResults(project).catch(() => undefined)
    }
  }, [brought, on, project, token])

  return ({ name, path, place }) => {
    // Main's record has the path from the folder of the project, or the plan's own name for one in no such folder.
    const kept = view?.runs
      .filter(run => on && place === 'hpc' && run.token === token)
      .flatMap(({ files }) => files)
      .find(file => file.path === name || path?.endsWith(`/${file.path}`))

    // One that is not there is said to be so already.
    return kept?.wait && (path !== null || kept.wait === 'no_place') ? waitWords(kept.wait, kept.size, view!.rule.maxMb) : null
  }
}

function MadeFile({ file, notCopied, token }: { file: SliceFile; notCopied: null | string; token: null | string }) {
  const there = file.path !== null

  return (
    <li className="grid min-w-0 gap-1.5 border-b border-(--ui-stroke-tertiary) py-2.5 first:pt-0" data-testid="athena-made-file">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="min-w-0 text-body font-medium break-words text-foreground">{file.name}</span>
        <span className="text-label text-(--ui-text-tertiary)">{PLACES[file.place]}</span>
      </div>
      <span className={there && !file.old ? 'text-label text-(--ui-text-secondary)' : 'text-label text-(--status-warning)'}>
        {fileFacts(file)}
      </span>
      {there ? <Content file={file} token={token} /> : null}
      {notCopied ? <p className="text-label text-(--ui-text-tertiary)">{notCopied}</p> : null}
    </li>
  )
}

const Title = ({ children }: { children: string }) => <h3 className="text-body font-medium text-foreground">{children}</h3>

/** The files that changed since the slice started. */
function Changed({ result }: { result: SliceResult }) {
  const { changed, more_changed: more } = result

  return (
    <div className="grid gap-1" data-testid="athena-changed-files">
      <Title>{SLICE_TEXT.changedFiles}</Title>
      {changed.length > 0 ? (
        <>
          <p className="text-label text-(--ui-text-tertiary)">{SLICE_TEXT.changedFilesHint}</p>
          <ul className="grid max-h-40 gap-0.5 overflow-y-auto text-label break-words text-(--ui-text-secondary)">
            {changed.map(name => (
              <li key={name}>{name}</li>
            ))}
            {more ? <li>{SLICE_TEXT.more}</li> : null}
          </ul>
        </>
      ) : (
        <p className="text-label text-(--ui-text-tertiary)">{SLICE_TEXT.changedFilesNone}</p>
      )}
    </div>
  )
}

function Made({ project, result, slice }: { project: string; result: SliceResult; slice: PlanSlice }) {
  const token = slice.work?.run?.token ?? null
  const notCopied = useNotCopied(project, token)

  return (
    <div className="grid min-w-0 content-start gap-2">
      <Title>{SLICE_TEXT.made}</Title>
      {slice.work?.happened ? <p className="text-label text-(--ui-text-secondary)">{`${slice.work.happened}.`}</p> : null}
      {result.files.length > 0 ? (
        <ul>
          {result.files.map(file => (
            <MadeFile file={file} key={`${file.name} ${token}`} notCopied={notCopied(file)} token={token} />
          ))}
        </ul>
      ) : (
        <p className="text-body text-(--ui-text-secondary)">
          {result.looked || slice.work?.names.length === 0 ? SLICE_TEXT.filesNone : slice.place === 'expedition' ? SLICE_TEXT.filesNotLookedExpedition : SLICE_TEXT.filesNotLooked}
        </p>
      )}
    </div>
  )
}

/** `children`: what the user can do about it. */
export function SliceResultPart({ children, project, slice }: { children?: ReactNode; project: string; slice: PlanSlice }) {
  const [result, setResult] = useState<null | SliceResult>(null)
  const [error, setError] = useState<null | string>(null)
  const [asked, setAsked] = useState(0)
  const { ended_at: ended, files, said } = slice.work!
  const looked = files !== null

  useEffect(() => {
    let there = true

    readResult(slice).then(
      next => there && (setResult(next), setError(null)),
      (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
    )

    return () => {
      there = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the slice is another object with each look at the plan
  }, [asked, ended, looked, slice.id])

  const says = result?.test_says

  return (
    <section
      aria-labelledby="athena-slice-result"
      className="grid gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-slice-result"
    >
      <h2 className="text-section text-foreground" id="athena-slice-result">
        {SLICE_TEXT.result(slice.position)}
      </h2>
      <div className="grid items-start gap-x-9 gap-y-6 @min-[44rem]/ticket:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {result ? (
          <Made project={project} result={result} slice={slice} />
        ) : error ? (
          <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
            <p role="alert">{`The result could not be read: ${error}`}</p>
            <Button onClick={() => setAsked(count => count + 1)} size="sm" type="button" variant="outline">
              {SLICE_TEXT.tryAgain}
            </Button>
          </div>
        ) : (
          <div />
        )}
        <div className="grid min-w-0 content-start gap-4">
          <div className="grid gap-1.5">
            <Title>{SLICE_TEXT.test}</Title>
            <p className="text-body break-words text-(--ui-text-secondary)">{slice.test}</p>
            {says ? (
              <p className="text-label break-words text-(--ui-text-secondary)">
                {`${SLICE_TEXT.codeSays}: ${says.words} ${says.holds ? 'That holds.' : 'That does not hold.'} ${SLICE_TEXT.yours}`}
              </p>
            ) : null}
            {said && slice.status === 'failed' && slice.work?.judged_by === 'user' ? (
              <p className="text-label break-words text-(--ui-text-secondary)">{`You said: ${said}`}</p>
            ) : null}
          </div>
          {children}
          {result ? <Changed result={result} /> : null}
        </div>
      </div>
    </section>
  )
}
