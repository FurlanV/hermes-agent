import { useStore } from '@nanostores/react'

import { ListRow } from '@/app/settings/primitives'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'

import { $chatWidth, setChatWidth } from './chat-width'

/** Settings › Appearance › Chat display › Chat width. */
export function ChatWidthSetting({ id }: { id: string }) {
  const { t } = useI18n()
  const copy = t.settings.appearance

  return (
    <ListRow
      action={
        <SegmentedControl
          onChange={width => {
            triggerHaptic('selection')
            setChatWidth(width)
          }}
          options={[
            { id: 'comfortable', label: copy.chatWidthComfortable },
            { id: 'wide', label: copy.chatWidthWide },
            { id: 'full', label: copy.chatWidthFull }
          ]}
          value={useStore($chatWidth)}
        />
      }
      description={copy.chatWidthDesc}
      id={id}
      title={copy.chatWidthTitle}
    />
  )
}
