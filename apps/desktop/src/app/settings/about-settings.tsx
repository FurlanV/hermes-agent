import { useStore } from '@nanostores/react'
import { type ReactElement, useEffect } from 'react'

import { AthenaAboutCredit } from '@/athena/about-credit'
import { FeatureGate } from '@/athena/managed/feature-gate'
import { AthenaManagedLine } from '@/athena/managed/managed-line'
import { OpenLogsRow } from '@/athena/managed/open-logs-row'
import { AthenaUpdateCardOr } from '@/athena/update/update-card'
import { UpdateStatusCard, VersionHero } from '@/components/update-status'
import { VersionDetails } from '@/components/version-details'
import { useI18n } from '@/i18n'
import { RefreshCw } from '@/lib/icons'
import { $cloudOwnsUpdates } from '@/store/cloud-updates'
import { $connection } from '@/store/session'
import { $desktopVersion, checkBackendUpdates, refreshDesktopVersion } from '@/store/updates'

import { SectionHeading, SettingsContent } from './primitives'
import { SETTING_IDS, settingElementId } from './settings-manifest'
import { UninstallSection } from './uninstall-section'
import { UpdateChannelRow } from './update-channel-row'
import { useSettingDeepLink } from './use-setting-deep-link'

interface AboutSettingsProps {
  subpage?: string
}

export function AboutSettings({ subpage }: AboutSettingsProps = {}): ReactElement {
  useSettingDeepLink('about', page => subpage === undefined || page === subpage)

  if (subpage === 'uninstall') {
    return (
      <SettingsContent>
        <UninstallSection />
      </SettingsContent>
    )
  }

  return <AppUpdatesSettings includeUninstall={subpage === undefined} />
}

interface AppUpdatesSettingsProps {
  includeUninstall: boolean
}

function AppUpdatesSettings({ includeUninstall }: AppUpdatesSettingsProps): ReactElement {
  const { t } = useI18n()
  const version = useStore($desktopVersion)
  const connection = useStore($connection)
  const remote = connection?.mode === 'remote'
  // Hermes Cloud updates its agents itself: no checker, channel or Update button for what it owns.
  const cloudOwned = useStore($cloudOwnsUpdates)
  const showBackend = remote && !cloudOwned.backend

  // Refresh the running version when About opens or the active gateway changes.
  useEffect((): void => {
    void refreshDesktopVersion()

    if (showBackend) {
      void checkBackendUpdates()
    }
  }, [connection, showBackend])

  return (
    <SettingsContent>
      <VersionHero version={version} />
      <AthenaAboutCredit />
      <AthenaManagedLine />
      <div className="mx-auto mt-4 w-full max-w-2xl">
        {!cloudOwned.client && (
          <>
            <SectionHeading icon={RefreshCw} title={t.settings.about.updates} />
            <div className="grid gap-3" id={settingElementId(SETTING_IDS.about.updates)}>
              {/* Athena (F27 slice 05): the Athena build, "Check for updates" and the next build's notes. */}
              <AthenaUpdateCardOr>
                <UpdateStatusCard target="client" version={version} />
              </AthenaUpdateCardOr>
              <FeatureGate entry="settings-control:update-channel">
                <UpdateChannelRow />
              </FeatureGate>
              {/* Client and remote backend updates are independent. Only the client has release notes. */}
              {showBackend && (
                <FeatureGate entry="settings-control:backend-update-card">
                  <UpdateStatusCard showReleaseNotes={false} target="backend" version={version} />
                </FeatureGate>
              )}
            </div>
          </>
        )}
        {version && <VersionDetails version={version} />}
        <OpenLogsRow />
        {includeUninstall && (
          <FeatureGate entry="settings-control:uninstall">
            <UninstallSection />
          </FeatureGate>
        )}
      </div>
    </SettingsContent>
  )
}
