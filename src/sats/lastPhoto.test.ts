import { describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../evidence/types.ts'
import type { SearchArgs } from '../stac/search.ts'
import type { S2Item, SearchResult } from '../stac/types.ts'
import { lastPhoto } from './lastPhoto.ts'

const NOW = new Date('2026-11-04T10:00:00Z')
const HERE: [number, number] = [79.0882, 21.1458] // lon, lat
const ring = (w: number, s: number, e: number, n: number): LonLat[][] => [
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ],
]
const COVERS = ring(79, 21.1, 79.2, 21.2) // holds HERE
const NEXT_TILE = ring(79.2, 21.1, 79.3, 21.2) // the search widens its box to a tenth of a degree, so this can come back; HERE is outside it

const scene = (id: string, datetime: string, over: Partial<S2Item> = {}): S2Item => ({
  id,
  collection: 'sentinel-2-l2a',
  datetime,
  date: datetime.slice(0, 10),
  epsg: 32643,
  cloudCover: 12,
  baseline: '05.11',
  nodataPct: 0,
  footprint: COVERS,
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
const finds = (items: S2Item[]) =>
  vi.fn(async (_: SearchArgs): Promise<SearchResult> => ({ items, limited: false, source: 'sentinel-2-l2a' }))

describe('lastPhoto', () => {
  it('gives the newest scene over the point, with its date, its id and the tile cloud to the whole percent', async () => {
    const search = finds([
      scene('S2B_43QBB_20261020_0_L2A', '2026-10-20T05:53:41Z'),
      scene('S2B_43QBB_20261028_0_L2A', '2026-10-28T05:53:41Z', { cloudCover: 16.715352 }),
      scene('S2C_43QBB_20261025_0_L2A', '2026-10-25T05:53:37Z'),
    ])
    expect(await lastPhoto(...HERE, NOW, search)).toEqual({
      date: '2026-10-28',
      sceneId: 'S2B_43QBB_20261028_0_L2A',
      tileCloudPct: 17,
    })
  })

  it('gives null when the catalogue has no scene in the window', async () => {
    expect(await lastPhoto(...HERE, NOW, finds([]))).toBeNull()
  })

  it('asks for a box of about 100 m round the point and the last 30 days as YYYY-MM-DD, and passes the abort signal on', async () => {
    const search = finds([])
    const ac = new AbortController()
    await lastPhoto(...HERE, NOW, search, ac.signal)
    const { bbox, from, to, signal } = search.mock.calls[0]![0]
    const [w, s, e, n] = bbox
    const M_PER_DEG = 111_195
    expect(w).toBeLessThan(HERE[0])
    expect(e).toBeGreaterThan(HERE[0])
    expect(s).toBeLessThan(HERE[1])
    expect(n).toBeGreaterThan(HERE[1])
    expect((n - s) * M_PER_DEG).toBeCloseTo(100, 0)
    expect((e - w) * M_PER_DEG * Math.cos((HERE[1] * Math.PI) / 180)).toBeCloseTo(100, 0)
    expect([from, to]).toEqual(['2026-10-05', '2026-11-04'])
    expect(signal).toBe(ac.signal)
  })

  it('skips a newer scene whose footprint misses the point for an older one that holds it, ring by ring', async () => {
    const search = finds([
      scene('S2C_43QBA_20261102_0_L2A', '2026-11-02T05:53:37Z', { footprint: NEXT_TILE, cloudCover: 68.9 }),
      scene('S2A_43QBB_20261030_0_L2A', '2026-10-30T05:53:41Z', { footprint: [...NEXT_TILE, ...COVERS] }),
      scene('S2B_43QBB_20261028_0_L2A', '2026-10-28T05:53:41Z'),
    ])
    expect((await lastPhoto(...HERE, NOW, search))?.sceneId).toBe('S2A_43QBB_20261030_0_L2A')
  })

  it('gives null when no scene holds the point', async () => {
    const search = finds([
      scene('S2C_43QBA_20261102_0_L2A', '2026-11-02T05:53:37Z', { footprint: NEXT_TILE }),
    ])
    expect(await lastPhoto(...HERE, NOW, search)).toBeNull()
  })

  it('rejects with the search error when the search fails, so the panel can tell "failed" from "none"', async () => {
    const boom = new Error('STAC_503')
    await expect(lastPhoto(...HERE, NOW, vi.fn().mockRejectedValue(boom))).rejects.toBe(boom)
  })

  it('leaves the cloud figure null when the catalogue gives none, and keeps a clear tile at 0', async () => {
    const cloud = async (cloudCover: number | null) =>
      (
        await lastPhoto(
          ...HERE,
          NOW,
          finds([scene('S2B_43QBB_20261028_0_L2A', '2026-10-28T05:53:41Z', { cloudCover })]),
        )
      )?.tileCloudPct
    expect(await cloud(null)).toBeNull()
    expect(await cloud(0)).toBe(0)
  })
})
