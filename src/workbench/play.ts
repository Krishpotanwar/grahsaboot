// Playing the timeline: the passes worth a look, oldest first, each shown once its preview is in. Pure, so the loop in the
// workbench and the caption in the timeline read the same answer.
import { isUsable } from './defaults.ts'
import type { DateEntry } from './runner.ts'

/** One photo every 700 ms: the time-lapse's floor (src/explore/playback.ts, WCAG 2.3.1), about 1.4 photos a second. */
export const PLAY_MS = 700
/** Passes looked at ahead of the one on show: checked, and previewed once usable. The runner's 6 downloads at once. */
export const AHEAD = 6

/** A pass that may still be shown: not checked yet, or usable with a preview that has not failed. Cloudy ones are skipped. */
const maybe = (e: DateEntry) =>
  e.status === 'queued' || e.status === 'checking' || (isUsable(e) && !e.thumbFailed)

export interface PlayStep {
  /** The index to show now: the next usable pass after `at`, its preview in. */
  go?: number
  /** No pass after `at` can be shown. */
  end?: true
  /** The next passes that may be shown (at most AHEAD), nearest first: check them, preview the usable ones. */
  ahead: DateEntry[]
}

/** Where playback goes from index `at` (-1: before the first pass). Neither `go` nor `end`: the next pass is on its way. */
export function playStep(entries: DateEntry[], at: number): PlayStep {
  const ahead: DateEntry[] = []
  for (let i = at + 1; i < entries.length && ahead.length < AHEAD; i++)
    if (maybe(entries[i]!)) ahead.push(entries[i]!)
  const next = ahead[0]
  if (!next) return { end: true, ahead }
  return isUsable(next) && next.thumb ? { go: entries.indexOf(next), ahead } : { ahead }
}
