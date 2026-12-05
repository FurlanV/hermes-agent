/**
 * Settings › Model, "HPC cluster" (F19 slice 13): where a user says who they are on the cluster and where Athena
 * works there.
 *
 * - Four fields: the HPC user name and the project folder (both needed), a default Slurm account and partition
 *   (optional). The project folder is proposed from the user name until the user edits it.
 * - Electron main saves them (`saveHpcCluster`) and is the authority on what may be saved; the form checks with the
 *   same rules (electron/athena/hpc-cluster-types.ts) so a mistake is named before Save. No password is asked here.
 * - The settings can be changed or deleted at any time.
 * - The section says what Athena enforces on the cluster and what it does not.
 *
 * Nothing shows while feature row F19 is off, or in a stock build.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useState } from 'react'

import { ListRow, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Terminal } from '@/lib/icons'

import { hpcUsername } from '../../../electron/athena/hpc-bridge-types'
import {
  checkHpcSettings,
  defaultProjectFolder,
  HPC_CLUSTER_SETTINGS_ENTRY,
  type HpcSettingsField,
  type HpcSettingsProblem,
  type HpcSettingsProblems
} from '../../../electron/athena/hpc-cluster-types'

import { useFeatureEntry } from './features'
import {
  $hpcCluster,
  $hpcClusterOn,
  connectHpcCluster,
  deleteHpcCluster,
  type HpcClusterState,
  saveHpcCluster
} from './hpc-cluster'

export const HPC_SETTINGS = {
  account: 'Default account',
  accountHint: 'Optional. The Slurm account your jobs are charged to.',
  delete: 'Delete',
  failed: 'Athena could not save the settings. Try again.',
  host: (host: string) => `Athena connects to ${host}.`,
  intro:
    'Athena can work on the HPC cluster for you, from this computer and with your own HPC account. Say who you are there and where Athena should work.',
  limits: [
    'Your password never reaches the model. Only Athena on this computer signs in to the cluster.',
    'On the cluster the agent is you. It can never do more than your own account can.',
    'Athena checks commands before they run, to stop mistakes. The checks are not a sandbox: they do not catch everything.'
  ],
  limitsTitle: 'What Athena enforces on the cluster, and what it does not',
  partition: 'Default partition',
  partitionHint: 'Optional. The Slurm partition your jobs go to.',
  projectFolder: 'Project folder',
  projectFolderHint: 'Where Athena works on the cluster: the full path of a folder of your own.',
  save: 'Save',
  saved: 'Saved.',
  title: 'HPC cluster',
  username: 'HPC username',
  usernameHint: 'The name you sign in to the cluster with. Local models use the same one.'
} as const

/** What the form says about a value main would refuse. */
export const HPC_SETTINGS_PROBLEMS: Readonly<Record<HpcSettingsField, Partial<Record<HpcSettingsProblem, string>>>> = {
  account: { invalid: 'That is not a Slurm account name.' },
  partition: { invalid: 'That is not a Slurm partition name.' },
  projectFolder: {
    invalid: 'That is not a folder path Athena can use.',
    not_absolute: 'Enter the full path, starting with /.',
    required: 'Enter your project folder.',
    root: 'The project folder cannot be /.',
    shared_parent: 'That folder is shared with other people. Choose a folder of your own inside it.'
  },
  username: { invalid: 'That is not an HPC username.', required: 'Enter your HPC username.' }
}

const FIELDS: readonly { field: HpcSettingsField; hint: string; title: string }[] = [
  { field: 'username', hint: HPC_SETTINGS.usernameHint, title: HPC_SETTINGS.username },
  { field: 'projectFolder', hint: HPC_SETTINGS.projectFolderHint, title: HPC_SETTINGS.projectFolder },
  { field: 'account', hint: HPC_SETTINGS.accountHint, title: HPC_SETTINGS.account },
  { field: 'partition', hint: HPC_SETTINGS.partitionHint, title: HPC_SETTINGS.partition }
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
      username
    }
  })

  // The folder follows the user name until the user types one of their own (or one was saved).
  const [folderEdited, setFolderEdited] = useState(settings.projectFolder !== null)
  const [problems, setProblems] = useState<HpcSettingsProblems>({})
  const [busy, setBusy] = useState(false)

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
        {FIELDS.map(({ field, hint, title }) => {
          const problem = problems[field] && HPC_SETTINGS_PROBLEMS[field][problems[field]]

          return (
            <ListRow
              action={
                <Input
                  aria-invalid={problem ? true : undefined}
                  aria-label={title}
                  autoComplete="off"
                  disabled={busy}
                  name={`athena-hpc-${field}`}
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

/** Settings › Model: the "HPC cluster" section. Renders nothing while row F19 is off, or in a stock build. */
export function AthenaHpcSettings() {
  const on = useStore($hpcClusterOn)
  const listed = useFeatureEntry(HPC_CLUSTER_SETTINGS_ENTRY)
  const state = useStore($hpcCluster)
  // Kept here: the form starts again from what main holds after each save.
  const [note, setNote] = useState<Note | null>(null)

  useEffect(() => connectHpcCluster(), [])

  if (!on || !listed || !state) {
    return null
  }

  return (
    <section data-testid="athena-hpc-settings">
      <SectionHeading icon={Terminal} title={HPC_SETTINGS.title} />
      <p className="mb-3 text-xs text-muted-foreground">
        {HPC_SETTINGS.intro} {HPC_SETTINGS.host(state.host)}
      </p>
      {/* What main holds changed under the form (a save, a delete, a sign-in elsewhere): start from it again. */}
      <HpcSettingsForm key={JSON.stringify([state.saved, state.settings])} note={note} onNote={setNote} state={state} />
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
