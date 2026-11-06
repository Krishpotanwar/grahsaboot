// P21 (docs/ops/probes.md): the change map's feasibility look, plan Task 13 step 1. Does AlphaEarth's yearly change land on the
// areas a person drew from the same two Sentinel-2 pictures? Three places (two known change, one quiet), 2018 and 2025, each a
// 2 km square of 400 ha. The stop test is written in P21 before any run; this script only measures it.
//
//   1. The public index (a CSV, about 800 MB) is streamed once and only the rows of the needed zones and years are kept.
//   2. Per place and year, every 10 m pixel of the file's UTM grid whose centre is inside the square is read (int8, 64 bands)
//      from the Source Cooperative mirror and cached (.bin + .json), so a later run reads nothing again.
//   3. similarity = dot product of the two years' dequantised vectors (plan Task 8); -128 in either year is no-data.
//   4. For each cut 0.3 to 0.8: flags = mapped and below the cut, kept as patches by the report's rule, scored against the drawn
//      area (tests/fixtures/aef-calibration/<case>.geojson, read only: this script never writes truth).
//
// `--look 2` is P22, the second look: five places (the airport with 2017 as its before year, Noida, a farmland quiet place, and the
// reservoir and the forest of P21), each new square checked against the file index (a square across two files is moved by whole
// 500 m steps), and a verdict only once all five truth files are fixed. Without the flag the run is P21's, and prints what it did.
//
// Run in the VM: npx tsx scripts/probe-e/aef-look.mts [--look 2] [--self-test]. The self-test always runs first. Only the cache
// folder (AEF_CACHE) is written; AEF_TRUTH points at another folder of truth files (a dry run), default tests/fixtures/aef-calibration.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fromUrl, type BlockedSourceOptions, type GeoTIFFImage, type RemoteSourceOptions } from 'geotiff'
import sharp from 'sharp'
import { EXAMPLES } from '../../src/data/examples.ts'
import type { LonLat, XY } from '../../src/evidence/types.ts'
import { fromUtm, toUtm, utmEpsgFor } from '../../src/evidence/utm.ts'
import { squareAround } from '../../src/geo/square.ts'

const CACHE =
  process.env.AEF_CACHE ?? '.superpowers/sdd/2026-11-03-grahsaboot-next-phase-public/aef-look/cache'
const TRUTH_DIR = process.env.AEF_TRUTH ?? 'tests/fixtures/aef-calibration'
const MIRROR = 'https://data.source.coop/tge-labs/aef/v1/annual/'
const INDEX_URL =
  'https://storage.googleapis.com/alphaearth_foundations/satellite_embedding/v1/annual/aef_index.csv'
const INDEX_PREFIX = 'gs://alphaearth_foundations/satellite_embedding/v1/annual/'
const BANDS = 64
const NODATA = -128
const CUTS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]
const BLOCK = 3 // the report's rule: opened by a block 3 native pixels (30 m) across ...
const MIN_PATCH = 30 // ... and patches from 30 native pixels (0.3 ha)
const HA_PER_PX = 0.01 // a 10 m pixel is 100 m2
const SIDE_M = 2000 // every square of both looks: 2 km, 400 ha
const READ: RemoteSourceOptions & BlockedSourceOptions = { allowFullFile: false, blockSize: 65536 }

type Kind = 'change' | 'quiet'
type Spec = {
  id: string
  kind: Kind
  years?: [number, number] // else the years of the gallery example's two pictures
  square?: string // the gallery example whose square this is; else the example of the same id; else its truth file names the square
  fresh?: boolean // a square never read before: checked against the file index, moved by P22's 500 m rule if it spans two files
}
// Fixed before any run (P21): the three places and what each is expected to show.
const PLACES: Spec[] = [
  { id: 'navi-mumbai-airport', kind: 'change' },
  { id: 'mallanna-sagar-reservoir', kind: 'change' },
  { id: 'sgnp-forest', kind: 'quiet' },
]
// Fixed before any run (P22, `--look 2`): the airport with an earlier before year, Noida, a farmland quiet place whose square its
// truth file names, and the reservoir and the forest of P21 with their windows and truth files.
const LOOK2: Spec[] = [
  {
    id: 'navi-mumbai-airport-2017-2025',
    kind: 'change',
    square: 'navi-mumbai-airport',
    years: [2017, 2025],
    fresh: true,
  },
  {
    id: 'noida-international-airport-2019-2025',
    kind: 'change',
    square: 'noida-international-airport',
    years: [2019, 2025],
    fresh: true,
  },
  { id: 'farmland-moga-2018-2025', kind: 'quiet', years: [2018, 2025], fresh: true },
  { id: 'mallanna-sagar-reservoir', kind: 'change' },
  { id: 'sgnp-forest', kind: 'quiet' },
]

type Box = { west: number; south: number; east: number; north: number }
interface Place {
  id: string
  kind: Kind
  years: [number, number]
  stem: string // names the cached windows, so one square and year is read once
  sq: Box // the case square, lon/lat
  epsg: number
  zone: string
  utm: Box // the square's bounding box, UTM metres
}
type Row = Box & { year: number; zone: string; path: string }
type Net = { reqs: number; bytes: number; seconds: number }
type Fitted = { place: Place; move: [number, number] } // a place after P22's rule: the square read, and how far it was moved (m)
type Pix = { c0: number; r0: number; w: number; h: number } // a window of a file's pixel grid
interface Win extends Pix {
  url: string
  transform: number[]
  data: Int8Array
  net: Net // what the network read cost, kept in the cache record
  cached: boolean
}
interface Compared {
  w: number
  h: number
  inside: Uint8Array
  sim: Float32Array
  mapped: Uint8Array
  flip: boolean // stored rows run north, so the picture is turned over to put north at the top
}
type Looked =
  { place: Place; ok: true; wins: [Win, Win]; cmp: Compared } | { place: Place; ok: false; reason: string }
type Ring = XY[]
type Truth = { status: string; polygons: Ring[][]; square?: Box } // square: the one it was drawn on, when the file says
type Drawn = Array<Truth | null> // the truth files of the places of a look, null where there is none yet
type Tally = { patch: number; inter: number; truth: number; mapped: number } // pixel counts on mapped ground
type Kept = { mask: Uint8Array; patches: number; pixels: number }

// ---- maths: plan Task 8's definitions -------------------------------------------------------------------------------------
const dequant = (v: number): number => (v === NODATA ? NaN : Math.sign(v) * (v / 127.5) ** 2)
const DQ = Float64Array.from({ length: 256 }, (_, i) => dequant(i - 128))
// The stored row and column of the pixel holding (e, n), from a GeoTIFF ModelTransformation without rotation; a floor either way.
const rowColFor = (t: readonly number[], e: number, n: number) => ({
  row: Math.floor((n - t[7]!) / t[5]!),
  col: Math.floor((e - t[3]!) / t[0]!),
})

/** Dot product of the two years' dequantised 64-vectors per pixel; NaN where any band is -128 in either year. */
function similarity(a: Int8Array, b: Int8Array, pixels: number): Float32Array {
  const sim = new Float32Array(pixels)
  for (let p = 0; p < pixels; p++) {
    let d = 0
    let ok = true
    for (let k = p * BANDS, end = k + BANDS; k < end; k++) {
      if (a[k] === NODATA || b[k] === NODATA) {
        ok = false
        break
      }
      d += DQ[a[k]! + 128]! * DQ[b[k]! + 128]!
    }
    sim[p] = ok ? d : NaN
  }
  return sim
}

// ---- the report's patch rule ----------------------------------------------------------------------------------------------
// Copied from src/evidence/change.ts: erode lines 219-239, dilate 241-261, countPatches 263-305. Opened by a block of `b` x `b`
// pixels, then the 8-connected pieces of at least `minArea` pixels. One change: it also returns the mask of the kept patches,
// which countPatches does not (Task 8 plans to export the same thing as keptPatches).
// shortcut: a copy of change.ts's private patch code, because this look does not touch src/; import keptPatches once Task 8 exports it.
function erode(src: Uint8Array, w: number, h: number, b: number): Uint8Array {
  const along = new Uint8Array(src.length)
  for (let y = 0; y < h; y++) {
    let run = 0
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      run = src[i] ? run + 1 : 0
      along[i] = run >= b ? 1 : 0
    }
  }
  const out = new Uint8Array(src.length)
  const down = new Int32Array(w)
  for (let y = h - 1; y >= 0; y--)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      down[x] = along[i] ? down[x]! + 1 : 0
      out[i] = down[x]! >= b ? 1 : 0
    }
  return out
}

function dilate(src: Uint8Array, w: number, h: number, b: number): Uint8Array {
  const along = new Uint8Array(src.length)
  for (let y = 0; y < h; y++) {
    let since = b // pixels since the last set one; b is out of reach
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      since = src[i] ? 0 : since + 1
      along[i] = since < b ? 1 : 0
    }
  }
  const out = new Uint8Array(src.length)
  const above = new Int32Array(w).fill(b)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      above[x] = along[i] ? 0 : above[x]! + 1
      out[i] = above[x]! < b ? 1 : 0
    }
  return out
}

function keptPatches(flags: Uint8Array, w: number, h: number, b: number, minArea: number): Kept {
  const open = dilate(erode(flags, w, h, b), w, h, b) // ours: it is cleared as the patches are walked
  const mask = new Uint8Array(open.length)
  const stack = new Int32Array(open.length)
  const members = new Int32Array(open.length)
  let patches = 0
  let pixels = 0
  for (let start = 0; start < open.length; start++) {
    if (!open[start]) continue
    open[start] = 0
    stack[0] = start
    let top = 1
    let size = 0
    while (top > 0) {
      const p = stack[--top]!
      members[size++] = p
      const x = p % w
      const y = (p - x) / w
      const x1 = Math.min(w - 1, x + 1)
      const y1 = Math.min(h - 1, y + 1)
      for (let ny = Math.max(0, y - 1); ny <= y1; ny++)
        for (let nx = Math.max(0, x - 1); nx <= x1; nx++) {
          const q = ny * w + nx
          if (!open[q]) continue
          open[q] = 0
          stack[top++] = q
        }
    }
    if (size >= minArea) {
      patches++
      pixels += size
      for (let k = 0; k < size; k++) mask[members[k]!] = 1
    }
  }
  return { mask, patches, pixels }
}

/** The patches at one cut: flags = mapped pixels whose similarity is below the cut. */
function patchesAt(c: Compared, cut: number): Uint8Array {
  const flags = new Uint8Array(c.sim.length)
  for (let i = 0; i < flags.length; i++) flags[i] = c.mapped[i] && c.sim[i]! < cut ? 1 : 0
  return keptPatches(flags, c.w, c.h, BLOCK, MIN_PATCH).mask
}

// ---- scoring: overlap on mapped pixels, and the two bars of P21 (integer arithmetic, so 0.30 and 10% are exact) --------------
function tally(patch: Uint8Array, truth: Uint8Array, mapped: Uint8Array): Tally {
  const t: Tally = { patch: 0, inter: 0, truth: 0, mapped: 0 }
  for (let i = 0; i < mapped.length; i++) {
    if (!mapped[i]) continue
    t.mapped++
    t.patch += patch[i]!
    t.truth += truth[i]!
    t.inter += patch[i]! & truth[i]!
  }
  return t
}
const union = (t: Tally) => t.patch + t.truth - t.inter
const changeBar = (t: Tally) => t.truth > 0 && 10 * t.inter >= 3 * union(t) // overlap at least 0.30
const quietBar = (t: Tally) => 10 * t.patch <= t.mapped // patches over at most 10% of the mapped ground

/** Fills `out` (w x h) with the pixels whose centres lie inside the rings, even-odd across all rings (holes work). Rings are in pixel units. */
function fillRings(rings: Ring[], w: number, h: number, out: Uint8Array): void {
  for (let y = 0; y < h; y++) {
    const yc = y + 0.5
    const xs: number[] = []
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[j]!
        const [x2, y2] = ring[i]!
        const above1 = y1 <= yc
        const above2 = y2 <= yc
        if (above1 !== above2) xs.push(x1 + ((yc - y1) * (x2 - x1)) / (y2 - y1))
      }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let x = Math.max(0, Math.ceil(xs[k]! - 0.5)); x < Math.min(w, Math.ceil(xs[k + 1]! - 0.5)); x++)
        out[y * w + x] = 1
  }
}

// ---- the index and the files ----------------------------------------------------------------------------------------------
/** One CSV line of the public index, or null for the header and for rows outside the wanted zones and years. The first field (the
 * footprint, quoted and full of commas) is skipped by cutting after its closing quote. */
function parseIndexLine(line: string, zones: ReadonlySet<string>, years: ReadonlySet<number>): Row | null {
  const q = line.lastIndexOf('"')
  if (q < 0) return null
  const f = line.slice(q + 2).split(',') // crs, path, year, utm_zone, utm_west, utm_south, utm_east, utm_north, wgs84 ...
  const year = Number(f[2])
  const zone = f[3] ?? ''
  if (!years.has(year) || !zones.has(zone)) return null
  const path = f[1] ?? ''
  if (!path.startsWith(INDEX_PREFIX)) throw new Error(`INDEX_PATH:${path}`)
  const [west, south, east, north] = f.slice(4, 8).map(Number) as [number, number, number, number]
  if (![west, south, east, north].every(Number.isFinite)) throw new Error(`INDEX_BOUNDS:${line.slice(q)}`)
  return { year, zone, path: path.slice(INDEX_PREFIX.length), west, south, east, north }
}

async function streamIndex(zones: ReadonlySet<string>, years: ReadonlySet<number>): Promise<Row[]> {
  const res = await fetch(INDEX_URL)
  if (!res.ok || !res.body) throw new Error(`INDEX_HTTP:${res.status}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  const rows: Row[] = []
  let rest = ''
  let bytes = 0
  let lines = 0
  let mark = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.length
    const parts = (rest + dec.decode(value, { stream: true })).split('\n')
    rest = parts.pop() ?? ''
    for (const line of parts) {
      lines++
      const row = parseIndexLine(line, zones, years)
      if (row) rows.push(row)
    }
    if (bytes - mark >= 1e8) {
      mark = bytes
      console.error(`index: ${(bytes / 1e6).toFixed(0)} MB, ${lines} rows read, ${rows.length} kept`)
    }
  }
  const last = parseIndexLine(rest + dec.decode(), zones, years)
  if (last) rows.push(last)
  console.error(`index: done, ${(bytes / 1e6).toFixed(0)} MB, ${lines + 1} rows, ${rows.length} kept`)
  return rows
}

/** Whether an index cache made for `key` ("zones|years") holds every one of these zones and years. */
const covers = (key: string, zones: string[], years: number[]): boolean => {
  const [z = [], y = []] = key.split('|').map((part) => part.split(','))
  return zones.every((x) => z.includes(x)) && years.every((x) => y.includes(String(x)))
}

/** The kept index rows for these zones and years: from the cache when it holds them all, else streamed once (and cached). */
async function indexRows(zones: string[], years: number[]): Promise<Row[]> {
  const file = `${CACHE}/index-rows.json`
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as { key: string; rows: Row[] }
    if (covers(c.key, zones, years)) return c.rows
  }
  const rows = await streamIndex(new Set(zones), new Set(years))
  const key = `${[...zones].sort()}|${[...years].sort()}`
  const meta = { key, source: INDEX_URL, fetchedAt: new Date().toISOString(), rows }
  writeFileSync(file, JSON.stringify(meta, null, 1))
  return rows
}

/** The file holding the whole square for that year, or why there is none: SPANS (it crosses a file edge) or NOT_COVERED. */
function findFile(rows: Row[], p: Place, year: number): { row: Row } | { status: 'SPANS' | 'NOT_COVERED' } {
  const mine = rows.filter((r) => r.year === year && r.zone === p.zone)
  const b = p.utm
  const whole = mine.filter(
    (r) => r.west <= b.west && b.east <= r.east && r.south <= b.south && b.north <= r.north,
  )
  if (whole.length > 1)
    throw new Error(`AMBIGUOUS_FILE:${p.id}:${year}:${whole.map((r) => r.path).join(',')}`)
  if (whole[0]) return { row: whole[0] }
  const touches = mine.some(
    (r) => r.west < b.east && b.west < r.east && r.south < b.north && b.south < r.north,
  )
  return { status: touches ? 'SPANS' : 'NOT_COVERED' }
}

const boxOf = (ring: LonLat[]): Box => ({
  west: ring[0]![0],
  south: ring[0]![1],
  east: ring[1]![0],
  north: ring[2]![1],
})
const sameBox = (a: Box, b: Box) =>
  (['west', 'south', 'east', 'north'] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-6)

/** The square's UTM zone and its bounding box in metres (from the four corners, so a little larger than the rotated square). */
function utmOf(sq: Box): Pick<Place, 'epsg' | 'zone' | 'utm'> {
  const epsg = utmEpsgFor((sq.west + sq.east) / 2, (sq.south + sq.north) / 2)
  const xy = [sq.west, sq.east].flatMap((lon) => [sq.south, sq.north].map((lat) => toUtm(epsg, [lon, lat])))
  const es = xy.map((c) => c[0])
  const ns = xy.map((c) => c[1])
  return {
    epsg,
    zone: `${epsg % 100}N`,
    utm: { west: Math.min(...es), south: Math.min(...ns), east: Math.max(...es), north: Math.max(...ns) },
  }
}

type NamedSquare = { lon: number; lat: number; sideM: number } // the centre and side squareAround takes
function parseSquare(s: unknown, file: string): NamedSquare | null {
  if (s === undefined) return null
  const q = s as Partial<NamedSquare>
  if (!Number.isFinite(q.lon) || !Number.isFinite(q.lat) || q.sideM !== SIDE_M)
    throw new Error(`BAD_SQUARE:${file}`)
  return q as NamedSquare
}

/** The square a truth file names, null while the file or its `square` is not there yet. */
function truthSquare(id: string, dir = TRUTH_DIR): NamedSquare | null {
  const file = `${dir}/${id}.geojson`
  return existsSync(file)
    ? parseSquare((JSON.parse(readFileSync(file, 'utf8')) as { square?: unknown }).square, file)
    : null
}

/** A place of a look, or null while its square is still unknown (the truth file that names it is not there yet). */
function placeOf(s: Spec): Place | null {
  const ex = EXAMPLES[s.square ?? s.id]
  const aoi = ex?.aoi
  if (aoi && aoi.kind !== 'site') throw new Error(`NO_CASE:${s.id}`)
  const named = aoi ? null : truthSquare(s.id)
  if (!aoi && !named) return null
  const ring = aoi ? aoi.geometry.coordinates[0]! : squareAround(named!.lon, named!.lat, named!.sideM)
  const years = s.years ?? [Number(ex?.before?.slice(0, 4)), Number(ex?.after?.slice(0, 4))]
  if (!years.every(Number.isFinite)) throw new Error(`NO_CASE:${s.id}`)
  const sq = boxOf(ring)
  return {
    id: s.id,
    kind: s.kind,
    years: years as [number, number],
    stem: s.square ?? s.id,
    sq,
    ...utmOf(sq),
  }
}

// P22's rule: a square across two files is moved by whole 500 m steps. Every move of up to 2 km, the smallest first, west and south
// before east and north on a tie.
const STEPS = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((k) => k * 500)
const MOVES = STEPS.flatMap((de) => STEPS.map((dn): [number, number] => [de, dn])).sort(
  (a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]) || a[0] - b[0] || a[1] - b[1],
)

/** The same square moved by (de, dn) metres on its UTM grid. */
function shifted(p: Place, de: number, dn: number): Place {
  const [e, n] = toUtm(p.epsg, [(p.sq.west + p.sq.east) / 2, (p.sq.south + p.sq.north) / 2])
  const [lon, lat] = fromUtm(p.epsg, [e + de, n + dn])
  const sq = boxOf(squareAround(lon, lat, SIDE_M))
  return { ...p, sq, ...utmOf(sq) }
}

/** P22's rule, decided from the file index alone: the square itself if one file per year holds all of it, else the first square
 * moved by whole 500 m steps (the smallest move first) that one file per year holds; null if no move of up to 2 km does. */
function fit(p: Place, rows: Row[]): Fitted | null {
  for (const move of MOVES) {
    const place = move[0] || move[1] ? shifted(p, move[0], move[1]) : p
    if (place.years.every((y) => 'row' in findFile(rows, place, y))) return { place, move }
  }
  return null
}

// ---- windows: the pixels whose centres are inside the square ---------------------------------------------------------------
function isInside(t: readonly number[], p: Place, col: number, row: number): boolean {
  const [lon, lat] = fromUtm(p.epsg, [t[0]! * (col + 0.5) + t[3]!, t[5]! * (row + 0.5) + t[7]!])
  return lon >= p.sq.west && lon <= p.sq.east && lat >= p.sq.south && lat <= p.sq.north
}

/** The tightest pixel window holding every pixel of the file's grid whose centre is inside the square. */
function windowFor(t: readonly number[], p: Place): Pix {
  const lo = rowColFor(t, p.utm.west, p.utm.south)
  const hi = rowColFor(t, p.utm.east, p.utm.north)
  const [ra, rb] = [lo.row, hi.row].sort((x, y) => x - y) as [number, number]
  let c0 = Infinity
  let c1 = -Infinity
  let r0 = Infinity
  let r1 = -Infinity
  for (let row = ra - 1; row <= rb + 1; row++)
    for (let col = lo.col - 1; col <= hi.col + 1; col++)
      if (isInside(t, p, col, row)) {
        c0 = Math.min(c0, col)
        c1 = Math.max(c1, col)
        r0 = Math.min(r0, row)
        r1 = Math.max(r1, row)
      }
  if (c0 > c1) throw new Error(`EMPTY_WINDOW:${p.id}`)
  return { c0, r0, w: c1 - c0 + 1, h: r1 - r0 + 1 }
}

function insideMask(t: readonly number[], p: Place, win: Pix): Uint8Array {
  const m = new Uint8Array(win.w * win.h)
  for (let y = 0; y < win.h; y++)
    for (let x = 0; x < win.w; x++) m[y * win.w + x] = isInside(t, p, win.c0 + x, win.r0 + y) ? 1 : 0
  return m
}

// ---- reading and caching ---------------------------------------------------------------------------------------------------
const traffic = { reqs: 0, bytes: 0 }
const realFetch = globalThis.fetch
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  const res = await realFetch(...args)
  traffic.reqs++
  traffic.bytes += Number(res.headers.get('content-length') ?? 0)
  return res
}) as typeof fetch

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const bytesOf = (a: Int8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)

function loadCached(stem: string): Win | null {
  if (!existsSync(`${stem}.json`) || !existsSync(`${stem}.bin`)) return null
  const m = JSON.parse(readFileSync(`${stem}.json`, 'utf8')) as {
    url: string
    transform: number[]
    window: number[]
    sha256: string
    net: Net
  }
  const bin = readFileSync(`${stem}.bin`)
  if (sha256(bin) !== m.sha256) return null
  const data = new Int8Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength))
  const [c0, r0, w, h] = m.window
  if (data.length !== w * h * BANDS) return null
  return { url: m.url, transform: m.transform, c0, r0, w, h, data, net: m.net, cached: true }
}

function saveCached(stem: string, win: Win, year: number, rasterType: unknown): void {
  writeFileSync(`${stem}.bin`, bytesOf(win.data))
  const meta = {
    url: win.url,
    year,
    transform: win.transform,
    window: [win.c0, win.r0, win.w, win.h],
    shape: [win.h, win.w, BANDS],
    rasterType,
    sha256: sha256(bytesOf(win.data)),
    net: win.net,
    readAt: new Date().toISOString(),
  }
  writeFileSync(`${stem}.json`, JSON.stringify(meta, null, 2))
}

/** Throws unless this is the file the index and the plan describe: 64 signed bytes a pixel, 10 m, no rotation, the zone's UTM. */
function checkFile(im: GeoTIFFImage, t: number[], p: Place, row: Row, url: string): void {
  const keys = im.getGeoKeys() ?? {}
  const up = t[5]! > 0 // stored rows run north
  const ok =
    im.getSamplesPerPixel() === BANDS &&
    im.getSampleFormat() === 2 &&
    im.getBitsPerSample() === 8 &&
    t.length === 16 &&
    t[1] === 0 &&
    t[4] === 0 &&
    t[0] === 10 &&
    Math.abs(t[5]!) === 10 &&
    keys.ProjectedCSTypeGeoKey === p.epsg &&
    keys.GTRasterTypeGeoKey === 1 && // PixelIsArea: the transform's origin is a pixel's corner
    Math.abs(t[3]! - row.west) < 1 &&
    Math.abs(t[7]! - (up ? row.south : row.north)) < 1
  if (!ok) throw new Error(`BAD_FILE:${url}:${JSON.stringify({ t, keys })}`)
}

async function readWindow(p: Place, year: number, row: Row): Promise<Win> {
  const stem = `${CACHE}/${p.stem}-${year}`
  const hit = loadCached(stem)
  const same = (a: Pix, b: Pix) => a.c0 === b.c0 && a.r0 === b.r0 && a.w === b.w && a.h === b.h
  // A cached window counts only if it is this file's window of this square: a moved square, or another file, reads again.
  if (hit && hit.url === MIRROR + row.path && same(hit, windowFor(hit.transform, p))) return hit
  const url = MIRROR + row.path
  const start = performance.now()
  const before = { ...traffic }
  const im = await (await fromUrl(url, READ)).getImage(0)
  const t = Array.from((await im.getFileDirectory().loadValue('ModelTransformation')) ?? []) // a typed array at run time
  checkFile(im, t, p, row, url)
  const win = windowFor(t, p)
  if (win.c0 < 0 || win.r0 < 0 || win.c0 + win.w > im.getWidth() || win.r0 + win.h > im.getHeight())
    throw new Error(`WINDOW_OUTSIDE:${url}`)
  const raw = await im.readRasters({
    window: [win.c0, win.r0, win.c0 + win.w, win.r0 + win.h],
    interleave: true,
  })
  if (!(raw instanceof Int8Array)) throw new Error(`NOT_INT8:${url}`)
  const out: Win = {
    url,
    transform: t,
    ...win,
    data: raw,
    net: {
      reqs: traffic.reqs - before.reqs,
      bytes: traffic.bytes - before.bytes,
      seconds: (performance.now() - start) / 1000,
    },
    cached: false,
  }
  saveCached(stem, out, year, im.getGeoKeys()?.GTRasterTypeGeoKey)
  return out
}

async function look(p: Place, rows: Row[]): Promise<Looked> {
  const found = p.years.map((y) => findFile(rows, p, y))
  for (const f of found) if ('status' in f) return { place: p, ok: false, reason: f.status }
  const [fa, fb] = found as [{ row: Row }, { row: Row }]
  const a = await readWindow(p, p.years[0], fa.row)
  const b = await readWindow(p, p.years[1], fb.row)
  const same =
    JSON.stringify([a.transform, a.c0, a.r0, a.w, a.h]) ===
    JSON.stringify([b.transform, b.c0, b.r0, b.w, b.h])
  if (!same) return { place: p, ok: false, reason: 'GRID_MISMATCH' }
  const sim = similarity(a.data, b.data, a.w * a.h)
  const inside = insideMask(a.transform, p, a)
  const mapped = inside.map((v, i) => (v && !Number.isNaN(sim[i]!) ? 1 : 0))
  return {
    place: p,
    ok: true,
    wins: [a, b],
    cmp: { w: a.w, h: a.h, inside, sim, mapped, flip: a.transform[5]! > 0 },
  }
}

// ---- the drawn areas -------------------------------------------------------------------------------------------------------
function toRing(r: unknown, file: string): Ring {
  if (!Array.isArray(r) || r.length < 4) throw new Error(`BAD_RING:${file}`)
  return r.map((q: unknown) => {
    if (!Array.isArray(q) || !Number.isFinite(q[0]) || !Number.isFinite(q[1]))
      throw new Error(`BAD_POSITION:${file}`)
    return [q[0], q[1]] as XY
  })
}

/** The truth file of a place, or null when there is none yet. Checks the contract's fields that this look relies on. */
function readTruth(p: Place): Truth | null {
  const file = `${TRUTH_DIR}/${p.id}.geojson`
  if (!existsSync(file)) return null
  const j = JSON.parse(readFileSync(file, 'utf8')) as {
    type?: string
    case?: string
    years?: number[]
    status?: string
    square?: unknown
    features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }>
  }
  if (j.type !== 'FeatureCollection' || j.case !== p.id || !Array.isArray(j.features))
    throw new Error(`BAD_TRUTH:${file}`)
  if (JSON.stringify(j.years) !== JSON.stringify(p.years))
    throw new Error(`TRUTH_YEARS:${file}:${JSON.stringify(j.years)}`)
  const polygons = j.features.flatMap((f) => {
    const g = f.geometry
    if (g?.type === 'Polygon') return [(g.coordinates as unknown[]).map((r) => toRing(r, file))]
    if (g?.type === 'MultiPolygon')
      return (g.coordinates as unknown[][]).map((poly) => poly.map((r) => toRing(r, file)))
    throw new Error(`BAD_GEOMETRY:${file}`)
  })
  const named = parseSquare(j.square, file)
  return {
    status: String(j.status),
    polygons,
    square: named ? boxOf(squareAround(named.lon, named.lat, named.sideM)) : undefined,
  }
}

/** Truth pixels of the window: a pixel is drawn when its centre is inside a drawn polygon (projected to the file's zone). */
function truthMask(truth: Truth | null, p: Place, win: Win): Uint8Array {
  const m = new Uint8Array(win.w * win.h)
  const t = win.transform
  for (const poly of truth?.polygons ?? []) {
    const rings = poly.map((ring) =>
      ring.map((q) => {
        const [e, n] = toUtm(p.epsg, q)
        return [(e - t[3]!) / t[0]! - win.c0, (n - t[7]!) / t[5]! - win.r0] as XY
      }),
    )
    fillRings(rings, win.w, win.h, m)
  }
  return m
}

// ---- output ----------------------------------------------------------------------------------------------------------------
const fix = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a')
const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : 'n/a')

function summarise(c: Compared) {
  const v = c.sim.filter((_, i) => c.mapped[i] === 1).sort()
  const at = (q: number) => v[Math.floor((v.length - 1) * q)] ?? NaN
  const noData = c.sim.reduce((n, s, i) => n + (c.inside[i] && Number.isNaN(s) ? 1 : 0), 0)
  return {
    mapped: v.length,
    noData,
    q: [0, 0.25, 0.5, 0.75, 1].map(at),
    below: CUTS.map((cut) => v.filter((s) => s < cut).length / v.length),
  }
}

function printWindows(looked: Looked[]): void {
  console.log('\n## Windows read\n')
  console.log('| case | year | file | window (col, row, w x h) | requests | MB | seconds | now from |')
  console.log('|---|---|---|---|---|---|---|---|')
  for (const l of looked) {
    if (!l.ok) console.log(`| ${l.place.id} | | ${l.reason} | | | | | |`)
    else
      l.wins.forEach((w, i) => {
        const win = `${w.c0}, ${w.r0}, ${w.w} x ${w.h}`
        console.log(
          `| ${l.place.id} | ${l.place.years[i]} | ${w.url.slice(MIRROR.length)} | ${win} | ${w.net.reqs} | ${fix(w.net.bytes / 1e6, 1)} | ${fix(w.net.seconds, 1)} | ${w.cached ? 'cache' : 'network'} |`,
        )
      })
  }
}

function printSimilarity(looked: Looked[]): void {
  console.log('\n## Similarity of the two years on mapped pixels (no truth needed)\n')
  console.log(
    `| case | mapped px (ha) | no-data px | min | q1 | median | q3 | max | ${CUTS.map((c) => `below ${c}`).join(' | ')} |`,
  )
  console.log(`|---|---|---|---|---|---|---|---|${CUTS.map(() => '---').join('|')}|`)
  for (const l of looked) {
    if (!l.ok) continue
    const s = summarise(l.cmp)
    const cells = [...s.q.map((x) => fix(x)), ...s.below.map(pct)].join(' | ')
    console.log(`| ${l.place.id} | ${s.mapped} (${fix(s.mapped * HA_PER_PX, 1)}) | ${s.noData} | ${cells} |`)
  }
}

/** One PNG per place, to look at: similarity in grey (white = same), the drawn outline in yellow, the patches tinted red. */
async function writePng(file: string, c: Compared, patch: Uint8Array, truth: Uint8Array): Promise<void> {
  const S = 4 // picture pixels a data pixel is drawn as
  const T = 2 // outline thickness in picture pixels
  const W = c.w * S
  const H = c.h * S
  const img = Buffer.alloc(W * H * 3)
  // true where this picture pixel lies on the outer edge of a mask pixel whose neighbour on that side is not in the mask
  const edge = (m: Uint8Array, x: number, y: number, X: number, Y: number): boolean =>
    m[y * c.w + x] === 1 &&
    ((X % S < T && (x === 0 || !m[y * c.w + x - 1])) ||
      (X % S >= S - T && (x === c.w - 1 || !m[y * c.w + x + 1])) ||
      (Y % S < T && (y === 0 || !m[(y - 1) * c.w + x])) ||
      (Y % S >= S - T && (y === c.h - 1 || !m[(y + 1) * c.w + x])))
  for (let Y = 0; Y < H; Y++)
    for (let X = 0; X < W; X++) {
      const Yb = c.flip ? H - 1 - Y : Y
      const x = Math.floor(X / S)
      const y = Math.floor(Yb / S)
      const i = y * c.w + x
      const s = c.sim[i]!
      const g = Math.round(255 * Math.min(1, Math.max(0, s)))
      let rgb = !c.inside[i] ? [24, 24, 24] : Number.isNaN(s) ? [30, 30, 120] : [g, g, g]
      if (patch[i]) rgb = rgb.map((v, k) => Math.round(v * 0.55 + [255, 40, 40][k]! * 0.45))
      if (edge(truth, x, y, X, Yb)) rgb = [255, 215, 0]
      img.set(rgb, (Y * W + X) * 3)
    }
  await sharp(img, { raw: { width: W, height: H, channels: 3 } })
    .png()
    .toFile(file)
}

type Ready = Extract<Looked, { ok: true }>

type Scored = { place: Place; truth: Truth; rows: Tally[] } // rows: one per cut

function printCase({ place, truth, rows }: Scored): void {
  const quiet = place.kind === 'quiet'
  const ha = (px: number) => fix(px * HA_PER_PX, 1)
  const [first] = rows as [Tally]
  console.log(
    `\n### ${place.id} (${quiet ? 'quiet' : 'known change'}; truth ${truth.status}; drawn ${ha(first.truth)} ha of ${ha(first.mapped)} ha mapped)\n`,
  )
  if (!quiet && first.truth === 0)
    console.log('WARNING: a known-change place with no drawn area cannot pass.\n')
  const head = quiet
    ? ['patch share of mapped', 'patch ha', 'bar (at most 10%)']
    : ['overlap', 'precision', 'recall', 'patch ha', 'drawn ha', 'bar (at least 0.30)']
  console.log(`| cut | ${head.join(' | ')} |\n|${'---|'.repeat(head.length + 1)}`)
  rows.forEach((t, k) => {
    const cells = quiet
      ? [pct(t.patch / t.mapped), ha(t.patch)]
      : [fix(t.inter / union(t)), fix(t.inter / t.patch), fix(t.inter / t.truth), ha(t.patch), ha(t.truth)]
    console.log(
      `| ${CUTS[k]} | ${[...cells, (quiet ? quietBar(t) : changeBar(t)) ? 'ok' : 'no'].join(' | ')} |`,
    )
  })
}

const WORDS: Record<number, string> = { 3: 'three', 5: 'five' } // how many bars a look holds: P21 has three, P22 five

/** The verdict as P21 and P22 state it (one cut must hold every bar); returns the index of the cut whose lower known-change overlap
 * is highest (for the pictures). */
function verdict(scored: Scored[], draft: boolean): number {
  const holds = (k: number) =>
    scored.every((s) => (s.place.kind === 'quiet' ? quietBar(s.rows[k]!) : changeBar(s.rows[k]!)))
  const passing = CUTS.filter((_, k) => holds(k))
  console.log(`\n## Verdict${draft ? ' - PROVISIONAL (drafts)' : ''}\n`)
  console.log(
    passing.length
      ? `PASS at cut ${passing.join(', ')}: every bar holds at the same cut.`
      : `STOP: no one cut holds all ${WORDS[scored.length] ?? scored.length} bars.`,
  )
  const lowest = (k: number) =>
    Math.min(
      ...scored.filter((s) => s.place.kind === 'change').map((s) => s.rows[k]!.inter / union(s.rows[k]!)),
    )
  const best = CUTS.reduce((b, _, k) => (lowest(k) > lowest(b) ? k : b), 0)
  console.log(
    `best cut for the pictures: ${CUTS[best]} (lower overlap of the two known-change places: ${fix(lowest(best))})`,
  )
  return best
}

/** Scores every place at every cut, prints the tables and the verdict; returns the best cut's index (for the pictures). */
function score(ready: Ready[], truths: Truth[], masks: Uint8Array[]): number {
  const scored: Scored[] = ready.map((r, i) => ({
    place: r.place,
    truth: truths[i]!,
    rows: CUTS.map((cut) => tally(patchesAt(r.cmp, cut), masks[i]!, r.cmp.mapped)),
  }))
  const draft = truths.some((t) => t.status !== 'fixed')
  console.log(`\n## Score${draft ? ' - PROVISIONAL (drafts)' : ''}`)
  scored.forEach(printCase)
  return verdict(scored, draft)
}

// ---- self-test: runs before anything else ---------------------------------------------------------------------------------
function selfTest(): void {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4
  assert.ok(Number.isNaN(dequant(-128)) && dequant(0) === 0)
  assert.ok(near(dequant(127), 0.99216) && near(dequant(-64), -0.25196))
  const up = [10, 0, 0, 254240, 0, 10, 0, 2048000, 0, 0, 0, 0, 0, 0, 0, 1] // the airport file: rows run north
  const down = [10, 0, 0, 254240, 0, -10, 0, 2129920, 0, 0, 0, 0, 0, 0, 0, 1] // the same ground, rows run south
  assert.deepEqual(rowColFor(up, 296932, 2101022), { row: 5302, col: 4269 })
  assert.deepEqual(rowColFor(down, 296932, 2101022), { row: 2889, col: 4269 })
  // overlap of two small known masks (4 x 4): a patch on the top two rows, a drawn area on the left two columns
  const grid = (s: string) => Uint8Array.from(s.replaceAll(' ', ''), Number)
  const patch = grid('1111 1111 0000 0000')
  const drawn = grid('1100 1100 1100 1100')
  const all = grid('1111 1111 1111 1111')
  const most = grid('0111 1111 1111 1111')
  assert.deepEqual(tally(patch, drawn, all), { patch: 8, inter: 4, truth: 8, mapped: 16 }) // 4 / 12
  assert.deepEqual(tally(patch, drawn, most), { patch: 7, inter: 3, truth: 7, mapped: 15 }) // 3 / 11
  assert.ok(changeBar({ patch: 5, inter: 3, truth: 8, mapped: 99 })) // exactly 0.30
  assert.ok(!changeBar({ patch: 5, inter: 2, truth: 7, mapped: 99 })) // 0.20
  assert.ok(quietBar({ patch: 10, inter: 0, truth: 0, mapped: 100 })) // exactly 10%
  assert.ok(!quietBar({ patch: 11, inter: 0, truth: 0, mapped: 100 }))
  // the patch rule on a 20 x 20 grid: rectangles given as x, y, width, height
  const kept = (...r: number[]) => {
    const flags = new Uint8Array(400)
    for (let k = 0; k < r.length; k += 4)
      for (let j = r[k + 1]!; j < r[k + 1]! + r[k + 3]!; j++)
        for (let i = r[k]!; i < r[k]! + r[k + 2]!; i++) flags[j * 20 + i] = 1
    const { patches, pixels } = keptPatches(flags, 20, 20, BLOCK, MIN_PATCH)
    return [patches, pixels]
  }
  assert.deepEqual(kept(5, 5, 1, 1), [0, 0]) // a lone pixel is not kept
  assert.deepEqual(kept(5, 5, 6, 6), [1, 36]) // a 6 x 6 block is
  assert.deepEqual(kept(5, 5, 5, 5), [0, 0]) // 25 pixels: under 30
  assert.deepEqual(kept(5, 5, 6, 5), [1, 30]) // exactly 30
  assert.deepEqual(kept(0, 9, 20, 1), [0, 0]) // a thin line, however long
  assert.deepEqual(kept(0, 0, 4, 4, 4, 4, 4, 4), [1, 32]) // two 4 x 4 blocks meeting at a corner: 8-connected
  assert.deepEqual(kept(0, 0, 6, 6, 10, 10, 6, 6), [2, 72])
  // polygon fill in pixel units: a 3 x 2 box, and a 6 x 6 box with a 2 x 2 hole
  const box = (x0: number, y0: number, x1: number, y1: number): Ring =>
    [x0, x1, x1, x0, x0].map((x, i): XY => [x, [y0, y0, y1, y1, y0][i]!])
  const sum = (m: Uint8Array) => m.reduce((a, b) => a + b, 0)
  const filled = new Uint8Array(30)
  fillRings([box(1, 1, 4, 3)], 6, 5, filled)
  const holed = new Uint8Array(36)
  fillRings([box(0, 0, 6, 6), box(2, 2, 4, 4)], 6, 6, holed)
  assert.deepEqual([sum(filled), sum(holed)], [6, 32])
  // an index line
  const tail = '2018/43N/abc-0000008192-0000008192.tiff'
  const line = `"POLYGON((72 18,73 18,73 19,72 19,72 18))",EPSG:32643,${INDEX_PREFIX}${tail},2018,43N,254240,2048000,336160,2129920,72,18,73,19`
  const row = {
    year: 2018,
    zone: '43N',
    path: tail,
    west: 254240,
    south: 2048000,
    east: 336160,
    north: 2129920,
  }
  assert.deepEqual(parseIndexLine(line, new Set(['43N']), new Set([2018])), row)
  assert.equal(parseIndexLine(line, new Set(['44N']), new Set([2018])), null)
  assert.equal(parseIndexLine('WKT,crs,path,year', new Set(['43N']), new Set([2018])), null)
  // a cache record survives the disk: window, transform (an array of 16), hash and cost
  const dir = mkdtempSync(`${tmpdir()}/aef-look-`)
  const data = Int8Array.from({ length: 128 }, (_, i) => i - 64)
  const win: Win = {
    url: 'u',
    transform: up,
    c0: 3,
    r0: 4,
    w: 2,
    h: 1,
    data,
    net: { reqs: 1, bytes: 2, seconds: 3 },
    cached: false,
  }
  saveCached(`${dir}/t`, win, 2018, 1)
  assert.deepEqual(loadCached(`${dir}/t`), { ...win, cached: true })
  rmSync(dir, { recursive: true })
  // P22 (look 2): its places, the index cache's coverage, a square named by a truth file, and the 500 m rule
  assert.deepEqual([LOOK2.length, LOOK2.filter((s) => s.fresh).length], [5, 3])
  const two = placeOf(LOOK2[0]!)!
  assert.deepEqual([two.years, two.stem], [[2017, 2025], 'navi-mumbai-airport'])
  assert.ok(covers('43N,44N|2017,2018,2019,2025', ['43N'], [2018, 2025]))
  assert.ok(!covers('43N,44N|2018,2025', ['43N'], [2017]))
  const here = mkdtempSync(`${tmpdir()}/aef-truth-`)
  assert.equal(truthSquare('x', here), null) // no truth file yet
  writeFileSync(`${here}/x.geojson`, '{"features":[]}')
  assert.equal(truthSquare('x', here), null) // a file that does not name its square yet
  writeFileSync(`${here}/x.geojson`, '{"square":{"lon":75.1,"lat":30.8,"sideM":2000}}')
  assert.deepEqual(truthSquare('x', here), { lon: 75.1, lat: 30.8, sideM: 2000 })
  rmSync(here, { recursive: true })
  const u = two.utm
  const base = { zone: '43N', path: 'f.tiff', west: u.west - 5000, south: u.south - 5000 }
  const files = (east: number, north = u.north + 5000): Row[] =>
    [2017, 2025].map((year) => ({ ...base, year, east, north }))
  assert.deepEqual(fit(two, files(u.east + 5000))?.move, [0, 0]) // inside one file each year: no move
  assert.deepEqual(fit(two, files(u.east - 300))?.move, [-500, 0]) // 300 m over the east edge: one step west
  assert.deepEqual(fit(two, files(u.east - 600))?.move, [-1000, 0]) // 600 m over: two steps
  assert.deepEqual(fit(two, files(u.east - 300, u.north - 300))?.move, [-500, -500]) // over a corner
  assert.equal(fit(two, []), null) // no file there
}

/** After the tables: the scoring (or the line saying why not) and one picture per place, named `prefix` + the place's id. */
async function finish(
  looked: Looked[],
  truths: Drawn,
  notScored: string | null,
  prefix: string,
): Promise<void> {
  const masks = looked.map((l, i) => (l.ok ? truthMask(truths[i], l.place, l.wins[0]) : null))
  let cut = 0.5 // the provisional cut for the pictures until there is a verdict
  if (notScored) console.log(notScored)
  else cut = CUTS[score(looked as Ready[], truths as Truth[], masks as Uint8Array[])]!
  for (const [i, l] of looked.entries())
    if (l.ok) await writePng(`${CACHE}/${prefix}${l.place.id}.png`, l.cmp, patchesAt(l.cmp, cut), masks[i]!)
}

/** What the file index says of a spec's square, in plain words (the row of the squares table). */
function squareResult(s: Spec, p: Place | null, f: Fitted | null): string {
  if (!p) return 'no truth file naming its square yet: not read'
  if (!s.fresh) return 'carried from P21: its windows and truth are unchanged'
  if (!f) return 'NOT PLACED: no square of this size inside one file each year within 2 km: not read'
  return f.move[0] || f.move[1]
    ? `SPANS two files: moved ${f.move[0]} m east, ${f.move[1]} m north`
    : 'inside one file each year'
}

/** Why a place cannot be scored yet (an empty list: it can): its window, its truth file, its status, or the square it was drawn on. */
function whyNot(l: Looked, t: Truth | null): string[] {
  const id = l.place.id
  if (!l.ok) return [`${id}: ${l.reason}`]
  if (!t) return [`${id}: no truth file`]
  if (t.status !== 'fixed') return [`${id}: truth ${t.status}`]
  return t.square && !sameBox(t.square, l.place.sq)
    ? [`${id}: drawn on another square than the one read`]
    : []
}

/** P22: the squares against the file index, the windows, and a verdict only once all five truth files are fixed. */
async function runLook2(): Promise<void> {
  const rows = await indexRows(['43N', '44N'], [2017, 2018, 2019, 2025])
  const placed: Place[] = []
  const waiting: string[] = []
  const table: string[] = []
  for (const s of LOOK2) {
    const p = placeOf(s)
    const f: Fitted | null = p && (s.fresh ? fit(p, rows) : { place: p, move: [0, 0] })
    const result = squareResult(s, p, f)
    const sq = f?.place.sq
    const centre = sq
      ? `${((sq.west + sq.east) / 2).toFixed(5)}, ${((sq.south + sq.north) / 2).toFixed(5)}`
      : ''
    table.push(
      `| ${s.id} | ${centre} | ${f?.place.zone ?? ''} | ${(p?.years ?? s.years ?? []).join(', ')} | ${result} |`,
    )
    if (f) placed.push(f.place)
    else waiting.push(`${s.id}: ${result}`)
  }
  console.log('\n## Squares against the file index (P22)\n')
  console.log(
    ['| case | centre (lon, lat) | zone | years | result |', '|---|---|---|---|---|', ...table].join('\n'),
  )
  const looked: Looked[] = []
  for (const p of placed) looked.push(await look(p, rows))
  printWindows(looked)
  printSimilarity(looked)
  const truths = looked.map((l) => readTruth(l.place))
  waiting.push(...looked.flatMap((l, i) => whyNot(l, truths[i])))
  const notScored = waiting.length ? `\nPROVISIONAL: not scored (${waiting.join('; ')}).` : null
  await finish(looked, truths, notScored, 'look2-')
}

async function main(): Promise<void> {
  selfTest()
  if (process.argv.includes('--self-test')) {
    console.log('self-test: ok')
    return
  }
  mkdirSync(CACHE, { recursive: true })
  const at = process.argv.indexOf('--look')
  if (at >= 0 && process.argv[at + 1] !== '2')
    throw new Error('USAGE: --look 2 (without the flag: the first look, P21)')
  if (at >= 0) return runLook2()
  const places = PLACES.map((s) => placeOf(s)!)
  const rows = await indexRows(
    [...new Set(places.map((p) => p.zone))],
    [...new Set(places.flatMap((p) => p.years))],
  )
  const looked: Looked[] = []
  for (const p of places) looked.push(await look(p, rows))
  printWindows(looked)
  printSimilarity(looked)
  const truths = looked.map((l) => readTruth(l.place))
  const missing = looked.filter((l, i) => !l.ok || !truths[i]).map((l) => l.place.id)
  const notScored = missing.length
    ? `\nNot scored: no window or no truth file yet for ${missing.join(', ')}.`
    : null
  await finish(looked, truths, notScored, '')
}

await main()
