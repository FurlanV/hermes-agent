/**
 * What an empty chat shows while the Athena look is on (F37 slice 07): the name, a question, and up to four starter
 * tasks. The splash (../splash.tsx) draws it, so the Intro Splash setting hides it too.
 *
 * The question and the tasks are two elements, so the message box can stand between them (slice 16). Sizes, the column
 * all three share, and the layout for a narrow or short pane are in ../look/start.css.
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
      className="flex w-full cursor-pointer items-start gap-3 text-left transition-colors duration-100 hover:bg-(--ui-bg-quaternary) focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      data-slot="athena-starter"
      onClick={start}
      type="button"
    >
      <Icon aria-hidden className="shrink-0 text-primary" />
      <span className="grid min-w-0">
        <span className="font-medium text-foreground" id={`${id}-title`}>
          {starter.title}
        </span>
        <span className="text-(--ui-text-tertiary)" id={`${id}-line`}>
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
      className="pointer-events-none flex w-full min-w-0 flex-col items-center"
      data-slot="athena_splash"
      data-start-screen
    >
      <div className="flex flex-col items-center text-center" data-slot="athena-start-question">
        {/* Read as "SickKids Athena". The agent's name is the large one. */}
        <p className="m-0 flex items-baseline justify-center select-none" data-slot="athena-start-name">
          <img
            alt={branding.organization}
            className="w-auto dark:brightness-0 dark:invert"
            draggable={false}
            src={logoUrl}
          />{' '}
          <span className="font-semibold text-primary">{branding.display}</span>
        </p>
        <h1 className="m-0 font-semibold text-foreground">{START_QUESTION}</h1>
      </div>
      {starters.length > 0 ? (
        <ul className="pointer-events-auto m-0 list-none p-0" data-slot="athena-start-tasks">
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
