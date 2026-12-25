/**
 * The project's menu at the right end of the bar over its page (F37): the one its row in the left panel has, under the
 * dots, with the items for the overview on this page (`overview-menu.tsx`). It is there while the page is.
 */

import { useStore } from '@nanostores/react'
import { useEffect } from 'react'

import { ProjectMenu } from '@/app/chat/sidebar/projects/project-menu'
import { titlebarButtonClass } from '@/app/shell/titlebar'
import type { TitlebarTool } from '@/app/shell/titlebar-controls'
import { Button } from '@/components/ui/button'
import { registry } from '@/contrib/registry'
import { useI18n } from '@/i18n'
import { MoreHorizontal } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { exitProjectScope } from '@/store/project-scope'
import { $activeProjectId, $projectTree } from '@/store/projects'

import { OverviewMenu } from './overview-menu'

export const PROJECT_BAR_MENU_ID = 'athena-project-menu'

export function ProjectBarMenu({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const project = useStore($projectTree).find(item => item.id === projectId)
  const active = useStore($activeProjectId) === projectId

  if (!project) {
    return null
  }

  return (
    <OverviewMenu value>
      <ProjectMenu
        isActive={active}
        onExitScope={exitProjectScope}
        project={project}
        scoped
        trigger={
          <Button
            aria-label={t.sidebar.projects.menu}
            className={cn(titlebarButtonClass, 'bg-transparent select-none')}
            onPointerDown={event => event.stopPropagation()}
            size="icon-titlebar"
            type="button"
            variant="ghost"
          >
            <MoreHorizontal aria-hidden className="size-[1.0625rem]" />
          </Button>
        }
      />
    </OverviewMenu>
  )
}

export function useProjectBarMenu(projectId: string): void {
  useEffect(
    () =>
      registry.register({
        area: 'titleBar.tools.right',
        data: {
          icon: null,
          id: PROJECT_BAR_MENU_ID,
          label: 'Project menu',
          render: () => <ProjectBarMenu projectId={projectId} />
        } satisfies TitlebarTool,
        id: PROJECT_BAR_MENU_ID,
        order: 100,
        source: 'core'
      }),
    [projectId]
  )
}
