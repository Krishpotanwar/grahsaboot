/*
 * The gallery's pre-rendered pictures (plan F1): for every case of src/data/gallery.ts, the real Sentinel-2 pass of its example's
 * `before` day and of its `after` day, read from the live services the way the app reads them, shrunk to webp, and written as
 * files the home page fetches when it shows them. The list of what was written is src/data/gallery-frames.ts: nothing is typed in.
 *
 *   example (src/data/examples.ts: the square, `before`, `after`)
 *     -> searchSentinel2 for that one day (Earth Search, Planetary Computer when it does not answer), then selectPerDate: the scene
 *        that holds the whole square. The same pick the workbench makes for that date, so "Run it live" opens on this very picture.
 *     -> runQuality: no more than 5% of the square under cloud (SCL 8, 9, 10: how the candidates were checked) and no gaps in the scene
 *     -> runFrame: the display picture on ONE grid, 400 by 400 (the time-lapse's grid for a 2 km square: it holds 100 m of padding
 *        round the square, where nothing is read)
 *     -> sharp: cut to the square's own pixels, webp without a colour profile or any metadata
 *                                                                           public/gallery/<id>/<date>.<hash8>.webp
 *   Every case is read first and only then is anything written, so a failed case leaves the folder as it was. Pictures with an old
 *   hash are deleted, and src/data/gallery-frames.ts is written last. Run again, the same pixels give the same names.
 *
 *   Every case measures what it shows. The change rule of the report (src/evidence/change.ts) is run on each pair twice, on the
 *   time-lapse's grid and on the report's own (what "Run it live" ends in: 1024 pixels with their padding, the square as the
 *   outline), and its measured sentence is printed. A case that shows a change ('change') must state a changed area on both, and a
 *   quiet place ('empty') must find nothing on both; one that does not stops the run before anything is written, and it has to be
 *   framed again (a bigger square, or one on the edge of the works) or swapped.
 *
 * Run: npx tsx scripts/gallery/render.mts
 * Only some cases, when the catalogue changed for those places: every other case keeps its pictures and its entry, as they are.
 *      npx tsx scripts/gallery/render.mts id [id ...]
 * Try a case before keeping it, writing nothing (add its example and its entry in src/data/gallery.ts first):
 *      npx tsx scripts/gallery/render.mts --dry [id ...]
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { EXAMPLES } from '../../src/data/examples.ts'
import { GALLERY_FRAMES } from '../../src/data/gallery-frames.ts'
import { GALLERY, type GalleryFrame } from '../../src/data/gallery.ts'
import {
  makeDisplayGrid,
  openCogUrl,
  rasterizeOnGrid,
  toMercator,
  type AoiGeometry,
  type DisplayGrid,
  type LonLat,
} from '../../src/evidence/index.ts'
import type { ChangeResult } from '../../src/evidence/change.ts'
import { summarizeAoi, toAoiGeometry, type Bbox } from '../../src/geo/aoi.ts'
import { measuredText } from '../../src/report/measured.ts'
import { resolveItemHrefs } from '../../src/stac/pc.ts'
import { searchSentinel2 } from '../../src/stac/search.ts'
import { selectPerDate } from '../../src/stac/select.ts'
import type { S2Item } from '../../src/stac/types.ts'
import { runChange, runFrame, runQuality } from '../../src/workers/imagery-core.ts'

const OUT = 'public/gallery'
const LIST = 'src/data/gallery-frames.ts'
/** The side of the grid in pixels, as the time-lapse sets it for a 2 km square: about two to a 10 m pixel, padding included. */
const SIDE_PX = 400
/** The side of the report's grid (src/screens/Report.tsx asks for 1024). */
const REPORT_SIDE_PX = 1024
// shortcut: one quality for every picture, a case that goes over the cap stops the run. Lower it here if that ever happens.
const WEBP = { quality: 82, effort: 6, smartSubsample: true }
const CASE_MAX_BYTES = 250_000
const MAX_CLOUD = 0.05
const MAX_NODATA = 0.01
/** What goes into the generated file between quotes: nothing that would need escaping. */
const PLAIN = /^[A-Za-z0-9_./-]+$/
/** What the change rule has to say of a pair for a case to show what it claims. */
const WANT = { change: 'changed', empty: 'nothing' } as const

/** One picture as the change rule reads it: display pixels on a grid, the mark of what is not clear, and how clear it is. */
interface Read {
  rgba: Uint8ClampedArray
  invalid: Uint8Array | undefined
  clearPct: number
  cloud: number
  nodata: number
}
interface Shot {
  date: string
  sceneId: string
  webp: Buffer
  width: number
  height: number
  read: Read
}
interface Measured {
  grid: 'time-lapse' | 'report'
  change: ChangeResult
  text: string
}
interface Rendered {
  id: string
  expect: 'change' | 'empty'
  shots: Shot[]
  measured: Measured[]
}
interface Where {
  bbox: Bbox
  ring: LonLat[]
  aoi: AoiGeometry
  grid: DisplayGrid
}

const deps = { openCog: (href: string, signal?: AbortSignal) => openCogUrl(href, signal) }
const kb = (n: number) => (n / 1000).toFixed(1)

/** The square's own pixels in a grid: makeDisplayGrid pads at least 100 m round it, and only the square is read. Rounded inwards. */
function squareBox(grid: DisplayGrid, bbox: Bbox) {
  const [x0, y0] = toMercator([bbox[0], bbox[1]])
  const [x1, y1] = toMercator([bbox[2], bbox[3]])
  const px = (grid.maxX - grid.minX) / grid.width
  const py = (grid.maxY - grid.minY) / grid.height
  const left = Math.ceil((x0 - grid.minX) / px)
  const top = Math.ceil((grid.maxY - y1) / py)
  return {
    left,
    top,
    width: Math.floor((x1 - grid.minX) / px) - left,
    height: Math.floor((grid.maxY - y0) / py) - top,
  }
}

/** The scene of `date` that holds the whole square, as the workbench would pick it. */
async function pick(id: string, date: string, { bbox, ring }: Where): Promise<S2Item> {
  const found = await searchSentinel2({ bbox, from: date, to: date })
  const best = selectPerDate(found.items, ring).find((c) => c.date === date)
  if (!best?.coversAoi)
    throw new Error(
      `${id} ${date}: no scene of that day holds the whole square (${found.items.length} found)`,
    )
  return resolveItemHrefs(best.item)
}

async function read(item: S2Item, aoi: AoiGeometry, grid: DisplayGrid): Promise<Read> {
  const q = await runQuality(deps, { item, aoi, grid })
  const { counts, total, nodataFraction, clearFraction } = q.stats
  const frame = await runFrame(deps, { item, level: 0, aoi, grid })
  return {
    rgba: frame.display.rgba,
    invalid: q.invalid,
    clearPct: Math.round(clearFraction * 100),
    cloud: (counts[8]! + counts[9]! + counts[10]!) / total,
    nodata: nodataFraction,
  }
}

/** The picture of one scene for the gallery: read on the time-lapse's grid, held to the cloud and gap limits, cut to the square. */
async function shoot(id: string, item: S2Item, { bbox, aoi, grid }: Where): Promise<Shot> {
  const r = await read(item, aoi, grid)
  if (!(r.cloud <= MAX_CLOUD) || !(r.nodata <= MAX_NODATA))
    throw new Error(
      `${id} ${item.date} ${item.id}: ${(r.cloud * 100).toFixed(1)}% of the square under cloud, ${(r.nodata * 100).toFixed(1)}% without data`,
    )
  const box = squareBox(grid, bbox)
  const webp = await sharp(Buffer.from(r.rgba.buffer, r.rgba.byteOffset, r.rgba.byteLength), {
    raw: { width: grid.width, height: grid.height, channels: 4 },
  })
    .extract(box)
    .removeAlpha()
    .webp(WEBP)
    .toBuffer()
  console.log(
    `  ${item.date}  ${item.id}  ${item.collection === 'sentinel-2-l2a' ? '' : `[${item.collection}] `}clear view ${r.clearPct}%  cloud ${(r.cloud * 100).toFixed(1)}%  webp ${kb(webp.length)} KB  ${box.width}x${box.height}`,
  )
  return { date: item.date, sceneId: item.id, webp, width: box.width, height: box.height, read: r }
}

/** The change rule on the pair as the grid reads it, and the sentence the report would print for it. */
function measure(
  name: Measured['grid'],
  items: [S2Item, S2Item],
  reads: [Read, Read],
  grid: DisplayGrid,
  inside?: Uint8Array,
): Measured {
  const change = runChange({
    first: { rgba: reads[0].rgba, invalid: reads[0].invalid },
    last: { rgba: reads[1].rgba, invalid: reads[1].invalid },
    grid,
    ...(inside ? { inside } : {}),
  })
  const picture = (i: 0 | 1) => ({
    date: items[i].date,
    clearPct: reads[i].clearPct,
    sunElevation: items[i].sunElevation ?? null,
  })
  const text = measuredText({ change, before: picture(0), after: picture(1), grid }).findings.join(' ')
  console.log(`  ${name} grid: ${change.state}. ${text}`)
  return { grid: name, change, text }
}

async function render(id: string, expect: Rendered['expect']): Promise<Rendered> {
  const ex = EXAMPLES[id]
  if (!ex?.before || !ex.after) throw new Error(`${id}: not an example with a before and an after`)
  const sum = summarizeAoi(ex.aoi)
  if (!sum.ok) throw new Error(`${id}: the square is not valid: ${JSON.stringify(sum.issues)}`)
  if (ex.aoi.kind !== 'site') throw new Error(`${id}: a gallery case is a square`)
  const where: Where = {
    bbox: sum.summary.bbox,
    ring: ex.aoi.geometry.coordinates[0]!,
    aoi: toAoiGeometry(ex.aoi),
    grid: makeDisplayGrid(sum.summary.bbox, SIDE_PX, 0),
  }
  console.log(`${id} (${expect}), ${ex.before} to ${ex.after}, ${(sum.summary.areaKm2 * 100).toFixed(0)} ha`)
  const items: [S2Item, S2Item] = [await pick(id, ex.before, where), await pick(id, ex.after, where)]
  const shots = [await shoot(id, items[0], where), await shoot(id, items[1], where)] as [Shot, Shot]
  const total = shots.reduce((n, s) => n + s.webp.length, 0)
  if (total > CASE_MAX_BYTES)
    throw new Error(`${id}: ${kb(total)} KB of pictures, over the ${kb(CASE_MAX_BYTES)} KB a case may take`)
  console.log(`  ${kb(total)} KB in all`)
  const timelapse = measure('time-lapse', items, [shots[0].read, shots[1].read], where.grid)
  const grid = makeDisplayGrid(sum.summary.bbox, REPORT_SIDE_PX)
  const reads: [Read, Read] = [await read(items[0], where.aoi, grid), await read(items[1], where.aoi, grid)]
  const report = measure('report', items, reads, grid, rasterizeOnGrid(where.aoi, grid))
  return { id, expect, shots, measured: [timelapse, report] }
}

/** Writes one case's pictures, deletes the ones that carry an old hash, and returns its frames for the list. */
function write({ id, shots }: Rendered): GalleryFrame[] {
  const dir = join(OUT, id)
  mkdirSync(dir, { recursive: true })
  const frames = shots.map((s): GalleryFrame => {
    const hash = createHash('sha256').update(s.webp).digest('hex').slice(0, 8)
    writeFileSync(join(dir, `${s.date}.${hash}.webp`), s.webp)
    return {
      date: s.date,
      sceneId: s.sceneId,
      file: `${id}/${s.date}.${hash}.webp`,
      width: s.width,
      height: s.height,
    }
  })
  for (const name of readdirSync(dir))
    if (!frames.some((f) => f.file === `${id}/${name}`)) rmSync(join(dir, name))
  return frames
}

const frameText = (f: GalleryFrame) =>
  [
    '    {',
    `      date: '${f.date}',`,
    `      sceneId: '${f.sceneId}',`,
    `      file: '${f.file}',`,
    `      width: ${f.width},`,
    `      height: ${f.height},`,
    '    },',
  ].join('\n')

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const ids = args.filter((a) => !a.startsWith('--'))
const unknown = ids.filter((id) => !Object.hasOwn(GALLERY, id))
if (unknown.length) throw new Error(`not a gallery case: ${unknown.join(', ')}`)

// Everything is read before anything is written.
const rendered: Rendered[] = []
for (const [id, c] of Object.entries(GALLERY))
  if (!ids.length || ids.includes(id)) rendered.push(await render(id, c.expect))

const off = rendered.flatMap((r) =>
  r.measured
    .filter((m) => m.change.state !== WANT[r.expect])
    .map((m) => `${r.id} (${r.expect}) on the ${m.grid} grid: ${m.change.state}. ${m.text}`),
)
if (dry) {
  console.log(
    `dry run: nothing written. Cases that do not measure what they show: ${off.length ? `\n  ${off.join('\n  ')}` : 'none'}`,
  )
  process.exit(0)
}
if (off.length)
  throw new Error(`a case does not measure what it shows: frame it again or swap it.\n  ${off.join('\n  ')}`)
for (const r of rendered)
  for (const s of [r.id, ...r.shots.flatMap((p) => [p.date, p.sceneId])])
    if (!PLAIN.test(s))
      throw new Error(`${r.id}: "${s}" is not plain text, and it goes into the generated list between quotes`)

mkdirSync(OUT, { recursive: true })
// shortcut: a named run keeps the other cases as the list holds them, a case that has left src/data/gallery.ts included. Run without names to refresh the list itself.
const all = {
  ...(ids.length ? GALLERY_FRAMES : {}),
  ...Object.fromEntries(rendered.map((r) => [r.id, write(r)])),
}
for (const dir of readdirSync(OUT, { withFileTypes: true }))
  if (dir.isDirectory() && !Object.hasOwn(all, dir.name))
    rmSync(join(OUT, dir.name), { recursive: true, force: true })

const body = Object.entries(all)
  .map(([id, frames]) => `  '${id}': [\n${frames.map(frameText).join('\n')}\n  ],`)
  .join('\n')
writeFileSync(
  LIST,
  `// GENERATED by scripts/gallery/render.mts. Do not edit: run the script.\nimport type { GalleryFrame } from './gallery.ts'\n\nexport const GALLERY_FRAMES: Record<string, GalleryFrame[]> = {\n${body}\n}\n`,
)
console.log(
  `wrote ${rendered.flatMap((r) => r.shots).length} pictures for ${rendered.length} cases, and ${LIST}`,
)
