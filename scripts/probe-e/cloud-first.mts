// P24 (docs/ops/probes.md): cloud-first tile reads, stage A (bytes only). Would reading the scene classification layer (SCL) first, then
// skipping every full-resolution true-colour (TCI, the `visual` asset) tile whose part of the square holds no clear SCL pixel, cut the
// bytes of the evidence read? The places, scenes, rule and bars are fixed in P24 before any run; this script only measures them.
//
//   1. Per worked example (src/data/examples.ts, its own square): the Earth Search v1 items that intersect the square, 2024-01-01 to
//      2025-12-31, oldest first, a page at a time. Each one's SCL is read over the window runQuality reads; the first two whose share of
//      not-clear cells (no-data and the part outside the scene included) is 20% to 80% are the place's scenes.
//   2. Of each scene only the TCI level-0 tile index (TileByteCounts) is read, never a tile. today = the bytes of the tiles the window
//      runFrame reads touches; skippable = those of them whose part of the square (the rasterizeAoi mask at runQuality's sub-sampling)
//      holds no clear SCL pixel, split into (a) the part is cloudy or no-data and (b) the part is empty: the padded window touches the
//      tile, the square does not reach it. TCI tile (i, j) and SCL tile (i, j) are the same ground; every scene's headers must say so.
//   3. The same scenes again on a 3 km square around each example's centre (reported, not a bar).
//
// Run in the VM: npx tsx scripts/probe-e/cloud-first.mts [--self-test]. The self-test (no network) always runs first. Only OUT is
// written: results.json, run.log, summary.md and cache/ (STAC pages, file headers, SCL windows), so a rerun downloads nothing.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fromUrl, type BlockedSourceOptions, type GeoTIFFImage, type RemoteSourceOptions } from 'geotiff'
import { config } from '../../src/config.ts'
import { EXAMPLES } from '../../src/data/examples.ts'
import { levelInfoFor, type Cog } from '../../src/evidence/cog.ts'
import { aoiPixelWindow, aoiPointsUtm } from '../../src/evidence/frame.ts'
import { countMask, rasterizeAoi } from '../../src/evidence/mask.ts'
import { isClearClass, sclStats } from '../../src/evidence/scl.ts'
import type { AoiGeometry, LevelInfo, LonLat, Window } from '../../src/evidence/types.ts'
import { fromUtm } from '../../src/evidence/utm.ts'
import { toAoiGeometry } from '../../src/geo/aoi.ts'
import { squareAround } from '../../src/geo/square.ts'
import { parseItem } from '../../src/stac/parse.ts'
import type { S2Item } from '../../src/stac/types.ts'

const OUT = '.superpowers/sdd/2026-11-03-grahsaboot-next-phase-public/p24'
const CACHE = `${OUT}/cache`
const DATES = '2024-01-01T00:00:00Z/2025-12-31T23:59:59Z'
const PER_PLACE = 2
const BARS = { pass: 0.3, fail: 0.15 } // saving >= pass: PASS; under fail: FAIL; between: WEAK
const KM3 = 3000
// Earth Search v1 ignores `fields` for assets (about 19 KB an item whatever is asked), so a page is small and the next is asked for
// only when the scenes so far do not make two.
const PAGE = 10
const SUB = 2 // src/workers/imagery-core.ts: sub-cells a side per SCL pixel in runQuality's mask (not exported there)
const PAD = 2 // src/workers/imagery-core.ts: the pad runQuality and runFrame both pass to aoiPixelWindow (a literal there)
// src/stac/search.ts FIELDS (not exported there): the part parseItem reads.
const FIELDS = [
  'id',
  'collection',
  'geometry',
  'properties.datetime',
  'properties.proj:epsg',
  'properties.proj:code',
  'assets.visual',
  'assets.scl',
]
// src/evidence/cog.ts READ (not exported there): the app's own block size, so the header reads cost what the app's do.
const READ: RemoteSourceOptions & BlockedSourceOptions = {
  allowFullFile: false,
  blockSize: 16384,
  cacheSize: 512,
}

// ---- what a file's first IFD says -------------------------------------------------------------------------------------------
/** counts: TileByteCounts, read for the TCI only. */
interface Hdr {
  w: number
  h: number
  tileW: number
  tileH: number
  spp: number
  bps: number
  comp: number
  planar: number
  counts?: number[]
}
/** A file's level 0: its header and where it sits (levelInfoFor, as the app computes it). */
interface Level {
  hdr: Hdr
  lvl: LevelInfo
}
interface Tile {
  tx: number
  ty: number
  bytes: number
  cells: number // cells of the square in the tile
  clear: number // of them, in a clear class
  kind: 'keep' | 'cloud' | 'empty' // some clear cell | cells, none clear: skippable (a) | no cell: skippable (b)
}

const sig = (h: Hdr) =>
  `${h.w}x${h.h} tiles ${h.tileW}x${h.tileH} ${h.spp}x${h.bps}-bit compression ${h.comp} planar ${h.planar}`
// levelInfoFor reads `sizes` and nothing else of a Cog.
const cogOf = (h: Hdr) => ({ sizes: [{ width: h.w, height: h.h }] }) as Cog

async function headerOf(im: GeoTIFFImage, counts: boolean): Promise<Hdr> {
  // The tile index math below (one tile = one block of every sample) is for tiled, pixel-interleaved files.
  if (!im.isTiled || im.planarConfiguration !== 1) throw new Error('NOT_TILED_INTERLEAVED')
  const fd = im.getFileDirectory()
  const raw = counts
    ? ((await fd.loadValue('TileByteCounts')) as unknown as ArrayLike<number | bigint>)
    : null
  return {
    w: im.getWidth(),
    h: im.getHeight(),
    tileW: im.getTileWidth(),
    tileH: im.getTileHeight(),
    spp: im.getSamplesPerPixel(),
    bps: im.getBitsPerSample(),
    comp: Number(fd.getValue('Compression')),
    planar: im.planarConfiguration,
    ...(raw ? { counts: Array.from(raw, Number) } : {}),
  }
}

/** Throws unless TCI tile (i, j) and SCL tile (i, j) are the same ground: same origin, same tile footprint in metres, same tile grid. */
function assertAligned(id: string, scl: Level, tci: Level): void {
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
  const [s, t] = [scl.hdr, tci.hdr]
  const ok =
    same(scl.lvl.originX, tci.lvl.originX) &&
    same(scl.lvl.originY, tci.lvl.originY) &&
    same(t.tileW * tci.lvl.resX, s.tileW * scl.lvl.resX) &&
    same(t.tileH * tci.lvl.resY, s.tileH * scl.lvl.resY) &&
    Math.ceil(t.w / t.tileW) === Math.ceil(s.w / s.tileW) &&
    Math.ceil(t.h / t.tileH) === Math.ceil(s.h / s.tileH)
  if (ok) return
  const shape = ({ hdr, lvl }: Level) => ({
    origin: [lvl.originX, lvl.originY],
    res: [lvl.resX, lvl.resY],
    tile: [hdr.tileW, hdr.tileH],
    size: [hdr.w, hdr.h],
  })
  throw new Error(`TILES_NOT_ALIGNED:${id}:${JSON.stringify({ scl: shape(scl), tci: shape(tci) })}`)
}

// ---- the rule: SCL side, then TCI side --------------------------------------------------------------------------------------
interface Part {
  cells: number
  clear: number
}
interface Look {
  win: Window | null // the clamped window read; null: nothing of the scene is in view
  total: number // cells of the square, the part outside the scene included
  clear: number // of them, in a clear class
  noData: number // of them, no-data (class 0) or outside the scene
  parts: Map<number, Part> // by level-0 tile (row * tiles a row + column): the square's cells inside the scene
}

/** A scene counts when the share of not-clear cells is 20% to 80%, both ends in (whole numbers: no float at the edge). */
const inBand = (total: number, clear: number) =>
  total > 0 && 5 * (total - clear) >= total && 5 * (total - clear) <= 4 * total

/** runQuality's read of the square (same window, same mask) and what its SCL says of each level-0 tile's part of the square. */
async function lookAt(
  aoi: AoiGeometry,
  epsg: number,
  scl: Level,
  read: (win: Window) => Promise<Uint8Array>,
): Promise<Look> {
  const win = aoiPixelWindow(aoiPointsUtm(aoi, epsg), scl.lvl, PAD)
  if (!win) return { win: null, total: 0, clear: 0, noData: 0, parts: new Map() }
  const [x0, y0, x1, y1] = win.clamped
  const [w, h] = [x1 - x0, y1 - y0]
  const classes = await read(win.clamped)
  assert.equal(classes.length, w * h, 'SCL_WINDOW_SIZE')
  const mask = rasterizeAoi(aoi, epsg, win.clamped, scl.lvl, SUB)
  const inside = countMask(mask)
  const total = countMask(rasterizeAoi(aoi, epsg, win.full, scl.lvl, SUB))
  assert.ok(total > 0, 'EMPTY_SQUARE')
  const nx = Math.ceil(scl.hdr.w / scl.hdr.tileW)
  const parts = new Map<number, Part>()
  let [clear, zero] = [0, 0]
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      let cells = 0
      for (let sy = 0; sy < SUB; sy++)
        for (let sx = 0; sx < SUB; sx++) cells += mask[(r * SUB + sy) * w * SUB + c * SUB + sx]!
      if (!cells) continue
      const cls = classes[r * w + c]!
      const key = Math.floor((y0 + r) / scl.hdr.tileH) * nx + Math.floor((x0 + c) / scl.hdr.tileW)
      const before = parts.get(key) ?? { cells: 0, clear: 0 }
      const isClear = isClearClass(cls)
      parts.set(key, { cells: before.cells + cells, clear: before.clear + (isClear ? cells : 0) })
      if (isClear) clear += cells
      if (cls === 0) zero += cells
    }
  const noData = zero + (total - inside)
  // The app's own count over the same window and mask must agree with this loop's.
  const ref = sclStats(classes, w, h, mask, SUB, Math.max(0, total - inside))
  assert.ok(
    Math.abs(ref.clearFraction - clear / total) < 1e-9 &&
      Math.abs(ref.nodataFraction - noData / total) < 1e-9,
    'SCL_STATS_DIFFER',
  )
  return { win: win.clamped, total, clear, noData, parts }
}

/** Every level-0 TCI tile the window runFrame reads touches (geotiff's own tile loop), with its bytes and its part of the square. */
function tilesFor(
  aoi: AoiGeometry,
  epsg: number,
  look: Look,
  scl: Level,
  tci: Level,
): { win: Window | null; tiles: Tile[] } {
  const counts = tci.hdr.counts
  if (!counts) throw new Error('NO_TILE_INDEX')
  const win = aoiPixelWindow(aoiPointsUtm(aoi, epsg), tci.lvl, PAD)
  if (!win) return { win: null, tiles: [] }
  const [x0, y0, x1, y1] = win.clamped
  const { w, h, tileW, tileH } = tci.hdr
  const [nx, ny] = [Math.ceil(w / tileW), Math.ceil(h / tileH)]
  assert.equal(nx, Math.ceil(scl.hdr.w / scl.hdr.tileW), 'TILE_GRID')
  const tiles: Tile[] = []
  for (let ty = Math.floor(y0 / tileH); ty < Math.min(Math.ceil(y1 / tileH), ny); ty++)
    for (let tx = Math.floor(x0 / tileW); tx < Math.min(Math.ceil(x1 / tileW), nx); tx++) {
      const { cells, clear } = look.parts.get(ty * nx + tx) ?? { cells: 0, clear: 0 }
      const bytes = counts[ty * nx + tx]!
      assert.ok(Number.isFinite(bytes), `TILE_BYTES:${tx},${ty}`)
      tiles.push({ tx, ty, bytes, cells, clear, kind: !cells ? 'empty' : clear ? 'keep' : 'cloud' })
    }
  const touched = new Set(tiles.map((t) => t.ty * nx + t.tx))
  for (const key of look.parts.keys()) assert.ok(touched.has(key), `CELLS_OUTSIDE_WINDOW:${key}`)
  return { win: win.clamped, tiles }
}

// ---- records and numbers ----------------------------------------------------------------------------------------------------
type Sum = { tiles: number; bytes: number } // tiles: those with bytes, the ones that cost a request
interface Rec {
  place: string
  square: 'own' | 'km3'
  item: string
  date: string
  epsg: number
  notClear: number
  noData: number // of the cells, the share that is no-data or off the scene (part of notClear)
  files: { scl: string; tci: string }
  windows: { scl: Window | null; tci: Window | null }
  tiles: Tile[]
  today: Sum
  cloud: Sum // skippable (a): the part is cloudy or no-data
  empty: Sum // skippable (b): the square does not reach the tile
  skip: Sum
  saving: number
}
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)
const sumOf = (ts: Tile[]): Sum => ({
  tiles: ts.filter((t) => t.bytes > 0).length,
  bytes: sum(ts.map((t) => t.bytes)),
})
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const verdict = (saving: number) => (saving >= BARS.pass ? 'PASS' : saving < BARS.fail ? 'FAIL' : 'WEAK')

function recOf(
  place: string,
  square: Rec['square'],
  item: Pick<S2Item, 'id' | 'date' | 'epsg'>,
  look: Look,
  t: { win: Window | null; tiles: Tile[] },
  files: Rec['files'],
): Rec {
  const today = sumOf(t.tiles)
  assert.ok(today.bytes > 0, `NO_TCI_BYTES:${item.id}`)
  const cloud = sumOf(t.tiles.filter((x) => x.kind === 'cloud'))
  const empty = sumOf(t.tiles.filter((x) => x.kind === 'empty'))
  const skip = { tiles: cloud.tiles + empty.tiles, bytes: cloud.bytes + empty.bytes }
  return {
    place,
    square,
    item: item.id,
    date: item.date,
    epsg: item.epsg,
    notClear: 1 - look.clear / look.total,
    noData: look.noData / look.total,
    files,
    windows: { scl: look.win, tci: t.win },
    tiles: t.tiles,
    today,
    cloud,
    empty,
    skip,
    saving: skip.bytes / today.bytes,
  }
}

function statsOf(rs: Rec[]) {
  const today = sum(rs.map((r) => r.today.bytes))
  const skip = sum(rs.map((r) => r.skip.bytes))
  const cloud = sum(rs.map((r) => r.cloud.bytes))
  return {
    scenes: rs.length,
    todayBytes: today,
    skipBytes: skip,
    cloudBytes: cloud,
    emptyBytes: skip - cloud,
    saving: skip / today,
    savingCloudOnly: cloud / today,
    savingEmptyOnly: (skip - cloud) / today,
    medianSaving: median(rs.map((r) => r.saving)),
    withAnySaving: rs.filter((r) => r.skip.bytes > 0).length,
  }
}

// ---- the network, counted and cached ---------------------------------------------------------------------------------------
const traffic = { reqs: 0, bytes: 0, unsized: 0 } // bytes: Content-Length of every answer (an answer without one counts as `unsized`)
const realFetch = globalThis.fetch
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  const res = await realFetch(...args)
  const n = res.headers.get('content-length')
  traffic.reqs++
  if (n === null) traffic.unsized++
  else traffic.bytes += Number(n)
  return res
}) as typeof fetch

const built = { reqs: 0, bytes: 0 } // what the cache entries this run used cost to download, in this run or an earlier one
const used = new Set<string>()
type Entry<T> = { v: T; reqs: number; bytes: number }

/** One cache file per download, holding the answer and what it cost; a rerun finds it and downloads nothing. */
async function cached<T>(name: string, make: () => Promise<T>): Promise<T> {
  const file = `${CACHE}/${name}.json`
  let e: Entry<T>
  if (existsSync(file)) e = JSON.parse(readFileSync(file, 'utf8')) as Entry<T>
  else {
    const before = { ...traffic }
    const v = await make()
    e = { v, reqs: traffic.reqs - before.reqs, bytes: traffic.bytes - before.bytes }
    writeFileSync(file, JSON.stringify(e))
  }
  if (!used.has(name)) {
    used.add(name)
    built.reqs += e.reqs
    built.bytes += e.bytes
  }
  return e.v
}
const cachedBytes = async (name: string, make: () => Promise<Uint8Array>) =>
  new Uint8Array(
    Buffer.from(await cached(name, async () => Buffer.from(await make()).toString('base64')), 'base64'),
  )

const log = (s: string) => {
  console.log(s)
  appendFileSync(`${OUT}/run.log`, `${s}\n`)
}
function lazy<T>(f: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined
  return () => (p ??= f())
}
const openImage = async (href: string) => (await fromUrl(href, READ)).getImage(0)

async function readScl(im: GeoTIFFImage, win: Window): Promise<Uint8Array> {
  const data = await im.readRasters({ window: win, samples: [0], interleave: true })
  if (!(data instanceof Uint8Array)) throw new Error('NOT_UINT8')
  return data
}

type Link = { rel?: string; href?: string; merge?: boolean; body?: Record<string, unknown> }
type Page = { features?: unknown[]; links?: Link[] }

async function search(url: string, body: unknown): Promise<Page> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`STAC_${res.status}`)
  return (await res.json()) as Page
}

/** The place's items that intersect its square, oldest first, as raw features; one cached page of PAGE at a time. */
async function* features(id: string, ring: LonLat[]): AsyncGenerator<unknown> {
  let url = `${config.stacUrl}/search`
  let body: Record<string, unknown> = {
    collections: ['sentinel-2-l2a'],
    intersects: { type: 'Polygon', coordinates: [ring] },
    datetime: DATES,
    limit: PAGE,
    sortby: [{ field: 'properties.datetime', direction: 'asc' }],
    fields: { include: FIELDS },
  }
  for (let n = 0; ; n++) {
    const page = await cached(`stac-${id}-${PAGE}-${n}`, () => search(url, body))
    yield* page.features ?? []
    const next = page.links?.find((l) => l.rel === 'next' && l.href)
    if (!next) return
    url = next.href!
    body = next.merge ? { ...body, ...next.body } : next.body!
  }
}

// ---- one scene, one place ---------------------------------------------------------------------------------------------------
type Measured = { look: Look } | { look: Look; own: Rec; km3: Rec }

/** The own square's SCL first; only a scene in the 20% to 80% band gets its TCI tile index read and its 3 km square looked at. */
async function measure(id: string, item: S2Item, aoi: AoiGeometry, aoi3: AoiGeometry): Promise<Measured> {
  const sclFile = lazy(() => openImage(item.scl.href))
  const sclHdr = await cached(`hdr-${item.id}-scl`, async () => headerOf(await sclFile(), false))
  const scl: Level = { hdr: sclHdr, lvl: levelInfoFor(item.scl, cogOf(sclHdr), 0) }
  const read = (win: Window) =>
    cachedBytes(`scl-${item.id}-${win.join('_')}`, async () => readScl(await sclFile(), win))
  const look = await lookAt(aoi, item.epsg, scl, read)
  if (!inBand(look.total, look.clear)) return { look }
  const tciHdr = await cached(`hdr-${item.id}-tci`, async () =>
    headerOf(await openImage(item.visual.href), true),
  )
  const tci: Level = { hdr: tciHdr, lvl: levelInfoFor(item.visual, cogOf(tciHdr), 0) }
  assertAligned(item.id, scl, tci)
  const files = { scl: sig(sclHdr), tci: sig(tciHdr) }
  const look3 = await lookAt(aoi3, item.epsg, scl, read)
  return {
    look,
    own: recOf(id, 'own', item, look, tilesFor(aoi, item.epsg, look, scl, tci), files),
    km3: recOf(id, 'km3', item, look3, tilesFor(aoi3, item.epsg, look3, scl, tci), files),
  }
}

interface PlaceRec {
  id: string
  scanned: number // items looked at before the place had its scenes (or ran out of items)
  dropped: number // features parseItem refused
  chosen: string[]
  shortfall: boolean
  sameDate: boolean
  ownIsKm3: boolean
}

async function runPlace(
  id: string,
  ex: (typeof EXAMPLES)[string],
): Promise<{ place: PlaceRec; own: Rec[]; km3: Rec[] }> {
  const aoi = toAoiGeometry(ex.aoi)
  assert.ok(aoi.kind === 'site', `NOT_A_SITE:${id}`)
  const ring = aoi.rings[0]!
  // "Around each example's centre": place holds that centre, and the ring must agree.
  const [lons, lats] = [ring.map((p) => p[0]), ring.map((p) => p[1])]
  assert.ok(
    Math.abs((Math.min(...lons) + Math.max(...lons)) / 2 - ex.place.lon) < 1e-6 &&
      Math.abs((Math.min(...lats) + Math.max(...lats)) / 2 - ex.place.lat) < 1e-6,
    `CENTRE:${id}`,
  )
  const ring3 = squareAround(ex.place.lon, ex.place.lat, KM3)
  const aoi3: AoiGeometry = { kind: 'site', rings: [ring3] }
  const own: Rec[] = []
  const km3: Rec[] = []
  let [scanned, dropped] = [0, 0]
  for await (const raw of features(id, ring)) {
    const item = parseItem(raw, 'sentinel-2-l2a')
    if (!item) {
      dropped++
      continue
    }
    scanned++
    const m = await measure(id, item, aoi, aoi3)
    const share = m.look.total
      ? `${(100 * (1 - m.look.clear / m.look.total)).toFixed(1)}% not clear`
      : 'not in view'
    if (!('own' in m)) {
      log(`[${id}] ${item.id} ${item.date}: ${share}: outside 20-80%`)
      continue
    }
    own.push(m.own)
    km3.push(m.km3)
    for (const r of [m.own, m.km3])
      log(
        `[${id}] ${item.id} ${item.date}: ${share}: COUNTS (${own.length} of ${PER_PLACE}); ${r.square}: ` +
          `${r.today.tiles} tiles ${(r.today.bytes / 1e6).toFixed(2)} MB today, skip ${(r.cloud.bytes / 1e6).toFixed(2)} MB (a) + ` +
          `${(r.empty.bytes / 1e6).toFixed(2)} MB (b) = ${(100 * r.saving).toFixed(1)}%`,
      )
    if (own.length === PER_PLACE) break
  }
  const dates = own.map((r) => r.date)
  const place: PlaceRec = {
    id,
    scanned,
    dropped,
    chosen: own.map((r) => r.item),
    shortfall: own.length < PER_PLACE,
    sameDate: new Set(dates).size < dates.length,
    ownIsKm3: JSON.stringify(ring) === JSON.stringify(ring3),
  }
  return { place, own, km3 }
}

// ---- the report -------------------------------------------------------------------------------------------------------------
const MB = (b: number) => (b / 1e6).toFixed(2)
const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : 'n/a')

const RECS_HEAD = [
  '| place | item | date | EPSG | not clear | of it no-data | tiles today | MB today | tiles skippable | MB skippable (a) cloudy or no-data | MB skippable (b) empty part | saving |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
]
const recRow = (r: Rec) =>
  `| ${r.place} | ${r.item} | ${r.date} | ${r.epsg} | ${pct(r.notClear)} | ${pct(r.noData)} | ${r.today.tiles} | ${MB(r.today.bytes)} | ` +
  `${r.skip.tiles} | ${MB(r.cloud.bytes)} | ${MB(r.empty.bytes)} | ${pct(r.saving)} |`

function summaryMd(own: Rec[], km3: Rec[], places: PlaceRec[], ranAt: string): string {
  const [a, b] = [statsOf(own), statsOf(km3)]
  const line = (label: string, f: (s: ReturnType<typeof statsOf>) => string) =>
    `| ${label} | ${f(a)} | ${f(b)} |`
  const tileBytes = own.flatMap((r) => r.tiles.map((t) => t.bytes)).filter((x) => x > 0)
  const sigs = new Map<string, number>()
  for (const r of own)
    for (const s of [`TCI ${r.files.tci}`, `SCL ${r.files.scl}`]) sigs.set(s, (sigs.get(s) ?? 0) + 1)
  const asked = PER_PLACE * places.length
  const flags = [
    ...places
      .filter((p) => p.shortfall)
      .map(
        (p) =>
          `${p.id}: only ${p.chosen.length} of ${PER_PLACE} scenes in the band after ${p.scanned} items: the date range ran out`,
      ),
    ...places
      .filter((p) => p.sameDate)
      .map(
        (p) =>
          `${p.id}: one date twice among its scenes (${p.chosen.join(', ')}): two MGRS tiles or a reprocessed scene; both count`,
      ),
    ...places
      .filter((p) => p.dropped)
      .map((p) => `${p.id}: ${p.dropped} features were refused by parseItem and left out`),
    ...places
      .filter((p) => p.ownIsKm3)
      .map((p) => `${p.id}: its own square is already 3 km, so its 3 km rows repeat the own rows`),
    ...(traffic.unsized
      ? [`${traffic.unsized} answers had no Content-Length: their bytes are not in the download totals`]
      : []),
  ]
  return [
    `# P24 stage A: cloud-first tile reads, bytes only (run ${ranAt})`,
    '',
    `**Verdict: ${verdict(a.saving)}** (bars: PASS at least ${pct(BARS.pass)}, FAIL under ${pct(BARS.fail)}): ${pct(a.saving)} of the true-colour bytes over ${a.scenes} scenes${a.scenes === asked ? '' : ` (NOT the ${asked} the rule asks for)`}.`,
    '',
    '| | own squares | 3 km squares |',
    '|---|---|---|',
    line('scenes', (s) => String(s.scenes)),
    line('bytes today (MB)', (s) => MB(s.todayBytes)),
    line('skippable bytes (MB)', (s) => MB(s.skipBytes)),
    line('saving, (a) + (b)', (s) => pct(s.saving)),
    line('saving, (a) only: cloudy or no-data part', (s) => pct(s.savingCloudOnly)),
    line('saving, (b) only: empty part', (s) => pct(s.savingEmptyOnly)),
    line('median per-scene saving', (s) => pct(s.medianSaving)),
    line('scenes with any saving', (s) => `${s.withAnySaving} of ${s.scenes}`),
    '',
    `Verdict if only (a) counted: ${verdict(a.savingCloudOnly)}. Touched tile bytes (own squares): min ${MB(Math.min(...tileBytes))}, median ${MB(median(tileBytes))}, max ${MB(Math.max(...tileBytes))} MB.`,
    '',
    '## Own squares, per scene',
    '',
    ...RECS_HEAD,
    ...own.map(recRow),
    '',
    '## 3 km squares, per scene',
    '',
    ...RECS_HEAD,
    ...km3.map(recRow),
    '',
    '## Places',
    '',
    '| place | items looked at | scenes | flags |',
    '|---|---|---|---|',
    ...places.map(
      (p) =>
        `| ${p.id} | ${p.scanned} | ${p.chosen.length} | ${[p.shortfall && 'short', p.sameDate && 'same date twice', p.dropped && 'dropped', p.ownIsKm3 && 'own is 3 km'].filter(Boolean).join(', ')} |`,
    ),
    '',
    '## Flags',
    '',
    ...(flags.length ? flags.map((f) => `- ${f}`) : ['- none']),
    '',
    '## File headers of the scenes (each one checked: tiled, pixel-interleaved, TCI tile (i, j) = SCL tile (i, j))',
    '',
    ...[...sigs].map(([s, n]) => `- ${s}: ${n} scenes`),
    '',
    '## What the probe downloaded',
    '',
    `- this run: ${traffic.reqs} requests, ${MB(traffic.bytes)} MB`,
    `- every cache entry this result uses, whichever run fetched it: ${built.reqs} requests, ${MB(built.bytes)} MB (no TCI tile was ever read)`,
    '',
  ].join('\n')
}

// ---- self-test: no network --------------------------------------------------------------------------------------------------
async function selfTest(): Promise<void> {
  // A scene of 2 x 2 tiles: SCL 8 px of 20 m in tiles of 4 px, TCI 16 px of 10 m in tiles of 8 px: the same 80 m tiles.
  const [X0, Y0, EPSG] = [300000, 2100000, 32643]
  const scl: Level = {
    hdr: { w: 8, h: 8, tileW: 4, tileH: 4, spp: 1, bps: 8, comp: 8, planar: 1 },
    lvl: { level: 0, width: 8, height: 8, originX: X0, originY: Y0, resX: 20, resY: 20 },
  }
  const tci: Level = {
    hdr: {
      w: 16,
      h: 16,
      tileW: 8,
      tileH: 8,
      spp: 3,
      bps: 8,
      comp: 8,
      planar: 1,
      counts: [100, 200, 300, 400],
    },
    lvl: { level: 0, width: 16, height: 16, originX: X0, originY: Y0, resX: 10, resY: 10 },
  }
  assertAligned('t', scl, tci)
  assert.throws(
    () => assertAligned('t', scl, { ...tci, hdr: { ...tci.hdr, tileW: 16 } }),
    /TILES_NOT_ALIGNED/,
  )
  // The square is turned 45 degrees across the corner where the four tiles meet (centre at SCL pixel 3, 3; 32 m to a corner): it
  // reaches three of the tiles, and the padded window still touches the fourth.
  const ring = [
    [X0 + 28, Y0 - 60],
    [X0 + 60, Y0 - 28],
    [X0 + 92, Y0 - 60],
    [X0 + 60, Y0 - 92],
    [X0 + 28, Y0 - 60],
  ].map(([x, y]) => fromUtm(EPSG, [x, y]))
  const [CLEAR, CLOUD] = [4, 9]
  const classAt = (c: number, r: number): number => {
    const [tx, ty] = [c >> 2, r >> 2]
    if (tx === 0 && ty === 0) return c === 2 && r === 2 ? CLEAR : CLOUD // one clear pixel in the square's part, cloud round it
    if (tx === 1 && ty === 0) return c === 4 && r >= 2 ? CLOUD : CLEAR // clear pixels in the tile, none of them in the square
    if (tx === 0 && ty === 1) return CLOUD // all cloud
    return CLEAR // clear all over, but the square does not reach it
  }
  const read = async ([x0, y0, x1, y1]: Window) => {
    const out = new Uint8Array((x1 - x0) * (y1 - y0))
    for (let r = y0; r < y1; r++)
      for (let c = x0; c < x1; c++) out[(r - y0) * (x1 - x0) + (c - x0)] = classAt(c, r)
    return out
  }
  const aoi: AoiGeometry = { kind: 'site', rings: [ring] }
  const look = await lookAt(aoi, EPSG, scl, read)
  const { win, tiles } = tilesFor(aoi, EPSG, look, scl, tci)
  assert.deepEqual([look.total, look.clear, look.noData], [24, 4, 0])
  assert.deepEqual(
    tiles.map((t) => [t.tx, t.ty, t.bytes, t.cells, t.clear, t.kind]),
    [
      [0, 0, 100, 20, 4, 'keep'], // one clear pixel in the square's part: kept
      [1, 0, 200, 2, 0, 'cloud'], // clear pixels, all of them outside the square: skipped (a)
      [0, 1, 300, 2, 0, 'cloud'], // all cloud: skipped (a)
      [1, 1, 400, 0, 0, 'empty'], // the square does not reach it: skipped (b)
    ],
  )
  const rec = recOf(
    't',
    'own',
    { id: 'i', date: '2024-01-01', epsg: EPSG },
    look,
    { win, tiles },
    { scl: '', tci: '' },
  )
  assert.deepEqual(
    [rec.today, rec.cloud, rec.empty, rec.skip],
    [
      { tiles: 4, bytes: 1000 },
      { tiles: 2, bytes: 500 },
      { tiles: 1, bytes: 400 },
      { tiles: 3, bytes: 900 },
    ],
  )
  assert.equal(rec.saving, 0.9)
  // The band and the bars: both ends in; a tile index with a tile of no bytes costs no request.
  assert.deepEqual(
    [
      [10, 8],
      [10, 2],
      [10, 9],
      [10, 1],
      [0, 0],
    ].map(([t, c]) => inBand(t, c)),
    [true, true, false, false, false],
  )
  assert.deepEqual([0.3, 0.2999, 0.15, 0.1499].map(verdict), ['PASS', 'WEAK', 'WEAK', 'FAIL'])
  assert.deepEqual([median([3, 1, 2]), median([4, 1, 3, 2])], [2, 2.5])
  assert.deepEqual(sumOf([{ tx: 0, ty: 0, bytes: 0, cells: 0, clear: 0, kind: 'empty' }]), {
    tiles: 0,
    bytes: 0,
  })
}

async function main(): Promise<void> {
  await selfTest()
  if (process.argv.includes('--self-test')) {
    console.log('self-test: ok')
    return
  }
  mkdirSync(CACHE, { recursive: true })
  const ranAt = new Date().toISOString()
  log(`\n=== P24 stage A, ${ranAt}: ${Object.keys(EXAMPLES).length} places, ${DATES} ===`)
  const own: Rec[] = []
  const km3: Rec[] = []
  const places: PlaceRec[] = []
  for (const [id, ex] of Object.entries(EXAMPLES)) {
    const r = await runPlace(id, ex)
    own.push(...r.own)
    km3.push(...r.km3)
    places.push(r.place)
  }
  const md = summaryMd(own, km3, places, ranAt)
  const results = {
    probe: 'P24 stage A',
    ranAt,
    rule: {
      dates: DATES,
      scenesPerPlace: PER_PLACE,
      band: [0.2, 0.8],
      sub: SUB,
      pad: PAD,
      bars: BARS,
      km3SideM: KM3,
    },
    verdict: verdict(statsOf(own).saving),
    own: { stats: statsOf(own), scenes: own },
    km3: { stats: statsOf(km3), scenes: km3 },
    places,
    download: { thisRun: traffic, cacheEntriesUsed: built },
  }
  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2))
  writeFileSync(`${OUT}/summary.md`, md)
  console.log(`\n${md}`)
}

await main()
