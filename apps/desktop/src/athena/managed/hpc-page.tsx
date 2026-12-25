/**
 * The HPC page (F20 slice 05): a page at `/hpc` with a row "HPC" in the left navigation, below Artifacts.
 *
 * - It is a contribution to `routes` and one to `sidebar.nav` (`installHpcPage`, from boot.ts), with no edit to an
 *   upstream file. Both are there only while `$hpcPageOn` says so: rows F19 and F20 on, in the Athena build. The
 *   path's entry in the feature registry is `route:/hpc`, on row F20, so in-app links and OS deep links to it are
 *   judged as every other page is. Row F19 has no entry for it: `useHpcPageRefused` is the route guard's answer for
 *   that row (entry-point-guards.ts).
 * - The header follows `$hpcConnection`, as the status item does: the state in words, the user name, the login
 *   host, "Pause agent" or "Resume agent", and "HPC settings" (Settings › HPC cluster). In the Athena look it is
 *   page-header.tsx.
 * - Not set up, the page has the title and the setup card (setup-card.tsx): add your project folder, then connect.
 *   Not connected later on, it shows a Connect button. The page itself asks the cluster nothing; what it shows is what main already sends.
 * - Later slices add the sections (Jobs, Agent sessions, Trash) with `registerHpcPageSection`, with no edit here.
 *   Each section is told whether the HPC is connected, and asks the cluster nothing while it is not.
 * - "Open HPC" in the status item's popover is contributed from here (`HPC_STATUS_AREAS.actions`).
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { type ComponentType, useState } from 'react'
import { useNavigate } from 'react-router'

import { PageSearchShell } from '@/app/page-search-shell'
import {
  navigateToWorkspacePage,
  type RouteContribution,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  type SidebarNavContribution
} from '@/app/routes'
import { Button } from '@/components/ui/button'
import { useContributions } from '@/contrib/react/use-contributions'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'
import { SIDEBAR_NAV_PREFS_AREA, type SidebarNavPrefsContribution } from '@/store/sidebar-nav'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import { useAthenaLook } from '../look/look'

import { $clientConfig } from './client-config'
import { $hpcCluster, $hpcClusterOn } from './hpc-cluster'
import {
  $hpcConnection,
  $hpcSetUp,
  $hpcViewOn,
  connectToHpc,
  type HpcConnection,
  pauseHpcAgent
} from './hpc-connection'
import { openHpcSettings } from './hpc-settings-page'
import {
  HPC_STATUS,
  HPC_STATUS_AREAS,
  HPC_STATUS_DOT,
  hpcStatusSentence,
  useCloseHpcStatusPopover
} from './hpc-status-item'
import { HpcRowStatus, JobPageSeen } from './job-attention-rows'
import { ConnectedAs, PageHeader } from './page-header'
import { SetupCard, SetupHeader } from './setup-card'

export { HPC_PAGE_ROUTE }

/** The id of the page's contributions (the route, the row in the navigation, the link in the popover). */
export const HPC_PAGE_ID = 'athena-hpc-page'

export const HPC_PAGE = {
  notConnected: 'You are not connected to the HPC.',
  open: 'Open HPC',
  settings: 'HPC settings',
  setup: {
    connect: 'Connect',
    connectHint: 'Sign in with your HPC user name and password.',
    connecting: 'Connecting…',
    folder: 'Add your project folder',
    folderAction: 'Add project folder',
    folderHint: 'The folder on the cluster where Athena works for you.',
    title: 'Set up HPC'
  },
  title: 'HPC'
} as const

/** Whether the page and its row are there: rows F19 and F20 on, in the Athena build. */
export const $hpcPageOn = computed([$hpcViewOn, $hpcClusterOn], (view, cluster) => view && cluster)

// ── The sections of the page ────────────────────────────────────────────────

/** What every section of the page is given. */
export interface HpcPageSectionProps {
  /** Whether the HPC is connected (the agent paused or not). While false a section asks the cluster nothing. */
  connected: boolean
}

export interface HpcPageSection {
  /** The section itself, below its title. */
  Section: ComponentType<HpcPageSectionProps>
  /** Stable id, e.g. `jobs`. Registering the same id again replaces the section. */
  id: string
  /** Where it goes on the page, lowest first: Jobs 10, Agent sessions 20, Trash 30. */
  order: number
  /** The heading above it. */
  title: string
}

/** The contribution area the sections are in. Add one with `registerHpcPageSection`. */
export const HPC_PAGE_SECTIONS_AREA = 'athena.hpcPage.sections'

/**
 * Add a section to the page (Jobs, Agent sessions, Trash). It shows while the HPC cluster is set up, connected or
 * not. Returns the removal.
 */
export function registerHpcPageSection(section: HpcPageSection): () => void {
  return registry.register({
    area: HPC_PAGE_SECTIONS_AREA,
    data: section,
    id: section.id,
    order: section.order,
    source: 'athena',
    title: section.title
  })
}

function useHpcPageSections(): HpcPageSection[] {
  return useContributions(HPC_PAGE_SECTIONS_AREA).flatMap(contribution => {
    const section = contribution.data as HpcPageSection | undefined

    return section?.Section ? [section] : []
  })
}

// ── The page ────────────────────────────────────────────────────────────────

function HpcPageHeader() {
  const look = useAthenaLook()
  const connection = useStore($hpcConnection)
  const host = useStore($hpcCluster)?.host
  const [busy, setBusy] = useState(false)
  const [pauseFailed, setPauseFailed] = useState(false)
  const { paused } = connection

  async function togglePause() {
    setBusy(true)

    try {
      setPauseFailed(!(await pauseHpcAgent(!paused)))
    } finally {
      setBusy(false)
    }
  }

  if (look) {
    const named = connection.state === 'connected' && connection.username

    return (
      <PageHeader
        address={host ? { label: 'Login host', testId: 'athena-hpc-page-host', value: host } : undefined}
        dot={HPC_STATUS_DOT[connection.state]}
        error={pauseFailed ? HPC_STATUS.pauseFailed : null}
        hint={paused ? HPC_STATUS.pausedHint : null}
        pause={
          connection.cluster
            ? {
                busy,
                label: paused ? HPC_STATUS.resume : HPC_STATUS.pause,
                paused,
                testId: 'athena-hpc-page-pause',
                toggle: () => void togglePause()
              }
            : undefined
        }
        settings={{ label: HPC_PAGE.settings, open: openHpcSettings }}
        state={named ? <ConnectedAs testId="athena-hpc-page-user" username={named} /> : hpcStatusSentence(connection)}
        stateProps={{ 'data-athena-hpc-state': connection.state, 'data-testid': 'athena-hpc-page-state' }}
        title={HPC_PAGE.title}
        user={!named && connection.username ? { name: connection.username, testId: 'athena-hpc-page-user' } : undefined}
      />
    )
  }

  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pb-4 pt-[calc(var(--titlebar-height)+1.5rem)]">
      <div className="grid min-w-0 gap-1">
        <h1 className="text-page-title text-foreground">{HPC_PAGE.title}</h1>
        <p
          className="flex items-center gap-2 text-body was-14px text-foreground"
          data-athena-hpc-state={connection.state}
          data-testid="athena-hpc-page-state"
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', HPC_STATUS_DOT[connection.state])} />
          <span>{hpcStatusSentence(connection)}</span>
        </p>
        {connection.username || host ? (
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-label text-(--ui-text-tertiary)">
            {connection.username ? (
              <div className="flex gap-1">
                <dt>User name</dt>
                <dd className="text-(--ui-text-secondary)" data-testid="athena-hpc-page-user">
                  {connection.username}
                </dd>
              </div>
            ) : null}
            {host ? (
              <div className="flex gap-1">
                <dt>Login host</dt>
                <dd className="text-(--ui-text-secondary)" data-testid="athena-hpc-page-host">
                  {host}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {paused ? <p className="text-label text-(--ui-text-tertiary)">{HPC_STATUS.pausedHint}</p> : null}
        {pauseFailed ? (
          <p className="text-label text-destructive" role="alert">
            {HPC_STATUS.pauseFailed}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {connection.cluster ? (
          <Button
            data-testid="athena-hpc-page-pause"
            disabled={busy}
            onClick={() => void togglePause()}
            size="sm"
            variant="outline"
          >
            {paused ? HPC_STATUS.resume : HPC_STATUS.pause}
          </Button>
        ) : null}
        <Button onClick={openHpcSettings} size="sm" variant="outline">
          {HPC_PAGE.settings}
        </Button>
      </div>
    </header>
  )
}

/** What the page shows until the cluster is set up: the project folder, then the first connection. */
function HpcSetup({ connection }: { connection: HpcConnection }) {
  const { setup } = HPC_PAGE
  const connecting = connection.state === 'connecting'

  return (
    <SetupCard
      steps={[
        {
          action: setup.folderAction,
          done: connection.cluster,
          hint: setup.folderHint,
          label: setup.folder,
          run: openHpcSettings
        },
        {
          action: connecting ? setup.connecting : setup.connect,
          busy: connecting,
          // Local models may have signed in before the folder was added: it is one sign-in.
          done: connection.state === 'connected',
          hint: setup.connectHint,
          label: setup.connect,
          run: connectToHpc
        }
      ]}
      title={setup.title}
    />
  )
}

/** A line of the page with one button: not connected, or the connection was lost. */
function HpcPageNotice({ action, onAction, text }: { action: string; onAction: () => void; text: string }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-(--ui-stroke-tertiary) px-4 py-3"
      data-testid="athena-hpc-page-notice"
    >
      <p className="text-body was-14px text-(--ui-text-secondary)">{text}</p>
      <Button onClick={onAction} size="sm">
        {action}
      </Button>
    </div>
  )
}

/** The page. Shows nothing while `$hpcPageOn` is false: the route is not there either, and the guard goes home. */
export function HpcPage() {
  const on = useStore($hpcPageOn)
  const connection = useStore($hpcConnection)
  const setUp = useStore($hpcSetUp)
  const sections = useHpcPageSections()

  if (!on) {
    return null
  }

  const connected = connection.state === 'connected' || connection.state === 'paused'

  return (
    <PageSearchShell data-testid="athena-hpc-page" searchHidden>
      <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
        {setUp ? <HpcPageHeader /> : <SetupHeader title={HPC_PAGE.title} />}
        <div className="flex flex-col gap-6 px-6 pb-6" data-slot="athena-page-sections">
          {!setUp ? (
            <HpcSetup connection={connection} />
          ) : (
            <>
              {connection.state === 'not_connected' || connection.state === 'lost' ? (
                <HpcPageNotice
                  action={HPC_STATUS.connect}
                  onAction={connectToHpc}
                  text={connection.state === 'lost' ? hpcStatusSentence(connection) : HPC_PAGE.notConnected}
                />
              ) : null}
              {sections.map(({ id, Section, title }) => (
                <section
                  className="grid gap-2"
                  // Beside each other in the new look when both are short (look/pages.css).
                  data-short={id === 'sessions' || id === 'trash' ? '' : undefined}
                  data-slot="athena-page-section"
                  data-testid={`athena-hpc-page-section-${id}`}
                  key={id}
                >
                  <h2 className="text-section text-foreground">{title}</h2>
                  <Section connected={connected} />
                </section>
              ))}
            </>
          )}
        </div>
      </div>
    </PageSearchShell>
  )
}

/** "Open HPC" among the actions of the status item's popover: closes the popover and opens the page. */
function OpenHpcPageAction() {
  const on = useStore($hpcPageOn)
  const close = useCloseHpcStatusPopover()
  const navigate = useNavigate()

  if (!on) {
    return null
  }

  return (
    <Button
      data-testid="athena-hpc-status-open-page"
      onClick={() => {
        close()
        navigateToWorkspacePage(navigate, HPC_PAGE_ROUTE)
      }}
      size="sm"
      variant="outline"
    >
      {HPC_PAGE.open}
    </Button>
  )
}

// ── Where the page is ───────────────────────────────────────────────────────

/** The core rows of the navigation down to Artifacts: the row "HPC" goes right after them. */
const ROWS_ABOVE = ['new-session', 'capabilities', 'messaging', 'artifacts'] as const

function register(): () => void {
  return registry.registerMany([
    {
      area: ROUTES_AREA,
      data: { path: HPC_PAGE_ROUTE } satisfies RouteContribution,
      id: HPC_PAGE_ID,
      render: () => (
        <>
          <JobPageSeen place="hpc" />
          <HpcPage />
        </>
      ),
      source: 'athena',
      title: HPC_PAGE.title
    },
    {
      area: SIDEBAR_NAV_AREA,
      data: {
        codicon: 'server',
        label: HPC_PAGE.title,
        path: HPC_PAGE_ROUTE,
        trailing: HpcRowStatus
      } satisfies SidebarNavContribution,
      id: HPC_PAGE_ID,
      source: 'athena'
    },
    // Contributed rows go after every core row. This puts the row below Artifacts, above Scheduled jobs. It is
    // ordered last, so an order a plugin contributes still wins.
    {
      area: SIDEBAR_NAV_PREFS_AREA,
      data: { order: [...ROWS_ABOVE, HPC_PAGE_ID] } satisfies SidebarNavPrefsContribution,
      id: HPC_PAGE_ID,
      order: 1000,
      source: 'athena'
    },
    {
      area: HPC_STATUS_AREAS.actions,
      id: HPC_PAGE_ID,
      render: () => <OpenHpcPageAction />,
      source: 'athena'
    }
  ])
}

/**
 * Put the page, its row and "Open HPC" in the app while rows F19 and F20 are on, and take them out when one goes
 * off. Called once at boot: the config main verified is there before the app renders, so the page is there when a
 * reload goes back to it. Returns the removal.
 */
export function installHpcPage(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcPageOn.subscribe(on => {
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

/** `/hpc` and anything under it. */
export const isHpcPagePath = (pathname: string): boolean =>
  pathname === HPC_PAGE_ROUTE || pathname.startsWith(`${HPC_PAGE_ROUTE}/`)

/**
 * For the app route guard: `/hpc` is open in the Athena build while the page is not there (row F19 is off; row F20
 * off is the feature filter's own answer). A stock build has no such page and is left as it is.
 */
export function useHpcPageRefused(pathname: string): boolean {
  const on = useStore($hpcPageOn)
  const snapshot = useStore($clientConfig)

  return isHpcPagePath(pathname) && !on && Boolean(snapshot) && snapshot?.variant !== 'stock'
}
