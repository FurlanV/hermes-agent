/**
 * F37b: in Simple mode a chat shows its name in place of tabs (on by default). Advanced keeps its tabs.
 *
 * One chat is then in front at a time: a new chat and a chat opened from a search or a notification take its place
 * instead of stacking a tab nobody sees. The chat that was there keeps running, and stays in the left panel.
 * What is still opened beside it (a file preview, "Open in new tab", a split) is listed under the name
 * (chat-header.tsx).
 */

import { computed } from 'nanostores'

import { $interfaceMode } from '@/store/interface-mode'

import { rowIsOn } from '../look/look'

import { $clientConfig } from './client-config'

export const CHAT_NAME_FEATURE = 'F37b'

export const $chatNameInsteadOfTabs = computed(
  [$clientConfig, $interfaceMode],
  (snapshot, mode) => mode === 'simple' && rowIsOn(snapshot, CHAT_NAME_FEATURE)
)
