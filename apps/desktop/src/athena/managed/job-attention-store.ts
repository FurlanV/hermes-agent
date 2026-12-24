/**
 * What the left panel knows of the user's jobs (F37 slice 22), over the pure rules of job-attention.ts.
 *
 * - The HPC jobs are `$hpcJobsView`, which `followHpcJobsView` reads already. Expedition's overview had no such
 *   follower: only its page read it. `followExpeditionOverview` reads it every two minutes while the look is on, the
 *   key works and the window is visible; main answers a read within a minute of the last from what it kept, and the
 *   page's own reads arrive here too, so the count is the page's.
 * - A failure is seen when its chat is the one the user works in, or its page shows (`pageSeen`), in a visible window.
 */

import { computed } from 'nanostores'

import { $workspaceIsPage } from '@/app/routes'
import { persistentAtom } from '@/lib/persisted'
import { $sessions, lineageAliases } from '@/store/session'
import { $focusedSessionIsTile, $focusedStoredSessionId } from '@/store/session-focus'

import { $athenaLook } from '../look/look'

import { $expedition, $expeditionOn } from './expedition'
import { expeditionExpiryLabel } from './expedition-expiry'
import { expeditionItemState } from './expedition-status-item'
import { $expeditionOverview, $expeditionPageChanged, readExpeditionOverview } from './expedition-view'
import { $hpcConnection, $hpcSetUp } from './hpc-connection'
import { $hpcJobsView } from './hpc-jobs-view'
import {
  type AttentionJob,
  expeditionAttentionJobs,
  expeditionNote,
  hpcAttentionJobs,
  hpcNote,
  type JobFailures,
  type JobPlace,
  jobsByChat,
  NO_FAILURES,
  placeCounts,
  placeStatus,
  readFailures,
  seeFailures
} from './job-attention'

/** How often Expedition's overview is read for the count, while the window is visible. */
export const EXPEDITION_OVERVIEW_PACE_MS = 120_000

/** Where the failures are kept on this computer. */
export const JOB_FAILURES_KEY = 'athena.desktop.jobs.failures'

const isJob = (value: unknown): value is AttentionJob =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as AttentionJob).key === 'string' &&
  ((value as AttentionJob).chat === null || typeof (value as AttentionJob).chat === 'string') &&
  ['expedition', 'hpc'].includes((value as AttentionJob).place)

/** What was stored, without what this build cannot read. */
function decodeFailures(raw: string): JobFailures {
  const { seen, unseen } = JSON.parse(raw) as { seen?: unknown; unseen?: unknown }

  return {
    seen: Array.isArray(seen) ? seen.filter(key => typeof key === 'string') : [],
    unseen: Array.isArray(unseen) ? unseen.filter(isJob).map(job => ({ ...job, state: 'failed' as const })) : []
  }
}

export const $jobFailures = persistentAtom<JobFailures>(JOB_FAILURES_KEY, NO_FAILURES, {
  decode: decodeFailures,
  encode: value => JSON.stringify(value)
})

const update = (change: (kept: JobFailures) => JobFailures): void => {
  const kept = $jobFailures.get()
  const next = change(kept)

  if (next !== kept) {
    $jobFailures.set(next)
  }
}

const $jobs = computed([$hpcJobsView, $expeditionOverview], (hpc, overview) => [
  ...hpcAttentionJobs(hpc.jobs),
  ...expeditionAttentionJobs(overview)
])

/** What each connection has to say, and whether the page is set up. */
const $places = computed([$hpcConnection, $hpcSetUp, $expedition], (hpc, hpcSetUp, expedition) => {
  const state = expedition ? expeditionItemState(expedition) : 'not_set_up'
  const expiry = expeditionExpiryLabel(expedition?.expiring ?? [])

  return {
    expedition: {
      note: expeditionNote(state, Boolean(expedition?.paused)),
      ready: state !== 'not_set_up',
      warning: expiry && expiry[0]!.toUpperCase() + expiry.slice(1)
    },
    hpc: { note: hpcNote(hpc.state), ready: hpcSetUp }
  }
})

/** What each page's row says at its right. */
export const $placeStatuses = computed([$jobs, $jobFailures, $places], (jobs, failures, places) => ({
  expedition: placeStatus({ ...placeCounts('expedition', jobs, failures), ...places.expedition }),
  hpc: placeStatus({ ...placeCounts('hpc', jobs, failures), ...places.hpc })
}))

/** The jobs of each chat, under every id a row may hold for it. */
export const $jobsByChat = computed([$athenaLook, $jobs, $jobFailures, $sessions], (on, jobs, failures, sessions) =>
  on ? jobsByChat(jobs, failures, chat => lineageAliases(chat, sessions)) : {}
)

const visible = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible'

/** The user has a place's page in front of them, with its list: its failures are seen. */
export function pageSeen(place: JobPlace): void {
  const listed = place === 'hpc' ? $hpcJobsView.get().at !== null : $expeditionOverview.get() !== null

  if (listed && visible()) {
    update(kept => seeFailures(kept, job => job.place === place))
  }
}

/** The failures of the chat the user works in are seen, unless a page is in front of it. */
function chatSeen(): void {
  const open = $workspaceIsPage.get() && !$focusedSessionIsTile.get() ? null : $focusedStoredSessionId.get()

  if (open && visible()) {
    const ids = lineageAliases(open, $sessions.get())

    update(kept => seeFailures(kept, job => job.chat !== null && ids.includes(job.chat)))
  }
}

/** Read the overview now and every two minutes, while it may be read. Returns the stop. */
function followExpeditionOverview(): () => void {
  let timer: null | ReturnType<typeof setInterval> = null
  let last = -Infinity

  const $readable = computed(
    [$expeditionOn, $expedition],
    (on, state) => on && state !== null && ['connected', 'not_checked'].includes(expeditionItemState(state))
  )

  const read = () => {
    last = Date.now()
    void readExpeditionOverview()
  }

  const follow = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }

    if ($readable.get() && visible()) {
      if (Date.now() - last >= EXPEDITION_OVERVIEW_PACE_MS) {
        read()
      }

      timer = setInterval(read, EXPEDITION_OVERVIEW_PACE_MS)
    }
  }

  const offs = [
    $readable.subscribe(readable => {
      // Another key, or none: what was read is not known to be this user's.
      if (!readable && !$expedition.get()?.key.saved) {
        $expeditionOverview.set(null)
        last = -Infinity
      }

      follow()
    }),
    $expeditionPageChanged.listen(() => $readable.get() && visible() && read())
  ]

  document.addEventListener('visibilitychange', follow)

  return () => {
    offs.forEach(off => off())
    document.removeEventListener('visibilitychange', follow)

    if (timer) {
      clearInterval(timer)
    }
  }
}

/** Keep all of this up to date while the look is on. Called once at boot; returns the removal. */
export function followJobAttention(): () => void {
  let offs: (() => void)[] = []

  const stop = () => {
    offs.forEach(off => off())
    offs = []
  }

  const start = () => {
    // Another window saw a failure, or read one.
    const stored = (event: StorageEvent) => {
      if (event.key === JOB_FAILURES_KEY && event.newValue !== null) {
        $jobFailures.set(decodeFailures(event.newValue))
      }
    }

    window.addEventListener('storage', stored)
    document.addEventListener('visibilitychange', chatSeen)

    offs = [
      () => window.removeEventListener('storage', stored),
      () => document.removeEventListener('visibilitychange', chatSeen),
      // Only a whole list says that a failure is gone from it.
      $hpcJobsView.subscribe(view => {
        if (view.at !== null && view.accountingRead) {
          update(kept => readFailures(kept, 'hpc', hpcAttentionJobs(view.jobs)))
        }
      }),
      $expeditionOverview.subscribe(overview => {
        if (overview) {
          update(kept => readFailures(kept, 'expedition', expeditionAttentionJobs(overview)))
        }
      }),
      // After the lists: a failure that arrives in the open chat is seen at once.
      computed([$jobFailures, $focusedStoredSessionId, $focusedSessionIsTile, $workspaceIsPage, $sessions], () => ({})).subscribe(
        chatSeen
      ),
      followExpeditionOverview()
    ]
  }

  const off = $athenaLook.subscribe(on => {
    stop()

    if (on) {
      start()
    }
  })

  return () => {
    off()
    stop()
  }
}
