/**
 * F18, project folders: the renderer's cache of "Where project folders are kept" (slice 07). The backend holds and applies the
 * setting (`folders.location`, `folders.set_location`); this keeps its last answer for the Settings row and the create
 * dialog.
 */

import { atom, computed, type ReadableAtom } from 'nanostores'

import { type FoldersConfig, foldersConfig } from '../../../electron/athena/folders-config'
import { FOLDERS_LOCATION_RPC, FOLDERS_SET_LOCATION_RPC } from '../../../electron/athena/project-folders-types'
import { $clientConfig } from '../managed/client-config'

import { foldersRequest } from './store'

/** `hermes_cli/athena_folders_location.py::FoldersLocation.to_dict` (the contract's `FoldersLocationInfo`). */
export interface FoldersLocationInfo {
  /** What applies with no choice of the user's own. */
  default: string
  /** As written; may start with `~`. */
  location: string
  /** An administrator fixed it for the role (slice 29). */
  locked: boolean
  /** `location` made absolute. */
  path: string
  /** The setting's name, "Where project folders are kept". */
  setting: string
  source: 'admin' | 'default' | 'user'
}

/** The backend's last answer, or null before the first one. */
export const $foldersLocation = atom<FoldersLocationInfo | null>(null)

/** Ask the backend where new folders are made. */
export async function loadFoldersLocation(): Promise<FoldersLocationInfo> {
  const info = await foldersRequest<FoldersLocationInfo>(FOLDERS_LOCATION_RPC)

  $foldersLocation.set(info)

  return info
}

/** Store the user's choice (null: back to the default). The backend refuses it while an administrator locked it. */
export async function setFoldersLocation(location: null | string): Promise<FoldersLocationInfo> {
  const info = await foldersRequest<FoldersLocationInfo>(FOLDERS_SET_LOCATION_RPC, { location })

  $foldersLocation.set(info)

  return info
}

/**
 * What the role's signed client config says (slice 29): the admin's location and lock. Not set in a stock build or
 * with no snapshot. The backend's answer (`$foldersLocation`) is the authority; this shows a lock before the applier's
 * write has reached the backend.
 */
export const $adminFoldersLocation: ReadableAtom<FoldersConfig> = computed($clientConfig, snapshot =>
  snapshot && snapshot.variant !== 'stock' ? foldersConfig(snapshot) : { location: null, locked: false }
)
