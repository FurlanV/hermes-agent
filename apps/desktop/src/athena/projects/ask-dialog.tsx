/**
 * The question before the agent cancels a job, stops a run or writes to Expedition in a chat of a project (F39 slice 05).
 * It is main's own (electron/athena/project-asks.ts), so it is there also when Hermes's approvals are turned off. Escape
 * and the X answer no; a click beside the dialog is no answer; there is no "Do not ask again". A question takes no answer
 * in its first moment: it may have come up under the pointer, on the place of one the user was about to answer.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { ProjectAsk, ProjectAskKind } from '../../../electron/athena/project-ask-types'
import { formatFileSize } from '../folders/file-details'
import { DialogChat } from '../managed/dialog-chat'

import { $projectAsks, answerProjectAsk, connectProjectAsks } from './asks'
import { connectOpenedChats } from './tell-rules'

/** How long a question is there before it takes an answer. */
export const ASK_SETTLES_MS = 600

export const ASK_WORDS: Readonly<
  Record<ProjectAskKind, { intro: string; name: string; no: string; subject: string; title: string; yes: string }>
> = {
  cancel_job: {
    intro: 'Athena wants to cancel one of your jobs on the HPC. What the job was doing is lost.',
    name: '',
    no: 'Keep the job',
    subject: 'Job',
    title: 'Cancel this job?',
    yes: 'Cancel the job'
  },
  delete: {
    intro: 'Athena wants to delete this from a project on Expedition. It goes to the project’s trash first.',
    name: 'Expedition project',
    no: 'Decline',
    subject: 'Path',
    title: 'Delete this from Expedition?',
    yes: 'Delete'
  },
  restore: {
    intro: 'Athena wants to put this back from the trash of a project on Expedition.',
    name: 'Expedition project',
    no: 'Decline',
    subject: 'In the trash',
    title: 'Put this back on Expedition?',
    yes: 'Put back'
  },
  stop_run: {
    intro: 'Athena wants to stop one of your runs on Expedition. What the run was doing is lost.',
    name: 'Job',
    no: 'Keep it running',
    subject: 'Run',
    title: 'Stop this run?',
    yes: 'Stop the run'
  },
  upload: {
    intro: 'Athena wants to copy a file from this computer to a project on Expedition.',
    name: 'Expedition project',
    no: 'Decline',
    subject: 'To',
    title: 'Copy this file to Expedition?',
    yes: 'Copy'
  },
  write: {
    intro: 'Athena wants to write a file to a project on Expedition.',
    name: 'Expedition project',
    no: 'Decline',
    subject: 'Path',
    title: 'Write this file to Expedition?',
    yes: 'Write'
  }
}

export const ASK_TEXT = {
  begins: 'How it begins',
  failed: 'Athena could not take your answer. Try again.',
  folder: 'This is a folder. Everything in it goes to the trash too.',
  more: (count: number) => (count === 1 ? '1 more question is waiting.' : `${count} more questions are waiting.`),
  replaces: 'A file is already there. It will be replaced.',
  script: 'Script',
  size: 'Size',
  unknown: 'Athena could not see what is there now. A file that is there will be replaced.',
  upload: 'From this computer'
} as const

/** What is at the path now, where that matters. */
export const thereWords = ({ kind, there }: ProjectAsk): null | string =>
  kind === 'delete'
    ? there === 'folder'
      ? ASK_TEXT.folder
      : null
    : there === 'file'
      ? ASK_TEXT.replaces
      : there === 'unknown'
        ? ASK_TEXT.unknown
        : null

function Question({ ask, settled, waiting }: { ask: ProjectAsk; settled: boolean; waiting: number }) {
  const no = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const words = ASK_WORDS[ask.kind]
  const there = thereWords(ask)

  const answer = async (yes: boolean) => {
    setBusy(true)
    setFailed(false)
    setFailed(!(await answerProjectAsk(ask.id, yes)))
    setBusy(false)
  }

  useEffect(() => {
    if (settled) {
      no.current?.focus()
    }
  }, [settled])

  // Where it goes comes first: a long text further down cannot push it out of sight.
  const facts = [
    [words.subject, ask.subject],
    [words.name, ask.name],
    [ask.kind === 'upload' ? ASK_TEXT.upload : ASK_TEXT.script, ask.from],
    [ASK_TEXT.size, ask.size === undefined ? undefined : formatFileSize(ask.size)],
    [ASK_TEXT.begins, ask.begins]
  ].filter((fact): fact is [string, string] => Boolean(fact[0] && fact[1]))

  return (
    <>
      <DialogHeader>
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {words.intro}
          <DialogChat request={ask} />
        </DialogDescription>
      </DialogHeader>
      <dl className="m-0 grid max-h-96 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 overflow-y-auto text-label">
        {facts.map(([name, value]) => (
          <div className="contents" key={name}>
            <dt className="text-(--ui-text-tertiary)">{name}</dt>
            <dd className="m-0 max-h-28 min-w-0 overflow-y-auto font-mono break-all whitespace-pre-wrap text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {there ? (
        <p className="text-label text-(--status-warning)" data-testid="athena-project-ask-there">
          {there}
        </p>
      ) : null}
      {failed ? (
        <p className="text-label text-(--status-danger)" role="alert">
          {ASK_TEXT.failed}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-label text-(--ui-text-tertiary)">{waiting > 0 ? ASK_TEXT.more(waiting) : null}</p>
        <DialogFooter className="flex-row justify-end">
          <Button
            disabled={busy || !settled}
            onClick={() => void answer(false)}
            ref={no}
            type="button"
            variant="outline"
          >
            {words.no}
          </Button>
          <Button disabled={busy || !settled} onClick={() => void answer(true)} type="button">
            {words.yes}
          </Button>
        </DialogFooter>
      </div>
    </>
  )
}

export function AthenaProjectAskDialog() {
  const asks = useStore($projectAsks)
  const ask = asks[0]

  const id = ask?.id
  const [settledId, setSettledId] = useState<string>()
  const settled = settledId === id

  useEffect(() => connectProjectAsks(), [])
  useEffect(() => connectOpenedChats(), [])

  useEffect(() => {
    const timer = setTimeout(() => setSettledId(id), ASK_SETTLES_MS)

    return () => clearTimeout(timer)
  }, [id])

  return (
    <Dialog
      onOpenChange={next => {
        if (!next && ask && settled) {
          void answerProjectAsk(ask.id, false)
        }
      }}
      open={Boolean(ask)}
    >
      {ask ? (
        <DialogContent
          className="max-w-lg"
          data-testid="athena-project-ask-dialog"
          onInteractOutside={event => event.preventDefault()}
        >
          <Question ask={ask} key={ask.id} settled={settled} waiting={asks.length - 1} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
