// F39 slice 05: Slurm off for the agent's own commands in a project's chat, on a login node that really runs them
// (project-runs.test-helper.ts). Each way to start a job from a command is tried, and the test says how it went. The ways
// that get through are here too, so that nobody takes this for a wall: the Compute tab says so to the user.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import type { ShellHarness } from './hpc-shell.test-helper'
import { HPC_SLURM_AWAY_TEXT, HPC_SLURM_CHANGES_TEXT, HPC_SLURM_OFF_CONF, HPC_SLURM_STARTS_TEXT } from './hpc-slurm-off'
import { node, posix, runsHooks, script, slurmCalls, submissions } from './project-runs.test-helper'

runsHooks()

/** One command of the chat, with Slurm off or as main runs its own; what it printed and its exit code. */
async function run(h: ShellHarness, command: string, slurmOff = true): Promise<{ code: null | number; output: string }> {
  expect(await h.cluster.signInQuietly()).toBeNull()

  const outcome = await h.shell.run({
    client: h.cluster.client!,
    command,
    cpuSeconds: 0,
    key: 'ab12',
    nice: false,
    signal: new AbortController().signal,
    slurmOff,
    start: { folder: h.project },
    waitMs: 20_000
  })

  if (outcome.status !== 'done') {
    throw new Error(`the command did not end: ${outcome.status}`)
  }

  return { code: outcome.exitCode, output: outcome.output }
}

/** A script of the agent's that submits a job; answers its name. */
function sneaky(h: ShellHarness, how: string, name = 'go.sh'): string {
  script(h)
  writeFileSync(path.join(h.project, name), `#!/bin/bash\n${how}\n`, { mode: 0o755 })

  return `./${name}`
}

/** Programs of the node's that run a command elsewhere or later; these only say that they ran. */
function away(h: ShellHarness): void {
  for (const name of ['at', 'batch', 'crontab', 'ssh']) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), `#!/bin/bash\necho "real ${name} $*"\n`, { mode: 0o755 })
  }
}

const sbatchIn = (h: ShellHarness) => path.join(h.clusterHome, 'bin', 'sbatch')

describe.skipIf(!posix)('Slurm off', () => {
  test('a script that calls sbatch fails, and says what to use', async () => {
    const h = await node()

    expect(await run(h, sneaky(h, 'sbatch job.sh'))).toEqual({ code: 1, output: `${HPC_SLURM_STARTS_TEXT}\n` })
    expect(HPC_SLURM_STARTS_TEXT).toContain('hpc_submit')
    // The same script runs as it always did when Slurm is not off: it is the setting that stops it.
    expect((await run(h, './go.sh', false)).code).toBe(0)
    expect(submissions(h)).toHaveLength(1)
  }, 30_000)

  test.each(['srun', 'salloc', 'scrontab'])('%s fails too', async program => {
    const h = await node()

    expect(await run(h, sneaky(h, `${program} job.sh`))).toEqual({ code: 1, output: `${HPC_SLURM_STARTS_TEXT}\n` })
  }, 30_000)

  test('sbatch by its full path has no settings to submit with, and its error names the tool', async () => {
    const h = await node()
    const { code, output } = await run(h, sneaky(h, `${sbatchIn(h)} job.sh`))

    expect(code).toBe(1)
    expect(output).toContain(HPC_SLURM_OFF_CONF)
    expect(output).toContain('hpc_submit')
    expect(submissions(h)).toEqual([])
  }, 30_000)

  test.each([
    ['a login shell', 'bash -l ./inner.sh'],
    ['another program', `python3 -c 'import subprocess,sys; sys.exit(subprocess.call(["sbatch", "job.sh"]))'`],
    ['the background', './inner.sh & wait $!'],
    ['a function of the same name', 'sbatch() { command sbatch "$@"; }; sbatch job.sh'],
    ['a new variable list', 'env PATH="$PATH" sbatch job.sh']
  ])('through %s it fails', async (_name, how) => {
    const h = await node()

    sneaky(h, 'sbatch job.sh', 'inner.sh')
    expect((await run(h, sneaky(h, how))).code).not.toBe(0)
    expect(submissions(h)).toEqual([])
  }, 30_000)

  test('what only looks works as before, also in a script', async () => {
    const h = await node()
    const queue = path.join(h.clusterHome, 'squeue.txt')

    writeFileSync(queue, ['7', '7', 'me', 'RUNNING', '', '', '', '', '', '', '', 'x', '', ''].join('\u001f') + '\n')
    writeFileSync(path.join(h.clusterHome, 'workdir.7'), '/work')

    const squeue = await run(h, 'squeue -u me')

    expect(squeue).toEqual(await run(h, 'squeue -u me', false))
    expect(squeue.output).toContain('RUNNING')
    expect((await run(h, sneaky(h, 'squeue -j 7 && sacct -j 7'))).code).toBe(0)
    expect((await run(h, 'scontrol show job -o 7')).output).toContain('WorkDir=/work')
    expect(slurmCalls(h, 'squeue')).toHaveLength(3)
  }, 30_000)

  test('with the settings the chat had, which stay the chat`s', async () => {
    const h = await node()
    const own = path.join(h.clusterHome, 'slurm.conf')

    writeFileSync(own, '')
    await run(h, `export SLURM_CONF=${own}`)
    expect((await run(h, 'squeue')).code).toBe(0)
    // Main's own commands get them, and nothing of what turned Slurm off.
    expect(await run(h, 'echo "$SLURM_CONF"; echo "$PATH"; compgen -v __athena_look', false)).toEqual({
      code: 1,
      output: expect.stringMatching(new RegExp(`^${own}\\n(?!.*slurm-).*\\n$`))
    })
    await run(h, 'unset SLURM_CONF')
    expect((await run(h, 'echo "[$SLURM_CONF]"; echo "$PATH"', false)).output).toMatch(/^\[\]\n(?!.*slurm-)/)
  }, 30_000)

  test('what changes a job is not for a command', async () => {
    const h = await node()

    for (const command of ['scontrol release 7', 'scontrol requeue 7', 'scontrol', 'scancel 7', 'sacctmgr add user x']) {
      expect(await run(h, command)).toEqual({ code: 1, output: `${HPC_SLURM_CHANGES_TEXT}\n` })
    }

    expect(slurmCalls(h, 'sc')).toEqual([])
  }, 30_000)

  test('a program the cluster does not have is not found, as before', async () => {
    const h = await node()

    expect(await run(h, 'sstat -j 7')).toEqual({ code: 127, output: 'sstat: command not found\n' })
  }, 30_000)

  test('the state of the chat is kept as before, also when a command clears a variable', async () => {
    const h = await node()

    mkdirSync(path.join(h.project, 'sub'))
    await run(h, 'set -u; cd sub; export KEPT=yes; unset SLURM_CONF __athena_slurm')
    expect((await run(h, 'echo "$KEPT ${PWD##*/}"')).output).toBe('yes sub\n')
  }, 30_000)

  // The ways that get through. Each is a command that sets back, or never had, what turned Slurm off.
  test.each([
    ['unsets the variable and names the program by its path', (h: ShellHarness) => `unset SLURM_CONF; ${sbatchIn(h)} job.sh`],
    ['starts from an empty environment', (h: ShellHarness) => `env -i HOME="$HOME" ${sbatchIn(h)} job.sh`]
  ])('NOT stopped: a script that %s', async (_name, how) => {
    const h = await node()

    expect((await run(h, sneaky(h, how(h)))).code).toBe(0)
    expect(submissions(h)).toHaveLength(1)
  }, 30_000)

  test.each([
    ['ssh to another node', 'ssh other-node sbatch job.sh'],
    ['ssh with options', 'ssh -o BatchMode=yes -p 22 other-node "git-upload-pack x; sbatch job.sh"'],
    ['crontab', 'echo "* * * * * sbatch job.sh" | crontab -'],
    ['at', 'echo "sbatch job.sh" | at now'],
    ['batch', 'echo "sbatch job.sh" | batch']
  ])('%s is not for a command', async (_name, how) => {
    const h = await node()

    away(h)
    expect(await run(h, sneaky(h, how))).toEqual({ code: 1, output: `${HPC_SLURM_AWAY_TEXT}\n` })
  }, 30_000)

  test('git, rsync and a look at the crontab go on', async () => {
    const h = await node()

    away(h)

    for (const how of [
      `ssh -o SendEnv=GIT_PROTOCOL git@example.org "git-upload-pack 'lab/tool.git'"`,
      'ssh -l me example.org rsync --server -vlogDtpre.iLsfxC . /data/',
      'crontab -l'
    ]) {
      expect((await run(h, sneaky(h, how))).output).toMatch(/^real (ssh|crontab) /)
    }
  }, 30_000)

  // A program the chat put before sbatch on its PATH, when main submits for the user: hpc-slurm-programs.test.ts.
})
