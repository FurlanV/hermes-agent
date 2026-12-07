/**
 * Settings › HPC cluster (F19 slices 13, 14, 15, 22, 23, 36 and 45): where a user says who they are on the cluster and
 * where Athena works there, and tests the connection. It is a Settings page of its own (hpc-settings-page.tsx).
 *
 * - The fields: the HPC user name and the project folder (both needed), a default Slurm account and partition
 *   (optional), and more write and read folders for the agent, one per line (optional, slice 22). The project
 *   folder is proposed from the user name until the user edits it. The folders are proposed in each new session,
 *   where the user accepts them; the read folders say that what the agent reads goes to the model.
 * - "Trash" (slice 23): the size of the trash of the agent's deletes on the cluster, and "Empty trash", which asks
 *   once more before main removes it for good.
 * - Electron main saves them (`saveHpcCluster`) and is the authority on what may be saved; the form checks with the
 *   same rules (electron/athena/hpc-cluster-types.ts) so a mistake is named before Save. No password is asked here.
 * - The settings can be changed or deleted at any time.
 * - "Test connection" (slice 14) tests what is saved: main signs in and says the first thing that is wrong, in
 *   words (`HPC_TEST_FAILURES`). When main has nothing to sign in with, the sign-in dialog asks for the password
 *   (local-models-dialog.tsx). While signed in, "Sign out" signs out of the HPC as a whole, local models too.
 * - While a password is saved on this computer (slice 15: ticked in the sign-in dialog), the form says so and the
 *   button is "Forget": the same sign-out, which also removes the saved password. It is there whether or not
 *   anything signed in since the app started.
 * - "Pause cluster access" (slice 36): one switch that stops the agent's cluster access at once. Main does the
 *   stopping and keeps the switch over a restart; the row says what the pause leaves alone.
 * - The section says what Athena enforces on the cluster and what it does not.
 *
 * Nothing shows while feature row F19 is off, or in a stock build.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useState } from 'react'

import { ListRow, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Terminal } from '@/lib/icons'

import { hpcUsername } from '../../../electron/athena/hpc-bridge-types'
import {
  checkHpcSettings,
  defaultProjectFolder,
  HPC_CLUSTER_SETTINGS_ENTRY,
  HPC_TEST_FAILURES,
  HPC_TEST_PASSED,
  type HpcSettingsField,
  type HpcSettingsProblem,
  type HpcSettingsProblems
} from '../../../electron/athena/hpc-cluster-types'

import { useFeatureEntry } from './features'
import {
  $hpcCluster,
  $hpcClusterOn,
  $hpcClusterTest,
  connectHpcCluster,
  deleteHpcCluster,
  type HpcClusterState,
  hpcClusterTrash,
  pauseHpcCluster,
  saveHpcCluster,
  signOutHpcCluster,
  testHpcCluster
} from './hpc-cluster'

export const HPC_SETTINGS = {
  account: 'Default account',
  accountHint: 'Optional. The Slurm account your jobs are charged to.',
  delete: 'Delete',
  emptyTrash: 'Empty trash',
  emptyTrashCancel: 'Keep',
  emptyTrashConfirm: 'Delete for good',
  failed: 'Athena could not save the settings. Try again.',
  forget: 'Forget',
  forgetHint:
    'Your password is saved on this computer. Forget removes it and signs you out, of local models too; Athena asks for it again at the next sign-in.',
  host: (host: string) => `Athena connects to ${host}.`,
  intro:
    'Athena can work on the HPC cluster for you, from this computer and with your own HPC account. Say who you are there and where Athena should work.',
  limits: [
    'Your password never reaches the model. Only Athena on this computer signs in to the cluster.',
    'On the cluster the agent is you. It can never do more than your own account can.',
    'The file tool reads and writes only inside the folders of the session you accept, and what it deletes goes to the trash.',
    'Commands the agent runs in the shell are not held to those folders. Athena checks commands before they run, to stop mistakes. The checks are not a sandbox: they do not catch everything.'
  ],
  limitsTitle: 'What Athena enforces on the cluster, and what it does not',
  partition: 'Default partition',
  pause: 'Pause cluster access',
  pauseFailed: 'Athena could not change this. Try again.',
  pauseHint:
    'Stops the agent from using the cluster at once and cuts off a command it is running. Jobs already on the cluster keep running, you stay signed in, and local models keep working.',
  pausedHint:
    'Cluster access is paused: the agent cannot use the cluster until you turn this off. Jobs already on the cluster keep running, you stay signed in, and local models keep working. Test connection still works.',
  partitionHint: 'Optional. The Slurm partition your jobs go to.',
  passwordSaved: 'Password saved on this computer',
  projectFolder: 'Project folder',
  projectFolderHint: 'Where Athena works on the cluster: the full path of a folder of your own.',
  readFolders: 'More read folders',
  readFoldersHint:
    'Optional, one per line. Folders the agent may also read files in, such as lab data. What the agent reads goes to the model and may be captured, so add a folder with patient data only if that is allowed.',
  save: 'Save',
  saved: 'Saved.',
  signOut: 'Sign out',
  signOutHint: 'Signing out forgets your password and disconnects local models too.',
  signedIn: 'Signed in to the cluster',
  test: 'Test connection',
  testFailed: 'Athena could not run the test. Try again.',
  testing: 'Testing…',
  title: 'HPC cluster',
  trash: 'Trash',
  trashEmpty: 'The trash is empty.',
  trashFailed: 'Athena could not look at the trash. Try again.',
  trashHint:
    'Files the agent deletes on the cluster go to a trash folder (.athena/trash) and can be restored. They count against your quota until you empty the trash.',
  trashSignIn: 'Test the connection to see the trash.',
  trashSize: (kilobytes: number) => `The trash holds ${hpcTrashSize(kilobytes)}.`,
  username: 'HPC username',
  usernameHint: 'The name you sign in to the cluster with. Local models use the same one.',
  writeFolders: 'More write folders',
  writeFoldersHint:
    'Optional, one per line. Folders the agent may also write and delete files in, beside the working directory and your /scratch folder.'
} as const

/** A size on the cluster in plain words, from kilobytes. */
export function hpcTrashSize(kilobytes: number): string {
  if (kilobytes < 1024) {
    return `${kilobytes} KB`
  }

  const megabytes = kilobytes / 1024

  return megabytes < 1024 ? `${Math.round(megabytes)} MB` : `${(megabytes / 1024).toFixed(1)} GB`
}

/** What the form says of a list of folders main would refuse. */
const FOLDER_LIST_PROBLEMS: Partial<Record<HpcSettingsProblem, string>> = {
  denied_path: 'Your administrator does not allow Athena in one of these folders. Take it out.',
  invalid: 'One of these is not a folder path Athena can use.',
  not_absolute: 'Enter full paths, each starting with /.',
  root: 'A folder cannot be /.',
  shared_parent: 'One of these folders is shared with other people. Choose a folder inside it.',
  too_many: 'That is too many folders. Enter at most 16.'
}

/** What the form says about a value main would refuse. */
export const HPC_SETTINGS_PROBLEMS: Readonly<Record<HpcSettingsField, Partial<Record<HpcSettingsProblem, string>>>> = {
  account: { invalid: 'That is not a Slurm account name.' },
  partition: { invalid: 'That is not a Slurm partition name.' },
  projectFolder: {
    denied_path: 'Your administrator does not allow Athena in that folder. Choose another one.',
    invalid: 'That is not a folder path Athena can use.',
    not_absolute: 'Enter the full path, starting with /.',
    required: 'Enter your project folder.',
    root: 'The project folder cannot be /.',
    shared_parent: 'That folder is shared with other people. Choose a folder of your own inside it.'
  },
  readFolders: FOLDER_LIST_PROBLEMS,
  writeFolders: FOLDER_LIST_PROBLEMS,
  username: { invalid: 'That is not an HPC username.', required: 'Enter your HPC username.' }
}

const FIELDS: readonly { field: HpcSettingsField; hint: string; lines?: true; title: string }[] = [
  { field: 'username', hint: HPC_SETTINGS.usernameHint, title: HPC_SETTINGS.username },
  { field: 'projectFolder', hint: HPC_SETTINGS.projectFolderHint, title: HPC_SETTINGS.projectFolder },
  { field: 'account', hint: HPC_SETTINGS.accountHint, title: HPC_SETTINGS.account },
  { field: 'partition', hint: HPC_SETTINGS.partitionHint, title: HPC_SETTINGS.partition },
  { field: 'writeFolders', hint: HPC_SETTINGS.writeFoldersHint, lines: true, title: HPC_SETTINGS.writeFolders },
  { field: 'readFolders', hint: HPC_SETTINGS.readFoldersHint, lines: true, title: HPC_SETTINGS.readFolders }
]

type Values = Record<HpcSettingsField, string>

interface Note {
  failed: boolean
  text: string
}

function HpcSettingsForm({
  note,
  onNote,
  state
}: {
  note: Note | null
  onNote: (note: Note | null) => void
  state: HpcClusterState
}) {
  const { settings } = state

  const [values, setValues] = useState<Values>(() => {
    const username = settings.username ?? ''

    return {
      account: settings.account ?? '',
      partition: settings.partition ?? '',
      projectFolder: settings.projectFolder ?? (username ? defaultProjectFolder(username) : ''),
      readFolders: settings.readFolders ?? '',
      username,
      writeFolders: settings.writeFolders ?? ''
    }
  })

  // The folder follows the user name until the user types one of their own (or one was saved).
  const [folderEdited, setFolderEdited] = useState(settings.projectFolder !== null)
  const [problems, setProblems] = useState<HpcSettingsProblems>({})
  const [busy, setBusy] = useState(false)
  const testing = useStore($hpcClusterTest).running
  // The test is of what is saved, so there is none to run while the form says something else.
  const unsaved = FIELDS.some(({ field }) => values[field].trim() !== (settings[field] ?? ''))

  const change = (field: HpcSettingsField, value: string) => {
    onNote(null)
    setProblems(current => ({ ...current, [field]: undefined }))

    if (field === 'projectFolder') {
      setFolderEdited(true)
    }

    setValues(current => {
      const next = { ...current, [field]: value }

      if (field === 'username' && !folderEdited) {
        const username = hpcUsername(value)
        next.projectFolder = username ? defaultProjectFolder(username) : ''
      }

      return next
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const checked = checkHpcSettings(values)

    if ('problems' in checked) {
      setProblems(checked.problems)

      return
    }

    setBusy(true)
    const result = await saveHpcCluster(values)
    setBusy(false)

    if (result && !result.ok) {
      setProblems(result.problems)

      return
    }

    onNote(result ? { failed: false, text: HPC_SETTINGS.saved } : { failed: true, text: HPC_SETTINGS.failed })
  }

  async function remove() {
    setBusy(true)
    const done = await deleteHpcCluster()
    setBusy(false)

    onNote(done ? null : { failed: true, text: HPC_SETTINGS.failed })
  }

  return (
    <form data-testid="athena-hpc-form" noValidate onSubmit={event => void submit(event)}>
      <div className="grid gap-1">
        {FIELDS.map(({ field, hint, lines, title }) => {
          const problem = problems[field] && HPC_SETTINGS_PROBLEMS[field][problems[field]]
          const Field = lines ? Textarea : Input

          return (
            <ListRow
              action={
                <Field
                  aria-invalid={problem ? true : undefined}
                  aria-label={title}
                  autoComplete="off"
                  disabled={busy}
                  name={`athena-hpc-setting-${field}`}
                  onChange={event => change(field, event.target.value)}
                  spellCheck={false}
                  value={values[field]}
                />
              }
              below={
                problem ? (
                  <p className="mt-1 text-xs text-destructive" data-testid={`athena-hpc-problem-${field}`} role="alert">
                    {problem}
                  </p>
                ) : null
              }
              description={hint}
              key={field}
              title={title}
            />
          )
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button disabled={busy} size="sm" type="submit">
          {HPC_SETTINGS.save}
        </Button>
        {state.saved ? (
          <Button disabled={busy} onClick={() => void remove()} size="sm" type="button" variant="outline">
            {HPC_SETTINGS.delete}
          </Button>
        ) : null}
        <Button
          disabled={busy || testing || !state.saved || unsaved}
          onClick={() => void testHpcCluster()}
          size="sm"
          type="button"
          variant="outline"
        >
          {testing ? HPC_SETTINGS.testing : HPC_SETTINGS.test}
        </Button>
        {note ? (
          <span
            className={note.failed ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            data-testid="athena-hpc-note"
            role={note.failed ? 'alert' : 'status'}
          >
            {note.text}
          </span>
        ) : null}
      </div>
    </form>
  )
}

/**
 * The trash of the agent's deletes on the cluster (slice 23): its size, and "Empty trash", which asks once more
 * before main removes it for good. The size is asked when the row shows and main is signed in.
 */
function HpcTrashRow({ signedIn }: { signedIn: boolean }) {
  const [size, setSize] = useState<'failed' | 'unknown' | number>('unknown')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const ask = async (action: 'empty' | 'size') => {
    setBusy(true)
    const result = await hpcClusterTrash(action)
    setBusy(false)
    setConfirming(false)
    setSize(result?.ok ? result.kilobytes : result && result.failure !== 'failed' ? 'unknown' : 'failed')
  }

  useEffect(() => {
    if (signedIn) {
      void ask('size')
    } else {
      setSize('unknown')
      setConfirming(false)
    }
  }, [signedIn])

  const said =
    size === 'failed'
      ? HPC_SETTINGS.trashFailed
      : size === 'unknown'
        ? signedIn
          ? null
          : HPC_SETTINGS.trashSignIn
        : size === 0
          ? HPC_SETTINGS.trashEmpty
          : HPC_SETTINGS.trashSize(size)

  return (
    <ListRow
      action={
        confirming ? (
          <span className="flex items-center gap-2">
            <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" type="button" variant="ghost">
              {HPC_SETTINGS.emptyTrashCancel}
            </Button>
            <Button
              data-testid="athena-hpc-trash-confirm"
              disabled={busy}
              onClick={() => void ask('empty')}
              size="sm"
              type="button"
              variant="destructive"
            >
              {HPC_SETTINGS.emptyTrashConfirm}
            </Button>
          </span>
        ) : (
          <Button
            data-testid="athena-hpc-trash-empty"
            disabled={busy || !signedIn || size === 0}
            onClick={() => setConfirming(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {HPC_SETTINGS.emptyTrash}
          </Button>
        )
      }
      below={
        said ? (
          <p
            className={size === 'failed' ? 'mt-1 text-xs text-destructive' : 'mt-1 text-xs text-muted-foreground'}
            data-testid="athena-hpc-trash-size"
            role={size === 'failed' ? 'alert' : 'status'}
          >
            {said}
          </p>
        ) : null
      }
      description={HPC_SETTINGS.trashHint}
      title={HPC_SETTINGS.trash}
    />
  )
}

/** Settings › HPC cluster: the settings. Renders nothing while row F19 is off, or in a stock build. */
export function AthenaHpcSettings() {
  const on = useStore($hpcClusterOn)
  const listed = useFeatureEntry(HPC_CLUSTER_SETTINGS_ENTRY)
  const state = useStore($hpcCluster)
  const { outcome } = useStore($hpcClusterTest)
  // Kept here: the form starts again from what main holds after each save.
  const [note, setNote] = useState<Note | null>(null)
  const [pauseFailed, setPauseFailed] = useState(false)

  useEffect(() => connectHpcCluster(), [])

  if (!on || !listed || !state) {
    return null
  }

  const passwordSaved = state.passwordSaving?.saved === true
  const paused = state.paused === true

  const pause = async (next: boolean) => {
    setPauseFailed(false)
    setPauseFailed(!(await pauseHpcCluster(next)))
  }

  return (
    <section data-testid="athena-hpc-settings">
      <SectionHeading icon={Terminal} page title={HPC_SETTINGS.title} />
      <p className="mb-3 text-xs text-muted-foreground">
        {HPC_SETTINGS.intro} {HPC_SETTINGS.host(state.host)}
      </p>
      {/* What main holds changed under the form (a save, a delete, a sign-in elsewhere): start from it again. */}
      <HpcSettingsForm key={JSON.stringify([state.saved, state.settings])} note={note} onNote={setNote} state={state} />
      {outcome ? (
        <p
          className={outcome === 'passed' ? 'mt-2 text-xs text-muted-foreground' : 'mt-2 text-xs text-destructive'}
          data-athena-hpc-test={outcome}
          data-testid="athena-hpc-test-result"
          role={outcome === 'passed' ? 'status' : 'alert'}
        >
          {outcome === 'passed'
            ? HPC_TEST_PASSED
            : outcome === 'error'
              ? HPC_SETTINGS.testFailed
              : HPC_TEST_FAILURES[outcome]}
        </p>
      ) : null}
      {state.signedIn || passwordSaved ? (
        <ListRow
          action={
            <Button onClick={() => void signOutHpcCluster()} size="sm" variant="outline">
              {passwordSaved ? HPC_SETTINGS.forget : HPC_SETTINGS.signOut}
            </Button>
          }
          description={
            passwordSaved ? (
              <span data-testid="athena-hpc-password-saved">{HPC_SETTINGS.forgetHint}</span>
            ) : (
              HPC_SETTINGS.signOutHint
            )
          }
          title={
            state.signedIn ? (
              <span data-testid="athena-hpc-signed-in">{HPC_SETTINGS.signedIn}</span>
            ) : (
              HPC_SETTINGS.passwordSaved
            )
          }
        />
      ) : null}
      <ListRow
        action={
          <Switch
            aria-label={HPC_SETTINGS.pause}
            checked={paused}
            data-testid="athena-hpc-pause"
            onCheckedChange={next => void pause(next)}
          />
        }
        below={
          pauseFailed ? (
            <p className="mt-1 text-xs text-destructive" data-testid="athena-hpc-pause-failed" role="alert">
              {HPC_SETTINGS.pauseFailed}
            </p>
          ) : null
        }
        description={
          <span data-athena-hpc-paused={paused ? 'yes' : 'no'} data-testid="athena-hpc-pause-hint">
            {paused ? HPC_SETTINGS.pausedHint : HPC_SETTINGS.pauseHint}
          </span>
        }
        title={HPC_SETTINGS.pause}
      />
      {state.saved ? <HpcTrashRow signedIn={state.signedIn} /> : null}
      <div className="mt-4 text-xs text-muted-foreground" data-testid="athena-hpc-limits">
        <p className="font-medium text-foreground">{HPC_SETTINGS.limitsTitle}</p>
        <ul className="mt-1 list-disc pl-4">
          {HPC_SETTINGS.limits.map(line => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}
