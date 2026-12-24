import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { ListRow, RowFootnoteAction } from '@/app/settings/primitives'
import { findGroupOfPane } from '@/components/pane-shell/tree/model'
import { $layoutTree } from '@/components/pane-shell/tree/store'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Slider } from '@/components/ui/slider'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'

import {
  $chatWidth,
  $chatWidthSizes,
  CHAT_WIDTH_UNITS,
  chatWidthSlider,
  resetChatWidthSize,
  setChatWidth,
  setChatWidthSize,
  setChatWidthUnit
} from './chat-width'

/** The width the chat has. Settings unloads the chat, but its zone of the layout keeps its place and its size. */
function measurePane(): number {
  const tree = $layoutTree.get()
  const zone = tree && findGroupOfPane(tree, 'workspace')

  return (
    (zone && document.querySelector<HTMLElement>(`[data-tree-group="${zone.id}"]`)?.offsetWidth) || window.innerWidth
  )
}

function usePaneWidth(): number {
  const [pane, setPane] = useState(measurePane)

  useEffect(() => {
    // After the frame: the panes have taken their new size by then.
    const measure = () => requestAnimationFrame(() => setPane(measurePane()))
    window.addEventListener('resize', measure)

    return () => window.removeEventListener('resize', measure)
  }, [])

  return pane
}

/** Settings › Appearance › Chat display › Chat width: the three widths, the size of the one in use, and the unit. */
export function ChatWidthSetting({ id }: { id: string }) {
  const { t } = useI18n()
  const copy = t.settings.appearance
  const pane = usePaneWidth()
  const width = useStore($chatWidth)
  const sizes = useStore($chatWidthSizes)
  const { initial, max, min, step, value } = chatWidthSlider(sizes, width, pane)
  const names = { comfortable: copy.chatWidthComfortable, full: copy.chatWidthFull, wide: copy.chatWidthWide }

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
              aria-valuetext={`${value} ${sizes.unit}`}
              max={max}
              min={min}
              onChange={event => {
                triggerHaptic('selection')
                setChatWidthSize(width, Number(event.target.value), pane)
              }}
              step={step}
              value={value}
            />
            <span className="w-9 text-right text-[length:var(--conversation-caption-font-size)] tabular-nums text-(--ui-text-tertiary)">
              {value}
            </span>
            <SegmentedControl
              onChange={unit => {
                triggerHaptic('selection')
                setChatWidthUnit(unit, pane)
              }}
              options={CHAT_WIDTH_UNITS.map(unit => ({ id: unit, label: unit }))}
              value={sizes.unit}
            />
          </div>
        </div>
      }
      below={
        value !== initial && (
          <RowFootnoteAction onClick={() => resetChatWidthSize(width, pane)}>{t.keybinds.reset}</RowFootnoteAction>
        )
      }
      description={copy.chatWidthDesc}
      id={id}
      title={copy.chatWidthTitle}
    />
  )
}
