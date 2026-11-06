/*
 * Which AlphaEarth file holds a place (plan Task 9). Google's index of the yearly files is cut to the India zones ahead of time
 * (scripts/aef-index.mts writes public/aef/<zone>.json: every file's box in that zone's UTM metres). Nothing of it is bundled: the one
 * zone file a place needs is fetched when the place is asked for.
 *
 *   (lon, lat, side) -> squareAround: the square, its UTM zone, and the box of its corners in that zone's metres
 *     a corner in another zone                                      SPANS
 *   -> /aef/<zone>.json                                             NOT_COVERED when there is no such file, OFFLINE when the fetch fails
 *   -> per year, the file whose box holds the whole square          else SPANS when a file touches it, NOT_COVERED when none does
 *   -> the two files must be cut from the same corner               else SPANS (one window reads both years)
 *   -> their paths (under config.aefBase) and the square's pixel window
 *
 *   A place or a fetch that goes wrong never throws: a refusal says why there is no map, and never half of one. Only bad arguments
 *   throw (a RangeError: a coordinate or side that is not a finite number, a side of 0 or less, years that are not whole numbers or
 *   not before then after), and the caller's own cancel through `signal` rejects with its reason, whatever the fetch answered. Not
 *   here: reading the pixels (the imagery worker, plan Task 10) and the words for a refusal (the screen's).
 */
import type { Window } from '../evidence/types.ts'
import { toUtm, utmEpsgFor } from '../evidence/utm.ts'
import { squareAround } from '../geo/square.ts'

/** One yearly file of public/aef/<zone>.json: its box in the zone's UTM metres, and its name under `config.aefBase`. */
export interface AefFile {
  year: number
  path: string
  west: number
  south: number
  east: number
  north: number
}

export type AefReason = 'NOT_COVERED' | 'SPANS' | 'OFFLINE'
export type AefLookup =
  { ok: true; zone: string; files: [string, string]; window: Window } | { ok: false; reason: AefReason }

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>
type Box = Pick<AefFile, 'west' | 'south' | 'east' | 'north'>

/** Every file is a 10 m grid with its corner at the box's west and south edges, and its stored rows run north (the index's utm_west
 * and utm_south; scripts/probe-e/aef-look.mts checks both against the file's own transform on every file it reads), so pixel
 * (col, row) is at (west + 10 col, south + 10 row). */
const PIXEL_M = 10

/** Whether an entry of a zone file is a file: a text path, and a year and a box that are finite numbers. */
const isFile = (e: unknown): e is AefFile => {
  const x = e as Record<string, unknown> | null
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof x.path === 'string' &&
    [x.year, x.west, x.south, x.east, x.north].every(Number.isFinite)
  )
}

/** A zone's files (the entries that are files), or why there are none: NOT_COVERED when there is no file for it (a 404, or the page,
 * which is what the Worker answers an address it has no file for), OFFLINE when the fetch fails. `signal` goes to the fetch. */
async function zoneFiles(
  zone: string,
  fetchJson: Fetch,
  signal?: AbortSignal,
): Promise<AefFile[] | 'NOT_COVERED' | 'OFFLINE'> {
  let body: string
  try {
    const res = await fetchJson(`/aef/${zone}.json`, { signal })
    if (res.status === 404) return 'NOT_COVERED'
    if (!res.ok) return 'OFFLINE'
    body = await res.text()
  } catch {
    return 'OFFLINE'
  }
  try {
    const { files } = JSON.parse(body) as { files?: unknown }
    return Array.isArray(files) ? files.filter(isFile) : 'NOT_COVERED'
  } catch {
    return 'NOT_COVERED'
  }
}

/** The file of `year` that holds the whole box, or why there is none: SPANS when files touch the box, NOT_COVERED when none does. */
function pick(files: AefFile[], year: number, b: Box): AefFile | 'SPANS' | 'NOT_COVERED' {
  const mine = files.filter((f) => f.year === year)
  const whole = mine.find(
    (f) => f.west <= b.west && b.east <= f.east && f.south <= b.south && b.north <= f.north,
  )
  if (whole) return whole
  const touches = mine.some(
    (f) => f.west < b.east && b.west < f.east && f.south < b.north && b.south < f.north,
  )
  return touches ? 'SPANS' : 'NOT_COVERED'
}

/**
 * The two files, one per year, that hold the square of `sideM` metres round (lon, lat), and its pixel window in them (the same
 * window in both: x0, y0, x1, y1 at 10 m, x1 and y1 exclusive, rows counted from the south edge as the files store them).
 * `years` is [before, after], whole numbers, and `files` follow it. `fetchJson` is `fetch`, handed in so a test needs no network;
 * `signal` goes to it, and an abort wins over any answer: the lookup rejects with the signal's reason, even when `fetchJson` took no
 * notice of the signal. A RangeError for arguments no place can have.
 */
export async function aefFiles(
  lon: number,
  lat: number,
  sideM: number,
  years: [number, number],
  fetchJson: Fetch = fetch,
  signal?: AbortSignal,
): Promise<AefLookup> {
  if (![lon, lat, sideM].every(Number.isFinite) || sideM <= 0)
    throw new RangeError(`BAD_SQUARE:${lon},${lat},${sideM}`)
  if (!years.every(Number.isInteger) || !(years[0] < years[1])) throw new RangeError(`BAD_YEARS:${years}`)
  const epsg = utmEpsgFor(lon, lat)
  const corners = squareAround(lon, lat, sideM).slice(0, 4)
  if (corners.some((c) => utmEpsgFor(c[0], c[1]) !== epsg)) return { ok: false, reason: 'SPANS' }
  const zone = `${epsg % 100}${epsg < 32700 ? 'N' : 'S'}`
  const files = await zoneFiles(zone, fetchJson, signal)
  signal?.throwIfAborted() // an abort wins over any answer, whatever the fetch did with the signal
  if (typeof files === 'string') return { ok: false, reason: files }
  // The square is turned a little against the zone's grid, so the box of its corners is a little larger than the square.
  const xy = corners.map((c) => toUtm(epsg, c))
  const box: Box = {
    west: Math.min(...xy.map((p) => p[0])),
    south: Math.min(...xy.map((p) => p[1])),
    east: Math.max(...xy.map((p) => p[0])),
    north: Math.max(...xy.map((p) => p[1])),
  }
  const [a, b] = [pick(files, years[0], box), pick(files, years[1], box)]
  if (typeof a === 'string' || typeof b === 'string')
    return { ok: false, reason: a === 'NOT_COVERED' || b === 'NOT_COVERED' ? 'NOT_COVERED' : 'SPANS' }
  if (a.west !== b.west || a.south !== b.south) return { ok: false, reason: 'SPANS' }
  const window: Window = [
    Math.floor((box.west - a.west) / PIXEL_M),
    Math.floor((box.south - a.south) / PIXEL_M),
    Math.ceil((box.east - a.west) / PIXEL_M),
    Math.ceil((box.north - a.south) / PIXEL_M),
  ]
  return { ok: true, zone, files: [a.path, b.path], window }
}
