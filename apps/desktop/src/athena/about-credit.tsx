/**
 * F14 slices 09 and 12: Settings › About says who makes Athena and keeps the open-source licence one click away.
 * The page names the team (TCAG). "Open-source licences" expands the Hermes Agent credit, the upstream link and the
 * MIT licence text, which must stay in every copy. Athena build only: without a client-config snapshot (no bridge)
 * or in the stock variant it renders nothing.
 */

import { useId, useState } from 'react'

import { ExternalLink } from '@/lib/external-link'

// The fork's licence file at the repo root, bundled as text at build time so the shown licence cannot drift.
import licenseText from '../../../../LICENSE?raw'

import branding from './branding.json'
import { useClientConfig } from './managed/client-config'

/** The upstream project. Opened in the system browser, never in the in-app pane. */
export const UPSTREAM_URL = 'https://github.com/NousResearch/hermes-agent'

/** The MIT licence text, exactly as in the fork's `LICENSE`. */
export const FORK_LICENSE_TEXT: string = licenseText

/** "Athena is an AI research assistant made by TCAG." */
export const aboutSentence = (): string => `${branding.display} is an AI research assistant made by ${branding.team}.`

/** Shown only inside the open licences panel, above the licence text. */
export const LICENSE_CREDIT = `${branding.display} includes Hermes Agent, © Nous Research, used under the MIT License.`

export function AthenaAboutCredit() {
  const snapshot = useClientConfig()
  const [open, setOpen] = useState(false)
  const licenseId = useId()

  if (!snapshot || snapshot.variant === 'stock') {
    return null
  }

  return (
    <section
      aria-label="Credits"
      className="mx-auto mt-3 grid w-full max-w-2xl justify-items-center gap-1 text-center text-label text-(--ui-text-tertiary)"
      data-athena-about-credit=""
    >
      <p>{aboutSentence()}</p>
      <button
        aria-controls={licenseId}
        aria-expanded={open}
        className="text-(--ui-text-secondary) underline-offset-2 hover:text-foreground hover:underline"
        onClick={() => setOpen(value => !value)}
        type="button"
      >
        {open ? 'Hide licences' : 'Open-source licences'}
      </button>
      {open && (
        <div className="mt-1 grid w-full justify-items-center gap-1" data-athena-licenses="" id={licenseId}>
          <p>{LICENSE_CREDIT}</p>
          <ExternalLink className="break-all" href={UPSTREAM_URL} native showExternalIcon>
            {UPSTREAM_URL}
          </ExternalLink>
          <pre
            className="mt-1 w-full overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/20 px-3 py-3 text-left font-mono text-label text-foreground"
            data-athena-license=""
          >
            {FORK_LICENSE_TEXT}
          </pre>
        </div>
      )}
    </section>
  )
}
