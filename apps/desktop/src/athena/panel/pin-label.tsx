import { useInPanel } from './context'

/** F24: "Pin" and "Unpin" in a chat's menu, with the shortcut the empty Pinned section told before. */
export function PinMenuLabel({ label }: { label: string }) {
  const sections = useInPanel()

  return (
    <>
      <span>{label}</span>
      {sections && <span className="ml-auto pl-4 text-label text-(--ui-text-tertiary)">⇧ Click</span>}
    </>
  )
}
