/** F37: what the look adds to the card that asks before a command runs (tool/approval.tsx). With it off, Hermes's own. */

import { IconPlayerPlay } from '@tabler/icons-react'
import type { ReactNode } from 'react'

import { useI18n } from '@/i18n'

import { athenaBrandActive } from '../brand-text'

import { useAthenaLook } from './look'

/** The question over the command, in English. `described`: the card shows a description, as it has no command. */
export function ApprovalTitle({ children, described }: { children: ReactNode; described: boolean }) {
  const { locale } = useI18n()

  return useAthenaLook() && athenaBrandActive() && locale === 'en'
    ? described
      ? 'Allow this?'
      : 'Run this command?'
    : children
}

export const RunIcon = () =>
  useAthenaLook() ? <IconPlayerPlay aria-hidden className="size-4.25" stroke={1.6} /> : null
