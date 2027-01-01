/**
 * F39, the Project section: the switch every surface of it in the window asks (slice 01).
 *
 * `$projectWorkOn` is true in the Athena build with row F39 on and Athena's folders (row F18), because the tickets are on
 * a project's page. Off, that page is the one F18 and F37 have, and the plugin and main are asked nothing.
 *
 * `$projectTabsOn` also needs the look (row F37): the page's tabs, the one row in the left panel and the tabs above a
 * chat (slice 03) are drawn for it. Without it the page is F18's and the panel has its tree.
 *
 * `$suggestionsOn` is row F39b (slice 08): the tasks picked up from chats, on the Backlog tab and beside a chat. They are
 * shown on those tabs, so it needs them.
 *
 * `$projectFilesOn` is row F39e (slice 12): the Files tab lists what is in all places of the project. Off, it has the list
 * F37 made, of the project's own folder.
 *
 * `$projectBoardOn` is row F39f (slice 14): the tab Board, and what other tabs have for it.
 *
 * `$planningOn` is row F39c (slice 09): a ticket becomes a plan. It is on a ticket's page, so it needs `$projectWorkOn`
 * alone. Off, a plan that exists can still be read.
 *
 * `$smallJobsOn` is row F39d (slice 17): in a project at "Runs small jobs" a small job of a plan's slice starts without a
 * question. It needs the plans and the HPC. Main decides about each job; this only shows what there is to see of it.
 *
 * `$projectInboxOn` is row F39g (slice 20): the Inbox of all projects, a page of its own with its row in the left panel.
 * It shows the rows of the Overview and leads to the tabs, so it needs them.
 */

import { computed, type ReadableAtom } from 'nanostores'

import { HPC_CLUSTER_FEATURE } from '../../../electron/athena/hpc-cluster-types'
import { PROJECTS_FEATURE } from '../../../electron/athena/project-run-types'
import { SMALL_JOBS_FEATURE } from '../../../electron/athena/project-small-job-types'
import { $athenaFoldersOn } from '../folders/gate'
import { $athenaLook, rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

/** Tasks picked up from chats. It needs row F39. */
const PICKED_UP_FEATURE = 'F39b'
/** A ticket becomes a plan. It needs row F39. */
const PLANNING_FEATURE = 'F39c'
/** The board. It needs row F39. */
const BOARD_FEATURE = 'F39f'
/** The Inbox of all projects. It needs row F39. */
const INBOX_FEATURE = 'F39g'

/** The files of all places. It needs row F39. */
const ALL_FILES_FEATURE = 'F39e'

export const $projectWorkOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $athenaFoldersOn],
  (snapshot, folders) => folders && rowIsOn(snapshot, PROJECTS_FEATURE)
)

export const $projectTabsOn: ReadableAtom<boolean> = computed([$projectWorkOn, $athenaLook], (work, look) => work && look)

export const $planningOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectWorkOn],
  (snapshot, work) => work && rowIsOn(snapshot, PLANNING_FEATURE)
)

export const $smallJobsOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $planningOn],
  (snapshot, plans) => plans && rowIsOn(snapshot, SMALL_JOBS_FEATURE) && rowIsOn(snapshot, HPC_CLUSTER_FEATURE)
)

export const $suggestionsOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectTabsOn],
  (snapshot, tabs) => tabs && rowIsOn(snapshot, PICKED_UP_FEATURE)
)

export const $projectFilesOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectTabsOn],
  (snapshot, tabs) => tabs && rowIsOn(snapshot, ALL_FILES_FEATURE)
)

export const $projectBoardOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectTabsOn],
  (snapshot, tabs) => tabs && rowIsOn(snapshot, BOARD_FEATURE)
)

export const $projectInboxOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectTabsOn],
  (snapshot, tabs) => tabs && rowIsOn(snapshot, INBOX_FEATURE)
)
