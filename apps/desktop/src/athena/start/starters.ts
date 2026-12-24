/**
 * The starters of an empty chat (F37 slice 07): tasks a user can begin from. A starter with `text` puts it in the
 * message box and sends nothing; one with `run` opens something for the chat it is in (its runtime id, null before it
 * has one). Only those the user can do are offered, the first four, so the last one is there when another is not.
 */

import { IconFolder as Folder, IconServer2 as Server } from '@tabler/icons-react'

import { BarChart3, FileText, type IconComponent, Search } from '@/lib/icons'

import { startProject } from '../folders/new-chat-project'

export interface StarterAbilities {
  /** Whether one of these capabilities (ids of the catalog) is allowed for the role and on for new chats. */
  can: (...capabilities: string[]) => boolean
  /** Whether the HPC cluster is on for the role and set up by the user. */
  hpcSetUp: boolean
  /** Whether projects are on for the role. */
  projects: boolean
}

export type Starter = {
  available: (abilities: StarterAbilities) => boolean
  icon: IconComponent
  id: string
  line: string
  title: string
} & ({ run: (runtimeId: null | string) => void; text?: never } | { run?: never; text: string })

const SHOWN = 4

/** In the order they are shown. */
export const STARTERS: readonly Starter[] = [
  {
    available: ({ can }) => can('summarise-paper', 'literature', 'literature-search'),
    icon: FileText,
    id: 'papers',
    line: 'Compare methods and findings',
    text: 'Summarize these papers and compare their methods and findings:',
    title: 'Summarize papers'
  },
  {
    available: ({ projects }) => projects,
    icon: Folder,
    id: 'project',
    line: 'Keep chats and files together',
    run: startProject,
    title: 'Start a project'
  },
  {
    available: ({ can }) => can('python', 'terminal'),
    icon: BarChart3,
    id: 'data',
    line: 'Check, clean and plot a table',
    text: 'Check and clean the data in this file, then plot what matters:',
    title: 'Explore a data file'
  },
  {
    available: ({ can, hpcSetUp }) => hpcSetUp && can('hpc-cluster'),
    icon: Server,
    id: 'hpc-jobs',
    line: 'See what failed and why',
    text: 'Check my HPC jobs. Tell me what is running, what failed and why.',
    title: 'Check my HPC jobs'
  },
  {
    available: ({ can }) =>
      can(
        'literature-search',
        'literature',
        'eagle-asd-evidence',
        'eagle-disease-evidence',
        'eagle-gene-biology',
        'eagle-variant-data'
      ),
    icon: Search,
    id: 'gene',
    line: 'Bring the evidence together',
    text: 'Bring together the evidence on this gene or variant:',
    title: 'Look up a gene or variant'
  }
]

export const availableStarters = (abilities: StarterAbilities, starters = STARTERS): Starter[] =>
  starters.filter(starter => starter.available(abilities)).slice(0, SHOWN)
