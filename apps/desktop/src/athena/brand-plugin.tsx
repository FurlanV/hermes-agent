import { CHAT_EMPTY_AREA, type ChatEmptyProps, type HermesPlugin } from '@hermes/plugin-sdk'

import { athenaBrandActive } from './brand-text'
import branding from './branding.json'
import { StartComposer } from './look/start-composer'
import { AthenaSplash } from './splash'

/**
 * Bundled through src/plugins/athena-brand/plugin.tsx (the bundled-plugin
 * glob). The splash registers first in `chat.empty` (lowest order), so other
 * cards in that area, like the Athena sign-in card, sit below it. The Athena
 * skin is the default through DEFAULT_SKIN_NAME, so no theme request is needed. A
 * stock build contributes nothing: its empty chat is upstream's.
 */
const athenaBrand: HermesPlugin = {
  id: 'athena-brand',
  name: `${branding.display} branding`,
  description: `The ${branding.display} splash on an empty chat.`,
  register(ctx) {
    if (!athenaBrandActive()) {
      return
    }

    ctx.register({
      id: 'splash',
      area: CHAT_EMPTY_AREA,
      order: -1000,
      data: {
        render: (_props: ChatEmptyProps) => <AthenaSplash />
      }
    })
    // With the Athena look (row F37), the message box stands in the middle of the splash.
    ctx.register({
      id: 'start-composer',
      area: CHAT_EMPTY_AREA,
      order: -999,
      data: {
        render: (_props: ChatEmptyProps) => <StartComposer />
      }
    })
  }
}

export default athenaBrand
