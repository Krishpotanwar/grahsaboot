import { bboxOf } from '../geo/aoi.ts'
import { squareAround } from '../geo/square.ts'
import { searchSentinel2 } from '../stac/search.ts'
import { pointInRing } from '../stac/select.ts'

const DAY = 86_400_000
const WINDOW_DAYS = 30
const BOX_M = 100

export interface LatestPhoto {
  date: string
  sceneId: string
  /** Cloud over the scene's whole tile, to the whole percent; null when the catalogue gives no figure. */
  tileCloudPct: number | null
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/**
 * The newest Sentinel-2 scene over a point in the last 30 days, from the catalogue; null when none holds the point. A failed
 * search rejects, so the caller can tell "failed" from "none". The search widens the box to a tenth of a degree for privacy,
 * so what it returns may miss the point itself: only a scene whose footprint holds the point counts.
 */
export async function lastPhoto(
  lon: number,
  lat: number,
  now: Date,
  search: typeof searchSentinel2 = searchSentinel2,
  signal?: AbortSignal,
): Promise<LatestPhoto | null> {
  const { items } = await search({
    bbox: bboxOf(squareAround(lon, lat, BOX_M)),
    from: ymd(now.getTime() - WINDOW_DAYS * DAY),
    to: ymd(now.getTime()),
    signal,
  })
  const newest = items
    .filter((it) => it.footprint.some((ring) => pointInRing([lon, lat], ring)))
    .sort((a, b) => Date.parse(b.datetime) - Date.parse(a.datetime))[0]
  if (!newest) return null
  const { cloudCover } = newest
  return {
    date: newest.date,
    sceneId: newest.id,
    tileCloudPct: cloudCover === null ? null : Math.round(cloudCover),
  }
}
