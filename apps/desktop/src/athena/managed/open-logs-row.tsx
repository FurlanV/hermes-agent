import { ListRow } from '@/app/settings/primitives'
import { SETTING_IDS, settingDefinition, settingElementId } from '@/app/settings/settings-manifest'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { FileText } from '@/lib/icons'

import { FeatureGate } from './feature-gate'

/**
 * "Open logs" on Settings › About (row S88, F36 slice 12): support asks for the log there, and the Gateways page, where
 * upstream keeps it, is gone while no gateway row is on. Native Desktop only, like upstream's row.
 */
export function OpenLogsRow() {
  const { t } = useI18n()
  const g = t.settings.gateway

  if (!settingDefinition('about', SETTING_IDS.about.logs)?.available?.()) {
    return null
  }

  return (
    <FeatureGate entry="setting:about.logs">
      <div className="mt-6 grid gap-1">
        <ListRow
          action={
            <Button onClick={() => void window.hermesDesktop?.revealLogs()} size="sm" variant="textStrong">
              <FileText />
              {g.openLogs}
            </Button>
          }
          description={g.diagnosticsDesc}
          id={settingElementId(SETTING_IDS.about.logs)}
          title={g.diagnostics}
        />
      </div>
    </FeatureGate>
  )
}
