/**
 * The session dialog of the HPC cluster (F19 slices 19, 20, 22, 47 and 48).
 *
 * Before the agent acts on the cluster in a chat, it proposes a session, and Electron main asks this window to
 * show it: the working directory, the write folders, the default Slurm account and partition, and the environment
 * setup, each in a field the user can change, with Accept and Cancel.
 *
 * - Accept sends the values as the user left them to main (`answerHpcSession`), which checks them again and only
 *   then lets the session take effect. Cancel, Escape and the dialog's X all answer Cancel: nothing takes effect.
 *   A click outside the dialog does nothing, so a session is not turned down by accident.
 * - The dialog checks with main's own rules (`checkHpcSessionValues`) only to say sooner what main would refuse.
 * - A request main marks `sameAsLast` (slice 20: the values last accepted in this working directory, proposed again
 *   in a new chat) opens as one line, "Same as last time", with a summary and the buttons Use and Edit. Use
 *   accepts the values as they are; Edit shows the fields, and from there the dialog is the full one.
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - The write folders (slice 22) are a field with one folder per line: more folders the agent's file tool may write
 *   to beside the working directory. A folder typed here takes effect only on Accept, like every value. There are no
 *   read folders (slice 48): the agent reads anywhere the user's account on the cluster may, so the dialog says at
 *   its top, in both its forms, that what the agent reads goes to the model and the user should use a local model.
 * - Nothing here is a credential, and the dialog has no password field.
 * - How it reads (slice 47): one sentence at the top says what Athena asks for. The fields have the layout of the
 *   HPC cluster settings (hpc-field.tsx: the label above, a problem directly under the field, the hint below, an
 *   example while it is empty, "Optional" as a tag), in the groups "Where it works", "Slurm defaults", "Environment"
 *   and "Folders"; the note that what the agent reads goes to the model is a callout above them. The fields scroll inside the dialog, and the buttons stay in view under them: the main one (Accept, Use) filled, the
 *   other (Cancel, Edit) outlined. "Same as last time" shows the saved session as a short list, one value a line.
 *
 * - Both forms have one box, not ticked: "Let the agent go on when a job ends" (slice 31). Ticked, a job this chat
 *   submits tells the chat when it ends, and the agent answers at once: a turn nobody asked for, which uses the model
 *   and is captured like any other. Not ticked, the user gets a notification and the agent hears of the end when it
 *   next lists jobs. It goes to main with Accept or Use; the agent's proposal cannot set it, and it is not kept for
 *   "Same as last time".
 *
 * With row F39 on, a session names the project its chat is in, and Accept is for that project (F39 slice 05,
 * session-project-note.tsx). In a project that runs small jobs both forms say so (`smallJobs`, slice 17): only a session
 * that was accepted there lets one go.
 *
 * A session holds no resource numbers: each job's are approved in the job dialog (slice 27, hpc-job-dialog.tsx).
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

import {
  checkHpcSessionValues,
  type HpcSessionField,
  type HpcSessionProblem,
  type HpcSessionProblems
} from '../../../electron/athena/hpc-agent-session-types'
import { defaultProjectFolder } from '../../../electron/athena/hpc-cluster-types'

import { HpcCallout, HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'
import { HpcReadSentence } from './hpc-model-note'
import { $hpcSessionRequests, answerHpcSession, connectHpcSessions, type HpcSessionRequest } from './hpc-session'
import { SessionProjectNote } from './session-project-note'

export const HPC_SESSION_DIALOG = {
  accept: 'Accept',
  account: 'Slurm account',
  accountHint: 'The default account for jobs.',
  cancel: 'Cancel',
  edit: 'Edit',
  environmentSetup: 'Environment setup',
  environmentSetupHint: 'Commands run once when the session starts, such as "module load".',
  failed: 'Athena could not take your answer. Try again.',
  folderList: 'One folder per line',
  groupFolders: 'Folders',
  groupJobs: 'Jobs',
  jobNotices: 'Let the agent go on when a job ends',
  jobNoticesHint:
    'When a job submitted in this chat ends, Athena tells the agent here and it answers at once. That uses the model and is captured like any other message. Left off, you get a notification and the agent hears of it when it next lists jobs.',
  groupSetup: 'Environment',
  groupSlurm: 'Slurm defaults',
  groupWhere: 'Where it works',
  intro: 'Athena wants to work on the HPC cluster in this chat with these settings.',
  introNote: 'Change what is not right. Nothing runs on the cluster until you accept.',
  more: (count: number) => (count === 1 ? '1 more chat is waiting.' : `${count} more chats are waiting.`),
  partition: 'Slurm partition',
  partitionHint: 'Leave empty unless the HPC team gave you one. The cluster chooses from what a job asks for.',
  /** F39 slice 17: main takes it as said, so it stands in both forms. */
  smallJobs: 'In this project Athena starts small jobs without asking.',
  sameAsLast: 'Same as last time',
  sameIntro: 'Athena wants to work on the HPC cluster in this chat. Nothing runs on the cluster until you accept.',
  summaryNone: 'None',
  summaryWriteNone: 'The working directory only',
  title: 'Start an HPC session',
  use: 'Use',
  workingDirectory: 'Working directory',
  workingDirectoryHint: 'The folder on the cluster where commands start. The agent may always write files here.',
  writeFolders: 'Write folders',
  writeFoldersHint: 'More folders the agent may write and delete files in. Leave empty for the working directory only.'
} as const

/**
 * What a field shows while it is empty: a value the dialog's own rules take (`checkHpcSessionValues`). The partition
 * has none (F23), as in the settings form.
 */
export const HPC_SESSION_EXAMPLES: Readonly<Record<'account' | 'environmentSetup' | 'workingDirectory', string>> = {
  account: 'mylab',
  environmentSetup: 'module load python',
  workingDirectory: `${defaultProjectFolder('jdoe')}/my-analysis`
}

/** What the dialog says of a folder in a list that main would refuse. */
const FOLDER_LIST_PROBLEMS: Partial<Record<HpcSessionProblem, string>> = {
  denied_path: 'Your administrator does not allow Athena in one of these folders. Take it out.',
  invalid: 'One of these is not a path Athena can use.',
  not_absolute: 'Enter full paths, each starting with "/".',
  root: 'A folder cannot be "/".',
  shared_parent: 'One of these folders is shared with other people. Enter a folder inside it.',
  too_many: 'That is too many folders. Enter at most 16.'
}

/** What the dialog says of a value main would refuse. */
export const HPC_SESSION_PROBLEMS: Readonly<Record<HpcSessionField, Partial<Record<HpcSessionProblem, string>>>> = {
  account: { invalid: 'That is not a Slurm account name.' },
  environmentSetup: {
    invalid: 'The setup holds characters that cannot be used.',
    not_allowed:
      'The setup holds a command Athena does not run on the cluster: sudo or su, another user in scancel, scontrol or squeue, a change to a shell startup file such as .bashrc, a program your administrator has listed, or a folder your administrator does not allow Athena in.',
    too_long: 'The setup is too long. Put it in a script on the cluster and run the script here.'
  },
  partition: { invalid: 'That is not a Slurm partition name.' },
  workingDirectory: {
    denied_path: 'Your administrator does not allow Athena in that folder. Enter another one.',
    invalid: 'That is not a path Athena can use.',
    not_absolute: 'Enter the full path, starting with "/".',
    required: 'Enter a working directory.',
    root: 'The working directory cannot be "/".',
    shared_parent: 'That folder is shared with other people. Enter a folder of your own.'
  },
  writeFolders: FOLDER_LIST_PROBLEMS
}

type Values = Record<HpcSessionField, string>

/**
 * A session in one line: the working directory, the folders the agent may write to beside it, then what is set of
 * the account, the partition and the setup.
 */
export function hpcSessionSummary(values: HpcSessionRequest['values']): string {
  const [first = '', ...rest] = values.environmentSetup.split('\n')
  const setup = first.length > 60 || rest.length > 0 ? `${first.slice(0, 60)}…` : first

  return [
    values.workingDirectory,
    values.writeFolders.length === 0 ? 'no other folders' : `also writes in ${values.writeFolders.join(', ')}`,
    values.account === null ? 'no account' : `account ${values.account}`,
    values.partition === null ? 'no partition' : `partition ${values.partition}`,
    values.environmentSetup === '' ? 'no setup' : `setup: ${setup}`
  ].join(' · ')
}

/**
 * The same session as a short list, one value a line, for the eye: the working directory, the write folders, the
 * account, the partition, and the first line of the setup.
 */
export function hpcSessionSummaryRows(
  values: HpcSessionRequest['values']
): { label: string; mono: boolean; value: string }[] {
  const [first = '', ...rest] = values.environmentSetup.split('\n')
  const setup = first.length > 60 || rest.length > 0 ? `${first.slice(0, 60)}…` : first
  const none = HPC_SESSION_DIALOG.summaryNone

  const row = (label: string, value: string, fallback: string = none) => ({
    label,
    mono: value !== '',
    value: value === '' ? fallback : value
  })

  return [
    row(HPC_SESSION_DIALOG.workingDirectory, values.workingDirectory),
    row(HPC_SESSION_DIALOG.writeFolders, values.writeFolders.join('\n'), HPC_SESSION_DIALOG.summaryWriteNone),
    row(HPC_SESSION_DIALOG.account, values.account ?? ''),
    row(HPC_SESSION_DIALOG.partition, values.partition ?? ''),
    row(HPC_SESSION_DIALOG.environmentSetup, setup)
  ]
}

/**
 * What both dialogs share: the title and the sentence at the top, the note that what the agent reads goes to the
 * model, the body, and the buttons, which stay in view.
 */
function SessionFrame({
  body,
  buttons,
  failed,
  intro,
  note,
  request,
  waiting
}: {
  body: ReactNode
  buttons: ReactNode
  failed: boolean
  intro: string
  note?: string
  request: HpcSessionRequest
  waiting: number
}) {
  return (
    <>
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{HPC_SESSION_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {intro}
          {note ? <span className="block text-(--ui-text-tertiary)">{note}</span> : null}
          <SessionProjectNote request={request} testId="athena-hpc-session-project" />
          {request.smallJobs ? (
            <span className="mt-1 block font-medium text-(--status-warning)" data-testid="athena-hpc-session-small-jobs">
              {HPC_SESSION_DIALOG.smallJobs}
            </span>
          ) : null}
        </DialogDescription>
      </DialogHeader>
      <div
        className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4"
        data-testid="athena-hpc-session-body"
      >
        {/* F26 slice 14: the models what the agent reads may go to, from the config. */}
        <HpcCallout data-testid="athena-hpc-session-read-warning">
          <HpcReadSentence />
        </HpcCallout>
        {body}
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-label text-destructive" data-testid="athena-hpc-session-error" role="alert">
            {HPC_SESSION_DIALOG.failed}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-label text-(--ui-text-tertiary)"
            data-testid={waiting > 0 ? 'athena-hpc-session-more' : undefined}
          >
            {waiting > 0 ? HPC_SESSION_DIALOG.more(waiting) : null}
          </p>
          <DialogFooter className="flex-row justify-end">{buttons}</DialogFooter>
        </div>
      </div>
    </>
  )
}

/** The box "Let the agent go on when a job ends" (slice 31), in both forms of the dialog. */
function JobNoticesBox({ busy, jobNotices }: { busy: boolean; jobNotices: [boolean, (next: boolean) => void] }) {
  const [checked, setChecked] = jobNotices

  return (
    <HpcFieldGroup title={HPC_SESSION_DIALOG.groupJobs}>
      <label className="flex items-start gap-2 text-label text-foreground">
        <Checkbox
          checked={checked}
          data-testid="athena-hpc-session-job-notices"
          disabled={busy}
          onCheckedChange={value => setChecked(value === true)}
        />
        <span className="grid gap-0.5">
          {HPC_SESSION_DIALOG.jobNotices}
          <span className="text-(--ui-text-tertiary)">{HPC_SESSION_DIALOG.jobNoticesHint}</span>
        </span>
      </label>
    </HpcFieldGroup>
  )
}

interface RequestProps {
  /** The box "Let the agent go on when a job ends", kept across Edit. */
  jobNotices: [boolean, (next: boolean) => void]
  request: HpcSessionRequest
  waiting: number
}

/** The short dialog: the session accepted last time in this working directory, with Use and Edit. */
function SameAsLast({ jobNotices, onEdit, request, waiting }: RequestProps & { onEdit: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function use() {
    setBusy(true)
    setFailed(false)

    const result = await answerHpcSession({
      action: 'accept',
      id: request.id,
      jobNotices: jobNotices[0],
      values: request.values
    })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      // Main no longer takes what it saved (its rules changed): the fields say what is wrong.
      onEdit()
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="athena-hpc-session-same">
      <SessionFrame
        body={
          <>
            <HpcFieldGroup className="gap-0 py-2" title={HPC_SESSION_DIALOG.sameAsLast}>
              {/* The session in one sentence, for a screen reader; the list under it is the same, for the eye. */}
              <p className="sr-only" data-testid="athena-hpc-session-summary">
                <span>{HPC_SESSION_DIALOG.sameAsLast}:</span> {hpcSessionSummary(request.values)}
              </p>
              <dl aria-hidden className="grid" data-testid="athena-hpc-session-summary-list">
                {hpcSessionSummaryRows(request.values).map(({ label, mono, value }) => (
                  <div
                    className="grid gap-x-4 gap-y-0.5 border-(--ui-stroke-tertiary) py-1.5 not-first:border-t @md:grid-cols-[9rem_minmax(0,1fr)]"
                    key={label}
                  >
                    <dt className="text-label text-(--ui-text-tertiary)">
                      {label}
                    </dt>
                    <dd
                      className={
                        mono
                          ? 'min-w-0 whitespace-pre-wrap break-all font-mono text-label text-foreground'
                          : 'min-w-0 text-label text-(--ui-text-secondary)'
                      }
                    >
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            </HpcFieldGroup>
            <JobNoticesBox busy={busy} jobNotices={jobNotices} />
          </>
        }
        buttons={
          <>
            <Button disabled={busy} onClick={onEdit} type="button" variant="outline">
              {HPC_SESSION_DIALOG.edit}
            </Button>
            <Button disabled={busy} onClick={() => void use()} type="button">
              {HPC_SESSION_DIALOG.use}
            </Button>
          </>
        }
        failed={failed}
        intro={HPC_SESSION_DIALOG.sameIntro}
        request={request}
        waiting={waiting}
      />
    </div>
  )
}

/** One request: the short dialog when it is the same as last time, until the user asks for the fields. */
function SessionRequest({ request, waiting }: { request: HpcSessionRequest; waiting: number }) {
  const [editing, setEditing] = useState(!request.sameAsLast)
  // Not ticked unless the user ticks it, each session. A session the user is changing keeps its box as it is.
  const jobNotices = useState(request.jobNotices === true)

  return editing ? (
    <SessionForm jobNotices={jobNotices} request={request} waiting={waiting} />
  ) : (
    <SameAsLast jobNotices={jobNotices} onEdit={() => setEditing(true)} request={request} waiting={waiting} />
  )
}

function SessionForm({ jobNotices, request, waiting }: RequestProps) {
  const [values, setValues] = useState<Values>(() => ({
    account: request.values.account ?? '',
    environmentSetup: request.values.environmentSetup,
    partition: request.values.partition ?? '',
    workingDirectory: request.values.workingDirectory,
    writeFolders: request.values.writeFolders.join('\n')
  }))

  const [problems, setProblems] = useState<HpcSessionProblems>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  // Counts the answers that came back with problems (the dialog's own check, or main's).
  const [refused, setRefused] = useState(0)

  // The fields scroll inside the dialog: after an Accept that was refused, bring the first field with a problem into
  // view and put the cursor in it. Not while the user types: clearing one problem must not move them to the next.
  useEffect(() => {
    if (refused === 0) {
      return
    }

    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')

    first?.scrollIntoView?.({ block: 'center' })
    first?.focus()
  }, [refused])

  const refuse = (found: HpcSessionProblems) => {
    setProblems(found)
    setRefused(count => count + 1)
  }

  const change = (field: HpcSessionField, value: string) => {
    setFailed(false)
    setProblems(current => ({ ...current, [field]: undefined }))
    setValues(current => ({ ...current, [field]: value }))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const checked = checkHpcSessionValues(values)

    if ('problems' in checked) {
      refuse(checked.problems)

      return
    }

    setBusy(true)
    setFailed(false)

    // The values as typed: main is the one that checks them and decides what takes effect.
    const result = await answerHpcSession({ action: 'accept', id: request.id, jobNotices: jobNotices[0], values })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      refuse(result.problems)
    }
  }

  // What every field shares: its value, what is wrong with it, and where its problem is found by the tests.
  const field = (name: HpcSessionField) => ({
    disabled: busy,
    name: `athena-hpc-session-${name}`,
    onChange: (value: string) => change(name, value),
    problem: problems[name] && HPC_SESSION_PROBLEMS[name][problems[name]],
    problemTestId: `athena-hpc-session-problem-${name}`,
    value: values[name]
  })

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-hpc-session-form"
      noValidate
      onSubmit={event => void submit(event)}
      ref={form}
    >
      <SessionFrame
        body={
          <>
            <HpcFieldGroup title={HPC_SESSION_DIALOG.groupWhere}>
              <HpcField
                {...field('workingDirectory')}
                hint={HPC_SESSION_DIALOG.workingDirectoryHint}
                label={HPC_SESSION_DIALOG.workingDirectory}
                mono
                placeholder={HPC_SESSION_EXAMPLES.workingDirectory}
                required
              />
            </HpcFieldGroup>
            <HpcFieldGroup title={HPC_SESSION_DIALOG.groupSlurm}>
              <HpcFieldRow>
                <HpcField
                  {...field('account')}
                  hint={HPC_SESSION_DIALOG.accountHint}
                  label={HPC_SESSION_DIALOG.account}
                  optional
                  placeholder={HPC_SESSION_EXAMPLES.account}
                  width="name"
                />
                <HpcField
                  {...field('partition')}
                  hint={HPC_SESSION_DIALOG.partitionHint}
                  label={HPC_SESSION_DIALOG.partition}
                  optional
                  width="name"
                />
              </HpcFieldRow>
            </HpcFieldGroup>
            <HpcFieldGroup title={HPC_SESSION_DIALOG.groupSetup}>
              <HpcField
                {...field('environmentSetup')}
                hint={HPC_SESSION_DIALOG.environmentSetupHint}
                label={HPC_SESSION_DIALOG.environmentSetup}
                lines
                mono
                optional
                placeholder={HPC_SESSION_EXAMPLES.environmentSetup}
              />
            </HpcFieldGroup>
            <HpcFieldGroup title={HPC_SESSION_DIALOG.groupFolders}>
              <HpcField
                {...field('writeFolders')}
                hint={HPC_SESSION_DIALOG.writeFoldersHint}
                label={HPC_SESSION_DIALOG.writeFolders}
                lines
                mono
                optional
                placeholder={HPC_SESSION_DIALOG.folderList}
              />
            </HpcFieldGroup>
            <JobNoticesBox busy={busy} jobNotices={jobNotices} />
          </>
        }
        buttons={
          <>
            <Button
              disabled={busy}
              onClick={() => void answerHpcSession({ action: 'cancel', id: request.id })}
              type="button"
              variant="outline"
            >
              {HPC_SESSION_DIALOG.cancel}
            </Button>
            <Button disabled={busy} type="submit">
              {HPC_SESSION_DIALOG.accept}
            </Button>
          </>
        }
        failed={failed}
        intro={HPC_SESSION_DIALOG.intro}
        note={HPC_SESSION_DIALOG.introNote}
        request={request}
        waiting={waiting}
      />
    </form>
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until main has a request to show. */
export function AthenaHpcSessionDialog() {
  const requests = useStore($hpcSessionRequests)
  const request = requests[0]

  useEffect(() => connectHpcSessions(), [])

  return (
    <Dialog
      // Escape and the X: the user turned the session down.
      onOpenChange={next => {
        if (!next && request) {
          void answerHpcSession({ action: 'cancel', id: request.id })
        }
      }}
      open={Boolean(request)}
    >
      {request ? (
        <DialogContent
          // The fields scroll inside the dialog; the title and the buttons stay in view.
          bodyClassName="flex flex-col gap-0 overflow-hidden p-0"
          className="max-w-2xl"
          data-testid="athena-hpc-session-dialog"
          // A click beside the dialog is not an answer.
          onInteractOutside={event => event.preventDefault()}
        >
          {/* Another request: the dialog starts from its values. */}
          <SessionRequest key={request.id} request={request} waiting={requests.length - 1} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
