/**
 * "Start a chat in this project" (F37 slice 23): the app's own message box, on a project's page. What is sent opens a
 * new chat in the project (project-chat-start.ts).
 *
 * It is the box of the chats (`ChatBar`) and not a copy, so files, `@`, `/`, the model and the reasoning effort work
 * as in a new chat: the model is the one new chats start with, and picking another one changes that and no open chat.
 * The box has no chat behind it: no messages, never busy, no id. It never leaves the page to float, and its text is
 * kept as the drafts of the chats are, under the project's own key (project-draft.ts).
 */

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import { useQueryClient } from '@tanstack/react-query'
import { atom, computed } from 'nanostores'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'

import { ChatBar } from '@/app/chat/composer'
import { type ComposerScope, ComposerScopeProvider, ComposerSurfaceProvider } from '@/app/chat/composer/scope'
import type { ChatBarProps } from '@/app/chat/composer/types'
import { useComposerActions } from '@/app/chat/hooks/use-composer-actions'
import { PRIMARY_SESSION_VIEW, type SessionView, SessionViewProvider } from '@/app/chat/session-view'
import { useChatBarState } from '@/app/chat/use-chat-bar-state'
import { useGatewayRequest } from '@/app/gateway/hooks/use-gateway-request'
import { useModelControls } from '@/app/session/hooks/use-model-controls'
import { ModelMenuPanel, type ModelSelection } from '@/app/shell/model-menu-panel'
import { ReasoningMenuPanel } from '@/app/shell/reasoning-menu-panel'
import { formatRefValue } from '@/components/assistant-ui/directive-text'
import { getGlobalModelInfo } from '@/hermes'
import type { ChatMessage } from '@/lib/chat-messages'
import { createComposerAttachmentScope } from '@/store/composer'
import { $activeConnectionId } from '@/store/connections'
import { $activeGatewayProfile } from '@/store/profile'
import {
  $currentFastMode,
  $currentModel,
  $currentModelSource,
  $currentProvider,
  $currentReasoningEffort,
  $currentReasoningEffortWire,
  $currentServiceTier,
  $gatewayState,
  getComposerModelSelection
} from '@/store/session'

import { startProjectChat } from './project-chat-start'
import { projectDraftScope } from './project-draft'

export const PROJECT_CHAT_PLACEHOLDER = 'Start a chat in this project'

const NO_THREAD: ThreadMessage[] = []
const $no = atom(false)
const $noId = atom<null | string>(null)
const $noMessages = atom<ChatMessage[]>([])

const $picked = atom(0)

/** The default model of the profile, read when no model is stored for new chats. */
const $default = atom({ model: '', provider: '' })

/** The model new chats start with. `$currentModel` is the open chat's, so what is stored is read again when it moves. */
const $newChatModel = computed(
  [$default, $currentModel, $currentProvider, $currentModelSource, $picked],
  (fallback): { model: string; provider: string } => {
    const stored = getComposerModelSelection()

    return stored.model ? stored : fallback
  }
)

/** What the box and its menus read in place of a chat. */
const NEW_CHAT_VIEW: SessionView = {
  ...PRIMARY_SESSION_VIEW,
  $awaitingResponse: $no,
  $busy: $no,
  $fast: $currentFastMode,
  $lastVisibleIsUser: $no,
  $messages: $noMessages,
  $messagesEmpty: atom(true),
  $model: computed($newChatModel, pick => pick.model),
  $provider: computed($newChatModel, pick => pick.provider),
  $reasoningEffort: $currentReasoningEffort,
  $reasoningEffortPending: $no,
  $reasoningEffortWire: $currentReasoningEffortWire,
  $runtimeId: $noId,
  $serviceTier: $currentServiceTier,
  $storedId: $noId,
  $turnStartedAt: atom<null | number>(null)
}

interface ProjectChatBoxProps {
  /** The project's folder on the disk: where its chats work. */
  path: string
  projectId: string
}

function Box({ path, projectId, scope }: ProjectChatBoxProps & { scope: ComposerScope }) {
  const { gateway, requestGateway } = useGatewayRequest()
  const queryClient = useQueryClient()
  const { selectModel } = useModelControls({ queryClient, requestGateway })
  const connectionId = useStore($activeConnectionId) || undefined
  const profile = useStore($activeGatewayProfile)
  const gatewayOpen = useStore($gatewayState) === 'open'
  const { model, provider } = useStore($newChatModel)

  // The app stores the default model only while no chat is open (use-model-controls.ts), and the first chat of a new
  // install opens before that. Without this the box would never name its model.
  const unnamed = gatewayOpen && !model

  useEffect(() => {
    if (!unnamed) {
      return
    }

    let stale = false

    void getGlobalModelInfo(profile)
      .then(info => !stale && $default.set({ model: info.model ?? '', provider: info.provider ?? '' }))
      .catch(() => undefined)

    return () => {
      stale = true
    }
  }, [profile, unnamed])

  useEffect(() => () => $default.set({ model: '', provider: '' }), [profile])

  const composer = useComposerActions({
    activeSessionId: null,
    currentCwd: path,
    requestGateway,
    scope: useMemo(() => ({ ...scope.attachments, target: scope.target }), [scope]),
    storedSessionId: null
  })

  const menu = useMemo(() => {
    const onSelectModel = async (selection: ModelSelection) => {
      const picking = selectModel(selection)

      // The pick is stored at once. The open chat can have this model already, and then no store moves.
      $picked.set($picked.get() + 1)

      const applied = await picking

      $picked.set($picked.get() + 1)

      return applied
    }

    return { onSelectModel, ownerConnectionId: connectionId, profile, requestGateway }
  }, [connectionId, profile, requestGateway, selectModel])

  const state = useChatBarState({
    activeGatewayProfile: profile,
    activeSessionId: null,
    contextSuggestions: undefined,
    currentModel: model,
    currentProvider: provider,
    gateway,
    gatewayOpen,
    modelMenuContent: gatewayOpen ? <ModelMenuPanel gateway={gateway ?? undefined} {...menu} /> : null,
    modelOptionsOwnerConnectionId: connectionId,
    modelOptionsProfile: profile,
    reasoningMenuContent: gatewayOpen ? <ReasoningMenuPanel gateway={gateway ?? undefined} {...menu} /> : null,
    requestModelOptionsForOwner: requestGateway
  })

  const onSubmit = useCallback<ChatBarProps['onSubmit']>(
    (text, options) =>
      startProjectChat(path, text, {
        attachments: options?.attachments,
        ...(options?.submission_id ? { submissionId: options.submission_id } : {})
      }),
    [path]
  )

  return (
    <ChatBar
      busy={false}
      cwd={path}
      disabled={!gatewayOpen}
      focusKey={projectId}
      gateway={gateway}
      onAddContextRef={composer.addContextRefAttachment}
      onAddUrl={url => composer.addContextRefAttachment(`@url:${formatRefValue(url)}`, url)}
      onAttachDroppedItems={composer.attachDroppedItems}
      onAttachImageBlob={composer.attachImageBlob}
      onAttachPastedText={composer.attachPastedText}
      onCancel={() => undefined}
      onPasteClipboardImage={composer.pasteClipboardImage}
      onPickFiles={() => void composer.pickContextPaths('file')}
      onPickFolders={() => void composer.pickContextPaths('folder')}
      onPickImages={() => void composer.pickImages()}
      onRemoveAttachment={id => void composer.removeAttachment(id)}
      onSubmit={onSubmit}
      queueSessionKey={projectDraftScope(projectId)}
      sessionId={null}
      state={state}
    />
  )
}

/** The box of one project. Give it the project's id as its `key`: each project has its own text and files. */
export function ProjectChatBox({ path, projectId }: ProjectChatBoxProps) {
  const surfaceId = useId()
  const target = projectDraftScope(projectId)

  const [scope] = useState<ComposerScope>(() => ({
    $awaitingInput: $no,
    $messages: $noMessages,
    attachments: createComposerAttachmentScope(),
    inPage: { placeholder: PROJECT_CHAT_PLACEHOLDER },
    target
  }))

  const runtime = useExternalStoreRuntime<ThreadMessage>({
    isRunning: false,
    messages: NO_THREAD,
    onNew: async () => undefined
  })

  return (
    <SessionViewProvider value={NEW_CHAT_VIEW}>
      <ComposerScopeProvider value={scope}>
        <ComposerSurfaceProvider value={surfaceId}>
          <AssistantRuntimeProvider runtime={runtime}>
            <div data-composer-surface-id={surfaceId} data-composer-target={target} data-slot="athena-project-chat">
              <Box path={path} projectId={projectId} scope={scope} />
            </div>
          </AssistantRuntimeProvider>
        </ComposerSurfaceProvider>
      </ComposerScopeProvider>
    </SessionViewProvider>
  )
}
