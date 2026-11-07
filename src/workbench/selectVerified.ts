import type { Investigation } from '../data/investigation.ts'
import { selectPerDate } from '../stac/select.ts'
import type { S2Item } from '../stac/types.ts'
import type { RunnerDeps } from './runner.ts'

/**
 * `selectPerDate` for a saved investigation. A date it holds verification records for (any asset or level, whatever the check
 * found) is ranked among the versions those records name, when the search still returns one: the investigation reopens on the
 * picture it verified, not on a newer processing version of the same capture. A date with no record, or whose recorded version
 * has left the catalogue, is ranked as ever: it promised nothing.
 */
export function selectVerified(inv: Pick<Investigation, 'verification'>): RunnerDeps['select'] {
  // date -> the ids of the items its records name. A record's key is `date:asset:level` (verificationKey).
  const named = new Map<string, Set<string>>()
  for (const [key, v] of Object.entries(inv.verification ?? {})) {
    if (!v?.itemId) continue
    const date = key.split(':')[0]!
    named.set(date, new Set([...(named.get(date) ?? []), v.itemId]))
  }
  return (items, points) => {
    const isNamed = (it: S2Item) => named.get(it.date)?.has(it.id) === true
    const held = new Set(items.filter(isNamed).map((it) => it.date))
    return selectPerDate(
      items.filter((it) => !held.has(it.date) || isNamed(it)),
      points,
    )
  }
}
