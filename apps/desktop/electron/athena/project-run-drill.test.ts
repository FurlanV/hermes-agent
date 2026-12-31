// F39 slice 02, the drill: 200 submits on the stand-in, each cut at a random moment, with no job twice and none lost.
//
// 200 tickets are submitted, some at a time, over the whole of main as it is installed and a login node that runs real
// commands. Each is held as its run is written down, let go at a moment the seed chose, and cut at another one, while the
// command is on its way, at work, or done: the connection drops under an app that goes on, or the app is killed and the
// next one starts on its files. And one in five of the calls of `sbatch` takes the shell that called it down with it,
// before or after the job is in the queue. Then:
//
// - every run is settled: by its receipt, by the queue, or, where the shell died, by the user, who looks at the queue;
// - a ticket whose run was not submitted is submitted again;
// - in the end the queue has one job for each ticket, and the record names it.
//
// The moments are the seed's; what the machine makes of them is not, so a failure names its seed and its round.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import type { ShellHarness } from './hpc-shell.test-helper'
import type { RunStop } from './project-run-dev'
import { readProjectRuns } from './project-runs'
import {
  type App,
  kept,
  main,
  node,
  posix,
  queueFile,
  restart,
  runsHooks,
  S,
  saved,
  script
} from './project-runs.test-helper'

const SEED = 20_261_231
const TICKETS = 200
const AT_ONCE = 20

runsHooks()

/** Numbers from 0 to 1 that follow from the seed (mulberry32). */
function random(seed: number): () => number {
  let state = seed

  return () => {
    state = (state + 0x6d2b79f5) | 0

    let t = Math.imul(state ^ (state >>> 15), 1 | state)

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** `sbatch`, of which call `n` dies as the n-th word of `$HOME/plan` says: `-` not at all, `b` before, `a` after. */
const SBATCH = String.raw`#!/bin/bash
for a in "$@"; do case $a in --test-only) exit 0 ;; --comment=*) comment=${'$'}{a#--comment=} ;; esac; done
until mkdir "$HOME/lock" 2>/dev/null; do sleep 0.005; done
n=$(( $(cat "$HOME/calls.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$HOME/calls.n"
rmdir "$HOME/lock"
read -r -a plan < "$HOME/plan"
[ "${'$'}{plan[n]}" = b ] && { kill -9 $PPID; exit 1; }
id=$((1000 + n)); S=$(printf '\037')
sleep 0.0$((n % 9))
echo "$id$S$id$S$(id -un)$S""PENDING$S""short$S""0:00$S""1:00:00$S""1$S""1G$S(None)$S$comment$S""lab_a$S""1$S""job" >> "$HOME/squeue.txt"
[ "${'$'}{plan[n]}" = a ] && { kill -9 $PPID; exit 1; }
sleep 0.0$((n % 7))
echo "$id"
`

/** The jobs in the queue, by the token of their run. */
function jobs(h: ShellHarness): Map<string, string[]> {
  const found = new Map<string, string[]>()

  for (const line of readFileSync(queueFile(h), 'utf8').split('\n').filter(Boolean)) {
    const fields = line.split(S)
    const token = fields[10]!.split(':')[2] ?? ''

    found.set(token, [...(found.get(token) ?? []), fields[0]!])
  }

  return found
}

describe.skipIf(!posix)('200 submits, each cut at a random moment', () => {
  test(`no job twice and none lost (seed ${SEED})`, async () => {
    const next = random(SEED)
    const h = await node()

    /** Holds the submissions whose run is written down, while there is a round to cut. */
    let hold: { gate: Promise<void>; reached: () => void } | null = null

    const runStop: RunStop = {
      at: async step => {
        if (step === 'after_write' && hold) {
          const { gate, reached } = hold
          const later = next() * 150

          reached()
          await gate
          await wait(later)
        }
      },
      secondsBeforeId: () => 0
    }

    const setup = { paceMs: 600_000, runStop, runTimings: { freshMs: 1000, soonMs: 100 } }

    writeFileSync(path.join(h.clusterHome, 'bin', 'sbatch'), SBATCH)
    chmodSync(path.join(h.clusterHome, 'bin', 'sbatch'), 0o755)
    writeFileSync(queueFile(h), '')
    writeFileSync(
      path.join(h.clusterHome, 'plan'),
      Array.from({ length: 4 * TICKETS }, () => (next() < 0.8 ? '-' : next() < 0.5 ? 'a' : 'b')).join(' ')
    )
    script(h)
    saved(h)

    for (let at = 0; at < TICKETS; at += 1) {
      kept(h, String(100_000 + at))
    }

    let app: App = await main(h, setup)

    expect(await h.cluster.signInQuietly()).toBeNull()

    const tickets = app.runs().map((run, at) => ({ item: `w_${String(at).padStart(8, '0')}`, previous: run.token }))
    const seen = { dropped: 0, found: 0, killed: 0, notSubmitted: 0, user: 0, written: 0 }

    expect(tickets).toHaveLength(TICKETS)

    const submit = ({ item, previous }: (typeof tickets)[number]) => app.submit(previous, {}, { item })

    /** Every run is settled: by main, or by the user, who sees whether the queue has the job. */
    const settle = () =>
      vi.waitFor(
        async () => {
          for (const run of readProjectRuns(app.athenaDir).filter(({ state }) => state === 'unknown')) {
            // The user looks at the queue themselves: main must have found what is there.
            expect(jobs(h).get(run.token), run.token).toBeUndefined()

            const answer = await app.settle({ notSubmitted: true, token: run.token })

            seen.user += Number(answer.status === 'not_submitted')
          }

          expect(
            readProjectRuns(app.athenaDir).filter(({ state }) => state === 'intended' || state === 'unknown')
          ).toEqual([])
        },
        { interval: 50, timeout: 20_000 }
      )

    for (let round = 0; round * AT_ONCE < TICKETS; round += 1) {
      const ten = tickets.slice(round * AT_ONCE, (round + 1) * AT_ONCE)

      let open!: () => void
      let waiting = 0

      hold = {
        gate: new Promise<void>(resolve => {
          open = resolve
        }),
        reached: () => {
          waiting += 1
        }
      }

      const answers = ten.map(submit)

      await vi.waitFor(() => expect(waiting).toBe(ten.length), { interval: 5, timeout: 20_000 })
      seen.written += waiting
      hold = null
      open()
      await wait(next() * 500)

      const told = readProjectRuns(app.athenaDir).filter(run => run.jobId !== null).length

      if (next() < 0.5) {
        app = await restart(h, app, setup)
        seen.killed += 1
      } else {
        h.node.drop()
        seen.dropped += 1
        await Promise.all(answers)
      }

      await settle()
      seen.found += readProjectRuns(app.athenaDir).filter(run => run.jobId !== null).length - told

      // What was not submitted is submitted again, and this time nothing is cut but what the plan cuts.
      for (let tries = 0; tries < 10; tries += 1) {
        const runs = readProjectRuns(app.athenaDir)
        const left = ten.filter(({ item }) => !runs.some(run => run.item === item && run.state !== 'not_submitted'))

        if (left.length === 0) {
          break
        }

        seen.notSubmitted += left.length
        await Promise.all(left.map(submit))
        await settle()
      }

      const queue = jobs(h)
      const runs = readProjectRuns(app.athenaDir)

      for (const { item } of ten) {
        const mine = runs.filter(run => run.item === item)
        const has = mine.flatMap(run => queue.get(run.token) ?? [])

        expect(has, `round ${round}, ${item}: the jobs in the queue`).toHaveLength(1)
        expect(
          mine.filter(run => run.jobId !== null).map(run => [run.jobId, run.state]),
          `round ${round}, ${item}: the record`
        ).toEqual([[has[0], 'submitted']])
      }
    }

    // Nothing is in the queue that no run of the record has.
    expect([...jobs(h).values()].flat()).toHaveLength(TICKETS)

    // And the drill cut something of each kind.
    expect(seen.written).toBe(TICKETS)
    expect(Math.min(seen.killed, seen.dropped)).toBeGreaterThan(1)
    expect(seen.found).toBeGreaterThan(30)
    expect(seen.notSubmitted).toBeGreaterThan(20)
    expect(seen.user).toBeGreaterThan(0)
  }, 180_000)
})
