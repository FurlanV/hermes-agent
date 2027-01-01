// A git server for the tests of project-git.ts and project-bring.ts: a bare repository in a throwaway folder, reached with
// an `ssh://` address through a stand-in `ssh` named in the test user's own settings. Nothing leaves this computer.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface GitWorld {
  /** The address of the repository. */
  address: string
  /** A new copy of it. */
  copy: (name: string) => string
  /** A commit on the server, made by a colleague. */
  commit: (files: Record<string, null | string>, message?: string) => string
  drop: () => void
  /** The environment of the test user: their settings are in `home`. */
  env: NodeJS.ProcessEnv
  /** What the stand-in ssh says instead of connecting; null: it connects. */
  fail: (words: null | string) => void
  git: (cwd: string, ...args: string[]) => string
  home: string
  /** A commit on the server with files of any name, also ones git itself does not add. */
  odd: (files: Record<string, string>, without?: readonly string[]) => string
  root: string
  /** The lines the stand-in ssh was called with. */
  sshCalls: () => string[]
}

export function gitWorld(): GitWorld {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'athena-pull-')))
  const home = path.join(root, 'home')
  const bin = path.join(root, 'bin')
  const server = path.join(root, 'server', 'cohort.git')
  const words = path.join(root, 'ssh-words')
  const calls = path.join(root, 'ssh-calls')

  for (const folder of [home, bin, path.dirname(server)]) {
    mkdirSync(folder, { recursive: true })
  }

  // git gives it options, the host and one command. The paths of the server are those below `root/server`.
  writeFileSync(
    path.join(bin, 'ssh'),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
if [ -s '${words}' ]; then cat '${words}' >&2; exit 255; fi
for last; do :; done
export GIT_CONFIG_GLOBAL=/dev/null
cd '${path.dirname(server)}' && eval "$(printf %s "$last" | sed "s#'/lab/#'./#")"
`
  )
  chmodSync(path.join(bin, 'ssh'), 0o755)
  writeFileSync(
    path.join(home, '.gitconfig'),
    `[user]\n\tname = Test\n\temail = test@example.org\n[core]\n\tsshCommand = ${path.join(bin, 'ssh')}\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n`
  )

  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR
  }

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  const address = 'ssh://git@git.example.org/lab/cohort.git'
  const colleague = path.join(root, 'colleague')

  git(root, 'init', '--quiet', '--bare', server)
  git(root, 'clone', '--quiet', address, colleague)

  const commit: GitWorld['commit'] = (files, message = 'work') => {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(colleague, name)

      if (content === null) {
        rmSync(file)
      } else {
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, content)
      }
    }

    git(colleague, 'add', '-A')
    git(colleague, 'commit', '--quiet', '-m', message)
    git(colleague, 'push', '--quiet', 'origin', 'HEAD:main')

    return git(colleague, 'rev-parse', 'HEAD')
  }

  commit({ 'README.md': 'one\n', 'src/count.py': 'print(1)\n' }, 'first')

  return {
    address,
    commit,
    copy: name => {
      git(root, 'clone', '--quiet', address, path.join(root, name))

      return path.join(root, name)
    },
    drop: () => rmSync(root, { force: true, recursive: true }),
    env,
    fail: said => (said === null ? rmSync(words, { force: true }) : writeFileSync(words, said)),
    git,
    home,
    odd: (files, without = []) => {
      const plumb = (input: string, ...args: string[]) =>
        execFileSync('git', args, { cwd: server, encoding: 'utf8', env, input }).trim()

      const treeOf = (inside: Record<string, string>, kept: readonly string[]): string => {
        const folders = new Map<string, Record<string, string>>()
        const lines = [...kept]

        for (const [name, content] of Object.entries(inside)) {
          const [first, ...rest] = name.split('/')

          if (rest.length === 0) {
            lines.push(`100644 blob ${plumb(content, 'hash-object', '-w', '--stdin')}\t${first}`)
          } else {
            folders.set(first!, { ...folders.get(first!), [rest.join('/')]: content })
          }
        }

        folders.forEach((more, name) => lines.push(`040000 tree ${treeOf(more, [])}\t${name}`))

        return plumb(`${lines.join('\n')}\n`, 'mktree')
      }

      const old = plumb('', 'rev-parse', 'main^{commit}')
      const kept = plumb('', 'ls-tree', 'main').split('\n').filter(line => !without.includes(line.split('\t')[1]!))
      const commit = plumb('', 'commit-tree', treeOf(files, kept), '-p', old, '-m', 'odd')

      plumb('', 'update-ref', 'refs/heads/main', commit)

      return commit
    },
    root,
    sshCalls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [])
  }
}
