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
 *   The change rule of the report (src/evidence/change.ts) is run on each pair and its measured sentence is printed. A quiet place
 *   ('empty') whose pair shows a changed patch is not quiet: the run stops before writing, and the place has to be swapped.
 *
 * Run: npx tsx scripts/gallery/render.mts
 * Try a case before keeping it, writing nothing (add its example and its entry in src/data/gallery.ts first):
 *      npx tsx scripts/gallery/render.mts --dry [id ...]
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { EXAMPLES } from '../../src/data/examples.ts'
import { GALLERY, type GalleryFrame } from '../../src/data/gallery.ts'
import {
  makeDisplayGrid,
  openCogUrl,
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
import { runChange, runFrame, runQuality } from '../../src/workers/imagery-core.ts'

const OUT = 'public/gallery'
const LIST = 'src/data/gallery-frames.ts'
/** The side of the grid in pixels, as the time-lapse sets it for a 2 km square: about two to a 10 m pixel, padding included. */
const SIDE_PX = 400
// shortcut: one quality for every picture, a case that goes over the cap stops the run. Lower it here if that ever happens.
const WEBP = { quality: 82, effort: 6, smartSubsample: true }
const CASE_MAX_BYTES = 250_000
const MAX_CLOUD = 0.05
const MAX_NODATA = 0.01
/** What goes into the generated file between quotes: nothing that would need escaping. */
const PLAIN = /^[A-Za-z0-9_./-]+$/

interface Shot {
  date: string
  sceneId: string
  webp: Buffer
  width: number
  height: number
  rgba: Uint8ClampedArray
  invalid: Uint8Array | undefined
  clearPct: number
  cloudPct: number
  sunElevation: number | null
}
interface Rendered {
  id: string
  expect: 'change' | 'empty'
  shots: Shot[]
  change: ChangeResult
  measured: string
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

async function shoot(
  id: string,
  date: string,
  where: { bbox: Bbox; ring: LonLat[]; aoi: AoiGeometry; grid: DisplayGrid },
): Promise<Shot> {
  const { bbox, ring, aoi, grid } = where
  const found = await searchSentinel2({ bbox, from: date, to: date })
  const pick = selectPerDate(found.items, ring).find((c) => c.date === date)
  if (!pick?.coversAoi)
    throw new Error(
      `${id} ${date}: no scene of that day holds the whole square (${found.items.length} found)`,
    )
  const item = await resolveItemHrefs(pick.item)
  const q = await runQuality(deps, { item, aoi, grid })
  const { counts, total, nodataFraction, clearFraction } = q.stats
  const cloud = (counts[8]! + counts[9]! + counts[10]!) / total
  if (!(cloud <= MAX_CLOUD) || !(nodataFraction <= MAX_NODATA))
    throw new Error(
      `${id} ${date} ${item.id}: ${(cloud * 100).toFixed(1)}% of the square under cloud, ${(nodataFraction * 100).toFixed(1)}% without data`,
    )
  const frame = await runFrame(deps, { item, level: 0, aoi, grid })
  const { rgba } = frame.display
  const box = squareBox(grid, bbox)
  const webp = await sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
    raw: { width: grid.width, height: grid.height, channels: 4 },
  })
    .extract(box)
    .removeAlpha()
    .webp(WEBP)
    .toBuffer()
  const shot: Shot = {
    date,
    sceneId: item.id,
    webp,
    width: box.width,
    height: box.height,
    rgba,
    invalid: q.invalid,
    clearPct: Math.round(clearFraction * 100),
    cloudPct: cloud * 100,
    sunElevation: item.sunElevation ?? null,
  }
  console.log(
    `  ${date}  ${shot.sceneId}  ${found.source === 'sentinel-2-l2a' ? '' : `[${found.source}] `}clear view ${shot.clearPct}%  cloud ${shot.cloudPct.toFixed(1)}%  webp ${kb(webp.length)} KB  ${shot.width}x${shot.height}`,
  )
  return shot
}

async function render(id: string, expect: Rendered['expect']): Promise<Rendered> {
  const ex = EXAMPLES[id]
  if (!ex?.before || !ex.after) throw new Error(`${id}: not an example with a before and an after`)
  const sum = summarizeAoi(ex.aoi)
  if (!sum.ok) throw new Error(`${id}: the square is not valid: ${JSON.stringify(sum.issues)}`)
  if (ex.aoi.kind !== 'site') throw new Error(`${id}: a gallery case is a square`)
  const where = {
    bbox: sum.summary.bbox,
    ring: ex.aoi.geometry.coordinates[0]!,
    aoi: toAoiGeometry(ex.aoi),
    grid: makeDisplayGrid(sum.summary.bbox, SIDE_PX, 0),
  }
  console.log(`${id} (${expect}), ${ex.before} to ${ex.after}`)
  const shots = [await shoot(id, ex.before, where), await shoot(id, ex.after, where)]
  const total = shots.reduce((n, s) => n + s.webp.length, 0)
  if (total > CASE_MAX_BYTES)
    throw new Error(`${id}: ${kb(total)} KB of pictures, over the ${kb(CASE_MAX_BYTES)} KB a case may take`)
  const [a, b] = shots as [Shot, Shot]
  const change = runChange({
    first: { rgba: a.rgba, invalid: a.invalid },
    last: { rgba: b.rgba, invalid: b.invalid },
    grid: where.grid,
  })
  const picture = (s: Shot) => ({ date: s.date, clearPct: s.clearPct, sunElevation: s.sunElevation })
  const measured = measuredText({
    change,
    before: picture(a),
    after: picture(b),
    grid: where.grid,
  }).findings.join(' ')
  console.log(`  ${kb(total)} KB in all. Change rule: ${change.state}. ${measured}`)
  return { id, expect, shots, change, measured }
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
if (unknown.length || (ids.length && !dry))
  throw new Error(
    `${unknown.length ? `not a gallery case: ${unknown.join(', ')}. ` : ''}Cases can be named only with --dry: a run that writes covers them all.`,
  )

// Everything is read before anything is written.
const rendered: Rendered[] = []
for (const [id, c] of Object.entries(GALLERY))
  if (!ids.length || ids.includes(id)) rendered.push(await render(id, c.expect))
const notQuiet = rendered.filter((r) => r.expect === 'empty' && r.change.state === 'changed')
if (dry) {
  console.log(
    `dry run: nothing written. A quiet place that shows a changed patch: ${notQuiet.map((r) => r.id).join(', ') || 'none'}`,
  )
  process.exit(0)
}
if (notQuiet.length)
  throw new Error(
    `a quiet place shows a changed patch, so it is not quiet: swap it. ${notQuiet.map((r) => `${r.id}: ${r.measured}`).join(' | ')}`,
  )
for (const r of rendered)
  for (const s of [r.id, ...r.shots.flatMap((p) => [p.date, p.sceneId])])
    if (!PLAIN.test(s))
      throw new Error(`${r.id}: "${s}" is not plain text, and it goes into the generated list between quotes`)

mkdirSync(OUT, { recursive: true })
const all = Object.fromEntries(rendered.map((r) => [r.id, write(r)]))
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
console.log(`wrote ${Object.values(all).flat().length} pictures for ${rendered.length} cases, and ${LIST}`)
