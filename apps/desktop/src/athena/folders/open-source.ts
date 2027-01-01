/** Open the message a line of an overview, or a decision (F39 slice 16), comes from. */

import type { OverviewSourceResult } from '@hermes/shared'

import { openMessage } from '../managed/open-message'

import { OVERVIEW_SOURCE_RPC } from './overview'
import { foldersRequest } from './store'

/** `message`: as the source names it. The chat alone opens when the message is gone. */
export const openSource = (chat: string, message: string): Promise<void> =>
  openMessage(() =>
    foldersRequest<OverviewSourceResult>(OVERVIEW_SOURCE_RPC, { message, session_id: chat }).catch(() => ({
      row: null,
      session_id: chat
    }))
  )
