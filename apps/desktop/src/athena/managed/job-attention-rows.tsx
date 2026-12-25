/**
 * The user's jobs in the left panel (F37 slice 22): what is at the right of the HPC and Expedition rows, the mark on a
 * chat's row, and what tells the store that a page was seen. The rules are in job-attention.ts; nothing here shows
 * while the look is off.
 *
 * - The rows' part goes in through the page's own navigation contribution (`SidebarNavContribution.trailing`), so it is
 *   inside the row's button: a screen reader hears "HPC, 1 running" as one item.
 * - The chat's mark is a `sessionRow.trailing` contribution. While it shows, look/nav.css hides the row's dot and arc,
 *   so the row has one mark.
 */

import { useStore } from '@nanostores/react'
import { IconCloud, IconServer2 } from '@tabler/icons-react'
import { useEffect } from 'react'

import { usePaneVisible } from '@/components/pane-shell/pane-visibility'
import { Tip } from '@/components/ui/tooltip'
import { registry } from '@/contrib/registry'
import { SESSION_ROW_AREAS, type SessionRowSlotContribution } from '@/lib/session-row-slots'
import { useStoreSelector } from '@/lib/use-session-slice'
import { $sessionDotStateById } from '@/store/session-dot-state'

import { useAthenaLook } from '../look/look'
import { PANEL_ICON_STROKE } from '../look/nav'

import { $expeditionOverview } from './expedition-view'
import { $hpcJobsView } from './hpc-jobs-view'
import { chatRowMark, type JobPlace } from './job-attention'
import { $jobsByChat, $placeStatuses, followJobAttention, pageSeen } from './job-attention-store'

const JOB_PLACES = {
  expedition: { Icon: IconCloud, name: 'Expedition' },
  hpc: { Icon: IconServer2, name: 'HPC' }
} as const satisfies Record<JobPlace, unknown>

function PlaceRowStatus({ place }: { place: JobPlace }) {
  const look = useAthenaLook()
  const status = useStoreSelector($placeStatuses, statuses => statuses[place])

  return look && status ? (
    <span data-athena-job-status={status.tone} data-slot="nav-job-status">
      <span className="sr-only">{`, ${status.text}`}</span>
      <span aria-hidden>{status.text}</span>
    </span>
  ) : null
}

/** What the HPC and Expedition pages put at the right of their row in the left panel. */
export const HpcRowStatus = () => <PlaceRowStatus place="hpc" />
export const ExpeditionRowStatus = () => <PlaceRowStatus place="expedition" />

/** Beside a page's content: while the page shows, its failures are seen, also the ones that arrive then. */
export function JobPageSeen({ place }: { place: JobPlace }) {
  const look = useAthenaLook()
  const visible = usePaneVisible()
  const hpc = useStore($hpcJobsView)
  const overview = useStore($expeditionOverview)

  useEffect(() => {
    if (!look || !visible) {
      return
    }

    const seen = () => pageSeen(place)

    seen()
    document.addEventListener('visibilitychange', seen)

    return () => document.removeEventListener('visibilitychange', seen)
  }, [hpc, look, overview, place, visible])

  return null
}

/** "Failed", or the page's own icon while a job of the chat runs. Nothing when the row's dot has more to say. */
export function ChatJobMark({ sessionId }: { sessionId: string }) {
  const jobs = useStoreSelector($jobsByChat, chats => chats[sessionId])
  const mark = useStoreSelector($sessionDotStateById, dots => chatRowMark(dots[sessionId] ?? 'idle', jobs))

  if (mark === 'failed') {
    const label = `${JOB_PLACES[jobs!.failed!].name} job failed`

    return (
      <Tip label={label}>
        <span aria-label={label} data-athena-job-mark="failed" role="img">
          Failed
        </span>
      </Tip>
    )
  }

  if (mark === 'job-running') {
    const { Icon } = JOB_PLACES[jobs!.running[0]!]
    const label = `Job running on ${jobs!.running.map(place => JOB_PLACES[place].name).join(' and ')}`

    return (
      <Tip label={label}>
        <span aria-label={label} data-athena-job-mark="running" role="img">
          <Icon aria-hidden className="size-4" stroke={PANEL_ICON_STROKE} />
        </span>
      </Tip>
    )
  }

  return null
}

/** Put the mark on the chats' rows and follow the jobs, while the look is on. Called once at boot. */
export function installJobAttention(): () => void {
  const remove = registry.register({
    area: SESSION_ROW_AREAS.trailing,
    data: { render: ({ sessionId }) => <ChatJobMark sessionId={sessionId} /> } satisfies SessionRowSlotContribution,
    id: 'athena-job-mark',
    source: 'athena'
  })

  const unfollow = followJobAttention()

  return () => {
    remove()
    unfollow()
  }
}
