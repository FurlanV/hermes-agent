/**
 * F24: the one place Hermes's chat list (`app/chat/sidebar/index.tsx`) hands its sections to Athena. It passes the
 * pinned chats, then the project tree with the chats, with the props its own section takes.
 */

import { SidebarSessionsSection, type SidebarSessionsSectionProps } from '@/app/chat/sidebar/sessions-section'

export function PanelSection(props: SidebarSessionsSectionProps) {
  return <SidebarSessionsSection {...props} />
}
