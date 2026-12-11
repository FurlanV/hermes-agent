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
 *   workflow run submitted itself are not covered. The row is `HpcAthenaJobsRow` (hpc-athena-jobs.tsx). While the
 *   HPC page is there (row F20), the row is in the page's Jobs section, and here one line leads to the page.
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
 * - With row F20 on (F20 slice 04) the strip is the one place in Settings for the connection to the HPC as a whole:
 *   "Connect", "Disconnect", the saved password with "Forget" and the remembered user name (`HpcStatusStrip`).
 *   Settings › Model › Local models then only links here.
 *
 * Nothing shows while feature row F19 is off, or in a stock build.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useState } from 'react'

import { ListRow, Pill, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Terminal } from '@/lib/icons'
import { requestRoute } from '@/store/recovery-requests'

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
import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'

import { useFeatureEntry } from './features'
import { HPC_ATHENA_JOBS, HpcAthenaJobsRow } from './hpc-athena-jobs'
import {
  $hpcCluster,
  $hpcClusterOn,
  $hpcClusterTest,
  connectHpcCluster,
  deleteHpcCluster,
  type HpcClusterState,
  type HpcClusterTest,
  hpcClusterTrash,
  pauseHpcCluster,
  saveHpcCluster,
  signOutHpcCluster,
  testHpcCluster
} from './hpc-cluster'
import { $hpcConnection, $hpcViewOn, connectToHpc, disconnectFromHpc, forgetHpcUser } from './hpc-connection'
import { HpcCallout, HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'
import { HpcModelNote, HpcReadSentence } from './hpc-model-line'
import { hpcStatusSentence } from './hpc-status-item'
import { HPC_TRASH, HpcEmptyTrash } from './hpc-trash'
import { $hpcBridge } from './local-models'
import { canDisconnect } from './local-models-status'

// Where it was before the HPC page shared it (hpc-trash.tsx).
export { hpcTrashSize } from './hpc-trash'

export const HPC_SETTINGS = {
  account: 'Default account',
  ...HPC_ATHENA_JOBS,
  ...HPC_TRASH,
  jobsOnPage: 'Your jobs, and "Cancel all Athena jobs", are on the HPC page.',
  openPage: 'Open HPC',
  trashOnPage: 'What is in the trash, and Restore, are on the HPC page.',
  accountHint: 'The Slurm account your jobs are charged to.',
  connect: 'Connect',
  delete: 'Delete settings',
  disconnect: 'Disconnect',
  disconnectHint: 'Disconnecting forgets your password and disconnects local models too.',
  failed: 'Athena could not save the settings. Try again.',
  folderList: 'One folder per line',
  forget: 'Forget',
  forgetHint:
    'Your password is saved on this computer. Forget removes it and signs you out, of local models too; Athena asks for it again at the next sign-in.',
  forgetUser: 'Forget user name',
  forgetUserHint: 'Filled in for you the next time you connect. Forgetting it also disconnects.',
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
  partitionHint: 'Leave empty unless the HPC team gave you one. The cluster chooses from what a job asks for.',
  passwordSaved: 'Password saved on this computer',
  projectFolder: 'Project folder',
  projectFolderHint: 'Where Athena works on the cluster: the full path of a folder of your own.',
  rememberedUser: 'Remembered HPC username',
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
  username: 'HPC username',
  usernameHint: 'The name you sign in to the cluster with. Local models use the same one.',
  writeFolders: 'More write folders',
  writeFoldersHint: 'Folders the agent may also write and delete files in, beside the working directory.'
} as const

/**
 * What a field shows while it is empty: a value the form's own rules take (`checkHpcSettings`). The partition has
 * none (F23): the cluster chooses one from what a job asks for, so the field is left empty unless the HPC team
 * gave the user one, and a made-up name would read as one to type.
 */
export const HPC_SETTINGS_EXAMPLES: Readonly<Record<'account' | 'projectFolder' | 'username', string>> = {
  account: 'mylab',
  projectFolder: defaultProjectFolder('jdoe'),
  username: 'jdoe'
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
 *
 * With row F20 on (`view`, F20 slice 04) the strip is the one place in Settings for the connection to the HPC as a
 * whole, local models included (hpc-connection.ts), and Settings › Model › Local models only links here:
 * - "Connect" beside "Test connection" while the HPC is not connected. It works before the cluster settings are
 *   saved, for a user who has only local models;
 * - one line with the state of that connection while the cluster's own line does not say it;
 * - the sign-out is "Disconnect" ("Forget" while a password is saved), and is also there while only the local
 *   models are connected;
 * - the user name the sign-in remembers, with "Forget user name", until the settings are saved (from then on it is
 *   the field below, and "Delete settings" forgets it).
 * With the row off the strip is as F19 built it.
 */
function HpcStatusStrip({
  outcome,
  state,
  test,
  testHint,
  view
}: {
  outcome: HpcClusterTest['outcome']
  state: HpcClusterState
  test: ReactNode
  testHint: null | string
  view: boolean
}) {
  const connection = useStore($hpcConnection)
  const bridgeNow = useStore($hpcBridge)
  // The local models' side counts only with row F20 on, and only while the role has local models.
  const bridge = view && connection.localModels ? bridgeNow : null
  const [busy, setBusy] = useState(false)
  const passwordSaved = state.passwordSaving?.saved === true || bridge?.passwordSaving?.saved === true
  const paused = state.paused === true
  const offerConnect = view && connection.shown && (connection.state === 'not_connected' || connection.state === 'lost')
  const offerSignOut = state.signedIn || passwordSaved || canDisconnect(bridge)
  const rememberedUser = !state.saved && bridge?.username ? bridge.username : null

  const run = async (action: () => Promise<void>) => {
    setBusy(true)

    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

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
          {view && connection.shown && connection.localModels && !state.signedIn ? (
            <p
              className="text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)"
              data-athena-hpc-state={connection.state}
              data-testid="athena-hpc-connection"
              role="status"
            >
              {hpcStatusSentence(connection)}
            </p>
          ) : null}
        </div>
        <div className="grid justify-items-start gap-1 @lg:justify-items-end">
          {offerConnect ? (
            <span className="flex flex-wrap items-center gap-2">
              <Button
                data-testid="athena-hpc-connect"
                disabled={bridge?.state === 'host_key_unknown'}
                onClick={() => connectToHpc()}
                size="sm"
                type="button"
              >
                {HPC_SETTINGS.connect}
              </Button>
              {test}
            </span>
          ) : (
            test
          )}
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
      {offerSignOut ? (
        <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) pt-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-center">
          <p className="max-w-prose text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
            {passwordSaved ? (
              <>
                <span className="font-medium text-foreground">{HPC_SETTINGS.passwordSaved}.</span>{' '}
                <span data-testid="athena-hpc-password-saved">{HPC_SETTINGS.forgetHint}</span>
              </>
            ) : view ? (
              HPC_SETTINGS.disconnectHint
            ) : (
              HPC_SETTINGS.signOutHint
            )}
          </p>
          <Button
            className="justify-self-start @lg:justify-self-end"
            data-testid="athena-hpc-sign-out"
            disabled={busy}
            // With row F20 on it is the HPC as a whole, local models included, whichever of the two is connected.
            onClick={() => void run(view ? disconnectFromHpc : signOutHpcCluster)}
            size="sm"
            type="button"
            variant="outline"
          >
            {passwordSaved ? HPC_SETTINGS.forget : view ? HPC_SETTINGS.disconnect : HPC_SETTINGS.signOut}
          </Button>
        </div>
      ) : null}
      {rememberedUser ? (
        <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) pt-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-center">
          <p className="max-w-prose text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
            <span className="font-medium text-foreground">{HPC_SETTINGS.rememberedUser}:</span>{' '}
            <span data-testid="athena-hpc-remembered-user">{rememberedUser}</span>
            {`. ${HPC_SETTINGS.forgetUserHint}`}
          </p>
          <Button
            className="justify-self-start @lg:justify-self-end"
            data-testid="athena-hpc-forget-user"
            disabled={busy}
            onClick={() => void run(forgetHpcUser)}
            size="sm"
            type="button"
            variant="outline"
          >
            {HPC_SETTINGS.forgetUser}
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
  state,
  view
}: {
  note: Note | null
  onNote: (note: Note | null) => void
  outcome: HpcClusterTest['outcome']
  state: HpcClusterState
  view: boolean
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
        view={view}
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
 * before main removes it for good (hpc-trash.tsx). The size is asked when the row shows and main is signed in.
 * With the HPC page (row F20, `pageOn`) the items are listed there, with Restore: the row says so and leads there.
 */
function HpcTrashRow({ pageOn, signedIn }: { pageOn: boolean; signedIn: boolean }) {
  const [size, setSize] = useState<'failed' | 'unknown' | number>('unknown')
  const [busy, setBusy] = useState(false)

  const said = (result: Awaited<ReturnType<typeof hpcClusterTrash>>) =>
    setSize(result?.ok ? result.kilobytes : result && result.failure !== 'failed' ? 'unknown' : 'failed')

  useEffect(() => {
    if (signedIn) {
      setBusy(true)
      void hpcClusterTrash('size').then(result => {
        setBusy(false)
        said(result)
      })
    } else {
      setSize('unknown')
    }
  }, [signedIn])

  const text =
    size === 'failed'
      ? HPC_SETTINGS.trashFailed
      : size === 'unknown'
        ? signedIn
          ? null
          : HPC_SETTINGS.trashSignIn
        : size === 0
          ? HPC_SETTINGS.trashEmpty
          : HPC_SETTINGS.trashSize(size)

  const empty = <HpcEmptyTrash disabled={busy || size === 0} onAnswer={said} signedIn={signedIn} />

  return (
    <ListRow
      action={
        pageOn ? (
          <span className="flex items-center gap-2">
            <Button
              data-testid="athena-hpc-trash-open-page"
              onClick={() => requestRoute(HPC_PAGE_ROUTE)}
              size="sm"
              type="button"
              variant="outline"
            >
              {HPC_SETTINGS.openPage}
            </Button>
            {empty}
          </span>
        ) : (
          empty
        )
      }
      below={
        text ? (
          <p
            className={size === 'failed' ? 'mt-1 text-xs text-destructive' : 'mt-1 text-xs text-muted-foreground'}
            data-testid="athena-hpc-trash-size"
            role={size === 'failed' ? 'alert' : 'status'}
          >
            {text}
          </p>
        ) : null
      }
      className="border-t border-(--ui-stroke-tertiary)"
      description={pageOn ? `${HPC_SETTINGS.trashHint} ${HPC_SETTINGS.trashOnPage}` : HPC_SETTINGS.trashHint}
      title={HPC_SETTINGS.trash}
    />
  )
}

/**
 * Where "Cancel all Athena jobs" went while the HPC page is there (F20 slice 07): one line, and the way to the page.
 */
function HpcJobsOnPageRow() {
  return (
    <ListRow
      action={
        <Button
          data-testid="athena-hpc-jobs-open-page"
          onClick={() => requestRoute(HPC_PAGE_ROUTE)}
          size="sm"
          type="button"
          variant="outline"
        >
          {HPC_SETTINGS.openPage}
        </Button>
      }
      className="border-t border-(--ui-stroke-tertiary)"
      description={HPC_SETTINGS.jobsOnPage}
      title={HPC_SETTINGS.jobs}
    />
  )
}

/** Settings › HPC cluster: the settings. Renders nothing while row F19 is off, or in a stock build. */
export function AthenaHpcSettings() {
  const on = useStore($hpcClusterOn)
  const listed = useFeatureEntry(HPC_CLUSTER_SETTINGS_ENTRY)
  const state = useStore($hpcCluster)
  // The HPC page is there: row F20 on (and row F19, which this section already asks).
  const pageOn = useStore($hpcViewOn)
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
        {/* F26 slice 07: only the models the administrator allows may use the HPC tools. */}
        <HpcModelNote />
      </div>
      {/* F26 slice 14: the models what the agent reads may go to, from the config, in place of "use a local model". */}
      <HpcCallout data-testid="athena-hpc-read-warning">
        <HpcReadSentence />
      </HpcCallout>
      {/* What main holds changed under the form (a save, a delete, a sign-in elsewhere): start from it again. */}
      <HpcSettingsForm
        key={JSON.stringify([state.saved, state.settings])}
        note={note}
        onNote={setNote}
        outcome={outcome}
        state={state}
        view={pageOn}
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
        {state.saved ? <HpcTrashRow pageOn={pageOn} signedIn={state.signedIn} /> : null}
        {/* With the HPC page (row F20) the jobs are there, "Cancel all Athena jobs" too (hpc-jobs-section.tsx). */}
        {state.saved ? pageOn ? <HpcJobsOnPageRow /> : <HpcAthenaJobsRow signedIn={state.signedIn} /> : null}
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
