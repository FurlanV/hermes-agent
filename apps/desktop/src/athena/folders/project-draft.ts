/**
 * Where the text typed on a project's page is kept until it is sent (F37 slice 23): the app's own store of drafts,
 * under a key of the project's. The key names no chat, so what tidies up after deleted chats must leave it alone.
 */

const PREFIX = 'project:'

export const projectDraftScope = (projectId: string): string => `${PREFIX}${projectId}`

export const isProjectDraftScope = (key: string): boolean => key.startsWith(PREFIX)
