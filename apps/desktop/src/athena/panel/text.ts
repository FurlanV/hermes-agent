/** F24: the words of the three-section left panel. English, as Athena's other text. */

export const PANEL_TEXT = {
  chatCount: (count: number) => (count === 1 ? '1 chat' : `${count} chats`),
  chats: 'Chats',
  dropToPin: 'Drop here to pin',
  jobFailed: 'A job failed in a chat of this project',
  noOtherChats: 'No other chats',
  noProjectMatches: 'No projects match these filters',
  noProjects: 'No projects yet',
  projectEmpty: 'No chats yet',
  projects: 'Projects'
} as const
