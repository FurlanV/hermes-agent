// Athena Expedition (F28 slice 44, design F and G): what the window is told of Expedition beside its settings, as main
// and the renderer both see it. Type imports only, so the renderer and the sandboxed preload can use these.
//
// - The chats that used Expedition (expedition-chats.ts): the window asks which of its open chats are marked, and is
//   told when that may have changed, so their model pickers list only models allowed for Expedition.
// - A chat's Expedition request refused for its model: the window opens the model dialog (hpc-model-dialog.tsx).
//
// Each channel is behind `expeditionWindowChannel` (expedition.ts): row F28 on in an Athena build, from the main frame
// of an app window. None is behind the socket: they are the user's own and work while the agent is paused.

export const EXPEDITION_VIEW_CHANNELS = Object.freeze({
  /** renderer → main: which of the chats named (hermes's stored ids) used Expedition. Answers those ids. */
  chats: 'athena:expedition:view:chats',
  /** main → every window: the list may have changed (no ids: the window asks again). */
  chatsChanged: 'athena:expedition:view:chats-changed',
  /** main → every window: a chat's Expedition request was refused for its model, `{ chat }` (hermes's stored id). */
  modelRefused: 'athena:expedition:view:model-refused'
} as const)

/** `window.athenaDesktop.expeditionView` (preload-bridge.ts). */
export interface AthenaExpeditionViewApi {
  chats: (chats: readonly string[]) => Promise<string[]>
  onChats: (callback: () => void) => () => void
  onModelRefused: (callback: (refusal: unknown) => void) => () => void
}
