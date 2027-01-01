// Athena's Project section (F39 slice 10): what the last job of a script asked for, as Slurm's own record has it.
//
// A plan says the most each slice may use. When Athena did not start the earlier job itself, its own record of runs has
// nothing, but `sacct` does: the signed-in user's jobs of the last 90 days that were submitted with this script and
// ended without an error. Only with Slurm's own programs (hpc-slurm-programs.ts), and only where Slurm keeps the line a
// job was submitted with. Nothing is changed, and nothing is logged.

import { randomBytes } from 'node:crypto'
import path from 'node:path'

import type { Client } from 'ssh2'

import { hpcMemoryBytes, runScript } from './hpc-queue'
import { foundHpcSlurm } from './hpc-slurm-programs'

const DAYS = 90
const MAX_LINES = 200
const READ_MS = 20_000
const SEP = '\u001f'

/** What a job asked for, for each node, and how long it took. */
export interface ProjectScriptRun {
  cpus: null | number
  elapsed: null | number
  /** Unix seconds. */
  ended_at: number
  gpus: number
  job_id: string
  memory_mb: null | number
  /** As Slurm writes it: `1-02:00:00`. */
  time: string
}

const FIELDS = 'JobID,ExitCode,ElapsedRaw,Timelimit,ReqCPUS,ReqMem,ReqTRES,NNodes,End,WorkDir,SubmitLine'

const clusterSeconds = (text: string): number => Date.parse(`${text}Z`) / 1000

function memoryOf(text: string, cpus: number, nodes: number): null | number {
  const [, amount, per] = /^(\d+(?:\.\d+)?[KMGTP]?)([cn]?)$/i.exec(text) ?? []
  const megabytes = Math.ceil(hpcMemoryBytes(amount ?? '') / 1024 ** 2)

  if (megabytes === 0) {
    return null
  }

  return per === 'n' ? megabytes : per === 'c' ? (megabytes * cpus) / nodes : Math.ceil(megabytes / nodes)
}

/** Whether a job was submitted with this script: a word of its line that names it, from the folder it was sent from. */
const isOf = (line: string, folder: string, scripts: readonly string[]): boolean =>
  line
    .split(/\s+/)
    .slice(1)
    .some(word => scripts.includes(path.posix.resolve(folder || '/', word.replace(/^["']|["']$/g, ''))))

function runOf(line: string, scripts: readonly string[], ago: (end: string) => number): null | ProjectScriptRun {
  const [id = '', exit, elapsed, limit, cpuText, memory, tres, nodeText, end, folder, ...submitted] = line.split(SEP)
  const nodes = Math.max(1, Number(nodeText) || 1)
  const cpus = Number(cpuText) || 0
  const gpus = Number(/gres\/gpu(?::[^=,]*)?=(\d+)/.exec(tres ?? '')?.[1] ?? 0)

  if (exit !== '0:0' || !/^[1-9]\d*(?:_\d+)?$/.test(id) || !isOf(submitted.join(SEP), folder ?? '', scripts)) {
    return null
  }

  const ended = ago(end ?? '')

  return Number.isFinite(ended)
    ? {
        cpus: cpus ? Math.ceil(cpus / nodes) : null,
        elapsed: /^\d+$/.test(elapsed ?? '') ? Number(elapsed) : null,
        ended_at: ended,
        gpus: Math.ceil(gpus / nodes),
        job_id: id,
        memory_mb: memoryOf(memory ?? '', cpus, nodes),
        time: limit ?? ''
      }
    : null
}

const quoted = (text: string) => `"$(echo ${Buffer.from(text).toString('base64')} | base64 -d)"`

/** The last one of a script in a folder of a project; null when there is none, or Slurm does not say. */
export async function lastRunOfScript(
  client: Client,
  folder: string,
  script: string
): Promise<null | ProjectScriptRun> {
  if (!(await foundHpcSlurm(client))?.programs.sacct) {
    return null
  }

  const mark = `athena-${randomBytes(8).toString('hex')}`

  const lines = [
    `case $(sacct --helpformat 2>/dev/null) in *SubmitLine*) ;; *) exit 0 ;; esac`,
    `echo "${mark}:now:$(date +%s):$(date +%Y-%m-%dT%H:%M:%S)"`,
    // The job's folder is named as it really is, whatever link the project's folder is named by.
    `echo "${mark}:real:$(cd -P -- ${quoted(folder)} 2>/dev/null && pwd -P)"`,
    `sacct -n -X -P --delimiter="$(printf '\\037')" -u "$(id -un)" -S now-${DAYS}days -s CD -o ${FIELDS} 2>/dev/null |`,
    `  LC_ALL=C grep -F -- ${quoted(path.posix.basename(script))} | tail -n ${MAX_LINES} | sed 's/^/${mark}:job:/'`
  ]

  const answer = await runScript(client, lines.join('\n'), [], READ_MS)
  const said = (answer && !answer.timedOut ? answer.stdout : '').split('\n')
  const of = (name: string) => said.find(line => line.startsWith(`${mark}:${name}:`))?.slice(mark.length + name.length + 2)
  const [epoch, ...local] = of('now')?.split(':') ?? []
  const scripts = [folder, of('real') || folder].map(at => path.posix.join(at, script))

  return said
    .filter(line => line.startsWith(`${mark}:job:`))
    .map(line =>
      runOf(
        line.slice(mark.length + 5),
        scripts,
        end => Number(epoch) - (clusterSeconds(local.join(':')) - clusterSeconds(end))
      )
    )
    .reduce<null | ProjectScriptRun>((last, run) => (run && (!last || run.ended_at >= last.ended_at) ? run : last), null)
}
