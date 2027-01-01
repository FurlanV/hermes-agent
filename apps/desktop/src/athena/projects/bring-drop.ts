/**
 * F39 slice 13: where a file that was dropped on a project should live, told by its kind and its size. It is a suggestion:
 * the user says yes to it, or chooses the other place.
 *
 * - A document or code, and small data: this computer. Data over 10 MB: the HPC, which works with it there.
 * - Athena copies one file of up to 100 MB to the HPC. What is larger, or a folder, it names the place for and leaves the
 *   copying to the user; what is over 1 GB it never copies anywhere.
 * - A repository stays where it is, and joins the project as one of its folders.
 */

import { COPY_MAX_BYTES, type MeasuredFile, STAYS_BYTES } from '../../../electron/athena/project-bring-types'
import { formatFileSize } from '../folders/file-details'

import { shownName } from './file-words'
import { isProjectSpace, type Location } from './locations'

/** Data over this works better where the jobs are. */
export const SMALL_DATA_BYTES = 10 * 1024 * 1024

const DATA =
  /\.(?:csv|tsv|parquet|h5|h5ad|hdf5|rds|rdata|feather|bam|bai|cram|crai|vcf|bcf|bed|gtf|gff3?|fa|fasta|fastq|fq|npy|npz|sqlite|db|jsonl|zarr|nii|dcm|tar|zip)(?:\.(?:gz|bz2|xz|zst|tbi|csi))?$/i

export type Way = 'folder' | 'here' | 'hpc'

export interface Suggestion {
  /** The other way that is open to the user. */
  other: null | Way
  /** What Athena does after a yes; null: nothing. */
  way: null | Way
  why: string
}

/** The folder of the HPC a dropped file goes to: the project's own one there, not in scratch. */
export function hpcTarget(locations: readonly Location[]): Location | null {
  const all = locations.filter(place => isProjectSpace(place) && place.state !== 'read_only' && place.state !== 'missing')

  return all.find(({ holds }) => holds === 'data') ?? all.find(({ is_main }) => is_main) ?? all[0] ?? null
}

/** `hpc`: the folder on the HPC, null when the project has none. */
export function suggest(file: MeasuredFile, hpc: Location | null): Suggestion {
  const { kind, more, secret, size } = file
  const where = hpc ? `the HPC, in ${shownName(hpc.path)}` : 'the HPC'
  const addFirst = hpc ? '' : ' Add a folder of the HPC to this project first.'
  const none = (why: string): Suggestion => ({ other: null, way: null, why })

  if (secret) {
    return none('It may hold a password or a key, so Athena does not copy it.')
  }

  if (kind === 'repository') {
    return { other: null, way: 'folder', why: 'A git repository. It stays where it is and becomes one of the places of this project.' }
  }

  if (size > STAYS_BYTES) {
    return none(
      `It belongs on ${where}: it is over 1 GB, so the work goes to the file. Athena will not copy it itself. Copy it the way you copy large files, then choose Refresh.${addFirst}`
    )
  }

  const isData = kind === 'folder' ? size > COPY_MAX_BYTES || more : DATA.test(file.name)

  if (!isData || size <= SMALL_DATA_BYTES || (!hpc && size <= COPY_MAX_BYTES)) {
    const goes = hpc !== null && kind === 'file' && size <= COPY_MAX_BYTES

    return {
      other: goes ? 'hpc' : null,
      way: 'here',
      why: isData
        ? 'Small data fits in this project’s folder on this computer.'
        : 'It fits in this project’s folder on this computer, where you can open it.'
    }
  }

  return kind === 'file' && size <= COPY_MAX_BYTES
    ? { other: 'here', way: 'hpc', why: `Data of this size belongs on ${where}, where jobs can use it.` }
    : none(
        `It belongs on ${where}. Athena copies one file of up to ${formatFileSize(COPY_MAX_BYTES)}, so copy this one yourself, then choose Refresh.${addFirst}`
      )
}

export interface SuggestedGroup extends Suggestion {
  files: MeasuredFile[]
}

/** The dropped files by what is suggested for them, in the order they came: one yes for each group. */
export function suggestions(files: readonly MeasuredFile[], hpc: Location | null): SuggestedGroup[] {
  const groups: SuggestedGroup[] = []

  for (const file of files) {
    const said = suggest(file, hpc)
    const group = groups.find(one => one.why === said.why && one.way === said.way && one.other === said.other)

    if (group) {
      group.files.push(file)
    } else {
      groups.push({ ...said, files: [file] })
    }
  }

  return groups
}
