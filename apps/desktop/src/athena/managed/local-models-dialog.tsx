/**
 * The sign-in dialog for local models (F05 slice 07).
 *
 * Shown when the user picks a local model and Electron main holds nothing to sign in to the HPC with. It says what
 * the connection is for, asks for the HPC user name and password, and says the password is kept only while Athena
 * is open and is never saved.
 *
 * Where main offers it (F19 slice 15: `passwordSaving` of the status, absent while feature row F19 is off), the
 * dialog has a "Save on this computer" checkbox, not ticked. It then says instead that the password is kept in
 * memory unless the box is ticked, how a saved one is protected and removed, and what that protection is worth.
 * Main decides whether saving is possible: where it is not, the box is disabled and the reason is shown. The
 * choice goes to main with the password; this window saves nothing.
 *
 * When the login host refused the password saved on this computer, main removed it and says so (F23 slice 12:
 * `passwordSaving.refused`, until a password is entered). The dialog then says why it asks: the saved password was
 * refused and removed, and a password that is right may have expired. Its failures name the hospital network and
 * its VPN for a login node it could not reach, and the yearly expiry for a refused password.
 *
 * The password lives in this component's state only while the dialog is open. On Connect it is taken out of the
 * field and handed to main once (`signInToLocalModels`); the field is empty from that moment, whatever main
 * answers. Closing the dialog unmounts the form. Nothing here writes it to a store, to storage or to a log.
 *
 * The HPC cluster's connection test asks with the same dialog (F19 slice 14, `purpose: 'cluster'`): the user name is
 * the one saved in the HPC cluster settings, and Connect hands the password to main with the test
 * (`testHpcCluster`). It is one sign-in: whichever asked, the other is signed in too.
 *
 * The HPC item in the status bar opens it as well (F20 slice 01, hpc-connection.ts `connectToHpc`). Since then the
 * title is "Connect to the HPC" for every purpose; what it asks and where the password goes did not change.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useRef, useState } from 'react'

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
import { Input } from '@/components/ui/input'
import { notify } from '@/store/notifications'

import type { HpcSaveBlocked } from '../../../electron/athena/hpc-bridge-types'
import {
  HPC_NETWORK_SENTENCE,
  HPC_PASSWORD_EXPIRY_SENTENCE,
  HPC_TEST_FAILURES
} from '../../../electron/athena/hpc-cluster-types'

import { $hpcCluster, testHpcCluster } from './hpc-cluster'
import {
  $hpcBridge,
  $localModelsDialog,
  closeLocalModelsDialog,
  connectFailure,
  type HpcBridgeStatus,
  signInToLocalModels
} from './local-models'

/** The dialog's title, whoever asked for the sign-in (F20 slice 01): there is one sign-in to the HPC. */
export const HPC_CONNECT_TITLE = 'Connect to the HPC'

/** What the dialog says when the HPC cluster's connection test asks for the sign-in. */
export const HPC_CLUSTER_DIALOG = {
  connect: 'Sign in',
  connecting: 'Signing in…',
  intro: 'To test the connection, Athena signs in to the HPC cluster from this computer with your HPC account.',
  title: HPC_CONNECT_TITLE,
  usernameHint: 'Change the username in Settings › HPC cluster.'
} as const

export const LOCAL_MODELS_DIALOG = {
  cancel: 'Cancel',
  connect: 'Connect',
  connecting: 'Connecting…',
  intro:
    'Local models run on the HPC. To use them, Athena signs in to the HPC from this computer with your HPC account.',
  password: 'HPC password',
  passwordKept: 'Your password is kept only while Athena is open and is never saved.',
  title: HPC_CONNECT_TITLE,
  username: 'HPC username'
} as const

/** What the dialog says where the password can be saved on this computer (F19 slice 15). */
export const SAVE_PASSWORD = {
  blocked: {
    no_secret_store:
      'This computer has no secret store (GNOME Keyring or KWallet) to encrypt the password with, so Athena cannot save it.',
    unavailable: "This computer's secret store is not available, so Athena cannot save the password."
  } satisfies Record<HpcSaveBlocked, string>,
  kept: 'Your password is kept only in memory, while Athena is open, unless you tick "Save on this computer". A saved password is encrypted with this computer\'s secret store, and you can remove it with Forget in Settings › HPC cluster.',
  /** The password saved on this computer was refused, and main removed it (F23 slice 12). */
  refused: `The HPC did not accept the password saved on this computer, so Athena removed it. Sign in again. ${HPC_PASSWORD_EXPIRY_SENTENCE}`,
  save: 'Save on this computer',
  worth:
    'Saving protects the password from a copied disk and from other users of this computer, not from programs running as you.'
} as const

/** The dialog's words for a login node it could not reach (F23 slice 12: they name the network and the VPN). */
const NOT_REACHED = `Athena could not reach the HPC login node. ${HPC_NETWORK_SENTENCE} Check your connection and try again.`

/** What the dialog says when a sign-in did not go through, by main's reason. */
export const SIGN_IN_ERRORS: Readonly<Record<string, string>> = {
  auth_failed: `The HPC did not accept that username and password. Check them and try again. ${HPC_PASSWORD_EXPIRY_SENTENCE}`,
  auth_unsupported: 'The HPC asked for more than a password, which Athena cannot answer. Contact your administrator.',
  connection_lost: NOT_REACHED,
  host_key_mismatch:
    'Athena could not confirm it was talking to the HPC login node, so your password was not sent. Contact your administrator.',
  host_key_unknown: 'This version of Athena cannot connect to local models. Contact your administrator.',
  timeout: NOT_REACHED,
  unreachable: NOT_REACHED
}

export const SIGN_IN_FAILED = 'Athena could not connect. Try again.'
export const SIGN_IN_OFF = 'Local models are turned off.'
export const MODEL_SERVER_DOWN = 'Connected to the HPC, but the model server is not answering. Athena will keep trying.'
export const LOCAL_MODELS_CONNECTED = 'Local models are connected.'

export function signInError(status: HpcBridgeStatus | null): null | string {
  const failure = connectFailure(status)

  if (failure === null) {
    return null
  }

  return status?.state === 'off' ? SIGN_IN_OFF : (SIGN_IN_ERRORS[failure] ?? SIGN_IN_FAILED)
}

function SignInForm() {
  const cluster = useStore($localModelsDialog).purpose === 'cluster'
  const clusterState = useStore($hpcCluster)
  const bridge = useStore($hpcBridge)
  const [username, setUsername] = useState((cluster ? clusterState?.settings.username : bridge?.username) ?? '')
  // Main says whether the password can be saved on this computer; it says nothing while row F19 is off.
  const saving = (cluster ? clusterState : bridge)?.passwordSaving
  const [save, setSave] = useState(false)
  const words = cluster ? { ...LOCAL_MODELS_DIALOG, ...HPC_CLUSTER_DIALOG } : LOCAL_MODELS_DIALOG
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const ready = username.trim() !== '' && password !== '' && !busy

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (!ready) {
      return
    }

    // The password leaves the field now and goes to main once; nothing in this window keeps it.
    const signIn = { password, save: save && saving?.canSave === true, username: username.trim() }
    setPassword('')
    setBusy(true)
    setError(null)

    if (cluster) {
      const result = await testHpcCluster(signIn.password, signIn.save)
      signIn.password = ''

      // Signed in: the section says how the rest of the test went. Else the dialog says why, and asks again.
      if (result?.state.signedIn) {
        closeLocalModelsDialog()
      } else {
        setBusy(false)
        setError(result?.failure ? HPC_TEST_FAILURES[result.failure] : SIGN_IN_FAILED)
        passwordRef.current?.focus()
      }

      return
    }

    const status = await signInToLocalModels(signIn)
    signIn.password = ''

    const failed = signInError(status)

    if (failed) {
      setBusy(false)
      setError(failed)
      passwordRef.current?.focus()

      return
    }

    const servers = Object.values(status?.servers ?? {})
    const noServer = servers.length > 0 && servers.every(server => server.state === 'down')

    notify({
      id: 'athena-local-models',
      kind: noServer ? 'warning' : 'success',
      message: noServer ? MODEL_SERVER_DOWN : LOCAL_MODELS_CONNECTED
    })
    closeLocalModelsDialog()
  }

  return (
    <form className="grid gap-4" data-testid="athena-local-models-form" onSubmit={event => void submit(event)}>
      <DialogHeader>
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription>{words.intro}</DialogDescription>
      </DialogHeader>
      <label className="grid gap-1 text-label text-(--ui-text-secondary)">
        {LOCAL_MODELS_DIALOG.username}
        <Input
          autoComplete="off"
          // For the cluster the user name is a saved setting, not something this dialog changes.
          disabled={busy || cluster}
          name="athena-hpc-username"
          onChange={event => setUsername(event.target.value)}
          value={username}
        />
        {cluster ? <span className="text-(--ui-text-tertiary)">{HPC_CLUSTER_DIALOG.usernameHint}</span> : null}
      </label>
      <label className="grid gap-1 text-label text-(--ui-text-secondary)">
        {LOCAL_MODELS_DIALOG.password}
        <Input
          // Not offered to a password manager or to form history: the password is not to be saved anywhere.
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
          disabled={busy}
          name="athena-hpc-password"
          onChange={event => setPassword(event.target.value)}
          ref={passwordRef}
          type="password"
          value={password}
        />
      </label>
      {saving?.refused && !error ? (
        // The saved password was refused and removed: why the dialog asks (F23 slice 12).
        <p className="text-label text-(--ui-text-secondary)" data-testid="athena-hpc-saved-refused" role="status">
          {SAVE_PASSWORD.refused}
        </p>
      ) : null}
      {saving ? (
        <div className="grid gap-1 text-label text-(--ui-text-tertiary)">
          <label className="flex items-center gap-2 text-(--ui-text-secondary)">
            <Checkbox
              checked={save && saving.canSave}
              data-testid="athena-hpc-save-password"
              disabled={busy || !saving.canSave}
              onCheckedChange={checked => setSave(checked === true)}
            />
            {SAVE_PASSWORD.save}
          </label>
          {saving.reason ? <p data-testid="athena-hpc-save-blocked">{SAVE_PASSWORD.blocked[saving.reason]}</p> : null}
          <p>{SAVE_PASSWORD.kept}</p>
          <p>{SAVE_PASSWORD.worth}</p>
        </div>
      ) : (
        <p className="text-label text-(--ui-text-tertiary)">{LOCAL_MODELS_DIALOG.passwordKept}</p>
      )}
      {error ? (
        <p className="text-label text-destructive" data-testid="athena-local-models-error" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={busy}
          onClick={() => closeLocalModelsDialog({ cancelled: true })}
          type="button"
          variant="ghost"
        >
          {LOCAL_MODELS_DIALOG.cancel}
        </Button>
        <Button disabled={!ready} type="submit">
          {busy ? words.connecting : words.connect}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until a pick or a button opens it. */
export function AthenaLocalModelsDialog() {
  const { open } = useStore($localModelsDialog)

  return (
    <Dialog onOpenChange={next => !next && closeLocalModelsDialog({ cancelled: true })} open={open}>
      {open ? (
        <DialogContent
          className="max-w-md"
          data-testid="athena-local-models-dialog"
          // With a remembered user name the cursor starts in the password field (else in the first field).
          onOpenAutoFocus={event => {
            const field =
              $localModelsDialog.get().purpose === 'cluster' || $hpcBridge.get()?.username
                ? document.querySelector<HTMLInputElement>('input[name="athena-hpc-password"]')
                : null

            if (field) {
              event.preventDefault()
              field.focus()
            }
          }}
        >
          <SignInForm />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
