import { useMemo } from 'react'

import { Slot as ContribSlot } from '@/contrib/react/slot'
import { useStoresSelector } from '@/lib/use-session-slice'
import { $sessionStates } from '@/store/session-states'

import { COMPOSER_AREAS } from './contrib'
import { ComposerSessionProvider } from './scope'

/** The `composer.top` banner seam, told which session's composer it sits in: contributions read
 *  it through `useComposerSession` (the SDK door), the runtime id mapped to its stored id. */
export function ComposerTopSlot({
  // Athena (F20 slice 10): `composer.actions` is told its session the same way, for the HPC session chip.
  area = COMPOSER_AREAS.top,
  sessionId: id
}: {
  area?: string
  sessionId?: null | string
}) {
  const sessionId = id ?? null

  const storedSessionId = useStoresSelector([$sessionStates], () =>
    sessionId ? ($sessionStates.get()[sessionId]?.storedSessionId ?? sessionId) : null
  )

  const value = useMemo(() => ({ sessionId, storedSessionId }), [sessionId, storedSessionId])

  return (
    <ComposerSessionProvider value={value}>
      <ContribSlot area={area} />
    </ComposerSessionProvider>
  )
}
