/**
 * The server side of the page that fixes the drafted changed areas (dev/outlines.html, run with `npm run outlines`): list, read and
 * save the truth files of tests/fixtures/aef-calibration/. Plain functions, called by the dev server's middleware
 * (dev/outlines.config.ts) and by tests/unit/outlines-file.test.ts. It reads truth files and gallery pictures only, never AlphaEarth data.
 * Never part of the product build: nothing in src/ imports it.
 */
import { randomBytes } from 'node:crypto'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EXAMPLES } from '../src/data/examples.ts'
import { GALLERY } from '../src/data/gallery.ts'
import { makeDisplayGrid } from '../src/evidence/display.ts'
import type { LonLat } from '../src/evidence/types.ts'
import { fromMercator, toMercator } from '../src/evidence/utm.ts'
import { summarizeAoi, type Bbox } from '../src/geo/aoi.ts'

export const DEFAULT_DIR = 'tests/fixtures/aef-calibration'
/** A save body of more bytes than this is refused (413). */
export const MAX_BODY = 1024 * 1024

const ID = /^[a-z0-9-]+$/
const HOW = new Set(['change rule', 'added by eye', 'owner'])
const NOTE = 'fixed by the owner'
/** Metres per degree of latitude, as squareAround (src/geo/square.ts) uses it. */
const M_PER_DEG = 111195.08
/** How far outside a case's square a corner may lie: a drawn area may run a little past the picture's edge. */
const MARGIN_M = 1000

/** A refusal with the words the page shows. `status` is 400 (bad input), 403 (wrong origin), 404 (no such thing) or 413 (too big). */
export class OutlinesError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Corners = [LonLat, LonLat, LonLat, LonLat]
export interface CaseInfo {
  id: string
  name: string
  expect: string
  years: [number, number]
  status: 'draft' | 'fixed'
  pictures: Array<{ date: string; url: string }>
  /** The picture's corners, top left and then clockwise, in longitude and latitude. */
  corners: Corners
}
export interface TruthFile {
  type: 'FeatureCollection'
  case: string
  expect: string
  years: [number, number]
  pictures: [string, string]
  status: 'draft' | 'fixed'
  fixedAt?: string
  source: string
  features: unknown[]
}

function bad(message: string): never {
  throw new OutlinesError(400, message)
}
const missing = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'
const round6 = (v: number) => Math.round(v * 1e6) / 1e6

/**
 * The corners of a case's gallery picture. A frame is cut as scripts/gallery/render.mts cuts it: the square's own pixels on the
 * 400-pixel grid `makeDisplayGrid(bbox, 400, 0)`, rounded inwards (its squareBox). That script runs when it is imported, so the
 * steps are copied here; tests/unit/outlines-file.test.ts pins them to the sizes of the pictures it shipped.
 */
export function pictureCorners(bbox: Bbox): Corners {
  const grid = makeDisplayGrid(bbox, 400, 0)
  const [x0, y0] = toMercator([bbox[0], bbox[1]])
  const [x1, y1] = toMercator([bbox[2], bbox[3]])
  const px = (grid.maxX - grid.minX) / grid.width
  const py = (grid.maxY - grid.minY) / grid.height
  const left = Math.ceil((x0 - grid.minX) / px)
  const top = Math.ceil((grid.maxY - y1) / py)
  const width = Math.floor((x1 - grid.minX) / px) - left
  const height = Math.floor((grid.maxY - y0) / py) - top
  const [west, east] = [grid.minX + left * px, grid.minX + (left + width) * px]
  const [north, south] = [grid.maxY - top * py, grid.maxY - (top + height) * py]
  return [
    fromMercator([west, north]),
    fromMercator([east, north]),
    fromMercator([east, south]),
    fromMercator([west, south]),
  ]
}

function squareOf(id: string): Bbox {
  const sum = summarizeAoi(EXAMPLES[id]!.aoi)
  if (!sum.ok) throw new OutlinesError(500, `${id}: its square in src/data/examples.ts is not valid.`)
  return sum.summary.bbox
}

/** The id is a plain name (400) of a gallery case (404). */
function checkId(id: string): void {
  if (!ID.test(id)) bad('That is not the name of a place.')
  if (!Object.hasOwn(GALLERY, id) || !Object.hasOwn(EXAMPLES, id))
    throw new OutlinesError(404, 'There is no such place.')
}

/** The file's text, as it is on disk. */
export async function readCase(dir: string, id: string): Promise<string> {
  checkId(id)
  try {
    return await readFile(join(dir, `${id}.geojson`), 'utf8')
  } catch (e) {
    if (missing(e)) throw new OutlinesError(404, 'There is no drawn-area file for this place yet.')
    throw e
  }
}

function parseTruth(text: string, id: string): TruthFile {
  let file: Partial<TruthFile> | null
  try {
    file = JSON.parse(text) as Partial<TruthFile> | null
  } catch {
    throw new OutlinesError(500, `${id}.geojson is not valid JSON.`)
  }
  const pair = (v: unknown, type: string) =>
    Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === type)
  if (
    file?.type !== 'FeatureCollection' ||
    file.case !== id ||
    typeof file.expect !== 'string' ||
    !pair(file.years, 'number') ||
    !pair(file.pictures, 'string') ||
    !Array.isArray(file.features)
  )
    throw new OutlinesError(
      500,
      `${id}.geojson is not a truth file: it needs type, case (${id}), expect, years, pictures and features.`,
    )
  return file as TruthFile
}

/** Every gallery case that has a truth file in `dir`, in the gallery's order. A folder that is not there yet holds none. */
export async function listCases(dir: string): Promise<CaseInfo[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (e) {
    if (missing(e)) return []
    throw e
  }
  const cases: CaseInfo[] = []
  for (const id of Object.keys(GALLERY)) {
    if (!names.includes(`${id}.geojson`)) continue
    const file = parseTruth(await readCase(dir, id), id)
    const pictures = file.pictures.map((date) => {
      const frame = GALLERY[id]!.frames.find((f) => f.date === date)
      if (!frame)
        throw new OutlinesError(
          500,
          `${id}.geojson names a picture of ${date}, and the gallery has none of that day.`,
        )
      return { date, url: `/gallery/${frame.file}` }
    })
    cases.push({
      id,
      name: EXAMPLES[id]!.name,
      expect: file.expect,
      years: file.years,
      status: file.status === 'fixed' ? 'fixed' : 'draft',
      pictures,
      corners: pictureCorners(squareOf(id)),
    })
  }
  return cases
}

type Position = [number, number]
type Part = Position[][] // one polygon: its rings, the first the outline and the others holes

function position(p: unknown, n: number, box: Bbox): Position {
  if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v)))
    bad(`Area ${n} has a corner that is not two numbers (longitude, then latitude).`)
  const [lon, lat] = p as Position
  if (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3])
    bad(`Area ${n} has a corner more than 1 km outside this place's square.`)
  return [round6(lon), round6(lat)]
}

function ring(r: unknown, n: number, box: Bbox): Position[] {
  if (!Array.isArray(r) || r.length < 4)
    bad(`Area ${n} has an outline of fewer than 4 points (the last is the first again).`)
  const points = r.map((p) => position(p, n, box))
  const [a, z] = [points[0]!, points[points.length - 1]!]
  if (a[0] !== z[0] || a[1] !== z[1]) bad(`Area ${n} has an outline that does not end where it starts.`)
  return points
}

function part(rings: unknown, n: number, box: Bbox): Part {
  if (!Array.isArray(rings) || rings.length < 1) bad(`Area ${n} has no outline.`)
  return rings.map((r) => ring(r, n, box))
}

/** The polygons of area number `n` (counted from 1), checked and rounded to the 6 decimals a truth file holds. */
function partsOf(f: unknown, n: number, box: Bbox): { type: 'Polygon' | 'MultiPolygon'; parts: Part[] } {
  const feature = f as { type?: unknown; geometry?: { type?: unknown; coordinates?: unknown } } | null
  const g = feature?.geometry
  if (feature?.type !== 'Feature' || (g?.type !== 'Polygon' && g?.type !== 'MultiPolygon'))
    bad(`Area ${n} is not a Polygon or MultiPolygon.`)
  if (g.type === 'Polygon') return { type: 'Polygon', parts: [part(g.coordinates, n, box)] }
  if (!Array.isArray(g.coordinates) || g.coordinates.length < 1) bad(`Area ${n} has no outlines.`)
  return { type: 'MultiPolygon', parts: g.coordinates.map((p) => part(p, n, box)) }
}

/** Two outlines are the same when their corners are, at 6 decimals. */
const same = (p: unknown) => JSON.stringify(p, (_key, v) => (typeof v === 'number' ? round6(v) : v))

/** Pretty JSON with a corner (and the years) on one line, so a polygon of a hundred corners stays readable. */
function pretty(value: unknown): string {
  return `${JSON.stringify(value, null, 2).replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]/g, '[$1, $2]')}\n`
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/**
 * The only writer of `status: "fixed"`. `body` is the page's list of areas (a FeatureCollection). The file keeps its case, expect,
 * years and pictures; it gets status, `fixedAt`, a source that says it was fixed, and the areas, numbered from 1. The server alone
 * decides each area's `how`: an outline equal to one in the file as it was keeps that one's `how`, any other is "owner".
 */
export async function saveCase(
  dir: string,
  id: string,
  body: string,
  now: Date = new Date(),
): Promise<TruthFile> {
  const was = parseTruth(await readCase(dir, id), id)
  if (Buffer.byteLength(body) > MAX_BODY)
    throw new OutlinesError(413, 'That is more than 1 MB: too much to save.')
  let sent: { type?: unknown; case?: unknown; features?: unknown } | null
  try {
    sent = JSON.parse(body) as typeof sent
  } catch {
    bad('The areas could not be read: they are not valid JSON.')
  }
  if (sent?.type !== 'FeatureCollection' || !Array.isArray(sent.features))
    bad('The areas must be sent as a list of areas.')
  if (sent.case !== undefined && sent.case !== id) bad('These areas belong to another place.')

  const dLat = MARGIN_M / M_PER_DEG
  const [w, s, e, n] = squareOf(id)
  const dLon = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180)
  const box: Bbox = [w - dLon, s - dLat, e + dLon, n + dLat]

  const how = new Map<string, string>()
  for (const f of was.features as Array<{
    properties?: { how?: unknown }
    geometry?: { type?: string; coordinates?: unknown }
  }>) {
    const g = f?.geometry
    const polygons =
      g?.type === 'Polygon'
        ? [g.coordinates]
        : g?.type === 'MultiPolygon' && Array.isArray(g.coordinates)
          ? g.coordinates
          : []
    const h = f?.properties?.how
    if (typeof h === 'string' && HOW.has(h)) for (const p of polygons) how.set(same(p), h)
  }
  const features = sent.features.map((f, i) => {
    const { type, parts } = partsOf(f, i + 1, box)
    const known = parts.map((p) => how.get(same(p)))
    const kept = known[0] !== undefined && known.every((h) => h === known[0]) ? known[0] : 'owner'
    const coordinates = type === 'Polygon' ? parts[0] : parts
    return { type: 'Feature', properties: { n: i + 1, how: kept }, geometry: { type, coordinates } }
  })

  const said = typeof was.source === 'string' ? was.source : ''
  const saved: TruthFile = {
    type: 'FeatureCollection',
    case: was.case,
    expect: was.expect,
    years: was.years,
    pictures: was.pictures,
    status: 'fixed',
    fixedAt: now.toISOString(),
    source: said.endsWith(NOTE) ? said : said ? `${said}; ${NOTE}` : NOTE,
    features,
  }
  await writeAtomic(join(dir, `${id}.geojson`), pretty(saved))
  return saved
}

/**
 * Whether a save comes from this page: its Origin is the address the server was reached at (`host`). A page on another site sends
 * its own Origin. A name that leads here by DNS rebinding never gets this far: Vite's host check answers it first, and allows only
 * `localhost` and IP addresses, so the page can also be opened at the VM's number from the Mac.
 */
export function isOwnOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false
  try {
    const o = new URL(origin)
    return (o.protocol === 'http:' || o.protocol === 'https:') && o.host === host
  } catch {
    return false
  }
}

export interface ApiRequest {
  method: string
  url: string
  origin?: string | undefined
  host?: string | undefined
  body?: string | undefined
}
export interface ApiResponse {
  status: number
  /** JSON text. */
  body: string
}
const json = (status: number, value: unknown): ApiResponse => ({ status, body: JSON.stringify(value) })

/** Routes one request of the dev server: /api/outlines (the cases), GET and PUT /api/outlines/<id> (one file). Every error is `{ error }`. */
export async function handle(req: ApiRequest, dir: string, now: Date = new Date()): Promise<ApiResponse> {
  try {
    const match = /^\/api\/outlines(?:\/([^/]*))?$/.exec(new URL(req.url, 'http://localhost').pathname)
    const id = match?.[1] ?? ''
    if (match && req.method === 'GET')
      return id === '' ? json(200, await listCases(dir)) : { status: 200, body: await readCase(dir, id) }
    if (match && id !== '' && req.method === 'PUT') {
      if (!isOwnOrigin(req.origin, req.host))
        throw new OutlinesError(403, 'Saving works only from this page, opened at its own address.')
      return json(200, await saveCase(dir, id, req.body ?? '', now))
    }
    throw new OutlinesError(404, 'There is nothing at that address.')
  } catch (e) {
    if (e instanceof OutlinesError) return json(e.status, { error: e.message })
    return json(500, { error: `The server could not do that: ${e instanceof Error ? e.message : String(e)}` })
  }
}
