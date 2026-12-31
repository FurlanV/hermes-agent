// Athena preload bridge (F02): `window.athenaDesktop`, separate from upstream's
// `window.hermesDesktop` so the upstream bridge and its types stay untouched.
// Sandboxed preload: import only `electron` here (see the note atop preload.ts).

import { contextBridge, ipcRenderer } from 'electron'

// Mirrors CLIENT_CONFIG_CHANNELS in client-config-ipc.ts (that module pulls in node:fs, which a sandboxed
// preload cannot load).
const CHANGED = 'athena:client-config:changed'
const GET = 'athena:client-config:get'
const SNAPSHOT = 'athena:client-config:snapshot'
const DECISION = 'athena:policy-decision'
// Mirrors TOOL_PREFS_CHANNELS in tool-prefs.ts (slice 28: the Capabilities page's tool switches).
const TOOL_PREFS_GET = 'athena:tool-prefs:get'
const TOOL_PREFS_SET = 'athena:tool-prefs:set'
const TOOL_PREFS_SET_PART = 'athena:tool-prefs:set-part'
const TOOL_PREFS_INSTALLED = 'athena:tool-prefs:installed'
const TOOL_PREFS_PACKAGE = 'athena:tool-prefs:package'
const TOOL_PREFS_ACCESS = 'athena:tool-prefs:access'
const TOOL_PREFS_SETTINGS = 'athena:tool-prefs:settings'
const TOOL_PREFS_SET_SETTINGS = 'athena:tool-prefs:set-settings'
// Mirrors USER_KEY_CHANNELS in user-key.ts (F34: the user's own key for a package that asks for one).
const USER_KEY_CHECK = 'athena:user-key:check'
const USER_KEY_GET = 'athena:user-key:get'
const USER_KEY_SET = 'athena:user-key:set'
const USER_KEY_REMOVE = 'athena:user-key:remove'
// Mirrors ACCOUNT_CHANNELS in account.ts (F36 slices 07 and 09: what the Athena desktop plugin asks about the user's
// account and their own data requests).
const ACCOUNT_STATUS = 'athena:account:status'
const ACCOUNT_DATA_REQUESTS = 'athena:account:data-requests'
const ACCOUNT_REQUEST_DATA = 'athena:account:request-data'
// Mirrors CATALOG_CHANNELS in catalog-source.ts (F03 slice 02: where the tool catalog came from).
const CATALOG_SNAPSHOT = 'athena:catalog:snapshot'
const CATALOG_GET = 'athena:catalog:get'

// Mirrors HPC_BRIDGE_CHANNELS in hpc-bridge-types.ts (F05 slice 06: the HPC bridge's status, connect, disconnect).
const HPC_BRIDGE_STATUS = 'athena:hpc-bridge:status'
const HPC_BRIDGE_CONNECT = 'athena:hpc-bridge:connect'
const HPC_BRIDGE_DISCONNECT = 'athena:hpc-bridge:disconnect'
const HPC_BRIDGE_FORGET_USER = 'athena:hpc-bridge:forget-user'
const HPC_BRIDGE_CHANGED = 'athena:hpc-bridge:changed'
// Mirrors HPC_CLUSTER_CHANNELS in hpc-cluster-types.ts (F19 slices 13 and 14: the HPC cluster settings, and the
// connection test).
const HPC_CLUSTER_STATUS = 'athena:hpc:status'
const HPC_CLUSTER_SAVE = 'athena:hpc:save'
const HPC_CLUSTER_DELETE = 'athena:hpc:delete'
const HPC_CLUSTER_TEST = 'athena:hpc:test'
const HPC_CLUSTER_SIGN_OUT = 'athena:hpc:sign-out'
const HPC_CLUSTER_PAUSE = 'athena:hpc:pause'
const HPC_CLUSTER_TRASH = 'athena:hpc:trash'
const HPC_CLUSTER_JOBS = 'athena:hpc:jobs'
const HPC_CLUSTER_CHANGED = 'athena:hpc:changed'
// Mirrors HPC_SESSION_CHANNELS in hpc-agent-session-types.ts (F19 slice 19: the session the agent proposes).
const HPC_SESSION_PENDING = 'athena:hpc:session:pending'
const HPC_SESSION_ANSWER = 'athena:hpc:session:answer'
const HPC_SESSION_CHANGED = 'athena:hpc:session:changed'
// Mirrors HPC_JOB_CHANNELS in hpc-job-types.ts (F19 slice 27: a job's resources, approved by the user).
const HPC_JOB_PENDING = 'athena:hpc:job:pending'
const HPC_JOB_ANSWER = 'athena:hpc:job:answer'
const HPC_JOB_CHANGED = 'athena:hpc:job:changed'
const HPC_JOB_NOTICE = 'athena:hpc:job:notice'
const HPC_JOB_NOTICE_ACK = 'athena:hpc:job:notice-ack'
// Mirrors HPC_VIEW_CHANNELS in hpc-view-types.ts (F20: what the windows are shown of the cluster).
const HPC_VIEW_JOBS = 'athena:hpc:view:jobs'
const HPC_VIEW_JOB_OUTPUT = 'athena:hpc:view:job-output'
const HPC_VIEW_JOB_CANCEL = 'athena:hpc:view:job-cancel'
const HPC_VIEW_SESSIONS = 'athena:hpc:view:sessions'
const HPC_VIEW_CHANGED = 'athena:hpc:view:changed'
const HPC_VIEW_MODEL_REFUSED = 'athena:hpc:view:model-refused'
const HPC_CLUSTER_CHATS = 'athena:hpc:view:cluster-chats'
const HPC_CLUSTER_CHATS_CHANGED = 'athena:hpc:view:cluster-chats-changed'
const HPC_VIEW_INTERRUPT = 'athena:hpc:view:interrupt'
const HPC_VIEW_END = 'athena:hpc:view:end'
const HPC_VIEW_EDIT = 'athena:hpc:view:edit'
// Mirrors PROJECT_RUN_CHANNELS in project-run-types.ts (F39: the runs of the projects' work).
const PROJECT_RUN_SUBMIT = 'athena:projects:run-submit'
const PROJECT_RUN_CANCEL = 'athena:projects:run-cancel'
const PROJECT_RUN_LOG = 'athena:projects:run-log'
const PROJECT_RUN_CANDIDATES = 'athena:projects:run-candidates'
const PROJECT_RUN_SETTLE = 'athena:projects:run-settle'
const PROJECT_RUNS = 'athena:projects:runs'
const PROJECT_RUNS_CHANGED = 'athena:projects:changed'
// Mirrors PROJECT_LOCATION_CHANNELS in project-location-types.ts (F39 slice 04: the folders of a project).
const PROJECT_LOCATION_CHECK = 'athena:projects:location-check'
const PROJECT_LOCATION_EXPEDITION = 'athena:projects:location-expedition'
// Mirrors PROJECT_RULE_CHANNELS in project-rule-types.ts (F39 slice 05: how far Athena may go in a project).
const PROJECT_LEVEL = 'athena:projects:level'
const PROJECT_LEVEL_SET = 'athena:projects:level-set'
const PROJECT_LEVEL_CHANGED = 'athena:projects:level-changed'
const PROJECT_CHAT_OPENED = 'athena:projects:chat-opened'
const PROJECT_FORGET = 'athena:projects:forget'
const PROJECT_FOLDER_JOBS = 'athena:projects:folder-jobs'
const PROJECT_ASKS = 'athena:projects:asks'
const PROJECT_ASK_ANSWER = 'athena:projects:ask-answer'
const PROJECT_ASKS_CHANGED = 'athena:projects:asks-changed'
// Mirrors PROJECT_RULE_CHANNELS.pause and PROJECT_SLICE_CHANNELS in project-slice-types.ts (F39 slice 11).
const PROJECT_PAUSE = 'athena:projects:slice-pause'
const PROJECT_SLICE_APPROVE = 'athena:projects:slice-approve'
const PROJECT_SLICE_SCRIPT = 'athena:projects:slice-script'
const PROJECT_SLICE_RESULT = 'athena:projects:slice-result'
// Mirrors SMALL_JOB_CHANNELS in project-small-job-types.ts (F39 slice 17: small jobs without asking).
const PROJECT_SMALL_ALLOW = 'athena:projects:small-allow'
const PROJECT_SMALL_JOBS = 'athena:projects:small-jobs'
const PROJECT_SMALL_RAN = 'athena:projects:small-ran'
const PROJECT_SMALL_RUN = 'athena:projects:small-run'
// Mirrors PROJECT_FILE_CHANNELS in project-file-types.ts (F39 slice 12: what is in a project's folders there).
const PROJECT_FILES_HPC = 'athena:projects:files-hpc'
const PROJECT_FILES_EXPEDITION = 'athena:projects:files-expedition'
// Mirrors PROJECT_FOREIGN_CANCEL in project-foreign-job-types.ts (F39 slice 22).
const PROJECT_FOREIGN_CANCEL = 'athena:projects:foreign-cancel'
// Mirrors PROJECT_BRING_CHANNELS in project-bring-types.ts (F39 slice 13: pull, clone, copy and move).
const PROJECT_FILES_CHANGED = 'athena:projects:files-changed'
const PROJECT_CLONE = 'athena:projects:files-clone'
const PROJECT_CLONE_STOP = 'athena:projects:files-clone-stop'
const PROJECT_COPY = 'athena:projects:files-copy'
const PROJECT_MEASURE = 'athena:projects:files-measure'
const PROJECT_MOVE = 'athena:projects:files-move'
const PROJECT_MOVES = 'athena:projects:files-moves'
const PROJECT_PULL = 'athena:projects:files-pull'
const PROJECT_RESULTS = 'athena:projects:files-results'
const PROJECT_RESULTS_RULE = 'athena:projects:files-results-rule'
const PROJECT_SEND = 'athena:projects:files-send'
// Mirrors APP_UPDATE_CHANNELS in app-update-types.ts (F27: update Athena while it runs).
const UPDATE_STATUS = 'athena:update:status'
const UPDATE_CHECK = 'athena:update:check'
const UPDATE_DOWNLOAD = 'athena:update:download'
const UPDATE_CANCEL = 'athena:update:cancel'
const UPDATE_APPLY = 'athena:update:apply'
const UPDATE_CHANGED = 'athena:update:changed'
// Mirrors EXPEDITION_CHANNELS in expedition-types.ts (F28: Settings › Expedition).
const EXPEDITION_STATUS = 'athena:expedition:status'
const EXPEDITION_SAVE = 'athena:expedition:save'
const EXPEDITION_REMOVE = 'athena:expedition:remove'
const EXPEDITION_TEST = 'athena:expedition:test'
const EXPEDITION_PAUSE = 'athena:expedition:pause'
const EXPEDITION_CHANGED = 'athena:expedition:changed'
// Mirrors EXPEDITION_SESSION_CHANNELS in expedition-session-types.ts (F28 slice 21: the session the agent proposes).
const EXPEDITION_SESSION_PENDING = 'athena:expedition:session:pending'
const EXPEDITION_SESSION_ANSWER = 'athena:expedition:session:answer'
const EXPEDITION_SESSION_CHANGED = 'athena:expedition:session:changed'
const EXPEDITION_SESSION_SESSIONS = 'athena:expedition:session:sessions'
const EXPEDITION_SESSION_SESSIONS_CHANGED = 'athena:expedition:session:sessions-changed'
// Mirrors EXPEDITION_SUBMIT_CHANNELS in expedition-submit-types.ts (F28 slice 30: the job the agent proposes).
const EXPEDITION_SUBMIT_PENDING = 'athena:expedition:submit:pending'
const EXPEDITION_SUBMIT_ANSWER = 'athena:expedition:submit:answer'
const EXPEDITION_SUBMIT_CHANGED = 'athena:expedition:submit:changed'
// Mirrors EXPEDITION_TRASH_CHANNELS in expedition-trash-types.ts (F28 slice 26: the Trash row of Settings › Expedition).
const EXPEDITION_TRASH_LIST = 'athena:expedition:trash:list'
const EXPEDITION_TRASH_RESTORE = 'athena:expedition:trash:restore'
const EXPEDITION_TRASH_EMPTY = 'athena:expedition:trash:empty'
// Mirrors EXPEDITION_VIEW_CHANNELS in expedition-view-types.ts (F28 slice 44: the chats that used Expedition).
const EXPEDITION_VIEW_CHATS = 'athena:expedition:view:chats'
const EXPEDITION_VIEW_CHATS_CHANGED = 'athena:expedition:view:chats-changed'
const EXPEDITION_VIEW_MODEL_REFUSED = 'athena:expedition:view:model-refused'
// F28 slice 35: the Expedition page.
const EXPEDITION_VIEW_OVERVIEW = 'athena:expedition:view:overview'
const EXPEDITION_VIEW_JOBS = 'athena:expedition:view:jobs'
const EXPEDITION_VIEW_OUTPUT = 'athena:expedition:view:output'
const EXPEDITION_VIEW_STOP = 'athena:expedition:view:stop'
// F28 slice 36: End of a chat's session from the page.
const EXPEDITION_VIEW_END = 'athena:expedition:view:end'
// Mirrors SETTINGS_MENU_CHANNELS in settings-menu-types.ts (F36 slice 18: Athena › Settings… in the macOS app menu).
const SETTINGS_MENU_OPEN = 'athena:settings-menu:open'
const SETTINGS_MENU_TAKE = 'athena:settings-menu:take'
// Mirrors WINDOW_CHROME_CHANNEL in window-chrome-types.ts (F37: where the window buttons go under the Athena look).
const WINDOW_CHROME_PLACE = 'athena:window-chrome:place'

/** A job of a ticket, by the ids main looks it up with (`ProjectScriptAsk`). */
interface ProjectJobNamed {
  item: string
  offer?: string
  previous?: string
  project: string
  slice?: string
}

const projectJob = (job: ProjectJobNamed): ProjectJobNamed => ({
  item: String(job?.item),
  ...(job?.offer === undefined ? {} : { offer: String(job.offer) }),
  ...(job?.previous === undefined ? {} : { previous: String(job.previous) }),
  project: String(job?.project),
  ...(job?.slice === undefined ? {} : { slice: String(job.slice) })
})

export function exposeAthenaBridge(): void {
  let snapshot: unknown = null

  try {
    snapshot = ipcRenderer.sendSync(SNAPSHOT) ?? null
  } catch {
    snapshot = null
  }

  let catalog: unknown = null

  try {
    catalog = ipcRenderer.sendSync(CATALOG_SNAPSHOT) ?? null
  } catch {
    catalog = null
  }

  contextBridge.exposeInMainWorld('athenaDesktop', {
    account: {
      status: () => ipcRenderer.invoke(ACCOUNT_STATUS),
      dataRequests: () => ipcRenderer.invoke(ACCOUNT_DATA_REQUESTS),
      requestData: (kind: string) => ipcRenderer.invoke(ACCOUNT_REQUEST_DATA, { kind: String(kind) })
    },
    catalog: {
      snapshot: catalog,
      get: () => ipcRenderer.invoke(CATALOG_GET)
    },
    clientConfig: {
      snapshot,
      get: () => ipcRenderer.invoke(GET),
      onChanged: (callback: (snapshot: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(CHANGED, listener)
        }
      }
    },
    // F05 slices 06 and 07: the HPC bridge. The calls reject while feature row F05 is off (no handler is
    // registered). `connect` may carry the sign-in dialog's user name and password: handed to main once, kept
    // nowhere here.
    hpcBridge: {
      status: () => ipcRenderer.invoke(HPC_BRIDGE_STATUS),
      connect: (signIn?: { password: string; username: string }) =>
        signIn ? ipcRenderer.invoke(HPC_BRIDGE_CONNECT, signIn) : ipcRenderer.invoke(HPC_BRIDGE_CONNECT),
      disconnect: () => ipcRenderer.invoke(HPC_BRIDGE_DISCONNECT),
      forgetUser: () => ipcRenderer.invoke(HPC_BRIDGE_FORGET_USER),
      onChanged: (callback: (status: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_BRIDGE_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_BRIDGE_CHANGED, listener)
        }
      }
    },
    // F19 slices 13 and 14: the HPC cluster settings and the connection test. The calls reject while feature row
    // F19 is off. `test` may carry the sign-in dialog's password: handed to main once, kept nowhere here.
    hpcCluster: {
      status: () => ipcRenderer.invoke(HPC_CLUSTER_STATUS),
      save: (settings: unknown) => ipcRenderer.invoke(HPC_CLUSTER_SAVE, settings),
      delete: () => ipcRenderer.invoke(HPC_CLUSTER_DELETE),
      test: (signIn?: { password: string }) =>
        signIn ? ipcRenderer.invoke(HPC_CLUSTER_TEST, signIn) : ipcRenderer.invoke(HPC_CLUSTER_TEST),
      signOut: () => ipcRenderer.invoke(HPC_CLUSTER_SIGN_OUT),
      // Slice 36: the "Pause cluster access" switch.
      pause: (paused: boolean) => ipcRenderer.invoke(HPC_CLUSTER_PAUSE, { paused: paused === true }),
      // Slice 23: the size of the trash of the agent's deletes, and "Empty trash".
      trash: (action: 'empty' | 'size') =>
        ipcRenderer.invoke(HPC_CLUSTER_TRASH, { action: action === 'empty' ? 'empty' : 'size' }),
      // F20 slice 11: the items of that trash, and one of them put back.
      trashList: () => ipcRenderer.invoke(HPC_CLUSTER_TRASH, { action: 'list' }),
      trashRestore: (item: string) => ipcRenderer.invoke(HPC_CLUSTER_TRASH, { action: 'restore', item: String(item) }),
      // Slice 30: how many jobs Athena submitted are queued, and "Cancel all Athena jobs".
      jobs: (action: 'cancel' | 'count') =>
        ipcRenderer.invoke(HPC_CLUSTER_JOBS, { action: action === 'cancel' ? 'cancel' : 'count' }),
      onChanged: (callback: (state: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_CLUSTER_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_CLUSTER_CHANGED, listener)
        }
      }
    },
    // F19 slice 19: the session the agent proposes for a chat. `answer` is the user's Accept or Cancel in the
    // dialog: the only way a session is accepted. The calls reject while feature row F19 is off.
    hpcSession: {
      pending: () => ipcRenderer.invoke(HPC_SESSION_PENDING),
      answer: (answer: unknown) => ipcRenderer.invoke(HPC_SESSION_ANSWER, answer),
      onChanged: (callback: (requests: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_SESSION_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_SESSION_CHANGED, listener)
        }
      }
    },
    // F19 slice 27: a job the agent proposes, with the resources it needs. `answer` is the user's Submit or Decline in
    // the dialog: the only way a job is submitted. The calls reject while feature row F19 is off.
    hpcJob: {
      pending: () => ipcRenderer.invoke(HPC_JOB_PENDING),
      answer: (answer: unknown) => ipcRenderer.invoke(HPC_JOB_ANSWER, answer),
      onChanged: (callback: (requests: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_JOB_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_JOB_CHANGED, listener)
        }
      },
      // Slice 31: a job-end notice for the primary window to put into its chat, and how that went.
      onNotice: (callback: (notice: unknown) => void) => {
        const listener = (_event: unknown, notice: unknown) => callback(notice)
        ipcRenderer.on(HPC_JOB_NOTICE, listener)

        return () => {
          ipcRenderer.removeListener(HPC_JOB_NOTICE, listener)
        }
      },
      ackNotice: (id: string, outcome: string) => ipcRenderer.invoke(HPC_JOB_NOTICE_ACK, { id, outcome })
    },
    // F20 slice 06: the signed-in user's jobs on the cluster. The request names no user: only whether main reads
    // again. The calls reject while feature row F19 or F20 is off.
    hpcView: {
      jobs: (options?: { refresh?: boolean }) =>
        ipcRenderer.invoke(HPC_VIEW_JOBS, options?.refresh === true ? { refresh: true } : {}),
      // Slice 07: the end of one job's output file, and cancelling one job. Each carries the job's id only: main
      // works out the path and checks the job is the user's.
      jobOutput: (id: string) => ipcRenderer.invoke(HPC_VIEW_JOB_OUTPUT, { id: String(id) }),
      jobCancel: (id: string) => ipcRenderer.invoke(HPC_VIEW_JOB_CANCEL, { id: String(id) }),
      // Slice 08: the chats that hold a session and what each is running, and the user's three acts on one. Each
      // carries the chat's id (null: the Profile's shell) and nothing else: main works out the shell's key.
      sessions: () => ipcRenderer.invoke(HPC_VIEW_SESSIONS),
      onChanged: (callback: (sessions: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_VIEW_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_VIEW_CHANGED, listener)
        }
      },
      // F26 slice 07: a chat's HPC request refused because its model may not use the HPC tools: `{ chat }`.
      onModelRefused: (callback: (refusal: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(HPC_VIEW_MODEL_REFUSED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_VIEW_MODEL_REFUSED, listener)
        }
      },
      // F26 slice 16: the chats that used the cluster, and following that list.
      clusterChats: (chats: readonly string[]) =>
        ipcRenderer.invoke(HPC_CLUSTER_CHATS, { chats: Array.isArray(chats) ? chats.map(String) : [] }),
      onClusterChats: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(HPC_CLUSTER_CHATS_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(HPC_CLUSTER_CHATS_CHANGED, listener)
        }
      },
      interrupt: (chat: null | string) => ipcRenderer.invoke(HPC_VIEW_INTERRUPT, { chat }),
      end: (chat: null | string) => ipcRenderer.invoke(HPC_VIEW_END, { chat }),
      edit: (chat: null | string) => ipcRenderer.invoke(HPC_VIEW_EDIT, { chat })
    },
    // F28 slices 10 and 11: Settings › Expedition, the workbench's address and the key. The calls reject while
    // feature row F28 is off. `save` hands the key to main once: it is kept nowhere here, and never answered back.
    expedition: {
      status: () => ipcRenderer.invoke(EXPEDITION_STATUS),
      save: (key: string) => ipcRenderer.invoke(EXPEDITION_SAVE, { key: String(key) }),
      remove: () => ipcRenderer.invoke(EXPEDITION_REMOVE),
      // Slice 12: Test connection, with the saved key or a typed one (saved only when the workbench takes it).
      test: (key?: string) =>
        typeof key === 'string' && key !== ''
          ? ipcRenderer.invoke(EXPEDITION_TEST, { key })
          : ipcRenderer.invoke(EXPEDITION_TEST),
      // Slice 16: the "Pause Expedition access" switch.
      pause: (paused: boolean) => ipcRenderer.invoke(EXPEDITION_PAUSE, { paused: paused === true }),
      onChanged: (callback: (state: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(EXPEDITION_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_CHANGED, listener)
        }
      }
    },
    // F28 slice 21: the session the agent proposes for a chat on the workbench. `answer` is the user's Accept or
    // Cancel in the dialog: the only way a session is accepted. The calls reject while feature row F28 is off.
    expeditionSession: {
      pending: () => ipcRenderer.invoke(EXPEDITION_SESSION_PENDING),
      answer: (answer: unknown) => ipcRenderer.invoke(EXPEDITION_SESSION_ANSWER, answer),
      onChanged: (callback: (requests: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(EXPEDITION_SESSION_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_SESSION_CHANGED, listener)
        }
      },
      // Slice 22: the chats that have a session, with their project's name, for the label by the chat input.
      sessions: () => ipcRenderer.invoke(EXPEDITION_SESSION_SESSIONS),
      onSessionsChanged: (callback: (sessions: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(EXPEDITION_SESSION_SESSIONS_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_SESSION_SESSIONS_CHANGED, listener)
        }
      }
    },
    // F28 slice 30: a job the agent proposes on the workbench. `answer` is the user's Submit or Decline in the dialog:
    // the only way a job is created. The calls reject while feature row F28 is off, and `answer` under level `read`.
    expeditionSubmit: {
      pending: () => ipcRenderer.invoke(EXPEDITION_SUBMIT_PENDING),
      answer: (answer: unknown) => ipcRenderer.invoke(EXPEDITION_SUBMIT_ANSWER, answer),
      onChanged: (callback: (requests: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(EXPEDITION_SUBMIT_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_SUBMIT_CHANGED, listener)
        }
      }
    },
    // F28 slice 26: the trash of the agent's deletes on the workbench, in Settings › Expedition. `restore` names an
    // item by the id the list gave, never a place; `empty` is the user's own act, after the window's confirm. The
    // calls reject while feature row F28 is off, and `restore` and `empty` under level `read`.
    expeditionTrash: {
      list: () => ipcRenderer.invoke(EXPEDITION_TRASH_LIST),
      restore: (item: string) => ipcRenderer.invoke(EXPEDITION_TRASH_RESTORE, { item: String(item) }),
      empty: () => ipcRenderer.invoke(EXPEDITION_TRASH_EMPTY)
    },
    // F28 slice 44: the chats that used Expedition, and following that list; a chat's Expedition request refused for
    // its model, `{ chat }`. The calls reject while feature row F28 is off.
    expeditionView: {
      chats: (chats: readonly string[]) =>
        ipcRenderer.invoke(EXPEDITION_VIEW_CHATS, { chats: Array.isArray(chats) ? chats.map(String) : [] }),
      onChats: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(EXPEDITION_VIEW_CHATS_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_VIEW_CHATS_CHANGED, listener)
        }
      },
      onModelRefused: (callback: (refusal: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(EXPEDITION_VIEW_MODEL_REFUSED, listener)

        return () => {
          ipcRenderer.removeListener(EXPEDITION_VIEW_MODEL_REFUSED, listener)
        }
      },
      // Slice 35: the Expedition page. Each names a project, or one run by its three ids, and nothing else; `stop`
      // rejects under level `read` too.
      overview: (options?: { refresh?: boolean }) =>
        ipcRenderer.invoke(EXPEDITION_VIEW_OVERVIEW, options?.refresh === true ? { refresh: true } : {}),
      jobs: (projectId: string) => ipcRenderer.invoke(EXPEDITION_VIEW_JOBS, { project_id: String(projectId) }),
      output: (run: { jobId: string; projectId: string; runId: string }) =>
        ipcRenderer.invoke(EXPEDITION_VIEW_OUTPUT, {
          job_id: String(run?.jobId),
          project_id: String(run?.projectId),
          run_id: String(run?.runId)
        }),
      stop: (run: { jobId: string; projectId: string; runId: string }) =>
        ipcRenderer.invoke(EXPEDITION_VIEW_STOP, {
          job_id: String(run?.jobId),
          project_id: String(run?.projectId),
          run_id: String(run?.runId)
        }),
      // Slice 36: end a chat's session. It carries the chat's id (null: the Profile's session) and nothing else.
      end: (chat: null | string) =>
        ipcRenderer.invoke(EXPEDITION_VIEW_END, { chat: typeof chat === 'string' ? chat : null })
    },
    // F39 slice 01: the runs of the projects' work. `submit` is the user's Submit on a ticket: it names the run to
    // repeat, a slice or an offer (slice 11), and never a script or a folder. The calls reject while feature row F39 is off.
    projects: {
      submit: (request: { above?: boolean; scriptSha256?: string; values: unknown } & ProjectJobNamed) =>
        ipcRenderer.invoke(PROJECT_RUN_SUBMIT, {
          ...projectJob(request),
          ...(request?.above === true ? { above: true } : {}),
          ...(request?.scriptSha256 === undefined ? {} : { scriptSha256: String(request.scriptSha256) }),
          values: request?.values
        }),
      // Slice 11: what the user approves of a plan, the script and the values a Submit would send, a file a slice made on the
      // HPC, and the pause.
      approveSlices: (ask: { item: string; plan: string; project: string; slices: unknown }) =>
        ipcRenderer.invoke(PROJECT_SLICE_APPROVE, {
          item: String(ask?.item),
          plan: String(ask?.plan),
          project: String(ask?.project),
          slices: ask?.slices
        }),
      sliceScript: (ask: ProjectJobNamed) => ipcRenderer.invoke(PROJECT_SLICE_SCRIPT, projectJob(ask)),
      sliceResult: (ask: { name: string; token: string }) =>
        ipcRenderer.invoke(PROJECT_SLICE_RESULT, { name: String(ask?.name), token: String(ask?.token) }),
      pause: (choice: { paused: boolean; project: string }) =>
        ipcRenderer.invoke(PROJECT_PAUSE, { paused: choice?.paused === true, project: String(choice?.project) }),
      // Slice 17: the scripts the user saw and allows, a slice's job when it is a small one, and what ran without asking.
      allowSmallJobs: (ask: { item: string; project: string; scripts: Record<string, string> }) =>
        ipcRenderer.invoke(PROJECT_SMALL_ALLOW, {
          item: String(ask?.item),
          project: String(ask?.project),
          scripts: Object.fromEntries(Object.entries(ask?.scripts ?? {}).map(([slice, sha256]) => [slice, String(sha256)]))
        }),
      runSmallJob: (start: { item: string; project: string; slice: string }) =>
        ipcRenderer.invoke(PROJECT_SMALL_RUN, {
          item: String(start?.item),
          project: String(start?.project),
          slice: String(start?.slice)
        }),
      smallJobs: (ask: { project: string }) => ipcRenderer.invoke(PROJECT_SMALL_JOBS, { project: String(ask?.project) }),
      onSmallJob: (callback: (notice: unknown) => void) => {
        const listener = (_event: unknown, notice: unknown) => callback(notice)
        ipcRenderer.on(PROJECT_SMALL_RAN, listener)

        return () => {
          ipcRenderer.removeListener(PROJECT_SMALL_RAN, listener)
        }
      },
      cancel: (run: { token: string }) => ipcRenderer.invoke(PROJECT_RUN_CANCEL, { token: String(run?.token) }),
      log: (run: { token: string }) => ipcRenderer.invoke(PROJECT_RUN_LOG, { token: String(run?.token) }),
      // Slice 02: a run main cannot say was submitted: the jobs it may be, and the user's word on it.
      candidates: (run: { token: string }) => ipcRenderer.invoke(PROJECT_RUN_CANDIDATES, { token: String(run?.token) }),
      settle: (answer: { jobId?: string; notSubmitted?: boolean; token: string }) =>
        ipcRenderer.invoke(
          PROJECT_RUN_SETTLE,
          answer?.notSubmitted === true
            ? { notSubmitted: true, token: String(answer.token) }
            : { jobId: String(answer?.jobId), token: String(answer?.token) }
        ),
      runs: () => ipcRenderer.invoke(PROJECT_RUNS),
      // Slice 04: what a folder on the cluster is, and the projects on Expedition. Both only read.
      checkLocation: (location: { others?: string[]; path: string }) =>
        ipcRenderer.invoke(PROJECT_LOCATION_CHECK, {
          others: Array.isArray(location?.others) ? location.others.map(String) : [],
          path: String(location?.path)
        }),
      expeditionProjects: (ask?: { search?: string }) =>
        ipcRenderer.invoke(PROJECT_LOCATION_EXPEDITION, { search: String(ask?.search ?? '') }),
      // Slice 05: how far Athena may go in a project. The user sets it here and nowhere else.
      level: (ask: { project: string }) => ipcRenderer.invoke(PROJECT_LEVEL, { project: String(ask?.project) }),
      setLevel: (choice: { level: string; project: string }) =>
        ipcRenderer.invoke(PROJECT_LEVEL_SET, { level: String(choice?.level), project: String(choice?.project) }),
      chatOpened: (opened: { chat: string }) => ipcRenderer.invoke(PROJECT_CHAT_OPENED, { chat: String(opened?.chat) }),
      forget: (gone: { project: string }) => ipcRenderer.invoke(PROJECT_FORGET, { project: String(gone?.project) }),
      folderJobs: (ask: { folders: string[] }) =>
        ipcRenderer.invoke(PROJECT_FOLDER_JOBS, { folders: Array.isArray(ask?.folders) ? ask.folders.map(String) : [] }),
      // What main asks the user before the agent cancels a job or writes to Expedition in a project's chat.
      asks: () => ipcRenderer.invoke(PROJECT_ASKS),
      answerAsk: (answer: { id: string; yes: boolean }) =>
        ipcRenderer.invoke(PROJECT_ASK_ANSWER, { id: String(answer?.id), yes: answer?.yes === true }),
      onAsksChanged: (callback: (asks: unknown) => void) => {
        const listener = (_event: unknown, asks: unknown) => callback(asks)
        ipcRenderer.on(PROJECT_ASKS_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(PROJECT_ASKS_CHANGED, listener)
        }
      },
      // Slice 22: cancel a job in the project's folder that was not started from here.
      cancelForeign: (job: { token: string }) =>
        ipcRenderer.invoke(PROJECT_FOREIGN_CANCEL, { token: String(job?.token) }),
      onLevelChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(PROJECT_LEVEL_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(PROJECT_LEVEL_CHANGED, listener)
        }
      },
      // Slice 12: what is in a folder on the cluster or in a project on Expedition. Both only read.
      listExpeditionFiles: (ask: { again?: boolean; path: string }) =>
        ipcRenderer.invoke(PROJECT_FILES_EXPEDITION, { again: ask?.again === true, path: String(ask?.path) }),
      listHpcFiles: (ask: { again?: boolean; commits?: string[]; path: string }) =>
        ipcRenderer.invoke(PROJECT_FILES_HPC, {
          again: ask?.again === true,
          commits: Array.isArray(ask?.commits) ? ask.commits.map(String) : [],
          path: String(ask?.path)
        }),
      // Slice 13: the user's Pull, clone, copy and move. A place is named by its id; main knows where it is.
      clone: (ask: { address: string; name?: string; parent: string }) =>
        ipcRenderer.invoke(PROJECT_CLONE, {
          address: String(ask?.address),
          parent: String(ask?.parent),
          ...(ask?.name === undefined ? {} : { name: String(ask.name) })
        }),
      cloneStop: () => ipcRenderer.invoke(PROJECT_CLONE_STOP),
      copyHere: (ask: { keepBoth?: boolean; location: string; path: string; project: string; synced?: boolean }) =>
        ipcRenderer.invoke(PROJECT_COPY, {
          keepBoth: ask?.keepBoth === true,
          location: String(ask?.location),
          path: String(ask?.path),
          project: String(ask?.project),
          synced: ask?.synced === true
        }),
      measure: (ask: { paths: string[]; project: string }) =>
        ipcRenderer.invoke(PROJECT_MEASURE, {
          paths: Array.isArray(ask?.paths) ? ask.paths.map(String) : [],
          project: String(ask?.project)
        }),
      move: (ask: { from: { location: string; path: string }; project: string; to: string }) =>
        ipcRenderer.invoke(PROJECT_MOVE, {
          from: { location: String(ask?.from?.location), path: String(ask?.from?.path) },
          project: String(ask?.project),
          to: String(ask?.to)
        }),
      moves: (ask: { project: string }) => ipcRenderer.invoke(PROJECT_MOVES, { project: String(ask?.project) }),
      onFilesChanged: (callback: (project: string) => void) => {
        const listener = (_event: unknown, project: unknown) => callback(String(project))
        ipcRenderer.on(PROJECT_FILES_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(PROJECT_FILES_CHANGED, listener)
        }
      },
      pull: (ask: { location: string; project: string }) =>
        ipcRenderer.invoke(PROJECT_PULL, { location: String(ask?.location), project: String(ask?.project) }),
      results: (ask: { project: string }) => ipcRenderer.invoke(PROJECT_RESULTS, { project: String(ask?.project) }),
      sendToHpc: (ask: { keepBoth?: boolean; location: string; path: string; project: string }) =>
        ipcRenderer.invoke(PROJECT_SEND, {
          keepBoth: ask?.keepBoth === true,
          location: String(ask?.location),
          path: String(ask?.path),
          project: String(ask?.project)
        }),
      setResultsRule: (ask: { project: string; rule: { copy?: boolean; maxMb?: number; synced?: boolean } }) =>
        ipcRenderer.invoke(PROJECT_RESULTS_RULE, { project: String(ask?.project), rule: ask?.rule }),
      onChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(PROJECT_RUNS_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(PROJECT_RUNS_CHANGED, listener)
        }
      }
    },
    // F27: update Athena while it runs. `check` is the user's "Check for updates". The calls reject while feature
    // row F27 is off.
    update: {
      status: () => ipcRenderer.invoke(UPDATE_STATUS),
      check: () => ipcRenderer.invoke(UPDATE_CHECK),
      // Slice 07: "Download update", and its Cancel.
      download: () => ipcRenderer.invoke(UPDATE_DOWNLOAD),
      cancel: () => ipcRenderer.invoke(UPDATE_CANCEL),
      // Slice 08: "Restart to update".
      apply: () => ipcRenderer.invoke(UPDATE_APPLY),
      onChanged: (callback: (state: unknown) => void) => {
        const listener = (_event: unknown, next: unknown) => callback(next)
        ipcRenderer.on(UPDATE_CHANGED, listener)

        return () => {
          ipcRenderer.removeListener(UPDATE_CHANGED, listener)
        }
      }
    },
    // F36 slice 18: Athena › Settings… in the macOS app menu. `take` answers whether this window was asked, once.
    settingsMenu: {
      onOpen: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(SETTINGS_MENU_OPEN, listener)

        return () => {
          ipcRenderer.removeListener(SETTINGS_MENU_OPEN, listener)
        }
      },
      take: () => ipcRenderer.invoke(SETTINGS_MENU_TAKE)
    },
    windowChrome: {
      place: (place: null | string) => ipcRenderer.send(WINDOW_CHROME_PLACE, place)
    },
    // A policy decision the renderer made (slices 17 and 19); main stamps and appends it.
    policy: {
      record: (decision: unknown) => ipcRenderer.send(DECISION, decision)
    },
    tools: {
      getPrefs: () => ipcRenderer.invoke(TOOL_PREFS_GET),
      set: (id: string, on: boolean) => ipcRenderer.invoke(TOOL_PREFS_SET, { id, on }),
      // F11: one source of a package (`athena config tool <id>/<part> on|off`).
      setPart: (id: string, part: string, on: boolean) => ipcRenderer.invoke(TOOL_PREFS_SET_PART, { id, on, part }),
      // F03 slices 20-22: the installed packages, and install / remove / accept through the CLI.
      getInstalled: () => ipcRenderer.invoke(TOOL_PREFS_INSTALLED),
      package: (id: string, action: string, options?: { reason?: string }) =>
        ipcRenderer.invoke(TOOL_PREFS_PACKAGE, { action, id, reason: options?.reason }),
      // F03 slice 26: what the user holds of each gateway package (package-access.json).
      getAccess: () => ipcRenderer.invoke(TOOL_PREFS_ACCESS),
      // F03 slice 27: the user's package settings, saved through the CLI.
      getSettings: () => ipcRenderer.invoke(TOOL_PREFS_SETTINGS),
      setSettings: (id: string, values: Record<string, unknown>) =>
        ipcRenderer.invoke(TOOL_PREFS_SET_SETTINGS, { id, values })
    },
    // F34: `set` hands the key to main once; no answer ever holds it.
    userKeys: {
      check: (id: string) => ipcRenderer.invoke(USER_KEY_CHECK, { id }),
      get: (id: string) => ipcRenderer.invoke(USER_KEY_GET, { id }),
      remove: (id: string) => ipcRenderer.invoke(USER_KEY_REMOVE, { id }),
      set: (id: string, key: string) => ipcRenderer.invoke(USER_KEY_SET, { id, key: String(key) })
    }
  })
}
