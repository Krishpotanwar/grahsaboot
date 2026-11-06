// `npm run aef:index` (plan Task 9): Google's public index of the AlphaEarth yearly files, cut to the UTM zones that cover India.
// The index is one CSV of every file (about 800 MB). It is streamed once, line by line, and never saved whole; only the rows of
// zones 42N to 47N are kept, one public/aef/<zone>.json each: `{ zone, files: [{ year, path, west, south, east, north }] }`, the
// box in the zone's UTM metres. A page fetches one on demand (src/explore/aefLookup.ts); nothing here is bundled. `path` is the file's
// name under the index's own prefix, which is also its name under config.aefBase on the mirror. Nothing is written until the whole
// stream has been read and checked, so a failed run leaves the folder as it was. Run it again when Google adds a year.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import type { AefFile } from '../src/explore/aefLookup.ts'

const INDEX_URL =
  'https://storage.googleapis.com/alphaearth_foundations/satellite_embedding/v1/annual/aef_index.csv'
const PREFIX = 'gs://alphaearth_foundations/satellite_embedding/v1/annual/'
const ZONES = ['42N', '43N', '44N', '45N', '46N', '47N'] // 66 to 102 degrees east: all of India
const HEADER = 'WKT,crs,path,year,utm_zone,utm_west,utm_south,utm_east,utm_north' // what the first columns must be
const OUT = new URL('../public/aef/', import.meta.url)
const PATH = /^(\d{4})\/(\d{1,2}[NS])\/[^/,"]+\.tiff$/ // <year>/<zone>/<id>.tiff

/** A line of the index as a file of a wanted zone, or null for any other zone. The first field (the footprint, quoted and full of
 * commas) is skipped by cutting after its closing quote. A row that is not what the header promised stops the run. */
function parseLine(line: string): { zone: string; file: AefFile } | null {
  const f = line.slice(line.lastIndexOf('"') + 2).split(',') // crs, path, year, utm_zone, utm_west, utm_south, utm_east, utm_north, ...
  const zone = f[3] ?? ''
  if (!ZONES.includes(zone)) return null
  const path = f[1] ?? ''
  const m = path.startsWith(PREFIX) ? PATH.exec(path.slice(PREFIX.length)) : null
  const [west, south, east, north] = f.slice(4, 8).map(Number) as [number, number, number, number]
  if (
    !m ||
    Number(m[1]) !== Number(f[2]) ||
    m[2] !== zone ||
    ![west, south, east, north].every(Number.isFinite)
  )
    throw new Error(`INDEX_ROW:${line.slice(line.lastIndexOf('"'))}`)
  return { zone, file: { year: Number(f[2]), path: path.slice(PREFIX.length), west, south, east, north } }
}

// The self-check runs first, before any download.
const sample = (zone: string, year: number) =>
  `"POLYGON((72 18,73 18,73 19,72 19,72 18))",EPSG:326${zone.slice(0, 2)},${PREFIX}${year}/${zone}/abc-0000008192-0000008192.tiff,${year},${zone},254240,2048000,336160,2129920,72,18,73,19`
assert.deepEqual(parseLine(sample('43N', 2017)), {
  zone: '43N',
  file: {
    year: 2017,
    path: '2017/43N/abc-0000008192-0000008192.tiff',
    west: 254240,
    south: 2048000,
    east: 336160,
    north: 2129920,
  },
})
assert.equal(parseLine(sample('32N', 2017)), null) // not an India zone
assert.throws(() => parseLine(sample('43N', 2017).replace('2017,43N', '2018,43N')), /INDEX_ROW/) // year column and path disagree

const res = await fetch(INDEX_URL)
if (!res.ok || !res.body) throw new Error(`The index answered ${res.status}; the zone files are unchanged`)
const reader = res.body.getReader()
const decoder = new TextDecoder()
const kept = new Map<string, AefFile[]>(ZONES.map((z) => [z, []]))
let rest = ''
let bytes = 0
let rows = 0
let mark = 0
let first = true
const eat = (line: string) => {
  if (first) {
    first = false
    if (!line.startsWith(HEADER)) throw new Error(`INDEX_HEADER:${line.slice(0, 120)}`)
    return
  }
  if (!line) return
  rows++
  const row = parseLine(line)
  if (row) kept.get(row.zone)!.push(row.file)
}
for (;;) {
  const { done, value } = await reader.read()
  if (done) break
  bytes += value.length
  const lines = (rest + decoder.decode(value, { stream: true })).split('\n')
  rest = lines.pop() ?? ''
  lines.forEach(eat)
  if (bytes - mark >= 1e8) {
    mark = bytes
    console.error(`index: ${(bytes / 1e6).toFixed(0)} MB, ${rows} rows`)
  }
}
eat(rest + decoder.decode())
console.log(`index: ${(bytes / 1e6).toFixed(0)} MB, ${rows} rows`)

for (const [zone, files] of kept) if (!files.length) throw new Error(`INDEX_EMPTY_ZONE:${zone}`)
mkdirSync(OUT, { recursive: true })
for (const [zone, files] of kept) {
  files.sort((a, b) => a.year - b.year || (a.path < b.path ? -1 : 1))
  // One file per line: a regenerated zone shows in a diff as the rows that changed.
  const text = `{"zone":"${zone}","files":[\n${files.map((f) => JSON.stringify(f)).join(',\n')}\n]}\n`
  writeFileSync(new URL(`${zone}.json`, OUT), text)
  const years = new Set(files.map((f) => f.year)).size
  console.log(
    `public/aef/${zone}.json: ${files.length} files, ${years} years, ${text.length} bytes, ${gzipSync(text).length} bytes gzip`,
  )
}
