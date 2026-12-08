// F19 slice 17: reading what a command of the agent's shell printed. The driver's two lines found in output that
// arrives in any pieces, the start and the end of long output kept and the middle counted, and the HPC password
// taken out wherever a piece ends.
import { describe, expect, test } from 'vitest'

import { HPC_SCRUBBED, HpcScrubber } from './hpc-scrub'
import { HpcOutputCollector, HpcShellReader } from './hpc-shell-output'

const TOKEN = '00112233445566778899aabbccddeeff'
const BEGIN = `__ATHENA_${TOKEN}__:begin\n`
const END = (word: number | string) => `\n__ATHENA_${TOKEN}__:${word}\n`

/** What the reader makes of `stream`, fed in pieces of `size` bytes. */
function read(stream: string, size: number): { begun: boolean; closed: string; ends: string[]; output: string } {
  const output: Buffer[] = []
  const ends: string[] = []

  const reader = new HpcShellReader(
    TOKEN,
    bytes => output.push(Buffer.from(bytes)),
    word => ends.push(word)
  )

  const bytes = Buffer.from(stream)

  for (let at = 0; at < bytes.length; at += size) {
    reader.push(bytes.subarray(at, at + size))
  }

  const before = Buffer.concat(output).toString()

  reader.close()

  return { begun: reader.begun, closed: Buffer.concat(output).toString(), ends, output: before }
}

describe('the reader of the driver`s lines', () => {
  test.each([1, 2, 7, 64, 100_000])('finds both lines in pieces of %i bytes', size => {
    const got = read(`Welcome to the cluster\n${BEGIN}one\ntwo${END(3)}late output of a background child\n`, size)

    expect(got).toMatchObject({ begun: true, ends: ['3'], output: 'one\ntwo' })
    // Nothing after the end line is the command's.
    expect(got.closed).toBe('one\ntwo')
  })

  test('output with no newline at its end, and no output at all, are exact', () => {
    expect(read(`${BEGIN}no newline${END(0)}`, 5)).toMatchObject({ ends: ['0'], output: 'no newline' })
    expect(read(`${BEGIN}line\n${END(0)}`, 5)).toMatchObject({ ends: ['0'], output: 'line\n' })
    expect(read(`${BEGIN}${END(0)}`, 5)).toMatchObject({ ends: ['0'], output: '' })
  })

  test('a driver word is read in place of an exit code', () => {
    expect(read(`${BEGIN}${END('nodir')}`, 3)).toMatchObject({ ends: ['nodir'], output: '' })
  })

  test('a line that only looks like the driver`s is output', () => {
    const other = '\n__ATHENA_ffffffffffffffffffffffffffffffff__:0\n'

    expect(read(`${BEGIN}a${other}b\n__ATHENA_${END(7)}`, 4)).toMatchObject({
      ends: ['7'],
      output: `a${other}b\n__ATHENA_`
    })
  })

  test('a channel that closes before the end line: what was read is the output, and nothing ended', () => {
    const got = read(`${BEGIN}partial\n__ATHENA_${TOKEN}`, 6)

    expect(got.ends).toEqual([])
    expect(got.closed).toBe(`partial\n__ATHENA_${TOKEN}`)
  })

  test('with no begin line nothing is output, however much came', () => {
    const got = read(`bash: command not found\n${'x'.repeat(5000)}`, 100)

    expect(got).toMatchObject({ begun: false, closed: '', ends: [] })
  })
})

describe('the collector of the output', () => {
  const limits = { headBytes: 10, tailBytes: 6 }

  test('short output is passed on whole', () => {
    const collector = new HpcOutputCollector(limits)

    collector.add(Buffer.from('hello '))
    collector.add(Buffer.from('there'))
    expect(collector.take(true)).toEqual({ binary: false, droppedBytes: 0, output: 'hello there', truncated: false })
  })

  test.each([1, 3, 50])('long output keeps its start and its end and counts the rest (pieces of %i)', size => {
    const collector = new HpcOutputCollector(limits)
    const text = Buffer.from(`0123456789${'x'.repeat(1000)}ABCDEF`)

    for (let at = 0; at < text.length; at += size) {
      collector.add(text.subarray(at, at + size))
    }

    expect(collector.take(true)).toEqual({
      binary: false,
      droppedBytes: 1000,
      output: '0123456789\n[... 1000 bytes of output left out here ...]\nABCDEF',
      truncated: true
    })
  })

  test('each take starts anew', () => {
    const collector = new HpcOutputCollector(limits)

    collector.add(Buffer.from('x'.repeat(100)))
    expect(collector.take(false).droppedBytes).toBe(84)
    collector.add(Buffer.from('next'))
    expect(collector.take(true)).toEqual({ binary: false, droppedBytes: 0, output: 'next', truncated: false })
    expect(collector.take(true).output).toBe('')
  })

  test('a character cut by a take is whole in the next one', () => {
    const collector = new HpcOutputCollector({ headBytes: 100, tailBytes: 100 })
    const bytes = Buffer.from('né€😀')

    for (const [index, byte] of [...bytes].entries()) {
      collector.add(Buffer.from([byte]))

      const taken = collector.take(index === bytes.length - 1).output

      expect(taken).not.toContain('�')
    }

    collector.add(bytes.subarray(0, 2))
    // The command is over: the cut character is shown as one that could not be read.
    expect(collector.take(true).output).toBe('n�')
  })

  test('bytes that are not text are not passed on', () => {
    const collector = new HpcOutputCollector(limits)

    collector.add(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1, 2]))
    collector.add(Buffer.alloc(500, 0xff))
    expect(collector.take(true)).toEqual({ binary: true, droppedBytes: 508, output: '', truncated: true })
    collector.add(Buffer.from('text again'))
    expect(collector.take(true)).toMatchObject({ binary: false, output: 'text again' })
  })
})

describe('the scrubber', () => {
  const SECRET = 'correct horse battery staple'

  /** `text` through a scrubber in pieces of `size` bytes. */
  function scrub(text: string, size: number, secret: null | string = SECRET): string {
    const scrubber = new HpcScrubber(() => secret)
    const bytes = Buffer.from(text)
    const out: Buffer[] = []

    for (let at = 0; at < bytes.length; at += size) {
      out.push(scrubber.push(bytes.subarray(at, at + size)))
    }

    out.push(scrubber.end())

    return Buffer.concat(out).toString()
  }

  test.each([1, 2, 5, 13, 27, 28, 29, 1000])('takes every copy out, in pieces of %i bytes', size => {
    const text = `a ${SECRET}${SECRET} b correct horse ${SECRET}\ncorrect horse battery stapl`

    expect(scrub(text, size)).toBe(
      `a ${HPC_SCRUBBED}${HPC_SCRUBBED} b correct horse ${HPC_SCRUBBED}\ncorrect horse battery stapl`
    )
  })

  test('holds back no more than a start of the password, and passes the rest on at once', () => {
    const scrubber = new HpcScrubber(() => SECRET)

    expect(scrubber.push(Buffer.from('output corr')).toString()).toBe('output ')
    expect(scrubber.push(Buffer.from('idor\n')).toString()).toBe('corridor\n')
    expect(scrubber.end().toString()).toBe('')
  })

  test('a password that is not ASCII is found by its bytes', () => {
    expect(scrub('x pässwört€ y', 1, 'pässwört€')).toBe(`x ${HPC_SCRUBBED} y`)
  })

  test('with no password nothing is changed or held back', () => {
    expect(scrub('anything at all', 4, null)).toBe('anything at all')
  })

  test('text that is not a stream is scrubbed whole', () => {
    expect(new HpcScrubber(() => SECRET).text(`a ${SECRET} b`)).toBe(`a ${HPC_SCRUBBED} b`)
  })
})
