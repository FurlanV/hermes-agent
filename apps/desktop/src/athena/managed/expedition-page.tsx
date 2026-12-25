/**
 * The Expedition page (F28 slice 35, design F): a page at `/expedition` with a row "Expedition" in the left navigation,
 * below HPC. The twin of the HPC page (hpc-page.tsx).
 *
 * - It is a contribution to `routes` and one to `sidebar.nav` (`installExpeditionPage`, from boot.ts), with no edit to
 *   an upstream file. Both are there only while `$expeditionOn` says so: row F28 on, in the Athena build. The path's
 *   entry in the feature registry is `route:/expedition`, on row F28, so with the row off the route guard refuses the
 *   path (in-app links and OS deep links too) and the row is not there.
 * - The header follows `$expedition`, as the status item does: the state in words, the workbench's user, the
 *   workbench's address, "Pause agent" or "Resume agent", and "Expedition settings" (Settings › Expedition). In
 *   the Athena look it is page-header.tsx.
 * - Until a key is saved and checked once, the page has the title and the setup card (setup-card.tsx). A refused key is
 *   not a setup step: the page says so, and the sections ask nothing.
 * - The sections are added with `registerExpeditionPageSection`, with no edit here: the overview (10) and Jobs and runs
 *   (20) in slice 35 (expedition-jobs-section.tsx), Agent sessions (30) and Trash (40) in slice 36
 *   (expedition-sessions-section.tsx). Each is told whether main has a key it may send and the role's
 *   level, and reads again once a minute while the page is open and visible (expedition-view.ts).
 * - "Open Expedition" in the status item's popover is the status item's (expedition-status-item.tsx).
 */

import { useStore } from '@nanostores/react'
import { type ComponentType, useState } from 'react'

import { PageSearchShell } from '@/app/page-search-shell'
import { type RouteContribution, ROUTES_AREA, SIDEBAR_NAV_AREA, type SidebarNavContribution } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { useContributions } from '@/contrib/react/use-contributions'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'
import { requestRoute } from '@/store/recovery-requests'
import { SIDEBAR_NAV_PREFS_AREA, type SidebarNavPrefsContribution } from '@/store/sidebar-nav'

import type { ExpeditionLevel } from '../../../electron/athena/expedition-config'
import { EXPEDITION_NETWORK_SENTENCE } from '../../../electron/athena/expedition-types'
import { EXPEDITION_PAGE_ROUTE } from '../../../electron/athena/expedition-view-types'
import { useAthenaLook } from '../look/look'

import {
  $expedition,
  $expeditionOn,
  $expeditionTest,
  type ExpeditionState,
  pauseExpedition,
  testExpedition
} from './expedition'
import { EXPEDITION_SETTINGS } from './expedition-settings'
import { openExpeditionSettings } from './expedition-settings-page'
import { EXPEDITION_STATUS_DOT, expeditionItemState, expeditionStatusSentence } from './expedition-status-item'
import { $expeditionLevel } from './expedition-view'
import { HPC_PAGE_ID } from './hpc-page'
import { ExpeditionRowStatus, JobPageSeen } from './job-attention-rows'
import { ConnectedAs, PageHeader } from './page-header'
import { SetupCard, SetupHeader } from './setup-card'

export { EXPEDITION_PAGE_ROUTE }

/** The id of the page's contributions (the route, the row in the navigation). */
export const EXPEDITION_PAGE_ID = 'athena-expedition-page'

export const EXPEDITION_PAGE = {
  address: 'Workbench',
  keyRefused:
    'The workbench refused the saved key, so Athena does not send it. Make a new key and save it, or test this one, in Settings.',
  openSettings: 'Open Expedition settings',
  pause: 'Pause agent',
  pauseFailed: 'Athena could not change the pause. Try again.',
  pausedHint: "The agent's Expedition tools are paused. This page still works: it is yours.",
  resume: 'Resume agent',
  settings: 'Expedition settings',
  setup: {
    check: 'Check that it works',
    checkAction: 'Check the key',
    checkHint: 'Athena asks the workbench once whether it takes the key.',
    checking: 'Checking…',
    key: 'Save your workbench key',
    keyAction: 'Add workbench key',
    keyHint: 'The Settings page shows how to make a key.',
    title: 'Set up Expedition',
    workbench: 'Your administrator names the workbench'
  },
  title: 'Expedition',
  user: 'User name'
} as const

/** Whether the page and its row are there: row F28 on, in the Athena build. */
export const $expeditionPageOn = $expeditionOn

/** Open the page (the status item's "Open Expedition"). */
export const openExpeditionPage = (): void => requestRoute(EXPEDITION_PAGE_ROUTE)

/** Whether main has a key it may send: a workbench, a saved key, not refused. The sections ask nothing otherwise. */
export const expeditionPageReady = (state: ExpeditionState | null): boolean =>
  Boolean(state && state.baseUrl !== null && state.key.saved && state.key.refused !== true)

// ── The sections of the page ────────────────────────────────────────────────

/** What every section of the page is given. */
export interface ExpeditionPageSectionProps {
  /** The role's level: under `read` a section shows no Stop, Restore or "Empty trash". */
  level: ExpeditionLevel
  /** Whether main has a key it may send. While false a section asks nothing. */
  ready: boolean
}

export interface ExpeditionPageSection {
  /** The section itself, below its title. */
  Section: ComponentType<ExpeditionPageSectionProps>
  /** Stable id, e.g. `overview`. Registering the same id again replaces the section. */
  id: string
  /** Where it goes on the page, lowest first: the overview 10, Jobs and runs 20, Agent sessions 30, Trash 40. */
  order: number
  /** The heading above it. */
  title: string
}

/** The contribution area the sections are in. Add one with `registerExpeditionPageSection`. */
export const EXPEDITION_PAGE_SECTIONS_AREA = 'athena.expeditionPage.sections'

/** Add a section to the page. It shows while Expedition is set up. Returns the removal. */
export function registerExpeditionPageSection(section: ExpeditionPageSection): () => void {
  return registry.register({
    area: EXPEDITION_PAGE_SECTIONS_AREA,
    data: section,
    id: section.id,
    order: section.order,
    source: 'athena',
    title: section.title
  })
}

function useExpeditionPageSections(): ExpeditionPageSection[] {
  return useContributions(EXPEDITION_PAGE_SECTIONS_AREA).flatMap(contribution => {
    const section = contribution.data as ExpeditionPageSection | undefined

    return section?.Section ? [section] : []
  })
}

// ── The page ────────────────────────────────────────────────────────────────

function ExpeditionPageHeader({ state }: { state: ExpeditionState }) {
  const look = useAthenaLook()
  const [busy, setBusy] = useState(false)
  const [pauseFailed, setPauseFailed] = useState(false)
  const paused = state.paused === true
  const connection = state.connection
  const username = connection?.state === 'connected' ? connection.username : null
  const itemState = expeditionItemState(state)

  async function togglePause() {
    setBusy(true)

    try {
      setPauseFailed(!(await pauseExpedition(!paused)))
    } finally {
      setBusy(false)
    }
  }

  if (look) {
    const named = itemState === 'connected' && username

    return (
      <PageHeader
        address={
          state.baseUrl
            ? { label: EXPEDITION_PAGE.address, testId: 'athena-expedition-page-address', value: state.baseUrl }
            : undefined
        }
        dot={EXPEDITION_STATUS_DOT[itemState]}
        error={pauseFailed ? EXPEDITION_PAGE.pauseFailed : null}
        hint={paused ? EXPEDITION_PAGE.pausedHint : null}
        pause={
          state.baseUrl
            ? {
                busy,
                label: paused ? EXPEDITION_PAGE.resume : EXPEDITION_PAGE.pause,
                paused,
                testId: 'athena-expedition-page-pause',
                toggle: () => void togglePause()
              }
            : undefined
        }
        settings={{ label: EXPEDITION_PAGE.settings, open: openExpeditionSettings }}
        state={
          named ? (
            <ConnectedAs testId="athena-expedition-page-user" username={named} />
          ) : (
            expeditionStatusSentence(state)
          )
        }
        stateProps={{ 'data-athena-expedition-state': itemState, 'data-testid': 'athena-expedition-page-state' }}
        title={EXPEDITION_PAGE.title}
        user={!named && username ? { name: username, testId: 'athena-expedition-page-user' } : undefined}
      />
    )
  }

  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pb-4 pt-[calc(var(--titlebar-height)+1.5rem)]">
      <div className="grid min-w-0 gap-1">
        <h1 className="text-page-title text-foreground">{EXPEDITION_PAGE.title}</h1>
        <p
          className="flex items-center gap-2 text-body was-14px text-foreground"
          data-athena-expedition-state={itemState}
          data-testid="athena-expedition-page-state"
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', EXPEDITION_STATUS_DOT[itemState])} />
          <span>{expeditionStatusSentence(state)}</span>
        </p>
        {username || state.baseUrl ? (
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-label text-(--ui-text-tertiary)">
            {username ? (
              <div className="flex gap-1">
                <dt>{EXPEDITION_PAGE.user}</dt>
                <dd className="text-(--ui-text-secondary)" data-testid="athena-expedition-page-user">
                  {username}
                </dd>
              </div>
            ) : null}
            {state.baseUrl ? (
              <div className="flex gap-1">
                <dt>{EXPEDITION_PAGE.address}</dt>
                <dd className="text-(--ui-text-secondary)" data-testid="athena-expedition-page-address">
                  {state.baseUrl}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {paused ? <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_PAGE.pausedHint}</p> : null}
        {pauseFailed ? (
          <p className="text-label text-destructive" role="alert">
            {EXPEDITION_PAGE.pauseFailed}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {state.baseUrl ? (
          <Button
            data-testid="athena-expedition-page-pause"
            disabled={busy}
            onClick={() => void togglePause()}
            size="sm"
            variant="outline"
          >
            {paused ? EXPEDITION_PAGE.resume : EXPEDITION_PAGE.pause}
          </Button>
        ) : null}
        <Button onClick={openExpeditionSettings} size="sm" variant="outline">
          {EXPEDITION_PAGE.settings}
        </Button>
      </div>
    </header>
  )
}

/** Set up: a workbench, a saved key, and the workbench was asked about it (whatever it answered). */
const expeditionSetUp = (state: ExpeditionState): boolean =>
  !['not_checked', 'not_set_up'].includes(expeditionItemState(state))

/** What the page shows until then: the key, then the first check. */
function ExpeditionSetup({ state }: { state: ExpeditionState }) {
  const { setup } = EXPEDITION_PAGE
  const test = useStore($expeditionTest)
  const saved = state.key.saved

  return (
    <SetupCard
      error={saved && test.outcome === 'error' ? EXPEDITION_SETTINGS.testFailed : null}
      note={EXPEDITION_NETWORK_SENTENCE}
      steps={[
        // Only while there is none: the user cannot do this one, and a key is of no use before it.
        ...(state.baseUrl === null
          ? [
              {
                action: EXPEDITION_PAGE.openSettings,
                done: false,
                hint: EXPEDITION_SETTINGS.notConfiguredHint,
                label: setup.workbench,
                run: openExpeditionSettings
              }
            ]
          : []),
        { action: setup.keyAction, done: saved, hint: setup.keyHint, label: setup.key, run: openExpeditionSettings },
        {
          action: test.running ? setup.checking : setup.checkAction,
          busy: test.running,
          done: false,
          hint: setup.checkHint,
          label: setup.check,
          run: () => void testExpedition()
        }
      ]}
      title={setup.title}
    />
  )
}

/** A line of the page with one button: the key was refused. */
function ExpeditionPageNotice({ text }: { text: string }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-(--ui-stroke-tertiary) px-4 py-3"
      data-testid="athena-expedition-page-notice"
    >
      <p className="text-body was-14px text-(--ui-text-secondary)">{text}</p>
      <Button onClick={openExpeditionSettings} size="sm">
        {EXPEDITION_PAGE.openSettings}
      </Button>
    </div>
  )
}

/** The page. Shows nothing while row F28 is off: the route is not there either, and the guard goes home. */
export function ExpeditionPage() {
  const on = useStore($expeditionPageOn)
  const state = useStore($expedition)
  const level = useStore($expeditionLevel)
  const sections = useExpeditionPageSections()

  if (!on || !state) {
    return null
  }

  const ready = expeditionPageReady(state)
  const setUp = expeditionSetUp(state)

  return (
    <PageSearchShell data-testid="athena-expedition-page" searchHidden>
      <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
        {setUp ? <ExpeditionPageHeader state={state} /> : <SetupHeader title={EXPEDITION_PAGE.title} />}
        <div className="flex flex-col gap-6 px-6 pb-6" data-slot="athena-page-sections">
          {!setUp ? (
            <ExpeditionSetup state={state} />
          ) : (
            <>
              {state.key.refused ? <ExpeditionPageNotice text={EXPEDITION_PAGE.keyRefused} /> : null}
              {sections.map(({ id, Section, title }) => (
                <section
                  className="grid gap-2"
                  // Beside each other in the new look when both are short (look/pages.css).
                  data-short={id === 'sessions' || id === 'trash' ? '' : undefined}
                  data-slot="athena-page-section"
                  data-testid={`athena-expedition-page-section-${id}`}
                  key={id}
                >
                  <h2 className="text-section text-foreground">{title}</h2>
                  <Section level={level} ready={ready} />
                </section>
              ))}
            </>
          )}
        </div>
      </div>
    </PageSearchShell>
  )
}

// ── Where the page is ───────────────────────────────────────────────────────

/** The core rows of the navigation down to Artifacts, then the HPC page: the row "Expedition" goes right after them. */
const ROWS_ABOVE = ['new-session', 'capabilities', 'messaging', 'artifacts', HPC_PAGE_ID] as const

function register(): () => void {
  return registry.registerMany([
    {
      area: ROUTES_AREA,
      data: { path: EXPEDITION_PAGE_ROUTE } satisfies RouteContribution,
      id: EXPEDITION_PAGE_ID,
      render: () => (
        <>
          <JobPageSeen place="expedition" />
          <ExpeditionPage />
        </>
      ),
      source: 'athena',
      title: EXPEDITION_PAGE.title
    },
    {
      area: SIDEBAR_NAV_AREA,
      data: {
        codicon: 'cloud',
        label: EXPEDITION_PAGE.title,
        path: EXPEDITION_PAGE_ROUTE,
        trailing: ExpeditionRowStatus
      } satisfies SidebarNavContribution,
      id: EXPEDITION_PAGE_ID,
      source: 'athena'
    },
    // Contributed rows go after every core row. This puts the row below HPC (or Artifacts while the HPC page is not
    // there), above Scheduled jobs. Ordered after the HPC page's own, so that one places the HPC row first.
    {
      area: SIDEBAR_NAV_PREFS_AREA,
      data: { order: [...ROWS_ABOVE, EXPEDITION_PAGE_ID] } satisfies SidebarNavPrefsContribution,
      id: EXPEDITION_PAGE_ID,
      order: 1001,
      source: 'athena'
    }
  ])
}

/**
 * Put the page and its row in the app while row F28 is on, and take them out when it goes off. Called once at boot:
 * the config main verified is there before the app renders, so the page is there when a reload goes back to it.
 * Returns the removal.
 */
export function installExpeditionPage(): () => void {
  let remove: (() => void) | null = null

  const off = $expeditionPageOn.subscribe(on => {
    if (on && !remove) {
      remove = register()
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
