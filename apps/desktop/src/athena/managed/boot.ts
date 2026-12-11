/**
 * Athena managed-client boot (F02), imported for its side effect by
 * `src/main.tsx` before the app renders: follow Electron main's verified client
 * config, and install the feature filter (and the in-page row hiding) and the
 * role's model list it implies, so every surface reads one live copy.
 */

import { connectClientConfig } from './client-config'
import { installDesktopPins } from './desktop-pins'
import { installEntryPointPolicies } from './entry-point-guards'
import { installFeaturePolicy } from './feature-policy'
import { installHiddenRowsStyle } from './hidden-rows'
import { connectHpcClusterChats } from './hpc-cluster-chat'
import { installHpcConnectOffers } from './hpc-connect-offers'
import { installHpcJobsView } from './hpc-jobs-section'
import { connectHpcModelRefusals, installHpcModelLine } from './hpc-model-line'
import { installHpcPage } from './hpc-page'
import { installHpcSessionChip } from './hpc-session-chip'
import { installHpcSessionsSection } from './hpc-sessions-section'
import { installHpcStatusItem } from './hpc-status-item'
import { installHpcTrashSection } from './hpc-trash-section'
import { connectHpcView } from './hpc-view'
import { installModelPolicy } from './model-policy'
import { installToolInstallPolicy } from './tool-installs'

installFeaturePolicy()
connectClientConfig()
installEntryPointPolicies()
installDesktopPins()
installModelPolicy()
installToolInstallPolicy()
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
// F26 slice 07: why the HPC tools refuse in a chat on a model that may not use them, above its composer.
installHpcModelLine()
connectHpcModelRefusals()
// F26 slice 20: which open chats used the HPC cluster (they continue only on models allowed for it).
connectHpcClusterChats()

if (typeof document !== 'undefined') {
  installHiddenRowsStyle()
}
