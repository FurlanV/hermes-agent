/**
 * F24: the left panel as three sections, Pinned, Projects and Chats, behind feature row F24 (on by default).
 *
 * `$panelSectionsOn` says when the panel is drawn that way: the row is on, Athena's folders are (F18, F18p), and the
 * view is one profile's chats that are not archived. The all-profiles view, Archived, search results and the messaging
 * and scheduled-job sections are always as Hermes draws them.
 */

import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'

import { $sidebarShowArchived } from '@/store/layout'
import { $profiles, $profileScope, ALL_PROFILES } from '@/store/profile'

import { $athenaFoldersOn } from '../folders/gate'
import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

export const PANEL_FEATURE = 'F24'

export const $panelSectionsOn = computed(
  [$clientConfig, $athenaFoldersOn, $profiles, $profileScope, $sidebarShowArchived],
  (snapshot, folders, profiles, scope, archived) =>
    folders && rowIsOn(snapshot, PANEL_FEATURE) && !archived && !(profiles.length > 1 && scope === ALL_PROFILES)
)

export const usePanelSections = (): boolean => useStore($panelSectionsOn)

/** The Projects section, open or closed. Pinned and Chats keep Hermes's own atoms, which a restart also opens again. */
export const $projectsSectionOpen = atom(true)
