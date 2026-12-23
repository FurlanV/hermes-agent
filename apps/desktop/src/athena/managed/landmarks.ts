/**
 * F36 slice 20: the page's `main` landmark, for screen readers. There is one visible `main` at a time.
 *
 * - The zone of the layout that holds the workspace (the chat, HPC, Capabilities, Artifacts and every other page) is
 *   `main`, so the pages in it draw none of their own.
 * - A full-screen overlay (Settings, Scheduled jobs, Profiles…) covers that zone and is a page itself. While one is
 *   open its content is `main` and the zone is not.
 *
 * The left panel is a `nav`; its label is on the panel (src/app/chat/sidebar/index.tsx).
 */

import { useContext } from 'react'
import { UNSAFE_LocationContext as LocationContext } from 'react-router'

import { appViewForPath, isOverlayView } from '@/app/routes'

/** Whether a full-screen overlay is the page. Unlike `useLocation`, it answers without a router (tests, plugins). */
function useOverlayIsPage(): boolean {
  const pathname = useContext(LocationContext)?.location?.pathname

  return pathname !== undefined && isOverlayView(appViewForPath(pathname))
}

/** The role of a zone of the layout, given the panes in it. */
export function useZoneLandmark(panes: readonly string[]): 'main' | undefined {
  const overlayIsPage = useOverlayIsPage()

  return panes.includes('workspace') && !overlayIsPage ? 'main' : undefined
}

/** The role of an overlay panel's content. A panel a plugin draws inside its own page is already in that `main`. */
export function useOverlayLandmark(): 'main' | undefined {
  return useOverlayIsPage() ? 'main' : undefined
}
