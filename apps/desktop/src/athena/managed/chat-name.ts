/**
 * F37b: a chat shows its name in place of tabs, in Simple and in Advanced (on by default). Off, both have tabs.
 *
 * One chat is then in front at a time: a new chat and a chat opened from a search or a notification take its place
 * instead of stacking a tab nobody sees. The chat that was there keeps running, and stays in the left panel.
 * What is still opened beside it (a file preview, "Open in new tab", a split) is listed under the name
 * (chat-header.tsx).
 *
 * The tool panels follow: a closed terminal leaves no tab or rail behind, and the left panel has no tabs while the
 * chats are in front, also with a terminal stacked behind them. The terminal's shortcut and ⌘K open it.
 */

import { computed } from 'nanostores'

import { $showsAdvancedChrome } from '@/store/interface-mode'

import { rowIsOn } from '../look/look'

import { $clientConfig } from './client-config'

export const CHAT_NAME_FEATURE = 'F37b'

export const $chatNameInsteadOfTabs = computed($clientConfig, snapshot => rowIsOn(snapshot, CHAT_NAME_FEATURE))

/** Whether a closed terminal leaves its rail or tab in the window: in Advanced, and only while there are tabs. */
export const $closedToolRail = computed(
  [$showsAdvancedChrome, $chatNameInsteadOfTabs],
  (advanced, name) => advanced && !name
)

/** The left panel's pane, as controller.tsx registers it. The layout store reads this file, so it is not asked of it. */
export const LEFT_PANEL_PANE_ID = 'sessions'

/** The left panel with its chats in front, and nothing else in its zone but tool panels, which have a shortcut. */
export const quietPanelStrip = (
  active: string,
  shown: readonly string[],
  isToolPanel: (id: string) => boolean
): boolean =>
  $chatNameInsteadOfTabs.get() &&
  active === LEFT_PANEL_PANE_ID &&
  shown.every(id => id === LEFT_PANEL_PANE_ID || isToolPanel(id))

/** The left panel, when it is stacked with the tool panel that closes. Closing the left panel itself still folds it. */
export const panelHandoff = (panes: readonly string[], closing: string): null | string =>
  $chatNameInsteadOfTabs.get() && closing !== LEFT_PANEL_PANE_ID && panes.includes(LEFT_PANEL_PANE_ID)
    ? LEFT_PANEL_PANE_ID
    : null
