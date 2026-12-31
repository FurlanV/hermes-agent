// F19 slice 27: the rules a job's resources pass, in main and in the dialog alike. Memory, wall time and the array
// are read in Slurm's own forms; a value Slurm would not take is refused by field; the totals say what the job holds
// at most; and the `sbatch` flags carry exactly the approved numbers.
import { describe, expect, test } from 'vitest'

import {
  checkHpcJobValues,
  HPC_JOB_FIELDS,
  hpcJobArray,
  hpcJobMemory,
  hpcJobMemoryText,
  hpcJobScratch,
  hpcJobTexts,
  hpcJobTime,
  hpcJobTimeText,
  hpcJobTotals,
  hpcJobTotalsText,
  type HpcJobValues,
  hpcJobWithin,
  hpcSbatchFlags,
  hpcScriptDirectives,
  hpcScriptOptionsRefused,
  hpcScriptOtherLines,
  hpcWorkflowTotalsText
} from './hpc-job-types'

const ONE: HpcJobValues = {
  account: null,
  array: null,
  arrayParallel: null,
  cpusPerTask: 4,
  gpus: 0,
  memoryMb: 16 * 1024,
  partition: null,
  tasks: 1,
  timeSeconds: 2 * 3600
}

describe('memory', () => {
  test.each([
    ['16G', 16 * 1024],
    ['16g', 16 * 1024],
    ['16GB', 16 * 1024],
    ['500M', 500],
    ['500', 500],
    ['1.5G', 1536],
    ['2T', 2 * 1024 * 1024],
    ['512K', 1],
    [' 8G ', 8192]
  ])('reads %j as %d MiB', (text, mb) => {
    expect(hpcJobMemory(text)).toBe(mb)
  })

  test.each([
    ['', 'required'],
    ['lots', 'invalid'],
    ['-1G', 'invalid'],
    ['0', 'invalid'],
    ['16 GiB', 'invalid'],
    ['999999T', 'too_large']
  ])('refuses %j (%s)', (text, problem) => {
    expect(hpcJobMemory(text)).toBe(problem)
  })

  test('is shown in whole GiB when it is, else in MiB', () => {
    expect(hpcJobMemoryText(16 * 1024)).toBe('16G')
    expect(hpcJobMemoryText(1536)).toBe('1536M')
  })
})

describe('wall time', () => {
  test.each([
    ['30', 30 * 60],
    ['30:15', 30 * 60 + 15],
    ['2:00:00', 2 * 3600],
    ['1-0', 86_400],
    ['1-12', 86_400 + 12 * 3600],
    ['1-12:30', 86_400 + 12 * 3600 + 30 * 60],
    ['2-00:00:05', 2 * 86_400 + 5]
  ])('reads Slurm`s %j as %d s', (text, seconds) => {
    expect(hpcJobTime(text)).toBe(seconds)
  })

  test.each([
    ['', 'required'],
    ['2h', 'invalid'],
    ['0', 'invalid'],
    ['1:2:3:4', 'invalid'],
    ['400-00:00:00', 'too_large']
  ])('refuses %j (%s)', (text, problem) => {
    expect(hpcJobTime(text)).toBe(problem)
  })

  test('is shown as D-HH:MM:SS, without the days under one', () => {
    expect(hpcJobTimeText(2 * 3600)).toBe('02:00:00')
    expect(hpcJobTimeText(86_400 + 90)).toBe('1-00:01:30')
  })
})

describe('an array', () => {
  test.each([
    ['0-99', 100],
    ['1,3,5', 3],
    ['0-99:2', 50],
    ['0-9,20-29', 20],
    ['7', 1],
    [' 0 - 3 ', 4]
  ])('counts the tasks of %j: %d', (text, tasks) => {
    expect(hpcJobArray(text)).toEqual({ list: text.replace(/\s+/g, ''), tasks })
  })

  test('is no array when empty', () => {
    expect(hpcJobArray('')).toBeNull()
    expect(hpcJobArray(null)).toBeNull()
  })

  test.each([
    ['9-1', 'invalid'],
    ['0-9:0', 'invalid'],
    ['a-b', 'invalid'],
    ['0-99%10', 'invalid'],
    ['0-99999999', 'too_large'],
    ['0-999999,0-999999', 'too_large']
  ])('refuses %j (%s)', (text, problem) => {
    expect(hpcJobArray(text)).toBe(problem)
  })
})

describe('a job`s values', () => {
  test('take the agent`s numbers and the dialog`s text alike, with tasks 1, CPUs 1 and no GPU by default', () => {
    expect(checkHpcJobValues({ memory: '16G', time: '2:00:00' })).toEqual({
      values: { ...ONE, cpusPerTask: 1 }
    })
    expect(checkHpcJobValues({ cpusPerTask: '4', memory: '16G', tasks: ' 1 ', time: '120' })).toEqual({ values: ONE })
    expect(checkHpcJobValues({ cpusPerTask: 4, memory: 16384, time: '2:00:00' })).toEqual({ values: ONE })
  })

  test('an array typed with %n gives the tasks at once, unless that field says otherwise', () => {
    expect(checkHpcJobValues({ array: '0-99%10', memory: '1G', time: '10' })).toMatchObject({
      values: { array: '0-99', arrayParallel: 10 }
    })
    expect(checkHpcJobValues({ array: '0-99%10', arrayParallel: '5', memory: '1G', time: '10' })).toMatchObject({
      values: { array: '0-99', arrayParallel: 5 }
    })
  })

  test('refuse each wrong value by its field, all at once', () => {
    expect(
      checkHpcJobValues({
        account: 'my lab',
        arrayParallel: '4',
        cpusPerTask: '0',
        gpus: '-1',
        memory: '',
        partition: '-gpu',
        tasks: '1.5',
        time: 'soon'
      })
    ).toEqual({
      problems: {
        account: 'invalid',
        arrayParallel: 'invalid',
        cpusPerTask: 'invalid',
        gpus: 'invalid',
        memory: 'required',
        partition: 'invalid',
        tasks: 'invalid',
        time: 'invalid'
      }
    })
  })

  test('refuse numbers far past any job: a typing mistake', () => {
    expect(checkHpcJobValues({ cpusPerTask: '100000', memory: '1G', time: '10' })).toEqual({
      problems: { cpusPerTask: 'too_large' }
    })
  })

  test('go to the dialog`s fields and back unchanged', () => {
    const values: HpcJobValues = {
      account: 'lab_a',
      array: '0-99',
      arrayParallel: 10,
      cpusPerTask: 8,
      gpus: 1,
      memoryMb: 1536,
      partition: 'gpu',
      tasks: 2,
      timeSeconds: 86_400 + 60
    }

    const texts = hpcJobTexts(values)

    expect(Object.keys(texts).sort()).toEqual([...HPC_JOB_FIELDS].sort())
    expect(checkHpcJobValues(texts)).toEqual({ values })
  })
})

describe('what a job holds', () => {
  test('one job: its CPUs, memory and GPUs, and CPU-hours over its wall time', () => {
    expect(hpcJobTotals(ONE)).toEqual({ arrayTasks: 1, atOnce: 1, cpuHours: 8, cpus: 4, gpus: 0, memoryMb: 16_384 })
    expect(hpcJobTotalsText(ONE)).toBe(
      'One job: up to 4 CPUs, 16G of memory for up to 02:00:00, at most 8 CPU-hours.'
    )
  })

  test('an array: what the tasks at once hold together, and CPU-hours over every task', () => {
    const array = { ...ONE, array: '0-199', arrayParallel: 20 }

    expect(hpcJobTotals(array)).toEqual({
      arrayTasks: 200,
      atOnce: 20,
      cpuHours: 1600,
      cpus: 80,
      gpus: 0,
      memoryMb: 20 * 16_384
    })
    expect(hpcJobTotalsText(array)).toBe(
      '200 tasks, 20 at once: up to 80 CPUs, 320G of memory at the same time, at most 1,600 CPU-hours.'
    )
  })

  test('an array with no limit on tasks at once holds all of them at once; GPUs are counted', () => {
    expect(hpcJobTotals({ ...ONE, array: '1,2,3', gpus: 2 })).toMatchObject({ atOnce: 3, cpus: 12, gpus: 6 })
    expect(hpcJobTotalsText({ ...ONE, array: '1,2,3', gpus: 2 })).toContain('6 GPUs')
  })

  test('a limit above the array`s size is the array`s size', () => {
    expect(hpcJobTotals({ ...ONE, array: '0-3', arrayParallel: 50 }).atOnce).toBe(4)
  })
})

describe('the sbatch flags', () => {
  test('carry every approved number, and the account and partition only when set', () => {
    expect(hpcSbatchFlags(ONE)).toEqual(['--ntasks=1', '--cpus-per-task=4', '--mem=16G', '--time=02:00:00'])
    expect(
      hpcSbatchFlags({ ...ONE, account: 'lab_a', array: '0-99', arrayParallel: 10, gpus: 1, partition: 'gpu' })
    ).toEqual([
      '--ntasks=1',
      '--cpus-per-task=4',
      '--mem=16G',
      '--time=02:00:00',
      '--gres=gpu:1',
      '--array=0-99%10',
      '--account=lab_a',
      '--partition=gpu'
    ])
  })

  test('are each one word with nothing a shell reads specially', () => {
    const flags = hpcSbatchFlags({ ...ONE, account: 'a.b+c@d-e', array: '1,3,5-9:2', partition: 'x_y' })

    for (const flag of flags) {
      expect(flag, flag).toMatch(/^--[a-z-]+=[A-Za-z0-9_.+@,:%-]+$/)
    }
  })
})

describe('"Do not ask again": a job within what the user allowed (slice 33)', () => {
  const allowed: HpcJobValues = { ...ONE, account: 'lab_a', array: '0-99', arrayParallel: 10, gpus: 1, partition: 'short' }

  test('the same job, and one smaller in every way, is within', () => {
    expect(hpcJobWithin(allowed, allowed)).toBe(true)
    expect(
      hpcJobWithin({ ...allowed, array: '0-9', arrayParallel: 5, cpusPerTask: 1, gpus: 0, memoryMb: 1024, timeSeconds: 60 }, allowed)
    ).toBe(true)
    // One job is fewer tasks than the array that was allowed.
    expect(hpcJobWithin({ ...allowed, array: null, arrayParallel: null }, allowed)).toBe(true)
  })

  test.each([
    ['more tasks', { tasks: 2 }],
    ['more CPUs', { cpusPerTask: 5 }],
    ['more memory', { memoryMb: 16 * 1024 + 1 }],
    ['more GPUs', { gpus: 2 }],
    ['more time', { timeSeconds: 2 * 3600 + 1 }],
    ['a longer array', { array: '0-100' }],
    ['more at once', { arrayParallel: 11 }],
    ['no limit at once', { arrayParallel: null }],
    ['another account', { account: 'lab_b' }],
    ['the session`s partition instead', { partition: null }]
  ] as const)('%s is not within', (_what, change) => {
    expect(hpcJobWithin({ ...allowed, ...change }, allowed)).toBe(false)
  })
})

describe('what a workflow run holds at most (slice 28)', () => {
  test('its jobs at once, each at most the largest job, as the agent declared', () => {
    expect(hpcWorkflowTotalsText({ ...ONE, cpusPerTask: 8, memoryMb: 32 * 1024, timeSeconds: 4 * 3600 }, 20)).toBe(
      'Up to 20 jobs at once, each at most 8 CPUs, 32G and 04:00:00: up to 160 CPUs, 640G of memory at the same time, as the agent declared.'
    )
    expect(hpcWorkflowTotalsText({ ...ONE, gpus: 1 }, 1)).toContain('Up to 1 job at once')
    expect(hpcWorkflowTotalsText({ ...ONE, gpus: 1 }, 3)).toContain('3 GPUs')
  })
})

describe('a script`s own #SBATCH lines (slice 07: flags win only for what they set)', () => {
  const lines = (...directives: string[]) => `#!/bin/bash\n${directives.map(d => `#SBATCH ${d}`).join('\n')}\nsrun ./align.sh\n`

  test('are read as Slurm reads them: up to the first line that is no comment, with quotes holding a word', () => {
    expect(
      hpcScriptDirectives(
        '#!/bin/bash\n\n# a comment\n#SBATCH --job-name="my job" -o out.%j\r\n#SBATCHX --nodes=2\n  #SBATCH --nodes=3\n#SBATCH --nodes=4\n'
      )
    ).toEqual([['--job-name=my job', '-o', 'out.%j']])
    expect(hpcScriptDirectives('#!/bin/bash\n#SBATCH\n#SBATCH  --mem=1G   --time=10\n')).toEqual([[], ['--mem=1G', '--time=10']])
  })

  test('what main always sets, and what does not change what a job holds, may stay', () => {
    expect(
      hpcScriptOptionsRefused(
        lines(
          '--cpus-per-task=1 --mem=100M --time=00:02:00 --ntasks 1 -c 2 -n1 -t 10',
          '--job-name align -J "two words" --output=logs/%x-%j.out -e err.txt --mail-type=END --mail-user=me@lab.org',
          '--chdir=/x --export=NONE --dependency=afterok:12 --qos=short --constraint=avx2 --comment=mine',
          '--begin=now+1hour --signal=B:USR1@60 --open-mode=append --requeue --no-requeue --hold -H',
          '--mem=4G  # memory for bwa, as measured'
        ),
        ONE
      )
    ).toEqual([])
  })

  test('an array, GPUs, an account or a partition only when main sends its flag', () => {
    const script = lines('--array=0-999', '--gres=gpu:4', '--account=lab_b', '-p gpu')

    expect(hpcScriptOptionsRefused(script, ONE)).toEqual(['--array', '--gres', '--account', '-p'])
    expect(
      hpcScriptOptionsRefused(script, { ...ONE, account: 'lab_a', array: '0-9', gpus: 1, partition: 'short' })
    ).toEqual([])
  })

  test.each([
    ['--nodes=4', '--nodes'],
    ['-N 4', '-N'],
    ['--exclusive', '--exclusive'],
    ['--gpus=2', '--gpus'],
    ['-G2', '-G'],
    ['--gpus-per-node=1', '--gpus-per-node'],
    ['--mem-per-cpu=4G', '--mem-per-cpu'],
    ['--ntasks-per-node=8', '--ntasks-per-node'],
    ['--arr=0-9', '--arr'],
    ['--overcommit', '--overcommit'],
    ['--wait', '--wait'],
    ['--hold=1', '--hold'],
    ['-Hn4', '-H'],
    ['hetjob', 'hetjob'],
    ['--constructor', '--constructor'],
    ['--', '--']
  ])('refuses %j, named as %j', (directive, named) => {
    expect(hpcScriptOptionsRefused(lines('--mem=1G', directive), ONE)).toEqual([named])
  })

  // F39 slice 17: for a job of a project every line is read that Slurm reads (its src/sbatch/opt.c and xlate.c). For any
  // other job they are read as before, and the dialog says that there are some.
  test.each([
    ['the other word', '#SLURM --array=0-9', ['--array']],
    ['a comment that is moved to the right first', '  # about\n\t#\n#SBATCH --array=0-9', ['--array']],
    ['a job of two parts', '#SLURM packjob', ['packjob']],
    ['a quote behind a backslash', '#SBATCH --comment=\\" --array=0-9 \\"', ['--comment']],
    ['a quote behind a backslash, in the next word', '#SBATCH --comment \\" --array=0-9 \\"', ['--comment']],
    ['a quote that is not closed', '#SBATCH --comment="a --array=0-9', ['--array']],
    ['two quotes that are not closed', '#SBATCH --comment="a \'b --array=0-9', ['b', '--array']]
  ])('sees %s, in a project', (_name, text, named) => {
    const script = `#!/bin/bash\n${text}\n./align.sh\n`

    expect(hpcScriptOptionsRefused(script, ONE, { project: true })).toEqual(named)
    expect(hpcScriptOptionsRefused(script, ONE)).toEqual([])
    expect(hpcScriptOtherLines(script, ONE)).toBe('read')
  })

  // What the reader of before slice 17 said of each, word for word: row F39 off, or a chat of no project.
  test.each<[string, string[]]>([
    ['#SBATCH --job-name=a\\ b', ['b']],
    ['#SBATCH --output="a\\b.log"', []],
    ['#SBATCH --output=logs/%x.log \\', ['\\']],
    ['#SBATCH --comment="it\'s"', []],
    ["#SBATCH --comment=it's", []],
    ["#SBATCH # it's a note", []],
    ['#SBATCH --job-name="open', []],
    ['#SBATCHES are fun', []],
    ['#SBATCH--mem=4G', []],
    ['#SBATCH--gpus=1', []],
    ['#SLURM settings below', []],
    ['#SLURM_NOTES', []],
    ['#SLURM --gpus=1', []],
    ['  # note\n#SBATCH --gpus=1', []],
    ['#PBS -l x', []],
    ['#BSUB', []],
    ['#SBATCH-old --nodes=4', []],
    ['#SBATCH_OFF --gpus=1', []],
    ['##SBATCH --gpus=1', []],
    ['#SBATCH --mem=4G\r', []],
    ['#SBATCH --gpus=1', ['--gpus']],
    ['#SBATCH\t--nodes=2', ['--nodes']],
    ['#SBATCH', []]
  ])('outside a project %j refuses what it did before F39', (text, named) => {
    expect(hpcScriptOptionsRefused(`#!/bin/bash\n${text}\n./align.sh\n`, ONE)).toEqual(named)
  })

  // Slurm takes the option in these lines, and to whoever wrote it the line is a note: it refuses nothing, and is said.
  test.each<[string, 'read' | undefined]>([
    ['#SBATCHES are fun', undefined],
    ['#SLURM_NOTES', undefined],
    ['#SBATCH_OFF --gpus=1', 'read'],
    ['#SBATCH-old --nodes=4', 'read'],
    ['#SBATCH--array=0-9', 'read'],
    ['#SLURM-a 0-9', 'read'],
    ['#SBATCHX --nodes=2', 'read'],
    ['##SBATCH --gpus=1', undefined],
    ['./a.sh\n#SBATCH-old --nodes=4', undefined]
  ])('%j refuses no script of a project either: no blank follows the word', (text, said) => {
    const script = `#!/bin/bash\n${text}\n./align.sh\n`

    expect(hpcScriptOptionsRefused(script, ONE, { project: true })).toEqual([])
    expect(hpcScriptOtherLines(script, ONE, { project: true })).toBe(said)
    expect(hpcScriptOtherLines(script, ONE)).toBe(said)
  })

  test.each([
    ['PBS', '#PBS -J 0-9'],
    ['PBS with no blank', '#PBS-l nodes=4'],
    ['LSF', '#BSUB -n 64'],
    ['PBS after the first command, where Slurm still reads it', './a.sh\n#PBS -l nodes=4'],
    ['PBS beside its own lines', '#PBS -l nodes=4\n#SBATCH --mem=4G']
  ])('%s refuses no script: Slurm is told not to read it in a project, and reads it in no project', (_name, text) => {
    const script = `#!/bin/bash\n${text}\n./align.sh\n`

    expect(hpcScriptOptionsRefused(script, ONE, { project: true })).toEqual([])
    expect(hpcScriptOptionsRefused(script, ONE)).toEqual([])
    expect(hpcScriptOtherLines(script, ONE, { project: true })).toBe('ignored')
    expect(hpcScriptOtherLines(script, ONE)).toBe('read')
  })

  test('a line of its own that Slurm would refuse still refuses, with a line of PBS beside it', () => {
    const script = '#!/bin/bash\n#PBS -l nodes=4\n#SBATCH --nodes=4\n./a.sh\n'

    expect(hpcScriptOptionsRefused(script, ONE)).toEqual(['--nodes'])
    expect(hpcScriptOptionsRefused(script, ONE, { project: true })).toEqual(['--nodes'])
  })

  test('a quote in a comment, and a comment about Slurm, are none of its options', () => {
    expect(hpcScriptOptionsRefused("#!/bin/bash\n#SBATCH --mem=4G # don't ask for more\n# SLURM and #PBS\n #SBATCH -N 4\n./a.sh\n", ONE, { project: true })).toEqual([])
    expect(hpcScriptOptionsRefused('#!/bin/bash\n#SLURM --mem=4G\n./a.sh\n', ONE, { project: true })).toEqual([])
    expect(hpcScriptOtherLines(lines('--mem=4G', '--job-name="my job"'), ONE)).toBeUndefined()
    expect(hpcScriptOtherLines(lines('--mem=4G # do not ask for #PBS'), ONE, { project: true })).toBeUndefined()
  })

  test('each refused option is named once, its value left out; lines after the first command do not count', () => {
    expect(
      hpcScriptOptionsRefused(`${lines('--nodes 2 --exclusive', '-N 3')}#SBATCH --gpus=8\n`, ONE)
    ).toEqual(['--nodes', '--exclusive', '-N'])
  })
})

describe('local scratch (F23 slice 04)', () => {
  const lines = (...directives: string[]) =>
    `#!/bin/bash\n${directives.map(d => `#SBATCH ${d}`).join('\n')}\nsort big.tsv\n`

  test('is read as the memory is; empty is none, which the cluster gives its small default', () => {
    expect(hpcJobScratch('100G')).toBe(100 * 1024)
    expect(hpcJobScratch('500M')).toBe(500)
    expect(hpcJobScratch('2t')).toBe(2 * 1024 * 1024)
    expect(hpcJobScratch(' 20G ')).toBe(20 * 1024)
    expect(hpcJobScratch(1024)).toBe(1024)

    for (const none of ['', '  ', null, undefined]) {
      expect(hpcJobScratch(none)).toBeNull()
    }

    expect(hpcJobScratch('lots')).toBe('invalid')
    expect(hpcJobScratch('0')).toBe('invalid')
    expect(hpcJobScratch('-1G')).toBe('invalid')
    // A typing mistake, not a disk: past the same bound as the memory's.
    expect(hpcJobScratch('100T')).toBe('too_large')
    expect(hpcJobScratch('64T')).toBe(64 * 1024 * 1024)
  })

  test('is a field of the job`s values, absent when the job asks for none', () => {
    expect(HPC_JOB_FIELDS).toContain('scratch')

    const none = checkHpcJobValues({ cpusPerTask: 4, memory: '16G', time: '2:00:00', scratch: '' })

    expect(none).toEqual({ values: ONE })
    expect('values' in none && Object.hasOwn(none.values, 'scratchMb')).toBe(false)
    expect(checkHpcJobValues({ cpusPerTask: 4, memory: '16G', time: '2:00:00', scratch: '100G' })).toEqual({
      values: { ...ONE, scratchMb: 100 * 1024 }
    })
    expect(checkHpcJobValues({ cpusPerTask: 4, memory: '16G', time: '2:00:00', scratch: '100 gigs' })).toEqual({
      problems: { scratch: 'invalid' }
    })
  })

  test('goes to the dialog`s field and back unchanged', () => {
    const job = { ...ONE, scratchMb: 1536 }

    expect(hpcJobTexts(job).scratch).toBe('1536M')
    expect(hpcJobTexts(ONE).scratch).toBe('')
    expect(checkHpcJobValues(hpcJobTexts(job))).toEqual({ values: job })
    expect(checkHpcJobValues(hpcJobTexts(ONE))).toEqual({ values: ONE })
  })

  test('is sent as --tmp after the wall time; a job without it sends no flag', () => {
    expect(hpcSbatchFlags({ ...ONE, scratchMb: 100 * 1024 })).toEqual([
      '--ntasks=1',
      '--cpus-per-task=4',
      '--mem=16G',
      '--time=02:00:00',
      '--tmp=100G'
    ])
    expect(hpcSbatchFlags(ONE).some(flag => flag.startsWith('--tmp'))).toBe(false)
  })

  test('is in the totals, for the tasks at once, only when asked for', () => {
    expect(hpcJobTotalsText({ ...ONE, scratchMb: 100 * 1024 })).toBe(
      'One job: up to 4 CPUs, 16G of memory, 100G of local scratch for up to 02:00:00, at most 8 CPU-hours.'
    )
    expect(hpcJobTotalsText({ ...ONE, array: '0-9', arrayParallel: 2, scratchMb: 1024 })).toContain(
      '32G of memory, 2G of local scratch at the same time'
    )
    expect(hpcJobTotalsText(ONE)).not.toContain('scratch')
  })

  test('"Do not ask again" counts it: none is the least, more than allowed is not within', () => {
    const allowed = { ...ONE, scratchMb: 100 * 1024 }

    expect(hpcJobWithin(allowed, allowed)).toBe(true)
    expect(hpcJobWithin({ ...ONE, scratchMb: 50 * 1024 }, allowed)).toBe(true)
    expect(hpcJobWithin(ONE, allowed)).toBe(true)
    expect(hpcJobWithin({ ...ONE, scratchMb: 100 * 1024 + 1 }, allowed)).toBe(false)
    expect(hpcJobWithin({ ...ONE, scratchMb: 1 }, ONE)).toBe(false)
  })

  test('a script`s --tmp is refused; with the row on, so is a --gres that asks for localhd, GPUs or not', () => {
    const gpu = { ...ONE, gpus: 1 }

    expect(hpcScriptOptionsRefused(lines('--tmp=50G'), { ...ONE, scratchMb: 1024 }, { scratch: true })).toEqual([
      '--tmp'
    ])
    expect(hpcScriptOptionsRefused(lines('--tmp=50G'), ONE)).toEqual(['--tmp'])

    for (const directive of [
      '--gres=localhd:1024',
      '--gres=gpu:1,localhd:1024',
      '--gres localhd:1024',
      '--gres=LOCALHD:10'
    ]) {
      expect(hpcScriptOptionsRefused(lines(directive), gpu, { scratch: true }), directive).toEqual(['--gres'])
    }

    // A GPU line alone is covered by main's GPUs, as before; and with the row off, a GPU job's --gres is as before.
    expect(hpcScriptOptionsRefused(lines('--gres=gpu:1'), gpu, { scratch: true })).toEqual([])
    expect(hpcScriptOptionsRefused(lines('--gres=gpu:1,localhd:1024'), gpu)).toEqual([])
    expect(hpcScriptOptionsRefused(lines('--gres=localhd:1024'), ONE)).toEqual(['--gres'])
  })
})
