/**
 * What an empty chat shows while the Athena look is on (F37 slice 07): the logo, a question, and up to four starter
 * tasks. The splash (../splash.tsx) draws it, so the Intro Splash setting hides it too.
 *
 * The question and the tasks are two elements, so the message box can stand between them (slice 16). Sizes and the
 * layout for a narrow or short pane are in ../look/start.css.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useId, useMemo } from 'react'

import { requestComposerFocus, requestComposerInsert } from '@/app/chat/composer/focus'
import { useComposerScope } from '@/app/chat/composer/scope'
import { useSessionView } from '@/app/chat/session-view'

import logoUrl from '../assets/source/sickkids-logo.svg'
import branding from '../branding.json'
import { catalogCards, toolsMode } from '../catalog/catalog'
import { $packageAccess, $toolPrefs, loadPackageAccess, loadToolPrefs } from '../catalog/tool-prefs'
import { $newChatProjectOn } from '../folders/new-chat-scope'
import { useClientConfig } from '../managed/client-config'
import { $hpcSetUp } from '../managed/hpc-connection'

import { availableStarters, type Starter, type StarterAbilities } from './starters'

export const START_QUESTION = 'What are you working on?'

/** What the user can do in a new chat: what the Capabilities page shows as on. */
function useStarterAbilities(): StarterAbilities {
  const snapshot = useClientConfig()
  const prefs = useStore($toolPrefs)
  const access = useStore($packageAccess)
  const hpcSetUp = useStore($hpcSetUp)
  const projects = useStore($newChatProjectOn)

  // The user's own switches: main keeps them, and only the Capabilities page reads them otherwise.
  useEffect(() => {
    void loadToolPrefs()
    void loadPackageAccess()
  }, [])

  return useMemo(() => {
    const config = snapshot?.config
    const cards = catalogCards(config, prefs, undefined, {}, snapshot?.role ?? null, access)
    const on = new Set(cards.filter(card => card.on).map(card => card.entry.id))
    // Tools are not managed: the config does not say what the role may use, and nothing is refused.
    const open = toolsMode(config) === 'off'

    return { can: (...ids) => open || ids.some(id => on.has(id)), hpcSetUp, projects }
  }, [access, hpcSetUp, prefs, projects, snapshot])
}

function StarterButton({ starter }: { starter: Starter }) {
  const id = useId()
  const { target } = useComposerScope()
  const runtimeId = useStore(useSessionView().$runtimeId)
  const Icon = starter.icon

  function start() {
    if (starter.run) {
      starter.run(runtimeId)

      return
    }

    // Focus first: the message box puts the cursor at the end of the text only while it is the active one.
    requestComposerFocus(target)
    requestComposerInsert(starter.text, { target })
  }

  return (
    <button
      aria-describedby={`${id}-line`}
      aria-labelledby={`${id}-title`}
      className="flex w-full cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 text-left transition-colors duration-100 hover:bg-(--chrome-action-hover) focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      onClick={start}
      type="button"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
      <span className="grid min-w-0 gap-0.5">
        <span className="text-body font-medium text-foreground" id={`${id}-title`}>
          {starter.title}
        </span>
        <span className="text-label text-(--ui-text-tertiary)" id={`${id}-line`}>
          {starter.line}
        </span>
      </span>
    </button>
  )
}

export function StartScreen() {
  const starters = availableStarters(useStarterAbilities())

  return (
    <div
      className="pointer-events-none flex w-full min-w-0 flex-col items-center pt-6 pb-6"
      data-slot="athena_splash"
      data-start-screen
    >
      <div className="flex flex-col items-center gap-4 text-center" data-slot="athena-start-question">
        <img
          alt={branding.organization}
          className="h-7.5 w-auto select-none dark:brightness-0 dark:invert"
          draggable={false}
          src={logoUrl}
        />
        <h1 className="m-0 text-page-title font-semibold text-foreground">{START_QUESTION}</h1>
      </div>
      {starters.length > 0 ? (
        <ul className="pointer-events-auto m-0 mt-6 list-none p-0" data-slot="athena-start-tasks">
          {starters.map(starter => (
            <li key={starter.id}>
              <StarterButton starter={starter} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
