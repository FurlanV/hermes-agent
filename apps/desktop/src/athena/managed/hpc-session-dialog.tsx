/**
 * The session dialog of the HPC cluster (F19 slices 19, 20 and 22).
 *
 * Before the agent acts on the cluster in a chat, it proposes a session, and Electron main asks this window to
 * show it: the working directory, the write and read folders, the default Slurm account and partition, and the
 * environment setup, each in a field the user can change, with Accept and Cancel.
 *
 * - Accept sends the values as the user left them to main (`answerHpcSession`), which checks them again and only
 *   then lets the session take effect. Cancel, Escape and the dialog's X all answer Cancel: nothing takes effect.
 *   A click outside the dialog does nothing, so a session is not turned down by accident.
 * - The dialog checks with main's own rules (`checkHpcSessionValues`) only to say sooner what main would refuse.
 * - A request main marks `sameAsLast` (slice 20: the values last accepted in this working directory, proposed again
 *   in a new chat) opens as one line, "Same as last time", with a summary and the buttons Use and Edit. Use
 *   accepts the values as they are; Edit shows the fields, and from there the dialog is the full one.
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - The write and read folders (slice 22) are each a field with one folder per line: more folders the agent's file
 *   tool may write to beside the working directory, and more it may read beside those. A folder typed here takes
 *   effect only on Accept, like every value. The read folders say that what the agent reads goes to the model.
 * - Nothing here is a credential, and the dialog has no password field.
 * - How it reads (slice 47): one sentence at the top says what Athena asks for. The fields have the layout of the
 *   HPC cluster settings (hpc-field.tsx: the label above, a problem directly under the field, the hint below, an
 *   example while it is empty, "Optional" as a tag), in the groups "Where it works", "Slurm defaults", "Environment"
 *   and "Folders"; the note that what the agent reads goes to the model is a callout under the read folders. The
 *   fields scroll inside the dialog, and the buttons stay in view under them: the main one (Accept, Use) filled, the
 *   other (Cancel, Edit) outlined. "Same as last time" shows the saved session as a short list, one value a line.
 *
 * Later slices add to the session (the budget, the trust level): a new value is a row in `FIELDS`.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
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
import { $hpcSessionRequests, answerHpcSession, connectHpcSessions, type HpcSessionRequest } from './hpc-session'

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
  groupSetup: 'Environment',
  groupSlurm: 'Slurm defaults',
  groupWhere: 'Where it works',
  intro: 'Athena wants to work on the HPC cluster in this chat with these settings.',
  introNote: 'Change what is not right. Nothing runs on the cluster until you accept.',
  more: (count: number) => (count === 1 ? '1 more chat is waiting.' : `${count} more chats are waiting.`),
  partition: 'Slurm partition',
  partitionHint: 'The default partition for jobs.',
  readFolders: 'Read folders',
  readFoldersHint: 'More folders the agent may read files in. It can always read the write folders.',
  readFoldersWarning:
    'What the agent reads goes to the model and may be captured. Add a folder with patient data only if that is allowed.',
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

/** What a field shows while it is empty: a value the dialog's own rules take (`checkHpcSessionValues`). */
export const HPC_SESSION_EXAMPLES: Readonly<
  Record<'account' | 'environmentSetup' | 'partition' | 'workingDirectory', string>
> = {
  account: 'mylab',
  environmentSetup: 'module load python',
  partition: 'gpu',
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
  readFolders: FOLDER_LIST_PROBLEMS,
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
 * A session in one line: the working directory, the folders the agent may write to and read beside it, then what
 * is set of the account, the partition and the setup.
 */
export function hpcSessionSummary(values: HpcSessionRequest['values']): string {
  const [first = '', ...rest] = values.environmentSetup.split('\n')
  const setup = first.length > 60 || rest.length > 0 ? `${first.slice(0, 60)}…` : first

  return [
    values.workingDirectory,
    ...(values.writeFolders.length === 0 && values.readFolders.length === 0 ? ['no other folders'] : []),
    ...(values.writeFolders.length === 0 ? [] : [`also writes in ${values.writeFolders.join(', ')}`]),
    ...(values.readFolders.length === 0 ? [] : [`also reads ${values.readFolders.join(', ')}`]),
    values.account === null ? 'no account' : `account ${values.account}`,
    values.partition === null ? 'no partition' : `partition ${values.partition}`,
    values.environmentSetup === '' ? 'no setup' : `setup: ${setup}`
  ].join(' · ')
}

/**
 * The same session as a short list, one value a line, for the eye: the working directory, the write and read folders,
 * the account, the partition, and the first line of the setup.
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
    row(HPC_SESSION_DIALOG.readFolders, values.readFolders.join('\n')),
    row(HPC_SESSION_DIALOG.account, values.account ?? ''),
    row(HPC_SESSION_DIALOG.partition, values.partition ?? ''),
    row(HPC_SESSION_DIALOG.environmentSetup, setup)
  ]
}

/** What both dialogs share: the title and the sentence at the top, the body, and the buttons, which stay in view. */
function SessionFrame({
  body,
  buttons,
  failed,
  intro,
  note,
  waiting
}: {
  body: ReactNode
  buttons: ReactNode
  failed: boolean
  intro: string
  note?: string
  waiting: number
}) {
  return (
    <>
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{HPC_SESSION_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-[length:var(--conversation-text-font-size)] text-(--ui-text-secondary)">
          {intro}
          {note ? <span className="block text-(--ui-text-tertiary)">{note}</span> : null}
        </DialogDescription>
      </DialogHeader>
      <div
        className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4"
        data-testid="athena-hpc-session-body"
      >
        {body}
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-xs text-destructive" data-testid="athena-hpc-session-error" role="alert">
            {HPC_SESSION_DIALOG.failed}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)"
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

/** The short dialog: the session accepted last time in this working directory, with Use and Edit. */
function SameAsLast({ onEdit, request, waiting }: { onEdit: () => void; request: HpcSessionRequest; waiting: number }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function use() {
    setBusy(true)
    setFailed(false)

    const result = await answerHpcSession({ action: 'accept', id: request.id, values: request.values })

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
                  <dt className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                    {label}
                  </dt>
                  <dd
                    className={
                      mono
                        ? 'min-w-0 whitespace-pre-wrap break-all font-mono text-xs text-foreground'
                        : 'min-w-0 text-xs text-(--ui-text-secondary)'
                    }
                  >
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </HpcFieldGroup>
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
        waiting={waiting}
      />
    </div>
  )
}

/** One request: the short dialog when it is the same as last time, until the user asks for the fields. */
function SessionRequest({ request, waiting }: { request: HpcSessionRequest; waiting: number }) {
  const [editing, setEditing] = useState(!request.sameAsLast)

  return editing ? (
    <SessionForm request={request} waiting={waiting} />
  ) : (
    <SameAsLast onEdit={() => setEditing(true)} request={request} waiting={waiting} />
  )
}

function SessionForm({ request, waiting }: { request: HpcSessionRequest; waiting: number }) {
  const [values, setValues] = useState<Values>(() => ({
    account: request.values.account ?? '',
    environmentSetup: request.values.environmentSetup,
    partition: request.values.partition ?? '',
    readFolders: request.values.readFolders.join('\n'),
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
    const result = await answerHpcSession({ action: 'accept', id: request.id, values })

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
                  placeholder={HPC_SESSION_EXAMPLES.partition}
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
              <HpcField
                {...field('readFolders')}
                callout={
                  <HpcCallout data-testid="athena-hpc-session-read-warning">
                    {HPC_SESSION_DIALOG.readFoldersWarning}
                  </HpcCallout>
                }
                hint={HPC_SESSION_DIALOG.readFoldersHint}
                label={HPC_SESSION_DIALOG.readFolders}
                lines
                mono
                optional
                placeholder={HPC_SESSION_DIALOG.folderList}
              />
            </HpcFieldGroup>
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
