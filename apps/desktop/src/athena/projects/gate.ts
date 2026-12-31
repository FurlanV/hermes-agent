/**
 * F39, the Project section: the switch every surface of it in the window asks (slice 01).
 *
 * `$projectWorkOn` is true in the Athena build with row F39 on and Athena's folders (row F18), because the tickets are on
 * a project's page. Off, that page is the one F18 and F37 have, and the plugin and main are asked nothing.
 */

import { computed, type ReadableAtom } from 'nanostores'

import { PROJECTS_FEATURE } from '../../../electron/athena/project-run-types'
import { $athenaFoldersOn } from '../folders/gate'
import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

export const $projectWorkOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $athenaFoldersOn],
  (snapshot, folders) => folders && rowIsOn(snapshot, PROJECTS_FEATURE)
)
