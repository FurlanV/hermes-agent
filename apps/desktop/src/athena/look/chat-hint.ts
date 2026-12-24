/**
 * F37: what an empty message box says while the look is on: one hint in a new chat, another once the chat has messages
 * (../brand-text.ts has both). Undefined in a language that keeps Hermes's lists, and with the look off.
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { useMemo } from 'react'

import { useComposerScope } from '@/app/chat/composer/scope'
import { useI18n } from '@/i18n'

import { useAthenaLook } from './look'

export function useChatHint(): string | undefined {
  const { composer } = useI18n().t
  const { $messages } = useComposerScope()
  const started = useStore(useMemo(() => computed($messages, messages => messages.length > 0), [$messages]))
  const hints = started ? composer.followUpPlaceholders : composer.newSessionPlaceholders

  return useAthenaLook() && hints.length === 1 ? hints[0] : undefined
}
