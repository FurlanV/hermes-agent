/**
 * F39 slice 13: the rules of a project's files, beside the list, and the dialog that changes them. Main keeps the rule on
 * results and holds to it (electron/athena/project-copies.ts); the main copy of the code is one of the project's places.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import { RESULT_LIMITS_MB, type ResultsRule } from '../../../electron/athena/project-bring-types'
import { Heading } from '../folders/project-parts'

import { $projectResults, setResultsRule, type ShownResults } from './bring-store'
import { placeAndPath, resultsRuleWords, RULES_TEXT } from './bring-words'
import type { FileRow } from './file-store'
import { FILE_TEXT, ruleWords } from './file-words'
import { $projectLocations, changeLocation, type Location } from './locations'

const LIMITS = RESULT_LIMITS_MB.map(mb => ({ id: String(mb), label: `${mb} MB` }))

/** The one repository of the project that is in more than one place; null when none is, or several. */
function copiesOf(rows: readonly FileRow[], locations: readonly Location[]): Location[] {
  const code = rows.filter(row => row.whole_place && row.at.length > 1)

  return code.length === 1
    ? locations.filter(place => place.place !== 'expedition' && code[0]!.at.some(at => at.location_id === place.id))
    : []
}

export function Rules({ projectId, rows }: { projectId: string; rows: readonly FileRow[] }) {
  const [editing, setEditing] = useState(false)
  const locations = useStore($projectLocations)[projectId] ?? []
  const results = useStore($projectResults)[projectId] ?? null
  const code = rows.filter(row => row.whole_place && row.at.length > 1).map(row => row.at.find(at => at.is_main)?.place)
  // With code whose main copies are in different places, each row says it for itself.
  const main = code.length > 0 && code.every(place => place === code[0]) ? (code[0] ?? null) : null
  // Results come from jobs on the HPC, and to the project's folder here.
  const shown = results?.folder && locations.some(({ place }) => place === 'hpc') ? results : null
  const copies = copiesOf(rows, locations)

  return (
    <section aria-label={FILE_TEXT.rules}>
      <Heading title={FILE_TEXT.rules}>
        {shown || copies.length > 1 ? (
          <Button
            aria-label={RULES_TEXT.editAll}
            className="-mr-2 text-label text-primary hover:text-primary"
            onClick={() => setEditing(true)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {RULES_TEXT.edit}
          </Button>
        ) : null}
      </Heading>
      <div className="mt-1.5 grid gap-2 border-t border-(--ui-stroke-tertiary) pt-2.5 text-body text-(--ui-text-secondary)">
        {[...ruleWords(main), ...(shown ? [resultsRuleWords(shown)] : [])].map(rule => (
          <p key={rule}>{rule}</p>
        ))}
      </div>
      {editing ? (
        <EditRules copies={copies} onClose={() => setEditing(false)} projectId={projectId} results={shown} />
      ) : null}
    </section>
  )
}

function Choice({ checked, children, hint, onChange }: { checked: boolean; children: string; hint: string; onChange: (now: boolean) => void }) {
  const id = useId()

  return (
    <div className="flex items-start gap-2">
      <Checkbox aria-describedby={`${id}-hint`} checked={checked} className="mt-0.5" id={id} onCheckedChange={now => onChange(now === true)} />
      <div className="grid gap-0.5">
        <label className="text-body text-foreground" htmlFor={id}>
          {children}
        </label>
        <p className="text-label text-(--ui-text-tertiary)" id={`${id}-hint`}>
          {hint}
        </p>
      </div>
    </div>
  )
}

function Labelled({ children, id, label }: { children: ReactNode; id: string; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="text-body text-foreground" id={id}>
        {label}
      </span>
      {children}
    </div>
  )
}

function EditRules({
  copies,
  onClose,
  projectId,
  results
}: {
  copies: readonly Location[]
  onClose: () => void
  projectId: string
  results: null | ShownResults
}) {
  const id = useId()
  const was = copies.find(({ is_main }) => is_main)?.id
  const [rule, setRule] = useState<null | ResultsRule>(results?.rule ?? null)
  const [main, setMain] = useState(was)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<null | string>(null)

  const save = async () => {
    setSaving(true)
    setProblem(null)

    try {
      if (rule) {
        await setResultsRule(projectId, rule)
      }

      const next = copies.find(place => place.id === main)

      if (next && main !== was) {
        await changeLocation(next, { is_main: true })
      }

      onClose()
    } catch (error) {
      setSaving(false)
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog onOpenChange={open => !open && !saving && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{RULES_TEXT.title}</DialogTitle>
          <DialogDescription>{RULES_TEXT.fixed}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {copies.length > 1 ? (
            <Labelled id={`${id}-main`} label={RULES_TEXT.main}>
              <Select onValueChange={setMain} value={main}>
                <SelectTrigger aria-labelledby={`${id}-main`} className="w-full min-w-0" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {copies.map(place => (
                    <SelectItem key={place.id} value={place.id}>
                      {placeAndPath(place.place, place.path)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Labelled>
          ) : null}
          {rule ? (
            <>
              <Choice checked={rule.copy} hint={RULES_TEXT.copyHint} onChange={copy => setRule({ ...rule, copy })}>
                {RULES_TEXT.copy}
              </Choice>
              {rule.copy ? (
                <div aria-labelledby={`${id}-limit`} role="group">
                  <Labelled id={`${id}-limit`} label={RULES_TEXT.limit}>
                    <SegmentedControl
                      onChange={mb => setRule({ ...rule, maxMb: Number(mb) as ResultsRule['maxMb'] })}
                      options={LIMITS}
                      value={String(rule.maxMb)}
                    />
                  </Labelled>
                </div>
              ) : null}
              {rule.copy && results?.sync ? (
                <Choice checked={rule.synced} hint={RULES_TEXT.why(results.sync)} onChange={synced => setRule({ ...rule, synced })}>
                  {RULES_TEXT.allow(results.sync)}
                </Choice>
              ) : null}
            </>
          ) : null}
        </div>
        <p className="text-body text-(--status-danger) empty:hidden" role="alert">
          {problem}
        </p>
        <DialogFooter>
          <Button disabled={saving} onClick={onClose} type="button" variant="ghost">
            {FILE_TEXT.cancel}
          </Button>
          <Button disabled={saving} onClick={() => void save()} type="button">
            {RULES_TEXT.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
