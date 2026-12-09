/**
 * F18, project folders: the two switches every F18 surface asks (slice 01).
 *
 * - **Projects (row F18p).** Upstream's project tree, project dialog and project RPCs. `$projectTreeOn` and
 *   `projectDialogAllowed()` read the live feature filter, as every switched-off surface does: in a stock build, in
 *   tests without a filter, and under the `report` or `off` master switch they are always true. The project RPCs
 *   need nothing here: the renderer's JSON-RPC seam refuses `rpc:projects.*` with the row off.
 * - **Folders (row F18).** Athena's own folder behaviour. `$athenaFoldersOn`, `athenaFoldersActive()` and
 *   `useAthenaFolders()` are true only in the Athena build, with row F18's own flag on and Projects reachable:
 *   folders are projects, so with Projects off there are none. Off, or in a stock build, the left panel and the
 *   new-chat actions are upstream's.
 *
 * Upstream files read these through small hooks listed in the F18 table of `src/athena/README.md`.
 */

import { useStore } from '@nanostores/react'
import { computed, type ReadableAtom } from 'nanostores'

import { $projectScope, ALL_PROJECTS, exitProjectScope } from '@/store/project-scope'

import { featureStates } from '../../../electron/athena/feature-registry'
import {
  FOLDERS_FEATURE,
  FOLDERS_UPDATE_RPC,
  PROJECT_DIALOG_ENTRY,
  PROJECT_TREE_ENTRY
} from '../../../electron/athena/project-folders-types'
import { $clientConfig } from '../managed/client-config'
import { $featureFilter, isFeatureAllowed } from '../managed/features'

/** Whether the left panel may show the project tree (row F18p). Upstream's "Project" grouping needs it. */
export const $projectTreeOn: ReadableAtom<boolean> = computed($featureFilter, filter => filter(PROJECT_TREE_ENTRY))

/** Whether a project dialog may open (row F18p): "New project", rename, add a folder. */
export function projectDialogAllowed(): boolean {
  return isFeatureAllowed(PROJECT_DIALOG_ENTRY)
}

/** Live `projectDialogAllowed()`, for a component that offers the dialog. */
export function useProjectDialogAllowed(): boolean {
  return useStore($featureFilter)(PROJECT_DIALOG_ENTRY)
}

/**
 * With Projects switched off, leave an entered project (or Home): the sidebar no longer shows the scope, and a new
 * chat must start where upstream's flat list starts it, not in a project's folder or detached in Home. Called once
 * from `managed/boot.ts`; returns the unsubscribe.
 */
export function installProjectsGate(): () => void {
  return $projectTreeOn.subscribe(on => {
    if (!on && $projectScope.get() !== ALL_PROJECTS) {
      exitProjectScope()
    }
  })
}

/** True in the Athena build with row F18 on and Projects reachable: Athena's folders replace upstream's projects. */
export const $athenaFoldersOn: ReadableAtom<boolean> = computed(
  [$clientConfig, $projectTreeOn],
  (snapshot, projectsOn) =>
    Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(FOLDERS_FEATURE)) &&
    projectsOn
)

/** `$athenaFoldersOn` now, for store code outside React. */
export function athenaFoldersActive(): boolean {
  return $athenaFoldersOn.get()
}

/** `$athenaFoldersOn`, live, for a component. */
export function useAthenaFolders(): boolean {
  return useStore($athenaFoldersOn)
}

/**
 * The RPC upstream's `updateProject` sends (slice 28): `folders.update` while Athena's folders are on, so a renamed
 * managed folder's context file carries the new name at once; upstream's `projects.update` otherwise. Both change
 * the name only: the disk folder keeps the name it was made with, and its chats stay with it.
 */
export function projectUpdateRpc(): string {
  return athenaFoldersActive() ? FOLDERS_UPDATE_RPC : 'projects.update'
}
