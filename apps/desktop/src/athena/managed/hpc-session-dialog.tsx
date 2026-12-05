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
 *
 * Later slices add to the session (the budget, the trust level): a new value is a row in `FIELDS`.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

import {
  checkHpcSessionValues,
  type HpcSessionField,
  type HpcSessionProblem,
  type HpcSessionProblems
} from '../../../electron/athena/hpc-agent-session-types'

import { $hpcSessionRequests, answerHpcSession, connectHpcSessions, type HpcSessionRequest } from './hpc-session'

export const HPC_SESSION_DIALOG = {
  accept: 'Accept',
  account: 'Slurm account',
  accountHint: 'The default account for jobs. Leave empty for none.',
  cancel: 'Cancel',
  edit: 'Edit',
  environmentSetup: 'Environment setup',
  environmentSetupHint: 'Commands run once when the session starts, such as "module load". Leave empty for none.',
  failed: 'Athena could not take your answer. Try again.',
  intro:
    'Athena wants to work on the HPC cluster in this chat with these settings. Change what is not right. Nothing runs on the cluster until you accept.',
  more: (count: number) => (count === 1 ? '1 more chat is waiting.' : `${count} more chats are waiting.`),
  partition: 'Slurm partition',
  partitionHint: 'The default partition for jobs. Leave empty for none.',
  readFolders: 'Read folders',
  readFoldersHint:
    'More folders the agent may read files in, one per line. It can always read the write folders. What the agent reads goes to the model and may be captured, so add a folder with patient data only if that is allowed.',
  sameAsLast: 'Same as last time',
  sameIntro: 'Athena wants to work on the HPC cluster in this chat. Nothing runs on the cluster until you accept.',
  title: 'Start an HPC session',
  use: 'Use',
  workingDirectory: 'Working directory',
  workingDirectoryHint: 'The folder on the cluster where commands start. The agent may always write files here.',
  writeFolders: 'Write folders',
  writeFoldersHint:
    'More folders the agent may write and delete files in, one per line. Leave empty for the working directory only.'
} as const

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

const FIELDS: readonly { field: HpcSessionField; hint: string; lines: boolean; title: string }[] = [
  {
    field: 'workingDirectory',
    hint: HPC_SESSION_DIALOG.workingDirectoryHint,
    lines: false,
    title: HPC_SESSION_DIALOG.workingDirectory
  },
  {
    field: 'writeFolders',
    hint: HPC_SESSION_DIALOG.writeFoldersHint,
    lines: true,
    title: HPC_SESSION_DIALOG.writeFolders
  },
  {
    field: 'readFolders',
    hint: HPC_SESSION_DIALOG.readFoldersHint,
    lines: true,
    title: HPC_SESSION_DIALOG.readFolders
  },
  { field: 'account', hint: HPC_SESSION_DIALOG.accountHint, lines: false, title: HPC_SESSION_DIALOG.account },
  { field: 'partition', hint: HPC_SESSION_DIALOG.partitionHint, lines: false, title: HPC_SESSION_DIALOG.partition },
  {
    field: 'environmentSetup',
    hint: HPC_SESSION_DIALOG.environmentSetupHint,
    lines: true,
    title: HPC_SESSION_DIALOG.environmentSetup
  }
]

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

/** The one-line dialog: the session accepted last time in this working directory, with Use and Edit. */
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
    <div className="grid gap-4" data-testid="athena-hpc-session-same">
      <DialogHeader>
        <DialogTitle>{HPC_SESSION_DIALOG.title}</DialogTitle>
        <DialogDescription>{HPC_SESSION_DIALOG.sameIntro}</DialogDescription>
      </DialogHeader>
      <p className="text-sm break-words" data-testid="athena-hpc-session-summary">
        <span className="font-medium">{HPC_SESSION_DIALOG.sameAsLast}:</span> {hpcSessionSummary(request.values)}
      </p>
      {failed ? (
        <p className="text-xs text-destructive" data-testid="athena-hpc-session-error" role="alert">
          {HPC_SESSION_DIALOG.failed}
        </p>
      ) : null}
      {waiting > 0 ? (
        <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-session-more">
          {HPC_SESSION_DIALOG.more(waiting)}
        </p>
      ) : null}
      <DialogFooter>
        <Button disabled={busy} onClick={onEdit} type="button" variant="ghost">
          {HPC_SESSION_DIALOG.edit}
        </Button>
        <Button disabled={busy} onClick={() => void use()} type="button">
          {HPC_SESSION_DIALOG.use}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** One request: the one line when it is the same as last time, until the user asks for the fields. */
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
      setProblems(checked.problems)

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
      setProblems(result.problems)
    }
  }

  return (
    <form
      className="grid gap-4"
      data-testid="athena-hpc-session-form"
      noValidate
      onSubmit={event => void submit(event)}
    >
      <DialogHeader>
        <DialogTitle>{HPC_SESSION_DIALOG.title}</DialogTitle>
        <DialogDescription>{HPC_SESSION_DIALOG.intro}</DialogDescription>
      </DialogHeader>
      {FIELDS.map(({ field, hint, lines, title }) => {
        const problem = problems[field] && HPC_SESSION_PROBLEMS[field][problems[field]]
        const Field = lines ? Textarea : Input

        return (
          <label className="grid gap-1 text-xs text-(--ui-text-secondary)" key={field}>
            {title}
            <Field
              aria-invalid={problem ? true : undefined}
              autoComplete="off"
              className={lines ? 'font-mono' : undefined}
              disabled={busy}
              name={`athena-hpc-session-${field}`}
              onChange={event => change(field, event.target.value)}
              spellCheck={false}
              value={values[field]}
            />
            {problem ? (
              <span className="text-destructive" data-testid={`athena-hpc-session-problem-${field}`} role="alert">
                {problem}
              </span>
            ) : (
              <span className="text-(--ui-text-tertiary)">{hint}</span>
            )}
          </label>
        )
      })}
      {failed ? (
        <p className="text-xs text-destructive" data-testid="athena-hpc-session-error" role="alert">
          {HPC_SESSION_DIALOG.failed}
        </p>
      ) : null}
      {waiting > 0 ? (
        <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-session-more">
          {HPC_SESSION_DIALOG.more(waiting)}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={busy}
          onClick={() => void answerHpcSession({ action: 'cancel', id: request.id })}
          type="button"
          variant="ghost"
        >
          {HPC_SESSION_DIALOG.cancel}
        </Button>
        <Button disabled={busy} type="submit">
          {HPC_SESSION_DIALOG.accept}
        </Button>
      </DialogFooter>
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
          className="max-w-lg"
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
