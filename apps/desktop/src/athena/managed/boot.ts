/**
 * Athena managed-client boot (F02), imported for its side effect by
 * `src/main.tsx` before the app renders: follow Electron main's verified client
 * config, and install the feature filter (and the in-page row hiding) and the
 * role's model list it implies, so every surface reads one live copy.
 */

// Side-effect: applies the stored chat width before the first conversation paints (F36 slice 15).
import '../chat-width'
// F37: the names of the status colours and text sizes, always defined, and then the look, which gives them other values.
import '../status-colors.css'
import '../text-sizes.css'
import '../look/look.css'

import { installFolderPages } from '../folders/folder-page'
import { installProjectsGate } from '../folders/gate'
import { installNewChatProject } from '../folders/new-chat-project'
import { installAthenaLook } from '../look/look'
import { installNavOrder } from '../look/nav'
import { installWindowFrame } from '../look/window-frame'
import { installProjectInbox } from '../projects/inbox'
import { installSliceChats } from '../projects/slice-chats'
import { connectSmallJobs } from '../projects/small-store'
import { installTicketChats } from '../projects/talk'
import { installAppUpdateStatusItem } from '../update/update-status-item'
import { connectAppUpdate } from '../update/update-store'

import { installChatLine } from './chat-line'
import { connectClientConfig } from './client-config'
import { installDesktopPins } from './desktop-pins'
import { installEntryPointPolicies } from './entry-point-guards'
import { installExpeditionJobsSections } from './expedition-jobs-section'
import { installExpeditionPage } from './expedition-page'
import { installExpeditionSessionLabel } from './expedition-session-label'
import { installExpeditionSessionsSections } from './expedition-sessions-section'
import { installExpeditionStatusItem } from './expedition-status-item'
import { installFeaturePolicy } from './feature-policy'
import { installHiddenRowsStyle } from './hidden-rows'
import { connectExpeditionChats, connectHpcClusterChats } from './hpc-cluster-chat'
import { installHpcConnectOffers } from './hpc-connect-offers'
import { installHpcJobsView } from './hpc-jobs-section'
import { connectHpcModelRefusals } from './hpc-model-dialog'
import { installHpcPage } from './hpc-page'
import { installHpcSessionChip } from './hpc-session-chip'
import { installHpcSessionsSection } from './hpc-sessions-section'
import { installHpcStatusItem } from './hpc-status-item'
import { installHpcTrashSection } from './hpc-trash-section'
import { connectHpcView } from './hpc-view'
import { installJobAttention } from './job-attention-rows'
import { installJobRecords } from './job-records'
import { installModelPolicy } from './model-policy'
import { connectSettingsMenu } from './settings-menu'
import { installSimpleModeItems } from './simple-mode-items'
import { installStartMode } from './start-mode'
import { installToolInstallPolicy } from './tool-installs'

installFeaturePolicy()
connectClientConfig()
// F37: the look, from the snapshot just read, so the first frame has it.
installAthenaLook()
installWindowFrame()
installEntryPointPolicies()
installDesktopPins()
installModelPolicy()
installToolInstallPolicy()
// F18 slice 01: with Projects (row F18p) off, leave an entered project, so a new chat starts as upstream's flat list
// starts it.
installProjectsGate()
// F18 slice 08: the folder page (`/folder`) and the managed-folders cache, while Athena's folders are on.
installFolderPages()
// F39 slice 20: the Inbox of all projects and its row in the left panel, while row F39g is on.
installProjectInbox()
// F39 slice 16: a chat that was started from a ticket is connected with it, while row F39b is on.
installSliceChats()
// F39 slice 17: each job that Athena started without asking is told in every window, while row F39d is on.
connectSmallJobs()
installTicketChats()
// F37 slice 24: an unsent chat's folder follows its project button.
installNewChatProject()
// F20 slice 01: the HPC item in the status bar. It shows nothing until row F20 and the HPC are set up for the user.
installHpcStatusItem()
// F20 slice 05: the HPC page and its row in the navigation, while rows F19 and F20 are on.
installHpcPage()
// F20 slice 06: the Jobs section of the page, and the user's jobs in the status item.
installHpcJobsView()
// F20 slice 08: the agent's sessions on the cluster, for the sessions panel and the chat's chip.
connectHpcView()
// F20 slice 09: the "Agent sessions" section of the page.
installHpcSessionsSection()
// F20 slice 11: the "Trash" section of the page.
installHpcTrashSection()
// F20 slice 10: the session chip in the composer of a chat that holds a session.
installHpcSessionChip()
// F20 slice 02: Connect on the home page, and above the composer of a chat on a local model.
installHpcConnectOffers()
// F26 slices 07 and 23: the chats main refused an HPC call of for their model; their dialog says why.
connectHpcModelRefusals()
// F26 slice 20: which open chats used the HPC cluster (they continue only on models allowed for it).
connectHpcClusterChats()
// F28 slice 13: the Expedition item in the status bar, while row F28 is on.
installExpeditionStatusItem()
// F28 slice 22: the label by the chat input of a chat that has an Expedition session, while row F28 is on.
installExpeditionSessionLabel()
// F28 slice 35: the Expedition page and its row in the navigation, below HPC, while row F28 is on; its first sections,
// what ran across the user's projects and one project's jobs and runs.
installExpeditionPage()
installExpeditionJobsSections()
// F37: the order of the left panel's rows, while the look is on.
installNavOrder()
// F28 slice 36: the page's Agent sessions (End, Open chat) and Trash (the settings row's list) sections.
installExpeditionSessionsSections()
// F37 slice 20: what was last read of the jobs Athena submitted, for their cards in the chats, while row F37c is on.
installJobRecords()
// F37 slice 21: the line above the message box, in place of the HPC session chip, while row F37c is on.
installChatLine()
// F28 slice 44: which open chats used Expedition (they continue only on models allowed for it; the dialog of F26
// says so, as connectHpcModelRefusals takes Expedition's refusals too).
connectExpeditionChats()
// F37 slice 22: running and failed jobs in the left panel, while the look is on.
installJobAttention()
// F27 slices 05 and 06: main's update state, for the update item in the status bar and the card in About.
connectAppUpdate()
installAppUpdateStatusItem()
// F36 slice 13: the items above, and the plugin's capture badge, stay in Simple mode's short status bar.
installSimpleModeItems()
// F36 slice 14: with row F36 on, a new install starts in Simple mode at its first sign-in, once.
installStartMode()
// F36 slice 18: Athena › Settings… in the macOS app menu opens Settings in this window.
connectSettingsMenu()

if (typeof document !== 'undefined') {
  installHiddenRowsStyle()
}
