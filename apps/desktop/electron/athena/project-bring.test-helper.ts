// F39 slice 13: a project with folders on a made-up computer and on a login node that runs real commands, and the window's
// channels as main installs them (project-bring.ts). Everything is in a throwaway folder.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaProjectBring } from './project-bring'
import { PROJECT_BRING_CHANNELS } from './project-bring-types'
import { PROJECT_COPIES_FILE } from './project-copies'
import { FILE_ORIGINS_FILE } from './project-origins'
import type { ProjectRun } from './project-run-types'
import { PROJECT_RUNS_FILE } from './project-runs'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

export const PROJECT = 'p_1'

export interface BringWorld {
  /** Call a channel as the window does. */
  ask: <T>(name: keyof typeof PROJECT_BRING_CHANNELS, payload?: object) => Promise<T>
  close: () => Promise<void>
  h: ShellHarness
  /** The user's home on this computer. */
  here: string
  /** Turn rows on and off. */
  rows: (next: Record<string, string>) => void
  /** The project's folder in the cluster's project space, and one in its scratch space. */
  lab: string
  look: () => Promise<void>
  /** The project's main folder on this computer. */
  main: string
  /** What main wrote down of where files here came from. */
  origins: () => { at: number; how: string; path: string; places: string[]; sha256: null | string }[]
  pause: (now: boolean) => void
  /** Put a program before the cluster's own of that name. */
  program: (name: string, text: string) => void
  /** What main wrote of the copies. */
  record: () => { rules: Record<string, unknown>; runs: { files: { path: string; wait: null | string }[] }[] }
  /** A run of a slice that ended, which names these results. */
  run: (names: readonly string[], over?: Partial<ProjectRun>) => ProjectRun
  scratch: string
  sendTo: ReturnType<typeof installAthenaProjectBring>['sendTo']
  /** The projects main told the window about. */
  told: () => unknown[]
  window: ReturnType<typeof fakeAthenaWindow>
  write: (file: string, content: Buffer | string) => void
}

export async function bringWorld(
  setup: { denied?: string[]; linked?: boolean; main?: string; platform?: NodeJS.Platform; signedIn?: boolean } = {}
): Promise<BringWorld> {
  const h = await startShellHarness({ pathInHome: ['bin'], profile: 'echo "Welcome to the cluster"\n' })
  const window = fakeAthenaWindow()
  const root = realpathSync(h.home)
  const here = path.join(root, 'computer')
  const main = path.join(here, setup.main ?? 'Documents/Athena/Cohort')
  const lab = path.join(root, 'cluster', 'lab', 'cohort')
  const scratch = path.join(root, 'cluster', 'scratch', 'cohort')
  let features: Record<string, string> = { F19: 'on', F39: 'on', F39e: 'on' }
  let paused = false

  for (const folder of [main, lab, scratch, path.join(h.clusterHome, 'bin')]) {
    mkdirSync(folder, { recursive: true })
  }

  if (setup.signedIn === false) {
    h.cluster.save({ projectFolder: h.project, username: SHELL_USER })
  } else {
    h.setUp()
  }

  // The project names its scratch space by a link.
  const named = path.join(root, 'cluster', 'fast')

  if (setup.linked) {
    symlinkSync(scratch, named)
  }

  const db = new DatabaseSync(path.join(path.dirname(h.athenaDir), 'projects.db'))

  db.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, primary_path TEXT, archived INTEGER, created_at INTEGER);
    CREATE TABLE project_folders (project_id TEXT, path TEXT);
    CREATE TABLE athena_work_locations (id TEXT PRIMARY KEY, project_id TEXT, place TEXT, path TEXT, is_main INTEGER, state TEXT);
    CREATE TABLE athena_work_results (slice_id TEXT, position INTEGER, path TEXT);
  `)
  db.prepare('INSERT INTO projects VALUES (?, ?, ?, 0, 1)').run(PROJECT, 'Cohort', main)

  for (const [id, place, folder] of [
    ['l_home', 'laptop', main],
    ['l_lab', 'hpc', lab],
    ['l_scratch', 'hpc', setup.linked ? named : scratch],
    ['l_exp', 'expedition', 'prj_7']
  ] as const) {
    db.prepare('INSERT INTO athena_work_locations VALUES (?, ?, ?, ?, 1, ?)').run(id, PROJECT, place, folder, 'ok')
  }

  const config = () => ({
    ...bundled,
    features: { ...(bundled.features as object), ...features },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config() })

  const { look, sendTo } = installAthenaProjectBring({
    allWindows: window.allWindows,
    athenaDir: h.athenaDir,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config: config() }) }),
    cluster: {
      get client() {
        return h.cluster.client
      },
      get paused() {
        return paused
      },
      signInQuietly: () => h.cluster.signInQuietly()
    },
    deniedPaths: () => (setup.denied ?? []).map(folder => folder.replace('LAB', lab).replace('SCRATCH', scratch)),
    env: { HOME: here, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    homeDir: here,
    ipcMain: window.ipcMain,
    log: line => h.log.push(line),
    platform: setup.platform
  })

  let runs = 0

  return {
    ask: async (name, payload = {}) =>
      (await window.invoke(PROJECT_BRING_CHANNELS[name], { project: PROJECT, ...payload })) as never,
    close: async () => {
      db.close()
      await h.close()
    },
    h,
    here,
    lab,
    look,
    main,
    origins: () => {
      const file = path.join(h.athenaDir, FILE_ORIGINS_FILE)

      return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)) : []
    },
    pause: now => (paused = now),
    program: (name, text) => {
      const file = path.join(h.clusterHome, 'bin', name)

      writeFileSync(file, `#!/bin/sh\n${text}\n`)
      chmodSync(file, 0o755)
    },
    record: () => JSON.parse(readFileSync(path.join(h.athenaDir, PROJECT_COPIES_FILE), 'utf8')),
    rows: next => (features = { ...features, ...next }),
    run: (names, over = {}) => {
      runs += 1

      const at = new Date().toISOString()

      const run: ProjectRun = {
        asked: true,
        end: { at, exitCode: '0:0', state: 'COMPLETED' },
        folder: lab,
        intendedAt: at,
        item: 'w_1',
        jobId: String(1000 + runs),
        origin: 'ticket',
        output: null,
        place: 'hpc',
        previous: null,
        project: PROJECT,
        script: `${lab}/age.sh`,
        scriptSha256: null,
        session: null,
        slice: `s_${runs}`,
        state: 'ended',
        submittedAt: at,
        token: String(runs).padStart(16, 'a'),
        usage: null,
        values: {} as ProjectRun['values'],
        ...over
      }

      names.forEach((name, position) =>
        db.prepare('INSERT INTO athena_work_results VALUES (?, ?, ?)').run(run.slice, position, name)
      )

      const file = path.join(h.athenaDir, PROJECT_RUNS_FILE)
      const kept = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { runs: ProjectRun[] }).runs : []

      writeFileSync(file, JSON.stringify({ runs: [run, ...kept], v: 1 }))

      return run
    },
    scratch,
    sendTo,
    told: () => window.sent.filter(({ channel }) => channel === PROJECT_BRING_CHANNELS.changed).map(({ payload }) => payload),
    window,
    write: (file, content) => {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
  }
}
