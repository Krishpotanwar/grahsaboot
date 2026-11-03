import { describe, expect, it } from 'vitest'
import { AHEAD, playStep } from './play.ts'
import type { DateEntry, EntryStatus } from './runner.ts'

const e = (
  date: string,
  label: 'CLEAR' | 'PARTIAL' | 'OBSCURED' | null,
  {
    status = 'checked',
    thumb = true,
    thumbFailed = false,
  }: { status?: EntryStatus; thumb?: boolean; thumbFailed?: boolean } = {},
): DateEntry =>
  ({
    date,
    status,
    quality: label ? { stats: { label } } : null,
    thumb: thumb ? {} : null,
    thumbFailed,
  }) as unknown as DateEntry

describe('playStep', () => {
  it('starts at the first usable pass with a preview, skipping cloudy ones', () => {
    const list = [e('2018-01-01', 'OBSCURED'), e('2018-01-06', 'PARTIAL'), e('2018-01-11', 'CLEAR')]
    expect(playStep(list, -1).go).toBe(1)
    expect(playStep(list, 1).go).toBe(2)
  })

  it('waits while the next pass is unchecked or its preview is on its way, and names it first in `ahead`', () => {
    const unchecked = [e('2018-01-01', null, { status: 'queued', thumb: false }), e('2018-01-06', 'CLEAR')]
    const noPreview = [e('2018-01-01', 'CLEAR', { thumb: false }), e('2018-01-06', 'CLEAR')]
    for (const list of [unchecked, noPreview]) {
      const s = playStep(list, -1)
      expect(s.go).toBeUndefined()
      expect(s.end).toBeUndefined()
      expect(s.ahead[0]).toBe(list[0])
    }
  })

  it('skips failed checks and failed previews, and ends after the last pass that can be shown', () => {
    const list = [
      e('2018-01-01', 'CLEAR'),
      e('2018-01-06', null, { status: 'error', thumb: false }),
      e('2018-01-11', 'CLEAR', { thumb: false, thumbFailed: true }),
      e('2018-01-16', 'OBSCURED'),
    ]
    expect(playStep(list, 0)).toEqual({ end: true, ahead: [] })
    expect(playStep([], -1).end).toBe(true)
  })

  it('looks at most AHEAD passes ahead', () => {
    const list = Array.from({ length: 20 }, (_, i) =>
      e(`2018-02-${String(i + 1).padStart(2, '0')}`, null, { status: 'queued', thumb: false }),
    )
    expect(playStep(list, -1).ahead).toHaveLength(AHEAD)
  })
})
