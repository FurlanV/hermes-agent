/** F24: the words of the three-section left panel. English, as Athena's other text. */

export const PANEL_TEXT = {
  chatCount: (count: number) => (count === 1 ? '1 chat' : `${count} chats`),
  chats: 'Chats',
  dropToPin: 'Drop here to pin',
  jobFailed: 'A job failed in a chat of this project',
  noFolderOutside: (project: string) =>
    `Chats with no project use a folder that is part of ${project}. Choose another default project directory in Settings first.`,
  noOtherChats: 'No other chats',
  noProjectMatches: 'No projects match these filters',
  noProjects: 'No projects yet',
  projectEmpty: 'No chats yet',
  projects: 'Projects',
  remove: 'Remove from project'
} as const
