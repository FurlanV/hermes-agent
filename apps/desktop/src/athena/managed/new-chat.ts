import { freshDraftScope, requestComposerDraftSync, takeSessionDraft } from '@/store/composer'

import { $chatNameInsteadOfTabs } from './chat-name'

/**
 * F37b: what a "New chat" button or shortcut passes on. Text typed in a new chat and not sent has no row in the left panel to
 * go back to, and without tabs no tab either: New chat is the way back to it, so it keeps that text.
 */
export function newChatOptions(): { rotateFreshDraftKey: false } | undefined {
  if (!$chatNameInsteadOfTabs.get()) {
    return undefined
  }

  // The message box saves what is typed after a pause; take the last words too.
  requestComposerDraftSync('flush', 'main')
  const draft = takeSessionDraft(freshDraftScope())

  return draft.text.trim() || draft.attachments.length > 0 ? { rotateFreshDraftKey: false } : undefined
}
