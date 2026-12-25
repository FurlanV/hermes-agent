/** F37: the mark before the line that stands for a run of steps: at work, done, or done with a step that failed. */

import { IconAlertTriangle, IconCheck } from '@tabler/icons-react'

import { GlyphSpinner } from '@/components/ui/glyph-spinner'

import { useAthenaLook } from './look'

export function StepMark({ failed, live }: { failed: boolean; live: boolean }) {
  if (!useAthenaLook()) {
    return null
  }

  const Mark = failed ? IconAlertTriangle : IconCheck

  return (
    <span aria-hidden data-slot="athena-step-mark">
      {live ? <GlyphSpinner spinner="breathe" /> : <Mark className="size-4.25" stroke={1.6} />}
    </span>
  )
}
