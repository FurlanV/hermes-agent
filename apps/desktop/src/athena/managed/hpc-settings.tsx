/**
 * Settings › HPC cluster (F19 slices 13, 14, 15, 22, 23, 30, 36, 45, 46 and 48): where a user says who they are on the
 * cluster and where Athena works there, and tests the connection. It is a Settings page of its own
 * (hpc-settings-page.tsx).
 *
 * - How it reads (slice 46): at the top, under the title, the note that what the agent reads goes to the model, so
 *   the user should use a local model (slice 48: the agent reads anywhere the user's account may). Then a strip with
 *   the state of the connection (not set up, not signed in, signed in as a user, paused: only what main's state
 *   says), the login host, and "Test connection". Then the fields in two panels, "Account" and "Folders", each field
 *   with its label above it, a problem directly under it, the hint below, an example while it is empty, and
 *   "Optional" as a tag (hpc-field.tsx). "Save" and "Delete settings" are under the fields they are about. Then
 *   "Access": the pause, the trash and Athena's jobs, which take effect at once.
 * - The fields: the HPC user name and the project folder (both needed), a default Slurm account and partition
 *   (optional), and more write folders for the agent, one per line (optional, slice 22). The project folder is
 *   proposed from the user name until the user edits it. The write folders are proposed in each new session, where
 *   the user accepts them. There are no read folders (slice 48): the cluster controls what the account may read.
 * - "Athena jobs" (slice 30): how many jobs Athena submitted are in the user's queue, and "Cancel all Athena jobs",
 *   which asks once more. Main counts and cancels them, never another of the user's jobs; it says that jobs a
 *   workflow run submitted itself are not covered.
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
import { type FormEvent, type ReactNode, useEffect, useState } from 'react'

import { ListRow, Pill, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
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
  hpcClusterJobs,
  type HpcClusterState,
  type HpcClusterTest,
  hpcClusterTrash,
  pauseHpcCluster,
  saveHpcCluster,
  signOutHpcCluster,
  testHpcCluster
} from './hpc-cluster'
import { HpcCallout, HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'

export const HPC_SETTINGS = {
  account: 'Default account',
  cancelJobs: 'Cancel all Athena jobs',
  cancelJobsConfirm: (count: number) => `Cancel ${count === 1 ? 'the job' : `${count} jobs`}`,
  cancelJobsKeep: 'Keep them',
  jobs: 'Athena jobs',
  jobsCancelled: (cancelled: number, left: number) =>
    `Cancelled ${cancelled === 1 ? '1 job' : `${cancelled} jobs`}.` +
    (left > 0 ? ` ${left === 1 ? '1 job is' : `${left} jobs are`} still in the queue.` : ''),
  jobsCount: (count: number) =>
    count === 0
      ? 'No job Athena submitted is in your queue.'
      : `${count === 1 ? '1 job' : `${count} jobs`} Athena submitted ${count === 1 ? 'is' : 'are'} in your queue.`,
  jobsFailed: 'Athena could not read your queue on the cluster. Try again.',
  jobsHint:
    'Cancels every job Athena submitted for you that is still waiting or running, from every chat, and none of your other jobs. Jobs that a Snakemake or Nextflow run submitted itself are not covered: stop the run, then cancel them on the cluster.',
  jobsSignIn: 'Test the connection to see your jobs.',
  accountHint: 'The Slurm account your jobs are charged to.',
  delete: 'Delete settings',
  emptyTrash: 'Empty trash',
  emptyTrashCancel: 'Keep',
  emptyTrashConfirm: 'Delete for good',
  failed: 'Athena could not save the settings. Try again.',
  folderList: 'One folder per line',
  forget: 'Forget',
  forgetHint:
    'Your password is saved on this computer. Forget removes it and signs you out, of local models too; Athena asks for it again at the next sign-in.',
  groupAccess: 'Access',
  groupAccount: 'Account',
  groupFolders: 'Folders',
  host: (host: string) => `Athena connects to ${host}.`,
  intro:
    'Athena can work on the HPC cluster for you, from this computer and with your own HPC account. Say who you are there and where Athena should work.',
  limits: [
    'Your password never reaches the model. Only Athena on this computer signs in to the cluster.',
    'On the cluster the agent is you. It can never do more than your own account can.',
    'The file tool reads anywhere your own account can. It writes and deletes only inside the folders of the session you accept, and what it deletes goes to the trash.',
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
  partitionHint: 'The Slurm partition your jobs go to.',
  passwordSaved: 'Password saved on this computer',
  projectFolder: 'Project folder',
  projectFolderHint: 'Where Athena works on the cluster: the full path of a folder of your own.',
  readWarning: 'What the agent reads goes to the model. Ensure you are using a local model.',
  save: 'Save',
  saved: 'Saved.',
  signOut: 'Sign out',
  signOutHint: 'Signing out forgets your password and disconnects local models too.',
  signedIn: 'Signed in to the cluster',
  signedInAs: (username: string) => ` as ${username}.`,
  statusConnected: 'Connected',
  statusNotSaved: 'Not set up',
  statusNotSavedHint: 'Enter your HPC username and project folder, then save.',
  statusNotSignedIn: 'Not signed in',
  statusNotSignedInHint: 'Test the connection to sign in.',
  statusPaused: 'Paused',
  statusPausedHint: 'The agent cannot use the cluster until you turn the pause off.',
  test: 'Test connection',
  testFailed: 'Athena could not run the test. Try again.',
  testUnsaved: 'Save your changes to test them.',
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
    'Folders the agent may also write and delete files in, beside the working directory and your /scratch folder.'
} as const

/** What a field shows while it is empty: a value the form's own rules take (`checkHpcSettings`). */
export const HPC_SETTINGS_EXAMPLES: Readonly<Record<'account' | 'partition' | 'projectFolder' | 'username', string>> = {
  account: 'mylab',
  partition: 'gpu',
  projectFolder: defaultProjectFolder('jdoe'),
  username: 'jdoe'
}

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
  writeFolders: FOLDER_LIST_PROBLEMS,
  username: { invalid: 'That is not an HPC username.', required: 'Enter your HPC username.' }
}

type Values = Record<HpcSettingsField, string>

const FIELDS: readonly HpcSettingsField[] = ['username', 'projectFolder', 'account', 'partition', 'writeFolders']

interface Note {
  failed: boolean
  text: string
}

/**
 * The strip at the top: the state of the connection in a word and a sentence, the login host, and what the last test
 * said, with "Test connection" beside it. Under it, while main is signed in or a password is saved on this computer,
 * the sign-out. It says only what main's state says.
 */
function HpcStatusStrip({
  outcome,
  state,
  test,
  testHint
}: {
  outcome: HpcClusterTest['outcome']
  state: HpcClusterState
  test: ReactNode
  testHint: null | string
}) {
  const passwordSaved = state.passwordSaving?.saved === true
  const paused = state.paused === true

  const [tone, word, sentence] = paused
    ? (['warn', HPC_SETTINGS.statusPaused, HPC_SETTINGS.statusPausedHint] as const)
    : state.signedIn
      ? (['success', HPC_SETTINGS.statusConnected, null] as const)
      : state.saved
        ? (['muted', HPC_SETTINGS.statusNotSignedIn, HPC_SETTINGS.statusNotSignedInHint] as const)
        : (['muted', HPC_SETTINGS.statusNotSaved, HPC_SETTINGS.statusNotSavedHint] as const)

  return (
    <div
      className="@container grid gap-3 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quinary) p-4"
      data-testid="athena-hpc-status"
    >
      <div className="grid gap-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-start">
        <div className="grid min-w-0 gap-1">
          <p
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--conversation-text-font-size)] text-foreground"
            data-athena-hpc-status={paused ? 'paused' : state.signedIn ? 'connected' : state.saved ? 'saved' : 'empty'}
            data-testid="athena-hpc-status-line"
            role="status"
          >
            <Pill tone={tone}>{word}</Pill>
            <span className="min-w-0">
              {sentence}
              {sentence && state.signedIn ? ' ' : null}
              {state.signedIn ? (
                <>
                  <span data-testid="athena-hpc-signed-in">{HPC_SETTINGS.signedIn}</span>
                  {state.settings.username ? HPC_SETTINGS.signedInAs(state.settings.username) : '.'}
                </>
              ) : null}
            </span>
          </p>
          <p className="text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
            {HPC_SETTINGS.host(state.host)}
          </p>
        </div>
        <div className="grid justify-items-start gap-1 @lg:justify-items-end">
          {test}
          {testHint ? (
            <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">{testHint}</p>
          ) : null}
        </div>
      </div>
      {outcome ? (
        <p
          className={outcome === 'passed' ? 'text-xs text-foreground' : 'text-xs text-destructive'}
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
        <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) pt-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-center">
          <p className="max-w-prose text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
            {passwordSaved ? (
              <>
                <span className="font-medium text-foreground">{HPC_SETTINGS.passwordSaved}.</span>{' '}
                <span data-testid="athena-hpc-password-saved">{HPC_SETTINGS.forgetHint}</span>
              </>
            ) : (
              HPC_SETTINGS.signOutHint
            )}
          </p>
          <Button
            className="justify-self-start @lg:justify-self-end"
            onClick={() => void signOutHpcCluster()}
            size="sm"
            type="button"
            variant="outline"
          >
            {passwordSaved ? HPC_SETTINGS.forget : HPC_SETTINGS.signOut}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function HpcSettingsForm({
  note,
  onNote,
  outcome,
  state
}: {
  note: Note | null
  onNote: (note: Note | null) => void
  outcome: HpcClusterTest['outcome']
  state: HpcClusterState
}) {
  const { settings } = state

  const [values, setValues] = useState<Values>(() => {
    const username = settings.username ?? ''

    return {
      account: settings.account ?? '',
      partition: settings.partition ?? '',
      projectFolder: settings.projectFolder ?? (username ? defaultProjectFolder(username) : ''),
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
  const unsaved = FIELDS.some(field => values[field].trim() !== (settings[field] ?? ''))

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

  // What every field shares: its value, what is wrong with it, and where its problem is found by the tests.
  const field = (name: HpcSettingsField) => {
    const problem = problems[name] && HPC_SETTINGS_PROBLEMS[name][problems[name]]

    return {
      disabled: busy,
      name: `athena-hpc-setting-${name}`,
      onChange: (value: string) => change(name, value),
      problem,
      problemTestId: `athena-hpc-problem-${name}`,
      value: values[name]
    }
  }

  return (
    <form className="grid gap-5" data-testid="athena-hpc-form" noValidate onSubmit={event => void submit(event)}>
      <HpcStatusStrip
        outcome={outcome}
        state={state}
        test={
          <Button
            disabled={busy || testing || !state.saved || unsaved}
            onClick={() => void testHpcCluster()}
            size="sm"
            type="button"
            variant="outline"
          >
            {testing ? HPC_SETTINGS.testing : HPC_SETTINGS.test}
          </Button>
        }
        testHint={state.saved && unsaved ? HPC_SETTINGS.testUnsaved : null}
      />
      <HpcFieldGroup data-testid="athena-hpc-group-account" title={HPC_SETTINGS.groupAccount}>
        <HpcField
          {...field('username')}
          hint={HPC_SETTINGS.usernameHint}
          label={HPC_SETTINGS.username}
          placeholder={HPC_SETTINGS_EXAMPLES.username}
          required
          width="name"
        />
        <HpcFieldRow>
          <HpcField
            {...field('account')}
            hint={HPC_SETTINGS.accountHint}
            label={HPC_SETTINGS.account}
            optional
            placeholder={HPC_SETTINGS_EXAMPLES.account}
            width="name"
          />
          <HpcField
            {...field('partition')}
            hint={HPC_SETTINGS.partitionHint}
            label={HPC_SETTINGS.partition}
            optional
            placeholder={HPC_SETTINGS_EXAMPLES.partition}
            width="name"
          />
        </HpcFieldRow>
      </HpcFieldGroup>
      <HpcFieldGroup data-testid="athena-hpc-group-folders" title={HPC_SETTINGS.groupFolders}>
        <HpcField
          {...field('projectFolder')}
          hint={HPC_SETTINGS.projectFolderHint}
          label={HPC_SETTINGS.projectFolder}
          mono
          placeholder={HPC_SETTINGS_EXAMPLES.projectFolder}
          required
        />
        <HpcField
          {...field('writeFolders')}
          hint={HPC_SETTINGS.writeFoldersHint}
          label={HPC_SETTINGS.writeFolders}
          lines
          mono
          optional
          placeholder={HPC_SETTINGS.folderList}
        />
      </HpcFieldGroup>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} size="sm" type="submit">
          {HPC_SETTINGS.save}
        </Button>
        {state.saved ? (
          <Button disabled={busy} onClick={() => void remove()} size="sm" type="button" variant="outline">
            {HPC_SETTINGS.delete}
          </Button>
        ) : null}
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
      className="border-t border-(--ui-stroke-tertiary)"
      description={HPC_SETTINGS.trashHint}
      title={HPC_SETTINGS.trash}
    />
  )
}

/**
 * "Cancel all Athena jobs" (slice 30): how many jobs Athena submitted are in the user's queue, and a button that
 * asks once more before main cancels them. Main counts and cancels; with no sign-in the row says so.
 */
function HpcJobsRow({ signedIn }: { signedIn: boolean }) {
  const [count, setCount] = useState<'failed' | 'unknown' | number>('unknown')
  const [cancelled, setCancelled] = useState<null | number>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const ask = async (action: 'cancel' | 'count') => {
    setBusy(true)
    const result = await hpcClusterJobs(action)
    setBusy(false)
    setConfirming(false)
    setCount(result?.ok ? result.count : result && result.failure !== 'failed' ? 'unknown' : 'failed')
    setCancelled(result?.ok && action === 'cancel' ? result.cancelled : null)
  }

  useEffect(() => {
    if (signedIn) {
      void ask('count')
    } else {
      setCount('unknown')
      setCancelled(null)
      setConfirming(false)
    }
  }, [signedIn])

  const said =
    count === 'failed'
      ? HPC_SETTINGS.jobsFailed
      : count === 'unknown'
        ? signedIn
          ? null
          : HPC_SETTINGS.jobsSignIn
        : cancelled !== null
          ? HPC_SETTINGS.jobsCancelled(cancelled, count)
          : HPC_SETTINGS.jobsCount(count)

  return (
    <ListRow
      action={
        confirming && typeof count === 'number' ? (
          <span className="flex items-center gap-2">
            <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" type="button" variant="ghost">
              {HPC_SETTINGS.cancelJobsKeep}
            </Button>
            <Button
              data-testid="athena-hpc-jobs-confirm"
              disabled={busy}
              onClick={() => void ask('cancel')}
              size="sm"
              type="button"
              variant="destructive"
            >
              {HPC_SETTINGS.cancelJobsConfirm(count)}
            </Button>
          </span>
        ) : (
          <Button
            data-testid="athena-hpc-jobs-cancel"
            disabled={busy || !signedIn || typeof count !== 'number' || count === 0}
            onClick={() => setConfirming(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {HPC_SETTINGS.cancelJobs}
          </Button>
        )
      }
      below={
        said ? (
          <p
            className={count === 'failed' ? 'mt-1 text-xs text-destructive' : 'mt-1 text-xs text-muted-foreground'}
            data-testid="athena-hpc-jobs-count"
            role={count === 'failed' ? 'alert' : 'status'}
          >
            {said}
          </p>
        ) : null
      }
      className="border-t border-(--ui-stroke-tertiary)"
      description={HPC_SETTINGS.jobsHint}
      title={HPC_SETTINGS.jobs}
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

  const paused = state.paused === true

  const pause = async (next: boolean) => {
    setPauseFailed(false)
    setPauseFailed(!(await pauseHpcCluster(next)))
  }

  return (
    <section className="grid max-w-[56rem] gap-5" data-testid="athena-hpc-settings">
      <div>
        <SectionHeading icon={Terminal} page title={HPC_SETTINGS.title} />
        <p className="max-w-prose text-xs text-muted-foreground">{HPC_SETTINGS.intro}</p>
      </div>
      <HpcCallout data-testid="athena-hpc-read-warning">{HPC_SETTINGS.readWarning}</HpcCallout>
      {/* What main holds changed under the form (a save, a delete, a sign-in elsewhere): start from it again. */}
      <HpcSettingsForm
        key={JSON.stringify([state.saved, state.settings])}
        note={note}
        onNote={setNote}
        outcome={outcome}
        state={state}
      />
      <HpcFieldGroup className="gap-0 py-1" data-testid="athena-hpc-group-access" title={HPC_SETTINGS.groupAccess}>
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
        {state.saved ? <HpcJobsRow signedIn={state.signedIn} /> : null}
      </HpcFieldGroup>
      <div className="text-xs text-muted-foreground" data-testid="athena-hpc-limits">
        <p className="font-medium text-foreground">{HPC_SETTINGS.limitsTitle}</p>
        <ul className="mt-1 max-w-prose list-disc pl-4">
          {HPC_SETTINGS.limits.map(line => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}
