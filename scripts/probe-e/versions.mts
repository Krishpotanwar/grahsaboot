// P27 (docs/ops/probes.md): processing versions of one capture, stage A. Earth Search holds several processing versions of the same
// Sentinel-2 capture (same satellite, MGRS tile and date; id suffix _0_, _1_, _2_ ...). Two versions show the same ground, so a change
// the app's rule states between them is a processing artefact: a no-change control by construction. Does the rule state one? The places,
// pairs, rule and bars are fixed in P27 before any run; this script only measures them.
//
//   1. Per worked example (src/data/examples.ts, its own square) and per period (2018 to 2021, 2024 to 2025): the Earth Search v1 items
//      that intersect the square, oldest first, 100 a page. A capture is (satellite, MGRS tile, date) from the id; its versions are its
//      items with a COG `visual` and a COG `scl` that the app's parseItem takes. The place's captures for the period are the first two
//      with two or more versions; the pair is the lowest and the highest suffix. Up to 56 pairs.
//   2. Per pair, on the square, through the app's own code (src/workers/imagery-core.ts runFrame, runQuality, runChange; the outline
//      is rasterizeOnGrid; the grid is makeDisplayGrid at 1024 px): exactly what src/screens/Report.tsx measurePair feeds the rule.
//        (a) whether the two `visual` windows' sha256 values (runFrame's) are equal;
//        (b) the share of the square's SCL pixels whose class differs, and each version's not-clear share (runQuality's stats);
//        (c) the change rule (change-v1) with the lowest suffix as "before" and the highest as "after": its state and hectares; and,
//            where it states a change, the hectares by ninth of the square (the rule run again on each ninth).
//      Only two things differ from the report: the code runs in this Node process, not in the imagery worker, and the COG reads
//      (level sizes, windows) are served from a disk cache that is filled from the network on a miss. The versions are given to the
//      code as chosen above; the report would take one per day (selectPerDate).
//
// Run in the VM: npx tsx scripts/probe-e/versions.mts [--self-test]. The self-test (no network) always runs first. Only OUT is written:
// results.json, run.log, summary.md and cache/ (STAC pages, COG headers, windows), so a rerun downloads nothing.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { config } from '../../src/config.ts'
import { EXAMPLES } from '../../src/data/examples.ts'
import { CHANGE_CONSTANTS, type ChangeResult } from '../../src/evidence/change.ts'
import { levelInfoFor, openCogUrl, type Cog } from '../../src/evidence/cog.ts'
import { makeDisplayGrid } from '../../src/evidence/display.ts'
import { rasterizeAoi, rasterizeOnGrid } from '../../src/evidence/mask.ts'
import type { AoiGeometry, DisplayGrid, LevelInfo, LonLat, Window } from '../../src/evidence/types.ts'
import { summarizeAoi, toAoiGeometry } from '../../src/geo/aoi.ts'
import { squareAround } from '../../src/geo/square.ts'
import { parseItem } from '../../src/stac/parse.ts'
import type { S2Item } from '../../src/stac/types.ts'
import { runChange, runFrame, runQuality, type CoreDeps } from '../../src/workers/imagery-core.ts'

const OUT = '.superpowers/sdd/2026-11-03-grahsaboot-next-phase-public/p27'
const CACHE = `${OUT}/cache`
const PERIODS = [
  { id: '2018-2021', dates: '2018-01-01T00:00:00Z/2021-12-31T23:59:59Z' },
  { id: '2024-2025', dates: '2024-01-01T00:00:00Z/2025-12-31T23:59:59Z' },
] as const
const PER_PERIOD = 2
const MAX_SIDE = 1024 // src/screens/Report.tsx: useEvidence(pair, 1024, ...), the grid the report measures on
const SUB = 2 // src/workers/imagery-core.ts SUB (not exported there): sub-cells a side per SCL pixel in runQuality's mask
// Bars (P27), on the pairs where the rule gives a verdict (a change, or none): a change in at least passPct percent of them: PASS; in
// at most failPct percent: FAIL; between: WEAK; fewer than minVerdicts pairs with a verdict: INCONCLUSIVE.
const BARS = { passPct: 25, failPct: 5, minVerdicts: 20 }
const ABSTAINS = ['not-enough-ground', 'outline-too-small', 'most-differs'] as const
const TRIES = 3
const NET_TIMEOUT_MS = 180_000
// src/evidence/cog.ts: the app's reader refusing a file (an SCL that is not 8-bit, say). It does so every time: no retry, and the refusal is cached.
const REFUSED = /^(NOT_UINT8|NOT_INT8|NO_LEVEL)/

// ---- ids, captures, the pair ---------------------------------------------------------------------------------------------------
const ID = /^(S2[A-Z])_(\d{1,2}[A-Z]{3})_(\d{8})_(\d+)_L2A$/

function parseId(id: string) {
  const m = ID.exec(id)
  return m ? { key: `${m[1]}_${m[2]}_${m[3]}`, date: m[3]!, n: Number(m[4]) } : null
}

interface Ver {
  id: string
  n: number
  item: S2Item
}
interface Capture {
  key: string // satellite_tile_date
  date: string // YYYYMMDD, from the id
  versions: Ver[] // COG visual and scl, lowest suffix first
  left: string[] // the capture's other items: no COG pair, or refused by parseItem
}

const isCog = (a: unknown) => /geotiff/i.test(String((a as { type?: unknown } | undefined)?.type))

/** Items into captures, oldest first (date, then satellite and tile). */
function groupCaptures(raws: readonly unknown[]): { captures: Capture[]; unreadable: string[] } {
  const by = new Map<string, Capture>()
  const seen = new Set<string>()
  const unreadable: string[] = []
  for (const raw of raws) {
    const { id, assets } = raw as { id?: unknown; assets?: Record<string, unknown> }
    const p = typeof id === 'string' ? parseId(id) : null
    if (typeof id !== 'string' || !p) {
      unreadable.push(String(id))
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    const cap: Capture = by.get(p.key) ?? { key: p.key, date: p.date, versions: [], left: [] }
    const item =
      isCog(assets?.visual) && isCog(assets?.scl ?? assets?.SCL) ? parseItem(raw, 'sentinel-2-l2a') : null
    if (item) cap.versions.push({ id, n: p.n, item })
    else cap.left.push(id)
    by.set(p.key, cap)
  }
  const captures = [...by.values()]
    .map((c) => ({ ...c, versions: [...c.versions].sort((a, b) => a.n - b.n) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))
  return { captures, unreadable }
}

/**
 * The first `want` captures, oldest first, with two or more versions. `openDay`: while pages remain, the day of the last item read
 * (the search is oldest first): more items of that day may be coming, so its captures are not complete yet. null: nothing is coming.
 */
const pickCaptures = (caps: readonly Capture[], want: number, openDay: string | null) =>
  caps.filter((c) => c.versions.length >= 2 && (openDay === null || c.date < openDay)).slice(0, want)

/** The pair: the lowest and the highest suffix (numerically: _10_ is above _2_). */
const pairOf = (c: Capture) => ({ low: c.versions[0]!, high: c.versions[c.versions.length - 1]! })

const dayOf = (raw: unknown) => parseId(String((raw as { id?: unknown }).id))?.date ?? null

// ---- the bars and the numbers -----------------------------------------------------------------------------------------------------
type State = ChangeResult['state']
interface VerRec {
  id: string
  n: number
  baseline: string | null
  notClear: number // 1 - runQuality's clearFraction: no-data and the part outside the scene included
  visualSha256: string
}
interface PairRec {
  place: string
  period: string
  capture: string
  suffixes: number[] // all COG versions of the capture
  low: VerRec
  high: VerRec
  sameBaseline: boolean | null // null: a baseline is missing
  windows: { visual: Window; scl: Window }
  fingerprintsEqual: boolean
  scl: { cells: number; differ: number; share: number; top: Array<{ move: string; share: number }> }
  change: { state: State; hectares: number | null }
  ninthsHa: Array<number | null> | null // only where the rule states a change: see ninthsHa
}

function verdictOf(changed: number, none: number): 'PASS' | 'FAIL' | 'WEAK' | 'INCONCLUSIVE' {
  const n = changed + none
  if (n < BARS.minVerdicts) return 'INCONCLUSIVE'
  if (100 * changed >= BARS.passPct * n) return 'PASS'
  if (100 * changed <= BARS.failPct * n) return 'FAIL'
  return 'WEAK'
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)
function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length === 0 ? NaN : s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

type Row = Pick<PairRec, 'sameBaseline' | 'fingerprintsEqual' | 'scl' | 'low' | 'high' | 'change'>
function statsOf(rs: readonly Row[]) {
  const count = (s: State) => rs.filter((r) => r.change.state === s).length
  const [changed, none] = [count('changed'), count('nothing')]
  const cells = sum(rs.map((r) => r.scl.cells))
  const hectares = rs.flatMap((r) => (r.change.hectares === null ? [] : [r.change.hectares]))
  return {
    pairs: rs.length,
    verdicts: changed + none,
    changed,
    nothing: none,
    changedRate: changed + none ? changed / (changed + none) : NaN,
    verdict: verdictOf(changed, none),
    abstentions: Object.fromEntries(ABSTAINS.map((s) => [s, count(s)])),
    abstained: sum(ABSTAINS.map((s) => count(s))),
    equalFingerprints: rs.filter((r) => r.fingerprintsEqual).length,
    sclPooledShare: cells ? sum(rs.map((r) => r.scl.differ)) / cells : NaN,
    sclMedianShare: median(rs.map((r) => r.scl.share)),
    sclIdentical: rs.filter((r) => r.scl.differ === 0).length,
    notClearLow: median(rs.map((r) => r.low.notClear)),
    notClearHigh: median(rs.map((r) => r.high.notClear)),
    hectaresMedian: median(hectares),
    hectaresMax: hectares.length ? Math.max(...hectares) : NaN,
  }
}
type Stats = ReturnType<typeof statsOf>
/** All pairs, the pairs of one baseline, the pairs whose baselines differ (reprocessed). */
const groupsOf = (rs: readonly Row[]) => ({
  all: statsOf(rs),
  same: statsOf(rs.filter((r) => r.sameBaseline === true)),
  repro: statsOf(rs.filter((r) => r.sameBaseline === false)),
})

// ---- the square's SCL pixels: where the two versions' classes differ -----------------------------------------------------------------
/** Cells of the square (the mask's sub-cells, as sclStats counts them) whose SCL class differs between two reads of one window. */
function classDiff(a: Uint8Array, b: Uint8Array, mask: Uint8Array, win: Window, sub: number) {
  const [w, h] = [win[2] - win[0], win[3] - win[1]]
  assert.ok(a.length === w * h && b.length === w * h && mask.length === w * h * sub * sub, 'SCL_WINDOW_SIZE')
  let [cells, differ] = [0, 0]
  const moves = new Map<string, number>()
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      let m = 0
      for (let sy = 0; sy < sub; sy++)
        for (let sx = 0; sx < sub; sx++) m += mask[(r * sub + sy) * w * sub + c * sub + sx]!
      cells += m
      if (!m || a[r * w + c] === b[r * w + c]) continue
      differ += m
      const move = `${a[r * w + c]}>${b[r * w + c]}`
      moves.set(move, (moves.get(move) ?? 0) + m)
    }
  assert.ok(cells > 0, 'EMPTY_SQUARE')
  const top = [...moves]
    .sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0]))
    .slice(0, 3)
    .map(([move, n]) => ({ move, share: n / cells }))
  return { cells, differ, share: differ / cells, top }
}

// ---- the network, counted and cached -------------------------------------------------------------------------------------------------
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

const log = (s: string) => {
  console.log(s)
  appendFileSync(`${OUT}/run.log`, `${s}\n`)
}

function limit<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error('NET_TIMEOUT')), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(t))
}

/** A network call: a time limit, and TRIES tries. A failure after the last one is the caller's. */
async function net<T>(label: string, f: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await limit(f(), NET_TIMEOUT_MS)
    } catch (e) {
      if (i === TRIES || REFUSED.test((e as Error).message)) throw e
      log(`retry ${label} (${i} of ${TRIES - 1}): ${(e as Error).message}`)
      await new Promise((r) => setTimeout(r, 2000 * i))
    }
  }
}

/** Written whole or not at all, so a run stopped half way leaves no short file for the next one to trust. */
function put(file: string, data: string | Uint8Array): void {
  writeFileSync(`${file}.tmp`, data)
  renameSync(`${file}.tmp`, file)
}
/** One cache file per download; a rerun finds it and downloads nothing. */
async function cachedJson<T>(name: string, make: () => Promise<T>): Promise<T> {
  const file = `${CACHE}/${name}.json`
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T
  const v = await make()
  put(file, JSON.stringify(v))
  return v
}
async function cachedBin(name: string, make: () => Promise<Uint8Array>): Promise<Uint8Array> {
  const file = `${CACHE}/${name}.bin`
  if (existsSync(file)) return new Uint8Array(readFileSync(file))
  if (existsSync(`${file}.refused`)) throw new Error(readFileSync(`${file}.refused`, 'utf8'))
  try {
    const v = await make()
    put(file, v)
    return v
  } catch (e) {
    if (REFUSED.test((e as Error).message)) put(`${file}.refused`, (e as Error).message)
    throw e
  }
}

/** `<item id>-<file>` of a COG's address: the same for every read of one file. */
const stemOf = (href: string) => href.split('?')[0]!.split('/').slice(-2).join('-')

const opened = new Map<string, Promise<Cog>>()
function openReal(href: string): Promise<Cog> {
  let p = opened.get(href)
  if (!p) {
    p = net(`open ${stemOf(href)}`, () => openCogUrl(href))
    opened.set(href, p)
    p.catch(() => opened.delete(href))
  }
  return p
}

/**
 * The app's imagery core reads COGs through `openCog`. This one gives the sizes of the file's levels and every window read from the
 * disk cache, and goes to the network (src/evidence/cog.ts openCogUrl, the app's own reader) only for what the cache lacks.
 */
const deps: CoreDeps = {
  openCog: async (href) => {
    const stem = stemOf(href)
    const sizes = await cachedJson(`hdr-${stem}`, async () => (await openReal(href)).sizes)
    return {
      sizes,
      read: (level, win, samples, signal) =>
        cachedBin(`win-${stem}-L${level}-${win.join('_')}-s${samples.join('')}`, () =>
          net(`read ${stem}`, async () => (await openReal(href)).read(level, win, samples, signal)),
        ),
      readInt8: () => Promise.reject(new Error('NOT_USED')),
    }
  },
}

type Page = {
  features?: unknown[]
  links?: Array<{ rel?: string; href?: string; merge?: boolean; body?: object }>
  context?: { matched?: number }
}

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

// ---- one place, one period: its captures; one pair: its numbers ----------------------------------------------------------------------
type Chosen = { captures: Capture[]; items: number; pages: number; matched: number | null; notes: string[] }

/** Pages of the place's items, oldest first, until the period has its two captures or the pages end. */
async function choose(place: string, ring: LonLat[], period: (typeof PERIODS)[number]): Promise<Chosen> {
  let url = `${config.stacUrl}/search`
  let body: Record<string, unknown> = {
    collections: ['sentinel-2-l2a'],
    intersects: { type: 'Polygon', coordinates: [ring] },
    datetime: period.dates,
    limit: 100,
    sortby: [{ field: 'properties.datetime', direction: 'asc' }],
  }
  const raws: unknown[] = []
  let matched: number | null = null
  for (let pages = 1; ; pages++) {
    const [u, b] = [url, body]
    const page = await cachedJson<Page>(`stac-${place}-${period.id}-${pages}`, () =>
      net('stac search', () => search(u, b)),
    )
    raws.push(...(page.features ?? []))
    matched ??= page.context?.matched ?? null
    const next = page.links?.find((l) => l.rel === 'next' && l.href)
    const { captures, unreadable } = groupCaptures(raws)
    const picked = pickCaptures(captures, PER_PERIOD, next ? dayOf(raws[raws.length - 1]) : null)
    if (picked.length < PER_PERIOD && next) {
      url = next.href!
      body = next.merge ? { ...body, ...next.body } : (next.body as Record<string, unknown>)
      continue
    }
    const left = sum(picked.map((c) => c.left.length))
    const notes = [
      picked.length < PER_PERIOD &&
        `only ${picked.length} of ${PER_PERIOD} captures with two or more versions`,
      unreadable.length && `${unreadable.length} item ids are not Sentinel-2 L2A ids`,
      left && `${left} items of the chosen captures have no COG pair and are left out`,
    ].filter((n): n is string => typeof n === 'string')
    return { captures: picked, items: raws.length, pages, matched, notes }
  }
}

/** One version, read the way the report reads a date (src/workbench/runner.ts loadFull): its frame and its mask on the grid. */
interface Shot {
  v: Ver
  frame: Awaited<ReturnType<typeof runFrame>>
  q: Awaited<ReturnType<typeof runQuality>> & { invalid: Uint8Array }
  visualLvl: LevelInfo
  sclLvl: LevelInfo
  scl: Uint8Array // the SCL window runQuality read
}

async function shoot(v: Ver, aoi: AoiGeometry, grid: DisplayGrid): Promise<Shot> {
  // The headers first, here, so the app's own 30 s limit on opening a file only ever meets a cached one.
  const [visual, scl] = await Promise.all([deps.openCog(v.item.visual.href), deps.openCog(v.item.scl.href)])
  const [frame, q] = await Promise.all([
    runFrame(deps, { item: v.item, level: 0, aoi, grid }),
    runQuality(deps, { item: v.item, aoi, grid }),
  ])
  if (!q.invalid) throw new Error('NO_CLEAR_MASK')
  if (q.window[2] <= q.window[0] || q.window[3] <= q.window[1]) throw new Error('AOI_OUTSIDE_SCENE')
  return {
    v,
    frame,
    q: { ...q, invalid: q.invalid },
    visualLvl: levelInfoFor(v.item.visual, visual, 0),
    sclLvl: levelInfoFor(v.item.scl, scl, 0),
    scl: await scl.read(0, q.window, [0]),
  }
}

/** Two versions of one MGRS tile share a grid: the same CRS, level, scene and windows, or the pair is not compared. */
const gridOf = (s: Shot) => JSON.stringify([s.v.item.epsg, s.visualLvl, s.sclLvl, s.frame.window, s.q.window])

const verRec = (s: Shot): VerRec => ({
  id: s.v.id,
  n: s.v.n,
  baseline: s.v.item.baseline,
  notClear: 1 - s.q.stats.clearFraction,
  visualSha256: s.frame.sha256,
})

/** The rule on two pictures, exactly as src/screens/Report.tsx measurePair gives it: pictures, marks, grid, the outline as `inside`. */
const ruleOn = (first: Shot, last: Shot, grid: DisplayGrid, inside: Uint8Array): ChangeResult =>
  runChange({
    first: { rgba: first.frame.display.rgba, invalid: first.q.invalid },
    last: { rgba: last.frame.display.rgba, invalid: last.q.invalid },
    grid,
    inside,
  })

/**
 * Where in the square the hectares are, for a pair where the rule states a change: the rule again, with `inside` cut to each ninth of
 * the square's box (rows top to bottom). null: no verdict in that ninth. A patch across a cut is cut with it.
 */
function ninthsHa(first: Shot, last: Shot, grid: DisplayGrid, inside: Uint8Array): Array<number | null> {
  const w = grid.width
  let [x0, y0, x1, y1] = [w, grid.height, -1, -1]
  for (let i = 0; i < inside.length; i++) {
    if (!inside[i]) continue
    const [x, y] = [i % w, Math.floor(i / w)]
    ;[x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)]
  }
  const third = (v: number, from: number, to: number) =>
    Math.min(2, Math.floor((3 * (v - from)) / (to - from + 1)))
  const ninth = (i: number) => 3 * third(Math.floor(i / w), y0, y1) + third(i % w, x0, x1)
  return Array.from({ length: 9 }, (_, k) => {
    const r = ruleOn(
      first,
      last,
      grid,
      inside.map((v, i) => (v && ninth(i) === k ? 1 : 0)),
    )
    return r.state === 'changed' ? r.hectares : r.state === 'nothing' ? 0 : null
  })
}

async function measurePair(
  place: string,
  period: string,
  cap: Capture,
  aoi: AoiGeometry,
  grid: DisplayGrid,
  inside: Uint8Array,
): Promise<PairRec> {
  const { low, high } = pairOf(cap)
  const [a, b] = await Promise.all([shoot(low, aoi, grid), shoot(high, aoi, grid)])
  if (gridOf(a) !== gridOf(b)) throw new Error(`GRID_DIFFERS:${gridOf(a)} vs ${gridOf(b)}`)
  const mask = rasterizeAoi(aoi, low.item.epsg, a.q.window, a.sclLvl, SUB)
  const fwd = ruleOn(a, b, grid, inside)
  const [lo, hi] = [verRec(a), verRec(b)]
  return {
    place,
    period,
    capture: cap.key,
    suffixes: cap.versions.map((v) => v.n),
    low: lo,
    high: hi,
    sameBaseline: lo.baseline && hi.baseline ? lo.baseline === hi.baseline : null,
    windows: { visual: a.frame.window, scl: a.q.window },
    fingerprintsEqual: lo.visualSha256 === hi.visualSha256,
    scl: classDiff(a.scl, b.scl, mask, a.q.window, SUB),
    change: { state: fwd.state, hectares: fwd.state === 'changed' ? fwd.hectares : null },
    ninthsHa: fwd.state === 'changed' ? ninthsHa(a, b, grid, inside) : null,
  }
}

type PlaceRec = {
  id: string
  periods: Array<Omit<Chosen, 'captures'> & { period: string; captures: string[] }>
}

const pct = (x: number | null) => (x === null || !Number.isFinite(x) ? 'n/a' : `${(100 * x).toFixed(1)}%`)
const ha = (x: number | null) => (x === null || !Number.isFinite(x) ? 'n/a' : x.toFixed(2))
const baselines = (r: PairRec) => `${r.low.baseline ?? '?'} to ${r.high.baseline ?? '?'}`
const pairLine = (r: PairRec) =>
  `[${r.place}] ${r.period} ${r.capture} _${r.low.n}_ vs _${r.high.n}_ (${baselines(r)}): visual ${r.fingerprintsEqual ? 'EQUAL' : 'differs'}; ` +
  `SCL differs ${pct(r.scl.share)}; not clear ${pct(r.low.notClear)} / ${pct(r.high.notClear)}; rule ${r.change.state}` +
  `${r.change.hectares === null ? '' : ` ${ha(r.change.hectares)} ha`}`

async function runPlace(id: string, ex: (typeof EXAMPLES)[string]) {
  const aoi = toAoiGeometry(ex.aoi)
  assert.ok(aoi.kind === 'site', `NOT_A_SITE:${id}`)
  const summary = summarizeAoi(ex.aoi)
  assert.ok(summary.ok, `BAD_OUTLINE:${id}`)
  const grid = makeDisplayGrid(summary.summary.bbox, MAX_SIDE)
  const inside = rasterizeOnGrid(aoi, grid)
  const [pairs, skipped, periods]: [PairRec[], string[], PlaceRec['periods']] = [[], [], []]
  for (const period of PERIODS) {
    const got = await choose(id, aoi.rings[0]!, period)
    for (const cap of got.captures) {
      try {
        const rec = await measurePair(id, period.id, cap, aoi, grid, inside)
        pairs.push(rec)
        log(pairLine(rec))
      } catch (e) {
        skipped.push(`${id} ${period.id} ${cap.key}: ${(e as Error).message}`)
        log(`[${id}] ${period.id} ${cap.key}: SKIPPED ${(e as Error).message}`)
      }
    }
    periods.push({ ...got, period: period.id, captures: got.captures.map((c) => c.key) })
    log(
      `[${id}] ${period.id}: ${got.items} items in ${got.pages} pages (${got.matched} matched), ${got.captures.length} captures${got.notes.map((n) => `; ${n}`).join('')}`,
    )
  }
  return { place: { id, periods }, pairs, skipped }
}

// ---- the report ------------------------------------------------------------------------------------------------------------------------
function statsTable({ all, same, repro }: ReturnType<typeof groupsOf>): string[] {
  const row = (label: string, f: (s: Stats) => string) =>
    `| ${label} | ${f(all)} | ${f(same)} | ${f(repro)} |`
  const of = (n: number, d: number) => `${n} of ${d} (${pct(d ? n / d : NaN)})`
  return [
    '| | all pairs | same baseline | reprocessed (baselines differ) |',
    '|---|---|---|---|',
    row('pairs measured', (s) => String(s.pairs)),
    row('pairs with a verdict (a change, or none)', (s) => of(s.verdicts, s.pairs)),
    row('the rule states a change', (s) => of(s.changed, s.verdicts)),
    row('the rule states none', (s) => of(s.nothing, s.verdicts)),
    row('abstentions', (s) => of(s.abstained, s.pairs)),
    ...ABSTAINS.map((a) => row(`- ${a}`, (s) => String(s.abstentions[a]))),
    row('equal visual fingerprints', (s) => of(s.equalFingerprints, s.pairs)),
    row('SCL class differs, pooled over the squares', (s) => pct(s.sclPooledShare)),
    row('SCL class differs, median pair', (s) => pct(s.sclMedianShare)),
    row('pairs with identical SCL on the square', (s) => of(s.sclIdentical, s.pairs)),
    row(
      'not clear, median: lowest / highest suffix',
      (s) => `${pct(s.notClearLow)} / ${pct(s.notClearHigh)}`,
    ),
    row(
      'hectares where a change is stated: median / max',
      (s) => `${ha(s.hectaresMedian)} / ${ha(s.hectaresMax)}`,
    ),
    row('bars applied to the group alone (a bar for all pairs only)', (s) => s.verdict),
  ]
}

function summaryMd(pairs: PairRec[], places: PlaceRec[], skipped: string[], ranAt: string): string {
  const g = groupsOf(pairs)
  const asked = PER_PERIOD * PERIODS.length * places.length
  const changed = pairs.filter((r) => r.ninthsHa)
  const flags = [
    ...places.flatMap((p) =>
      p.periods.flatMap((q) =>
        q.notes.map((n) => `${p.id} ${q.period}: ${n} (${q.items} items read of ${q.matched})`),
      ),
    ),
    ...pairs
      .filter((r) => r.sameBaseline === null)
      .map((r) => `${r.place} ${r.capture}: a baseline is missing, the pair is in neither split`),
    ...(traffic.unsized
      ? [`${traffic.unsized} answers had no Content-Length: their bytes are not in the download total`]
      : []),
  ]
  return [
    `# P27 stage A: processing versions of one capture (run ${ranAt})`,
    '',
    `**Verdict: ${g.all.verdict}** (bars: PASS when the rule states a change in at least ${BARS.passPct}% of the pairs with a verdict, FAIL at ${BARS.failPct}% or less, ` +
      `INCONCLUSIVE under ${BARS.minVerdicts} pairs with a verdict): a change in ${g.all.changed} of ${g.all.verdicts} pairs with a verdict (${pct(g.all.changedRate)}), ` +
      `over ${g.all.pairs} pairs measured${g.all.pairs === asked ? '' : ` (NOT the ${asked} of the rule: ${skipped.length} skipped, the rest had no capture with two versions)`}.`,
    '',
    ...statsTable(g),
    '',
    '## Pairs',
    '',
    '| place | period | capture | suffixes | baselines | visual windows | SCL class differs | not clear (low) | not clear (high) | rule | ha |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...pairs.map(
      (r) =>
        `| ${r.place} | ${r.period} | ${r.capture} | _${r.low.n}_ vs _${r.high.n}_ of ${r.suffixes.length} | ${baselines(r)} | ${r.fingerprintsEqual ? 'equal' : 'differs'} | ${pct(r.scl.share)} | ${pct(r.low.notClear)} | ${pct(r.high.notClear)} | ${r.change.state} | ${ha(r.change.hectares)} |`,
    ),
    '',
    '## Where the rule states a change',
    '',
    ...(changed.length
      ? changed.map(
          (r) =>
            `- ${r.place} ${r.capture} _${r.low.n}_ vs _${r.high.n}_ (${baselines(r)}): ${ha(r.change.hectares)} ha; visual window ${JSON.stringify(r.windows.visual)}, ` +
            `SCL window ${JSON.stringify(r.windows.scl)}; hectares by ninth of the square (rows top to bottom) ${r.ninthsHa!.map(ha).join(' ')}; ` +
            `commonest SCL moves ${r.scl.top.map((t) => `${t.move} ${pct(t.share)}`).join(', ') || 'none'}`,
        )
      : ['- none']),
    '',
    '## Skipped pairs',
    '',
    ...(skipped.length ? skipped.map((s) => `- ${s}`) : ['- none']),
    '',
    '## Flags',
    '',
    ...(flags.length ? flags.map((f) => `- ${f}`) : ['- none']),
    '',
    '## What the probe downloaded',
    '',
    `- this run: ${traffic.reqs} requests, ${(traffic.bytes / 1e6).toFixed(2)} MB`,
    '',
  ].join('\n')
}

// ---- self-test: no network ---------------------------------------------------------------------------------------------------------------
function selfTest(): void {
  // ids
  assert.deepEqual(parseId('S2B_43QBB_20180103_2_L2A'), { key: 'S2B_43QBB_20180103', date: '20180103', n: 2 })
  assert.deepEqual(parseId('S2C_9QXY_20250225_10_L2A'), { key: 'S2C_9QXY_20250225', date: '20250225', n: 10 })
  for (const bad of ['S2B_43QBB_20180103_L2A', 'S2B_43QBB_20180103_2_L1C', 'S2B_43QBB_2018_2_L2A', '', 'x'])
    assert.equal(parseId(bad), null, bad)

  // captures: raw items as Earth Search gives them, the fields parseItem and the COG test read
  const feature = (id: string, baseline: string, day: string, cog: 'both' | 'visual' | 'none' = 'both') => {
    const ok = { visual: cog !== 'none', scl: cog === 'both' }
    const asset = (file: string, res: number, side: number, isCog: boolean) => ({
      href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/x/${id}/${file}.tif`,
      type: isCog ? 'image/tiff; application=geotiff; profile=cloud-optimized' : 'image/jp2',
      'proj:transform': [res, 0, 199980, 0, -res, 2200020],
      'proj:shape': [side, side],
    })
    return {
      id,
      geometry: { type: 'Polygon', coordinates: [squareAround(0, 0, 100)] },
      properties: { datetime: `${day}T05:50:00Z`, 'proj:epsg': 32643, 's2:processing_baseline': baseline },
      assets: { visual: asset('TCI', 10, 10980, ok.visual), scl: asset('SCL', 20, 5490, ok.scl) },
    }
  }
  const stream = [
    feature('S2B_43QBA_20180103_2_L2A', '05.00', '2018-01-03'), // arrives before its lower suffix: sorted by suffix, not by arrival
    feature('S2B_43QBA_20180103_0_L2A', '00.01', '2018-01-03'),
    feature('S2B_43QBB_20180103_10_L2A', '05.00', '2018-01-03'), // _10_ is above _2_ and _3_, numerically
    feature('S2B_43QBB_20180103_3_L2A', '05.00', '2018-01-03'),
    feature('S2B_43QBB_20180103_0_L2A', '00.01', '2018-01-03'),
    feature('S2B_43QBB_20180103_2_L2A', '05.00', '2018-01-03'),
    feature('S2A_43QBB_20180118_0_L2A', '00.01', '2018-01-18'), // one version: no capture
    feature('S2A_43QBB_20180227_0_L2A', '00.01', '2018-02-27'),
    feature('S2A_43QBB_20180227_1_L2A', '00.01', '2018-02-27', 'none'), // not a COG: one version is left
    feature('S2B_43QBB_20180302_5_L2A', '05.00', '2018-03-02', 'none'), // not a COG: left out, the pair is _1_ and _2_
    feature('S2B_43QBB_20180302_6_L2A', '05.00', '2018-03-02', 'visual'), // a COG picture but no COG SCL: left out too
    feature('S2B_43QBB_20180302_2_L2A', '05.00', '2018-03-02'),
    feature('S2B_43QBB_20180302_1_L2A', '00.01', '2018-03-02'),
    feature('S2B_43QBB_20180302_1_L2A', '00.01', '2018-03-02'), // the same item twice (a page boundary): counted once
    { id: 'not-an-id', properties: {}, assets: {} },
  ]
  const { captures, unreadable } = groupCaptures(stream)
  assert.deepEqual(unreadable, ['not-an-id'])
  assert.deepEqual(
    captures.map((c) => `${c.key} ${c.versions.map((v) => v.n)} +${c.left.length}`),
    [
      'S2B_43QBA_20180103 0,2 +0',
      'S2B_43QBB_20180103 0,2,3,10 +0',
      'S2A_43QBB_20180118 0 +0',
      'S2A_43QBB_20180227 0 +1',
      'S2B_43QBB_20180302 1,2 +2',
    ],
  )
  // the pair is the lowest and the highest suffix of the versions that have a COG pair
  assert.deepEqual(
    captures.map((c) => [pairOf(c).low.n, pairOf(c).high.n].join('-')),
    ['0-2', '0-10', '0-0', '0-0', '1-2'],
  )
  assert.equal(pairOf(captures[1]!).high.item.baseline, '05.00') // the item of the highest suffix, not only its number
  // the first two captures with two or more versions, oldest first; a day that may still be filling is not complete
  const keys = (n: number, open: string | null) => pickCaptures(captures, n, open).map((c) => c.key.slice(4))
  assert.deepEqual(keys(2, null), ['43QBA_20180103', '43QBB_20180103'])
  assert.deepEqual(keys(3, null), ['43QBA_20180103', '43QBB_20180103', '43QBB_20180302'])
  assert.deepEqual(keys(3, '20180302'), ['43QBA_20180103', '43QBB_20180103'])
  assert.deepEqual(keys(3, '20180103'), [])

  // the bars, "changed/none:verdict": both ends in; under 20 pairs with a verdict nothing is concluded whatever the share
  const table =
    '19/0:INCONCLUSIVE 0/19:INCONCLUSIVE 5/15:PASS 4/16:WEAK 2/18:WEAK 1/19:FAIL 0/20:FAIL 2/38:FAIL 3/37:WEAK 10/10:PASS'
  for (const row of table.split(' ')) {
    const [counts, want] = row.split(':')
    const [c, n] = counts!.split('/').map(Number)
    assert.equal(verdictOf(c!, n!), want, row)
  }
  // the denominator is the pairs with a verdict, abstentions are counted apart, the split is by the baselines
  const v = { id: '', n: 0, visualSha256: '' }
  const fake = (state: State, sameBaseline: boolean | null, still = false): Row => ({
    low: { ...v, baseline: '00.01', notClear: 0.1 },
    high: { ...v, baseline: '05.00', notClear: 0.3 },
    sameBaseline,
    fingerprintsEqual: still,
    scl: { cells: 100, differ: still ? 0 : 10, share: still ? 0 : 0.1, top: [] },
    change: { state, hectares: state === 'changed' ? 1 : null },
  })
  const many = (n: number, ...a: Parameters<typeof fake>) => Array.from({ length: n }, () => fake(...a))
  const mix = [
    ...many(4, 'changed', false),
    ...many(16, 'nothing', false, true),
    ...[fake('most-differs', false), fake('not-enough-ground', false), fake('outline-too-small', true)],
    ...[fake('changed', true), fake('nothing', null)],
  ]
  const s = groupsOf(mix)
  const head = (x: Stats) => [x.pairs, x.verdicts, x.changed, x.nothing, x.abstained, x.verdict]
  assert.deepEqual(head(s.all), [25, 22, 5, 17, 3, 'WEAK'])
  assert.deepEqual(head(s.same), [2, 1, 1, 0, 1, 'INCONCLUSIVE'])
  assert.deepEqual(head(s.repro), [22, 20, 4, 16, 2, 'WEAK'])
  assert.deepEqual(s.all.abstentions, { 'not-enough-ground': 1, 'outline-too-small': 1, 'most-differs': 1 })
  assert.deepEqual([s.all.equalFingerprints, s.all.sclIdentical, s.all.changedRate], [16, 16, 5 / 22])
  assert.deepEqual([s.all.sclPooledShare, s.all.sclMedianShare], [90 / 2500, 0])
  assert.equal(statsOf(mix.slice(0, 19)).verdict, 'INCONCLUSIVE') // 19 with a verdict
  assert.deepEqual([statsOf([]).verdicts, Number.isNaN(statsOf([]).changedRate), pct(NaN)], [0, true, 'n/a'])

  // the SCL difference: cells of the square, weighted as sclStats counts them (2 x 2 sub-cells a pixel)
  const win: Window = [10, 20, 13, 22] // 3 x 2 pixels
  const mask = new Uint8Array(6 * 4).fill(1)
  mask.fill(0, 0, 2) // pixel 0 loses the top row of its cells (2 of 4 left)
  const was = Uint8Array.of(4, 4, 9, 4, 5, 5)
  const now = Uint8Array.of(8, 5, 9, 4, 5, 3)
  const d = classDiff(was, now, mask, win, 2)
  assert.deepEqual([d.cells, d.differ, d.share], [22, 2 + 4 + 4, 10 / 22]) // pixel 0 (2 cells) 4>8, pixel 1 4>5, pixel 5 5>3
  assert.deepEqual(
    d.top.map((t) => t.move),
    ['4>5', '5>3', '4>8'],
  )
  assert.equal(classDiff(was, was, mask, win, 2).differ, 0)

  // the rule, called the way the report calls it, on a small grid: a block of ground that differs, and the marks
  const ring = squareAround(73, 19, 2000)
  const aoi: AoiGeometry = { kind: 'site', rings: [ring] }
  const box = summarizeAoi({ kind: 'site', geometry: { type: 'Polygon', coordinates: [ring] } })
  assert.ok(box.ok)
  const grid = makeDisplayGrid(box.summary.bbox, 128)
  const inside = rasterizeOnGrid(aoi, grid)
  const n = grid.width * grid.height
  const blob = (x: number, y: number) => x >= 56 && x < 68 && y >= 20 && y < 32 // 12 x 12 pixels, in the top middle ninth of the square
  const picture = (lifted: boolean) => {
    const rgba = new Uint8ClampedArray(n * 4)
    for (let i = 0; i < n; i++) {
      const up = lifted && blob(i % grid.width, Math.floor(i / grid.width)) ? 100 : 0
      rgba.set([120 + up, 110 + up, 100 + up, 255], i * 4)
    }
    return rgba
  }
  const shot = (lifted: boolean, mark = 0) =>
    ({
      frame: { display: { rgba: picture(lifted) } },
      q: { invalid: new Uint8Array(n).fill(mark) },
    }) as unknown as Shot
  const [flat, lifted, masked] = [shot(false), shot(true), shot(true, 1)]
  const hit = ruleOn(flat, lifted, grid, inside)
  assert.equal(ruleOn(flat, flat, grid, inside).state, 'nothing')
  assert.equal(ruleOn(flat, masked, grid, inside).state, 'not-enough-ground')
  assert.ok(hit.state === 'changed' && hit.patches === 1 && hit.hectares > 4 && hit.hectares < 6)
  // ... and where: the block's hectares, all of them, in the ninth that holds it
  const nine = ninthsHa(flat, lifted, grid, inside)
  assert.deepEqual(
    nine.map((v) => (v === 0 ? 0 : v === null ? -1 : 1)),
    [0, 1, 0, 0, 0, 0, 0, 0, 0],
  )
  assert.ok(hit.state === 'changed' && Math.abs(nine[1]! - hit.hectares) < 1e-9)
}

async function main(): Promise<void> {
  selfTest()
  if (process.argv.includes('--self-test')) {
    console.log('self-test: ok')
    return
  }
  mkdirSync(CACHE, { recursive: true })
  const ranAt = new Date().toISOString()
  log(
    `\n=== P27 stage A, ${ranAt}: ${Object.keys(EXAMPLES).length} places, ${PERIODS.map((p) => p.id).join(' and ')} ===`,
  )
  const [pairs, skipped, places]: [PairRec[], string[], PlaceRec[]] = [[], [], []]
  for (const [id, ex] of Object.entries(EXAMPLES)) {
    const r = await runPlace(id, ex)
    pairs.push(...r.pairs)
    skipped.push(...r.skipped)
    places.push(r.place)
  }
  const md = summaryMd(pairs, places, skipped, ranAt)
  const g = groupsOf(pairs)
  const results = {
    probe: 'P27 stage A',
    rule: { PERIODS, PER_PERIOD, MAX_SIDE, SUB, BARS, CHANGE_CONSTANTS },
    verdict: g.all.verdict,
    stats: { all: g.all, sameBaseline: g.same, reprocessed: g.repro },
    places,
    pairs,
    skipped,
    // Everything that differs between two runs on one cache is below.
    ranAt,
    download: traffic,
  }
  put(`${OUT}/results.json`, JSON.stringify(results, null, 2))
  put(`${OUT}/summary.md`, md)
  log(
    `done: ${pairs.length} pairs, ${skipped.length} skipped, verdict ${g.all.verdict}; this run ${traffic.reqs} requests, ${(traffic.bytes / 1e6).toFixed(2)} MB`,
  )
  console.log(`\n${md}`)
}

await main()
