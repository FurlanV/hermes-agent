/**
 * Settings › Expedition (F28 slice 10): where a user connects Athena to the hospital's Cloudera AI Workbench with
 * their own key. It is a Settings page of its own (expedition-settings-page.tsx).
 *
 * - At the top, under the title, what Expedition is. Then a strip with the state of the key and the workbench's
 *   address, from the signed client config: the page shows it and cannot change it (a typed address could collect
 *   keys). When the config names no workbench Athena can use, the strip says Expedition is not set up.
 * - Only what main's state says (`$expedition`). The key itself never reaches this page's stores.
 *
 * Nothing shows while feature row F28 is off, or in a stock build.
 */

import { useStore } from '@nanostores/react'
import { useEffect } from 'react'

import { Pill, SectionHeading } from '@/app/settings/primitives'
import { Cloud } from '@/lib/icons'

import { EXPEDITION_SETTINGS_ENTRY } from '../../../electron/athena/expedition-types'

import { $expedition, $expeditionOn, connectExpedition, type ExpeditionState } from './expedition'
import { useFeatureEntry } from './features'

export const EXPEDITION_SETTINGS = {
  address: (url: string) => `Athena connects to ${url}.`,
  addressHint: 'Your administrator sets this address. It cannot be changed here.',
  intro:
    "Athena can work on the hospital's Cloudera AI Workbench for you, with your own workbench key. The key stays on this computer: the model never sees it.",
  notConfigured: 'Not set up',
  notConfiguredHint:
    'Your administrator has not named a workbench Athena can use. Ask them to check the Expedition settings.',
  statusNoKey: 'No key',
  statusNoKeyHint: 'No key is saved on this computer.',
  statusSaved: 'Saved',
  title: 'Expedition'
} as const

/** The strip at the top: the key's state in a word and a sentence, and the workbench's address. */
function ExpeditionStatusStrip({ state }: { state: ExpeditionState }) {
  const [tone, word, sentence, status] =
    state.baseUrl === null
      ? (['warn', EXPEDITION_SETTINGS.notConfigured, EXPEDITION_SETTINGS.notConfiguredHint, 'not-configured'] as const)
      : state.key.saved
        ? (['success', EXPEDITION_SETTINGS.statusSaved, null, 'saved'] as const)
        : (['muted', EXPEDITION_SETTINGS.statusNoKey, EXPEDITION_SETTINGS.statusNoKeyHint, 'no-key'] as const)

  return (
    <div
      className="@container grid gap-3 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quinary) p-4"
      data-testid="athena-expedition-status"
    >
      <div className="grid min-w-0 gap-1">
        <p
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--conversation-text-font-size)] text-foreground"
          data-athena-expedition-status={status}
          data-testid="athena-expedition-status-line"
          role="status"
        >
          <Pill tone={tone}>{word}</Pill>
          {sentence ? <span className="min-w-0">{sentence}</span> : null}
        </p>
        {state.baseUrl !== null ? (
          <>
            <p
              className="text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)"
              data-testid="athena-expedition-address"
            >
              {EXPEDITION_SETTINGS.address(state.baseUrl)}
            </p>
            <p className="text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
              {EXPEDITION_SETTINGS.addressHint}
            </p>
          </>
        ) : null}
      </div>
    </div>
  )
}

/** Settings › Expedition. Renders nothing while row F28 is off, or in a stock build. */
export function AthenaExpeditionSettings() {
  const on = useStore($expeditionOn)
  const listed = useFeatureEntry(EXPEDITION_SETTINGS_ENTRY)
  const state = useStore($expedition)

  useEffect(() => connectExpedition(), [])

  if (!on || !listed || !state) {
    return null
  }

  return (
    <section className="grid max-w-[56rem] gap-5" data-testid="athena-expedition-settings">
      <div>
        <SectionHeading icon={Cloud} page title={EXPEDITION_SETTINGS.title} />
        <p className="max-w-prose text-xs text-muted-foreground">{EXPEDITION_SETTINGS.intro}</p>
      </div>
      <ExpeditionStatusStrip state={state} />
    </section>
  )
}
