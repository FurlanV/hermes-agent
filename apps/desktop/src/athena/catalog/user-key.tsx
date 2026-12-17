/**
 * The user's own key on a package's card (F34 slice 08): paste it, see that it is saved, replace it, remove it.
 *
 * The key goes to Electron main once (`window.athenaDesktop.userKeys`, electron/athena/user-key.ts), from there to the
 * `athena` CLI and the Athena server, which checks it with the service and keeps it encrypted. The window holds it only
 * while it is typed: the field is emptied as soon as it is sent, whatever the answer.
 */

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { openExternalLink } from '@/lib/external-link'

import type { UserKeyResult, UserKeyView } from '../../../electron/athena/user-key-types'

import type { CatalogUserKey } from './catalog'

export interface AthenaUserKeyBridge {
  get: (id: string) => Promise<UserKeyResult>
  remove: (id: string) => Promise<UserKeyResult>
  set: (id: string, key: string) => Promise<UserKeyResult>
}

/** The bridge preload exposes; undefined outside Electron or with an older main. */
export function userKeyBridge(): AthenaUserKeyBridge | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }

  return (window as { athenaDesktop?: { userKeys?: AthenaUserKeyBridge } }).athenaDesktop?.userKeys
}

const FAILED: UserKeyResult = { code: 'failed', message: 'This did not work. Try again shortly.', ok: false }

const KEY_SAVED = (view: UserKeyView, label: string): string => {
  if (view.state === 'reenter') {
    return `The Athena server can no longer read your ${label}. Enter it again.`
  }

  return view.hint ? `Key ending in ${view.hint}` : 'Your key is saved'
}

interface UserKeySectionProps {
  /** The user may not use the package now: an existing key can still be removed, a new one cannot be saved. */
  blocked: boolean
  id: string
  title: string
  userKey: CatalogUserKey
}

export function UserKeySection({ blocked, id, title, userKey }: UserKeySectionProps) {
  const [view, setView] = useState<null | UserKeyView>(null)
  const [problem, setProblem] = useState<null | string>(null)
  const [draft, setDraft] = useState('')
  const [entering, setEntering] = useState(false)
  const [busy, setBusy] = useState(false)
  const fieldId = `athena-user-key-${id}`

  const ask = useCallback(async (call: (bridge: AthenaUserKeyBridge) => Promise<UserKeyResult>) => {
    const bridge = userKeyBridge()
    setBusy(true)
    setProblem(null)

    const result = bridge
      ? await call(bridge).catch(() => FAILED)
      : { ...FAILED, message: 'Your own keys need a newer Athena desktop app.' }

    setBusy(false)

    if (result.ok) {
      setView(result.key)
    } else {
      setProblem(result.message)
    }

    return result.ok
  }, [])

  useEffect(() => {
    void ask(bridge => bridge.get(id))
  }, [ask, id])

  const save = async () => {
    const key = draft
    setDraft('')

    if (await ask(bridge => bridge.set(id, key))) {
      setEntering(false)
    }
  }

  if (blocked && !view?.set) {
    return null
  }

  const form = !blocked && view !== null && (entering || !view.set || view.state === 'reenter')

  return (
    <section
      aria-label={`${title}: ${userKey.label}`}
      className="mt-1.5 grid gap-1 rounded border border-(--ui-stroke-secondary) px-2 py-1.5 text-[0.68rem]"
      data-slot="athena-user-key"
    >
      {view?.set && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span data-slot="athena-user-key-state">{KEY_SAVED(view, userKey.label)}</span>
          {!blocked && !form && (
            <Button
              className="h-auto px-0 text-[0.68rem]"
              disabled={busy}
              onClick={() => setEntering(true)}
              size="xs"
              variant="text"
            >
              Replace
            </Button>
          )}
          <Button
            aria-label={`Remove your ${userKey.label}`}
            className="h-auto px-0 text-[0.68rem]"
            disabled={busy}
            onClick={() => {
              setEntering(false)
              void ask(bridge => bridge.remove(id))
            }}
            size="xs"
            variant="text"
          >
            Remove key
          </Button>
        </div>
      )}
      {form && (
        <form
          className="grid gap-1"
          data-slot="athena-user-key-form"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <label className="text-(--ui-text-secondary)" htmlFor={fieldId}>
            Your {userKey.label}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              autoComplete="off"
              className="min-w-0 flex-1 rounded border border-(--ui-stroke-secondary) bg-transparent px-2 py-1"
              disabled={busy}
              id={fieldId}
              maxLength={512}
              onChange={event => setDraft(event.target.value)}
              spellCheck={false}
              type="password"
              value={draft}
            />
            <Button disabled={busy || !draft.trim()} size="xs" type="submit" variant="secondary">
              {busy ? 'Checking…' : 'Save key'}
            </Button>
            {entering && (
              <Button
                onClick={() => {
                  setDraft('')
                  setEntering(false)
                }}
                size="xs"
                type="button"
                variant="text"
              >
                Cancel
              </Button>
            )}
          </div>
          <p className="text-(--ui-text-tertiary)">
            Stored encrypted on the Athena server and used only for your own requests, which count against your own
            budget there. Keep only a small prepaid balance: it limits what a leaked key could spend.{' '}
            <Button
              className="h-auto px-0 text-[0.68rem]"
              onClick={() => openExternalLink(userKey.help_url)}
              size="xs"
              type="button"
              variant="text"
            >
              Where to find your key
            </Button>
          </p>
        </form>
      )}
      {problem && (
        <p className="text-destructive" data-slot="athena-user-key-problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  )
}
