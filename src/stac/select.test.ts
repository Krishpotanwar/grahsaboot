import { describe, expect, it } from 'vitest'
import { pointInRing, selectPerDate } from './select.ts'
import type { DateCandidate, S2Item } from './types.ts'

const base = (id: string, datetime: string, over: Partial<S2Item> = {}): S2Item => ({
  id,
  collection: 'sentinel-2-l2a',
  datetime,
  date: datetime.slice(0, 10),
  epsg: 32644,
  cloudCover: 10,
  baseline: '05.11',
  nodataPct: 0,
  footprint: [
    [
      [79, 21],
      [79.2, 21],
      [79.2, 21.2],
      [79, 21.2],
      [79, 21],
    ],
  ],
  visual: {
    href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/v',
    transform: [10, 0, 0, 0, -10, 0],
    shape: [1, 1],
  },
  scl: {
    href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/s',
    transform: [20, 0, 0, 0, -20, 0],
    shape: [1, 1],
  },
  ...over,
})
const AOI: [number, number][] = [
  [79.08, 21.14],
  [79.09, 21.14],
  [79.09, 21.15],
]

describe('selectPerDate', () => {
  it('groups by UTC date and prefers covering, low-nodata, low-cloud items', () => {
    const items = [
      base('b2', '2025-01-10T05:31:00Z', { cloudCover: 5 }),
      base('b1', '2025-01-10T05:30:00Z', { cloudCover: 50 }),
      base('edge', '2025-01-10T05:32:00Z', {
        cloudCover: 0,
        footprint: [
          [
            [79.085, 21],
            [79.3, 21],
            [79.3, 21.3],
            [79.085, 21.3],
            [79.085, 21],
          ],
        ],
      }),
      base('c', '2025-02-01T05:30:00Z'),
    ]
    const c = selectPerDate(items, AOI)
    expect(c.map((x) => x.date)).toEqual(['2025-01-10', '2025-02-01'])
    expect(c[0]!.item.id).toBe('b2')
    expect(c[0]!.alternates.map((a) => a.id)).toEqual(['b1', 'edge'])
    expect(c[0]!.coversAoi).toBe(true)
  })
  it('marks dates whose best item does not contain the AOI', () => {
    const c = selectPerDate(
      [
        base('x', '2025-03-01T05:30:00Z', {
          footprint: [
            [
              [80, 22],
              [81, 22],
              [81, 23],
              [80, 22],
            ],
          ],
        }),
      ],
      AOI,
    )
    expect(c[0]!.coversAoi).toBe(false)
  })
  it('pointInRing handles inside/outside', () => {
    const ring: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ]
    expect(pointInRing([0.5, 0.5], ring)).toBe(true)
    expect(pointInRing([1.5, 0.5], ring)).toBe(false)
  })
})

// Earth Search keeps several processing versions of one capture: the same satellite, tile and day, ids that differ only in the
// suffix. Each version has its own scene estimates, so the newest baseline is chosen before any ranking by them (probe P27).
describe('selectPerDate, one version per capture', () => {
  const T = '2018-02-20T05:31:00Z'
  const V0 = 'S2B_44QPK_20180220_0_L2A'
  const V1 = 'S2B_44QPK_20180220_1_L2A'
  const V2 = 'S2B_44QPK_20180220_2_L2A'
  const ids = (c: DateCandidate) => [c.item.id, ...c.alternates.map((a) => a.id)]
  const elsewhere: S2Item['footprint'] = [
    [
      [80, 22],
      [81, 22],
      [81, 23],
      [80, 22],
    ],
  ]

  it.each([
    ['05.10', '05.00'],
    ['05.00', '02.13'],
    ['02.13', '00.01'],
  ])('takes baseline %s over %s, even when the older one has less cloud and no gaps', (newer, older) => {
    for (const items of [
      [
        base(V0, T, { baseline: older, cloudCover: 1, nodataPct: 0 }),
        base(V1, T, { baseline: newer, cloudCover: 40, nodataPct: 3 }),
      ],
      [
        base(V1, T, { baseline: newer, cloudCover: 40, nodataPct: 3 }),
        base(V0, T, { baseline: older, cloudCover: 1, nodataPct: 0 }),
      ],
    ]) {
      const c = selectPerDate(items, AOI)
      expect(c).toHaveLength(1)
      expect(ids(c[0]!)).toEqual([V1, V0])
    }
  })

  it('keeps every version of the newest baseline for the usual ranking, the older ones last', () => {
    const c = selectPerDate(
      [
        base(V0, T, { baseline: '00.01', cloudCover: 0 }),
        base(V1, T, { baseline: '05.00', cloudCover: 30 }),
        base(V2, T, { baseline: '05.00', cloudCover: 20 }),
      ],
      AOI,
    )
    expect(ids(c[0]!)).toEqual([V2, V1, V0])
  })

  it('with one baseline in both versions, the lower no-data share still wins', () => {
    const c = selectPerDate(
      [
        base('S2A_43QBB_20240127_1_L2A', '2024-01-27T05:30:00Z', { baseline: '05.10', nodataPct: 74 }),
        base('S2A_43QBB_20240127_0_L2A', '2024-01-27T05:30:00Z', { baseline: '05.10', nodataPct: 0 }),
      ],
      AOI,
    )
    expect(ids(c[0]!)).toEqual(['S2A_43QBB_20240127_0_L2A', 'S2A_43QBB_20240127_1_L2A'])
  })

  it('takes the older version that covers the square over a newer one that does not', () => {
    const c = selectPerDate(
      [base(V0, T, { baseline: '00.01' }), base(V1, T, { baseline: '05.00', footprint: elsewhere })],
      AOI,
    )
    expect(ids(c[0]!)).toEqual([V0, V1])
    expect(c[0]!.coversAoi).toBe(true)
  })

  it.each([[null], ['n/a']])('counts a baseline of %j as older than any number', (unknown) => {
    const c = selectPerDate(
      [base(V0, T, { baseline: unknown, cloudCover: 1 }), base(V1, T, { baseline: '00.01', cloudCover: 40 })],
      AOI,
    )
    expect(ids(c[0]!)).toEqual([V1, V0])
  })

  it('never merges an id of the other catalogue: its order stays cloud first, whatever the baseline', () => {
    const pc = (id: string, over: Partial<S2Item>) =>
      base(id, '2025-03-07T05:36:49Z', { collection: 'pc:sentinel-2-l2a', ...over })
    const A = 'S2B_MSIL2A_20250307T053649_R005_T43QBB_20250307T082113'
    const B = 'S2B_MSIL2A_20250307T053649_R005_T43QBB_20250307T091555'
    const c = selectPerDate(
      [pc(B, { baseline: '05.11', cloudCover: 40 }), pc(A, { baseline: '04.00', cloudCover: 5 })],
      AOI,
    )
    expect(ids(c[0]!)).toEqual([A, B])
  })

  it('leaves two tiles of one day apart: the older baseline of one does not lose to the other', () => {
    const c = selectPerDate(
      [
        base('S2B_44QPK_20180220_0_L2A', T, { baseline: '05.00', cloudCover: 40 }),
        base('S2B_44QQK_20180220_0_L2A', T, { baseline: '00.01', cloudCover: 5 }),
      ],
      AOI,
    )
    expect(ids(c[0]!)).toEqual(['S2B_44QQK_20180220_0_L2A', 'S2B_44QPK_20180220_0_L2A'])
  })

  it('puts the superseded versions after the sorted survivors in alternates', () => {
    const other = 'S2B_44QQK_20180220_0_L2A'
    const c = selectPerDate(
      [
        base(V0, T, { baseline: '00.01', cloudCover: 1 }),
        base(V1, T, { baseline: '05.00', cloudCover: 40 }),
        base(other, T, { baseline: '05.00', cloudCover: 20 }),
      ],
      AOI,
    )
    expect(ids(c[0]!)).toEqual([other, V1, V0])
  })
})
