/**
 * F37 slice 24: the project of a new chat, a button in the message box beside the model.
 *
 * It says the project the chat will be made in, or "No project", until the first message is sent. After that the
 * project is in the chat's header (chat-project.tsx). Choosing is new-chat-project.ts.
 */

import { useStore } from '@nanostores/react'
import { IconFolder } from '@tabler/icons-react'
import { useRef, useState } from 'react'

import { PRIMARY_SESSION_VIEW, useSessionView } from '@/app/chat/session-view'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { releaseTypingFocus } from '@/components/ui/keyboard-first'
import { Tip } from '@/components/ui/tooltip'
import { displayPath, pathLeaf } from '@/lib/display-path'
import { ChevronDown } from '@/lib/icons'
import { useStoresSelector } from '@/lib/use-session-slice'
import { cn } from '@/lib/utils'
import { $hudMode } from '@/store/hud'
import { $activeGatewayProfile, $newChatProfile, $newChatRoute } from '@/store/profile'
import { $projectTree, projectRootCwd, refreshProjectTree } from '@/store/projects'
import { $sessions, sessionMatchesStoredId } from '@/store/session'
import { $botChatSessionIds } from '@/store/session-states'

import { $newChatPlace, chatIsHere, chooseProject, projectOfChat, startProject } from './new-chat-project'
import { $newChatProjectOn, $projectTreeOwner, newChatIsHere } from './new-chat-scope'

export const PROJECT_BUTTON = {
  another: 'Projects are listed for one profile at a time',
  label: (project: string) => `Project: ${project}`,
  none: 'No project',
  start: 'New project…'
} as const

interface NewChatProjectButtonProps {
  compact: boolean
  disabled: boolean
}

export function NewChatProjectButton(props: NewChatProjectButtonProps) {
  const on = useStore($newChatProjectOn)
  const hud = useStore($hudMode)

  return on && !hud ? <ChatOfView {...props} /> : null
}

/** The chat this message box is of: one not made yet, or one in a tab that has a session and no message. */
function ChatOfView(props: NewChatProjectButtonProps) {
  const view = useSessionView()
  const runtimeId = useStore(view.$runtimeId)
  const storedId = useStore(view.$storedId)
  const empty = useStore(view.$messagesEmpty)
  const cwd = useStore(view.$cwd)
  const bots = useStore($botChatSessionIds)
  const sessions = useStore($sessions)

  if (!empty || (storedId && bots.has(storedId))) {
    return null
  }

  if (!runtimeId) {
    // Another place's message box (a project's page) decides itself where its chat goes.
    return storedId || view.$runtimeId !== PRIMARY_SESSION_VIEW.$runtimeId ? null : <DraftProject {...props} />
  }

  // Its messages are still on the way.
  if (storedId && sessions.find(session => sessionMatchesStoredId(session, storedId))?.message_count) {
    return null
  }

  return <EmptyChatProject {...props} cwd={cwd} runtimeId={runtimeId} />
}

function DraftProject(props: NewChatProjectButtonProps) {
  const { folder, project } = useStore($newChatPlace)

  return (
    <ProjectMenuButton
      {...props}
      current={project?.id ?? folder}
      folder={folder}
      // A default directory that no project has: its own name, as the chat does not go to "No project".
      label={project?.label ?? (pathLeaf(folder) || PROJECT_BUTTON.none)}
      runtimeId={null}
    />
  )
}

/** What says whose the chat and the loaded projects are. */
const OWNERS = [$projectTree, $projectTreeOwner, $newChatRoute, $newChatProfile, $activeGatewayProfile, $sessions]

function EmptyChatProject({
  cwd,
  runtimeId,
  ...props
}: NewChatProjectButtonProps & { cwd: string; runtimeId: string }) {
  // Read again when the projects change.
  const project = useStoresSelector(OWNERS, () => projectOfChat(runtimeId, cwd))

  return (
    <ProjectMenuButton
      {...props}
      current={project?.id ?? ''}
      folder={project ? cwd : ''}
      label={project?.label ?? PROJECT_BUTTON.none}
      runtimeId={runtimeId}
    />
  )
}

interface ProjectMenuButtonProps extends NewChatProjectButtonProps {
  /** What is chosen in the menu: a project's id, or empty for none. */
  current: string
  folder: string
  label: string
  runtimeId: null | string
}

function ProjectMenuButton({ compact, current, disabled, folder, label, runtimeId }: ProjectMenuButtonProps) {
  const [open, setOpen] = useState(false)
  const dialogOpens = useRef(false)
  const tree = useStore($projectTree)

  // The view of all profiles mixes the projects of several.
  const listed = useStoresSelector(
    OWNERS,
    () => $projectTreeOwner.get()?.profile !== null && (runtimeId ? chatIsHere(runtimeId) : newChatIsHere())
  )

  const name = PROJECT_BUTTON.label(label)

  const projects = tree
    .filter(node => !node.isNoProject && !node.archived && projectRootCwd(node))
    .sort((a, b) => Number(Boolean(a.isAuto)) - Number(Boolean(b.isAuto)))

  const choose = (id: string) => {
    const root = projectRootCwd(projects.find(node => node.id === id))

    if (id !== current && (root || !id)) {
      void chooseProject(runtimeId, root || null)
    }
  }

  return (
    <DropdownMenu
      onOpenChange={next => {
        setOpen(next)

        if (next) {
          dialogOpens.current = false
          void refreshProjectTree()
        } else {
          releaseTypingFocus()
        }
      }}
      open={open}
    >
      <Tip
        label={
          folder ? (
            <>
              {name}
              <span className="block opacity-70">{displayPath(folder)}</span>
            </>
          ) : (
            name
          )
        }
        side="top"
      >
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={name}
            className={cn(
              // In a narrow box it gives up its width before the model does.
              'h-(--composer-control-size) min-w-23 max-w-48 shrink-[99999] gap-1 rounded-md px-2 text-label font-normal',
              'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground',
              compact && 'min-w-0 shrink-0'
            )}
            data-testid="new-chat-project"
            disabled={disabled}
            type="button"
            variant="ghost"
          >
            <IconFolder aria-hidden className="size-3.5 shrink-0" />
            {compact ? null : <span className="truncate">{label}</span>}
            <ChevronDown className="size-2.5 shrink-0 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent
        align="start"
        className="w-64"
        onCloseAutoFocus={event => {
          if (dialogOpens.current) {
            event.preventDefault()
          }
        }}
        side="top"
        sideOffset={8}
      >
        <DropdownMenuRadioGroup onValueChange={choose} value={current}>
          {listed ? (
            <div className="max-h-64 overflow-y-auto" role="presentation">
              {projects.map(node => (
                <DropdownMenuRadioItem key={node.id} value={node.id}>
                  <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="folder" size="0.875rem" />
                  <span className="truncate" title={node.label}>
                    {node.label}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </div>
          ) : (
            <DropdownMenuLabel className="font-normal">{PROJECT_BUTTON.another}</DropdownMenuLabel>
          )}
          {listed && projects.length === 0 ? null : <DropdownMenuSeparator />}
          <DropdownMenuRadioItem value="">{PROJECT_BUTTON.none}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuItem
          onSelect={() => {
            dialogOpens.current = true
            startProject(runtimeId)
          }}
        >
          {PROJECT_BUTTON.start}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
