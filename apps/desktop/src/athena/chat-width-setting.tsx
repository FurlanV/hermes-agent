import { useStore } from '@nanostores/react'

import { ListRow, RowFootnoteAction } from '@/app/settings/primitives'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Slider } from '@/components/ui/slider'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'

import {
  $chatWidth,
  $chatWidthSizes,
  CHAT_WIDTH_RANGES,
  resetChatWidthSize,
  setChatWidth,
  setChatWidthSize
} from './chat-width'

/** Settings › Appearance › Chat display › Chat width: the three widths, and the size of the one in use. */
export function ChatWidthSetting({ id }: { id: string }) {
  const { t } = useI18n()
  const copy = t.settings.appearance
  const width = useStore($chatWidth)
  const size = useStore($chatWidthSizes)[width]
  const { initial, max, min, step, unit } = CHAT_WIDTH_RANGES[width]
  const names = { comfortable: copy.chatWidthComfortable, full: copy.chatWidthFull, wide: copy.chatWidthWide }
  const readout = unit === 'px' ? `${size} px` : `${size}%`

  return (
    <ListRow
      action={
        <div className="flex flex-col gap-2.5 @2xl:items-end">
          <SegmentedControl
            onChange={next => {
              triggerHaptic('selection')
              setChatWidth(next)
            }}
            options={[
              { id: 'comfortable', label: names.comfortable },
              { id: 'wide', label: names.wide },
              { id: 'full', label: names.full }
            ]}
            value={width}
          />
          <div className="flex items-center gap-3">
            <Slider
              aria-label={`${copy.chatWidthTitle}: ${names[width]}`}
              aria-valuetext={readout}
              max={max}
              min={min}
              onChange={event => {
                triggerHaptic('selection')
                setChatWidthSize(width, Number(event.target.value))
              }}
              step={step}
              value={size}
            />
            <span className="w-13 text-right text-[length:var(--conversation-caption-font-size)] tabular-nums text-(--ui-text-tertiary)">
              {readout}
            </span>
          </div>
        </div>
      }
      below={
        size !== initial && (
          <RowFootnoteAction onClick={() => resetChatWidthSize(width)}>{t.keybinds.reset}</RowFootnoteAction>
        )
      }
      description={copy.chatWidthDesc}
      id={id}
      title={copy.chatWidthTitle}
    />
  )
}
