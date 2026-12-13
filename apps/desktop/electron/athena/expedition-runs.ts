// Athena Expedition (F28 slice 46, design E): a run's output, kept in a file the agent and the page can read. The
// workbench's API has no call for a run's log (its specification, 26.08.19), so a job Athena creates runs a small
// wrapper Athena writes into the project, which runs the user's script and keeps what it prints.
//
// - **Where.** On the user's Submit (expedition-submit.ts), main writes the wrapper to
//   `<project>/.athena/runs/<stamp>/athena-run.py` (`EXPEDITION_RUNS_FOLDER`, a stamp as the trash's,
//   `hpcTrashStamp`) and makes it the job's script. Each run writes its output beside it, `<run id>.log`
//   (`expeditionRunOutputPath`), which is the name the stand-in's `finishRun` writes (expedition-standin.ts): the
//   stand-in needed no change. The run id is the workbench's engine id, `CDSW_ENGINE_ID` in the run (the spike checks
//   that it is the job run's id, slice 41); without it the wrapper names the file by the time, which Athena then does
//   not find, and says so (`no_output`).
// - **What it runs.** The wrapper is Python: it serves only a runtime whose kernel is Python, and starts a `.py` script
//   with that Python and a `.sh` script with `bash` (expedition-submit-types.ts `expeditionWrapperKind`), with the
//   arguments the job was started with, in the project's folder. A job the wrapper cannot serve is submitted without
//   it, and the dialog and the answer say its output cannot be read from Athena. The plan names no runtime the spike
//   confirmed; Python is the kernel of the workbench's standard runtimes, so it is the default until the spike says.
// - **What it keeps.** Everything the script prints, standard output and error together, as it comes, also passed on
//   to the run's own console on the workbench. A script that fails leaves its output, and the wrapper ends with the
//   script's exit code, so the workbench reports the run failed.
// - **Old output files** are removed by number, `EXPEDITION_RUN_OUTPUTS_KEPT` per job: the wrapper, which main wrote,
//   removes the oldest `.log` files in its own folder before a run. Main sends no delete for them: the closed list's
//   only delete is the trash's (design D), and the agent has none.
// - **Closed to the agent.** `.athena` is refused by the file tool (expedition-files.ts), so the agent can neither write
//   nor delete in `.athena/runs/`; the wrapper's upload is main's own call, made on the user's Submit.
// - **Read back.** `expeditionRunOutputReader` is the socket's `runOutput` (expedition-jobs.ts's hook): for a run of a
//   job Athena created with the wrapper, it downloads `<run id>.log`, passing every byte through the scrubber as it
//   arrives (the key taken out across chunks) and keeping only the end, then answers its last
//   `EXPEDITION_RUN_OUTPUT_BYTES` (16 KiB) on a whole character (`expeditionOutputTail`).

import { Writable } from 'node:stream'

import type { Expedition } from './expedition'
import { expeditionOpDownloadTo } from './expedition-call'
import { EXPEDITION_ATHENA_FOLDER } from './expedition-files'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import {
  EXPEDITION_RUN_OUTPUT_BYTES,
  expeditionOutputTail,
  type ExpeditionRunOutput,
  type ExpeditionRunOutputRequest
} from './expedition-jobs'
import type { ExpeditionWrappedKind } from './expedition-submit-types'
import { HPC_TRASH_STAMP } from './hpc-files'

/** Where the wrappers and their output files are, in the project: inside `.athena`, closed to the file tool. */
export const EXPEDITION_RUNS_FOLDER = `${EXPEDITION_ATHENA_FOLDER}/runs`

/** The wrapper's own name in its job's folder. */
export const EXPEDITION_RUN_WRAPPER = 'athena-run.py'

/** How many output files of one job are kept: the wrapper removes the oldest before a run. */
export const EXPEDITION_RUN_OUTPUTS_KEPT = 20

/** The most of an output file that is read to find its end: past it the end shown is that of the part read. */
export const EXPEDITION_RUN_OUTPUT_READ_BYTES = 32 * 1024 * 1024

/** The scrubbed bytes held while an output file is read: its end, with room for a character cut at the start. */
const HELD_BYTES = EXPEDITION_RUN_OUTPUT_BYTES + 8

/** A wrapper's place: `.athena/runs/<stamp>/athena-run.py`. */
const WRAPPER_PATH = new RegExp(
  `^${EXPEDITION_RUNS_FOLDER.replace(/\./g, '\\.')}/([^/]+)/${EXPEDITION_RUN_WRAPPER.replace(/\./g, '\\.')}$`
)

/** The folder of a new job's wrapper, from a stamp (`hpcTrashStamp`): `.athena/runs/<stamp>`. */
export const expeditionRunsFolder = (stamp: string): string => `${EXPEDITION_RUNS_FOLDER}/${stamp}`

/** The wrapper's path in a job's folder. */
export const expeditionWrapperPath = (folder: string): string => `${folder}/${EXPEDITION_RUN_WRAPPER}`

/**
 * The project path of a job's script, as the workbench writes it, when it is an Athena wrapper; null otherwise. A
 * leading `/home/cdsw/` (the project's folder in a run) is taken off.
 */
export function expeditionWrapperOf(script: string): null | string {
  const path = script.replace(/^\/home\/cdsw\//, '').replace(/^\/+/, '')
  const match = WRAPPER_PATH.exec(path)

  return match && HPC_TRASH_STAMP.test(match[1]!) ? path : null
}

/** Where the run `runId` of the job whose wrapper is `wrapper` writes its output: `<its folder>/<run id>.log`. */
export const expeditionRunOutputPath = (wrapper: string, runId: string): string =>
  `${wrapper.slice(0, wrapper.lastIndexOf('/'))}/${runId}.log`

/**
 * The wrapper's text: a Python script that runs `script` (a path in the project) with the job's arguments, keeps what
 * it prints in `<run id>.log` beside itself, removes the oldest output files past `keep`, and ends with the script's
 * exit code. Every value is put in as a JSON string, which Python reads as the same text.
 */
export function expeditionRunWrapper(
  script: string,
  kind: ExpeditionWrappedKind,
  folder: string,
  keep = EXPEDITION_RUN_OUTPUTS_KEPT
): string {
  return [
    "# Written by Athena (the Athena Desktop) for an Expedition job. It runs the script below with the job's",
    '# arguments and keeps what it prints in <run id>.log beside this file, so Athena can show the end of it. Athena',
    '# writes a new one for each job: editing it changes nothing Athena reads.',
    'import datetime',
    'import os',
    'import re',
    'import subprocess',
    'import sys',
    '',
    `SCRIPT = ${JSON.stringify(script)}`,
    `KIND = ${JSON.stringify(kind)}`,
    `FOLDER = ${JSON.stringify(folder)}`,
    `KEEP = ${keep}`,
    '',
    'project = "/home/cdsw" if os.path.isdir("/home/cdsw") else os.getcwd()',
    'here = os.path.join(project, FOLDER)',
    'run = re.sub(r"[^A-Za-z0-9_-]", "", os.environ.get("CDSW_ENGINE_ID", ""))[:128]',
    'if not run:',
    '    run = "run-" + datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")',
    '',
    '# The oldest output files go first: this run makes KEEP.',
    'try:',
    '    logs = sorted((n for n in os.listdir(here) if n.endswith(".log")),',
    '                  key=lambda n: os.path.getmtime(os.path.join(here, n)))',
    '    for name in logs[:max(0, len(logs) - (KEEP - 1))]:',
    '        os.remove(os.path.join(here, name))',
    'except OSError:',
    '    pass',
    '',
    'path = os.path.join(project, SCRIPT)',
    'command = ([sys.executable, path] if KIND == "python" else ["bash", path]) + sys.argv[1:]',
    'environment = dict(os.environ, PYTHONUNBUFFERED="1")',
    'code = 1',
    'with open(os.path.join(here, run + ".log"), "ab", buffering=0) as output:',
    '    try:',
    '        child = subprocess.Popen(command, cwd=project, env=environment, stdout=subprocess.PIPE,',
    '                                 stderr=subprocess.STDOUT)',
    '    except OSError as error:',
    '        output.write(("Athena could not start the script: %s\\n" % error).encode())',
    '        sys.exit(127)',
    '    while True:',
    '        chunk = os.read(child.stdout.fileno(), 65536)',
    '        if not chunk:',
    '            break',
    '        output.write(chunk)',
    '        sys.stdout.buffer.write(chunk)',
    '        sys.stdout.flush()',
    '    code = child.wait()',
    'sys.exit(code if code >= 0 else 1)',
    ''
  ].join('\n')
}

/** A sink that passes each chunk through `push` and keeps only the last `held` bytes of what comes out. */
class TailSink extends Writable {
  private kept: Buffer = Buffer.alloc(0)
  /** How many bytes came out in all. */
  total = 0

  constructor(
    private readonly push: (chunk: Buffer) => Buffer,
    private readonly held: number
  ) {
    super()
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.add(this.push(chunk))
    done()
  }

  add(bytes: Buffer): void {
    this.total += bytes.length
    const joined = Buffer.concat([this.kept, bytes])

    this.kept = joined.length > this.held ? Buffer.from(joined.subarray(joined.length - this.held)) : joined
  }

  /** The last bytes kept. */
  tail(): Buffer {
    return this.kept
  }
}

/**
 * The socket's `runOutput` (expedition-jobs.ts `ExpeditionJobsOptions.output`): the end of a run's output file, for a
 * run of a job Athena created with its wrapper, with the key taken out. `no_wrapper` for a job Athena created
 * without it (its runtime is not one the wrapper serves); null when the file is not there (the run has not written
 * one yet, or the workbench did not answer), which `jobs` answers `no_output`.
 */
export function expeditionRunOutputReader(
  expedition: Pick<Expedition, 'downloadTo' | 'scrubber'>
): (request: ExpeditionRunOutputRequest) => Promise<ExpeditionRunOutput | null> {
  return async request => {
    const wrapper = request.kept.output === 'none' ? null : expeditionWrapperOf(request.job.script)

    if (!wrapper) {
      return { status: 'none', why: 'no_wrapper' }
    }

    if (!EXPEDITION_PARAMETERS.run_id(request.run.id)) {
      return null
    }

    const scrubber = expedition.scrubber()
    const sink = new TailSink(chunk => scrubber.push(chunk), HELD_BYTES)

    const answer = await expeditionOpDownloadTo(expedition, 'downloadFile', {
      limits: { maxBytes: EXPEDITION_RUN_OUTPUT_READ_BYTES },
      params: { path: expeditionRunOutputPath(wrapper, request.run.id), project_id: request.projectId },
      sink
    })

    await new Promise<void>(resolve => sink.end(resolve))

    if ('failure' in answer) {
      return null
    }

    sink.add(scrubber.end())

    // The bytes are scrubbed already: the tail is cut on a whole character, and says whether more came before.
    const tail = expeditionOutputTail(sink.tail(), { end: () => Buffer.alloc(0), push: bytes => bytes })

    return { ...tail, truncated: tail.truncated || sink.total > HELD_BYTES || answer.truncated }
  }
}
