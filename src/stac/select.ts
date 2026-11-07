import type { LonLat } from '../evidence/types.ts'
import { SCENE_ID } from './search.ts'
import type { DateCandidate, S2Item } from './types.ts'

export function pointInRing([x, y]: LonLat, ring: LonLat[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!
    const [xj, yj] = ring[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const covers = (it: S2Item, pts: LonLat[]) => pts.every((p) => it.footprint.some((r) => pointInRing(p, r)))

/** An Earth Search id without its version suffix (`_0_`, `_1_`) names a capture: satellite, tile and day. Any other id names itself. */
const captureOf = (id: string) => (SCENE_ID.test(id) ? id.replace(/_\d_L2A$/, '') : id)
/** "05.10" > "05.00" > "02.13" > "00.01" (ESA writes both parts with two digits); null, like anything not a number, is the oldest. */
const baselineOf = (it: S2Item) => Number(it.baseline) || -1

/**
 * Earth Search holds several processing versions of one capture, each with its own cloud and no-data figures, so ranking them
 * together picks one by chance (probe P27). Per capture, the versions that cover the square (when any does) and have the newest
 * baseline are `kept`, ties together; the rest are `dropped`.
 */
function collapseVersions(group: S2Item[], aoiPoints: LonLat[]): { kept: S2Item[]; dropped: S2Item[] } {
  const captures = new Map<string, S2Item[]>()
  for (const it of group) {
    const key = captureOf(it.id)
    captures.set(key, [...(captures.get(key) ?? []), it])
  }
  const kept: S2Item[] = []
  const dropped: S2Item[] = []
  for (const versions of captures.values()) {
    const covering = versions.filter((v) => covers(v, aoiPoints))
    const pool = covering.length ? covering : versions
    const newest = Math.max(...pool.map(baselineOf))
    for (const v of versions) (pool.includes(v) && baselineOf(v) === newest ? kept : dropped).push(v)
  }
  return { kept, dropped }
}

export function selectPerDate(items: S2Item[], aoiPoints: LonLat[]): DateCandidate[] {
  const groups = new Map<string, S2Item[]>()
  for (const it of items) groups.set(it.date, [...(groups.get(it.date) ?? []), it])
  const out: DateCandidate[] = []
  for (const [date, group] of groups) {
    const { kept, dropped } = collapseVersions(group, aoiPoints)
    const sorted = [...kept].sort(
      (a, b) =>
        Number(covers(b, aoiPoints)) - Number(covers(a, aoiPoints)) ||
        (a.nodataPct ?? 100) - (b.nodataPct ?? 100) ||
        (a.cloudCover ?? 100) - (b.cloudCover ?? 100) ||
        a.id.localeCompare(b.id),
    )
    out.push({
      date,
      item: sorted[0]!,
      alternates: [...sorted.slice(1), ...dropped],
      coversAoi: covers(sorted[0]!, aoiPoints),
    })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
