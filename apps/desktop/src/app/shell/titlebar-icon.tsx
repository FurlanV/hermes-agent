import { useLookTitlebarIcon } from '@/athena/look/titlebar-icons'
import { Codicon } from '@/components/ui/codicon'
import { cn } from '@/lib/utils'

import { titlebarIconSizeCss } from './titlebar'

/** Titlebar-cluster glyph — 13.9px inline (see titlebarIconSizeCss). */
export function TitlebarIcon({
  className,
  name,
  size = titlebarIconSizeCss(),
  spinning
}: {
  className?: string
  name: string
  size?: number | string
  spinning?: boolean
}) {
  // Athena (F37): the look draws some of them itself.
  const LookIcon = useLookTitlebarIcon(name)

  if (LookIcon) {
    return <LookIcon aria-hidden className={className} size="1.0625rem" stroke={1.6} />
  }

  return <Codicon className={cn('leading-none', className)} name={name} size={size} spinning={spinning} />
}
