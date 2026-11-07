import { describe, expect, it } from 'vitest'
import { verificationFor, verificationKey, type FrameVerification } from '../data/investigation.ts'
import type { LonLat } from '../evidence/types.ts'
import { selectPerDate } from '../stac/select.ts'
import type { S2Item } from '../stac/types.ts'
import { selectVerified } from './selectVerified.ts'

// Earth Search keeps several processing versions of one capture, and `selectPerDate` takes the newest baseline. An investigation
// that verified an older version must reopen on that one (the pictures it checked), or its records would speak for nothing.
const DAY = '2018-02-20'
const OTHER_DAY = '2018-02-25'
const OLD = 'S2B_44QPK_20180220_0_L2A'
const NEW = 'S2B_44QPK_20180220_1_L2A'
const NEWEST = 'S2B_44QPK_20180220_2_L2A'
const SHA = 'a'.repeat(64)

const SQUARE: LonLat[] = [
  [79.08, 21.14],
  [79.09, 21.14],
  [79.09, 21.15],
]
const FOOTPRINT: LonLat[][] = [
  [
    [79, 21],
    [79.2, 21],
    [79.2, 21.2],
    [79, 21.2],
    [79, 21],
  ],
]
const ELSEWHERE: LonLat[][] = [
  [
    [80, 22],
    [81, 22],
    [81, 23],
    [80, 22],
  ],
]
const ASSET = {
  href: 'https://example.test/cog.tif',
  transform: [10, 0, 0, 0, -10, 0],
  shape: [1, 1] as [number, number],
}
const scene = (id: string, baseline: string, date = DAY, footprint = FOOTPRINT): S2Item => ({
  id,
  collection: 'sentinel-2-l2a',
  datetime: `${date}T05:31:00Z`,
  date,
  epsg: 32644,
  cloudCover: 10,
  baseline,
  nodataPct: 0,
  footprint,
  visual: ASSET,
  scl: ASSET,
})
const OLD_AND_NEW = [scene(OLD, '00.01'), scene(NEW, '05.00')]

const record = (itemId: string, status: FrameVerification['status'] = 'verified'): FrameVerification => ({
  status,
  verifiedAt: '2026-10-05T10:00:00.000Z',
  frameId: 'frame-1',
  serverSha256: SHA,
  clientSha256: SHA,
  itemId,
})
const key = verificationKey
const picked = (items: S2Item[], inv: Parameters<typeof selectVerified>[0]) =>
  selectVerified(inv)(items, SQUARE).map((c) => c.item.id)

describe('selectVerified', () => {
  it("premise: with nothing recorded, the newest processing version is the date's item", () => {
    expect(selectPerDate(OLD_AND_NEW, SQUARE)[0]!.item.id).toBe(NEW)
  })

  it('keeps the older version a date was verified on, and its records still speak for it', () => {
    const inv = {
      verification: {
        [key(DAY, 'scl', 0)]: record(OLD),
        [key(DAY, 'visual', 1)]: record(OLD),
        [key(DAY, 'visual', 0)]: record(OLD),
      },
    }
    const [c] = selectVerified(inv)(OLD_AND_NEW, SQUARE)
    expect(c!.item.id).toBe(OLD)
    expect(c!.coversAoi).toBe(true)
    // No "not saved" under the photo and no unchecked row in the provenance: each record is for this very item.
    expect(verificationFor(inv, DAY, 'visual', 0, SHA, c!.item.id)).toEqual(record(OLD))
    expect(verificationFor(inv, DAY, 'visual', 1, SHA, c!.item.id)).toEqual(record(OLD))
    expect(verificationFor(inv, DAY, 'scl', 0, SHA, c!.item.id)).toEqual(record(OLD))
    // The newest version, which a plain search would have opened, is not what the records are about.
    expect(verificationFor(inv, DAY, 'visual', 0, SHA, NEW)).toBeNull()
  })

  it('takes the newest version when the one it verified is gone from the search, and the date shows unverified', () => {
    const inv = { verification: { [key(DAY, 'visual', 0)]: record(OLD) } }
    const [c] = selectVerified(inv)([scene(NEW, '05.00'), scene(NEWEST, '05.10')], SQUARE)
    expect(c!.item.id).toBe(NEWEST)
    expect(verificationFor(inv, DAY, 'visual', 0, SHA, c!.item.id)).toBeNull()
  })

  it('takes the newest version of a date nothing was recorded for', () => {
    expect(picked(OLD_AND_NEW, {})).toEqual([NEW])
    expect(picked(OLD_AND_NEW, { verification: {} })).toEqual([NEW])
  })

  it('does not let the records of another date speak for this one, whatever their asset or level', () => {
    // Records of the other day that name this day's older version (a damaged copy): none of them is this day's.
    const inv = {
      verification: {
        [key(OTHER_DAY, 'scl', 0)]: record(OLD),
        [key(OTHER_DAY, 'visual', 1)]: record(OLD),
        [key(OTHER_DAY, 'visual', 0)]: record(OLD),
      },
    }
    expect(picked(OLD_AND_NEW, inv)).toEqual([NEW])
  })

  it.each([
    ['the scene check', key(DAY, 'scl', 0)],
    ['the preview', key(DAY, 'visual', 1)],
    ['the full photo', key(DAY, 'visual', 0)],
  ])('lets the record of %s alone name the picture of its date', (_what, k) => {
    expect(picked(OLD_AND_NEW, { verification: { [k]: record(OLD) } })).toEqual([OLD])
  })

  it('follows a mismatch too: the page goes on saying what the check found, for the picture it checked', () => {
    const inv = { verification: { [key(DAY, 'visual', 0)]: record(OLD, 'mismatch') } }
    const [c] = selectVerified(inv)(OLD_AND_NEW, SQUARE)
    expect(c!.item.id).toBe(OLD)
    expect(verificationFor(inv, DAY, 'visual', 0, 'f'.repeat(64), c!.item.id)?.status).toBe('mismatch')
  })

  it('changes only the dates it holds a record for', () => {
    const items = [
      ...OLD_AND_NEW,
      scene('S2B_44QPK_20180225_0_L2A', '00.01', OTHER_DAY),
      scene('S2B_44QPK_20180225_1_L2A', '05.00', OTHER_DAY),
    ]
    const inv = { verification: { [key(DAY, 'visual', 1)]: record(OLD) } }
    expect(picked(items, inv)).toEqual([OLD, 'S2B_44QPK_20180225_1_L2A'])
  })

  it('ranks a date it holds no record for exactly as selectPerDate does', () => {
    const items = [...OLD_AND_NEW, scene('S2B_44QPK_20180225_0_L2A', '00.01', OTHER_DAY)]
    expect(selectVerified({})(items, SQUARE)).toEqual(selectPerDate(items, SQUARE))
  })

  it('says whether the version it keeps covers the square', () => {
    const items = [scene(OLD, '00.01', DAY, ELSEWHERE), scene(NEW, '05.00')]
    const [c] = selectVerified({ verification: { [key(DAY, 'scl', 0)]: record(OLD) } })(items, SQUARE)
    expect(c!.item.id).toBe(OLD)
    expect(c!.coversAoi).toBe(false)
  })
})
