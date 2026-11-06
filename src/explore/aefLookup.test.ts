import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { fromUtm } from '../evidence/utm.ts'
import { aefFiles, type AefFile } from './aefLookup.ts'

// A fixture zone file: entries copied from the published index (public/aef/43N.json). TILE holds the Navi Mumbai airport square,
// EAST is the next tile of the same grid, ISLAND (Kavaratti, Lakshadweep) has no file before 2021.
const TILE = { west: 254240, south: 2048000, east: 336160, north: 2129920 }
const EAST = { west: 336160, south: 2048000, east: 418080, north: 2129920 }
const ISLAND = { west: 172320, south: 1146880, east: 254240, north: 1228800 }
const P17 = '2017/43N/xnq65g76rep82mqjw-0000008192-0000008192.tiff'
const P25 = '2025/43N/x3tian92cwfwxlcga-0000008192-0000008192.tiff'
const ZONE: { zone: string; files: AefFile[] } = {
  zone: '43N',
  files: [
    { year: 2017, path: P17, ...TILE },
    { year: 2025, path: P25, ...TILE },
    { year: 2017, path: '2017/43N/xscfuykeh65im0een-0000008192-0000000000.tiff', ...EAST },
    { year: 2025, path: '2025/43N/x7ds8ekjw0wx3rm8q-0000008192-0000000000.tiff', ...EAST },
    { year: 2021, path: '2021/43N/x5hzlesc6g1q51ur9-0000000000-0000000000.tiff', ...ISLAND },
    { year: 2025, path: '2025/43N/xy9lw2nl153x2rnh0-0000000000-0000000000.tiff', ...ISLAND },
  ],
}
const AIRPORT: [number, number] = [73.071, 18.9917] // row 5302, column 4269 of TILE (probed 2026-11-03)
const KAVARATTI: [number, number] = [72.636, 10.5626]
const SEA: [number, number] = [72.2, 15] // the Arabian Sea off Goa, on the zone 43 side of the 72 degree line
const YEARS: [number, number] = [2017, 2025]

/** A fetch that serves `body` at /aef/43N.json and answers 404 for any other zone, as the dev server and the assets do. */
const serve = (body: unknown = ZONE) =>
  vi.fn(async (url: string) =>
    url === '/aef/43N.json'
      ? new Response(typeof body === 'string' ? body : JSON.stringify(body))
      : new Response('', { status: 404 }),
  )
const lookup = (at: [number, number], years = YEARS, f: Parameters<typeof aefFiles>[4] = serve()) =>
  aefFiles(at[0], at[1], 2000, years, f)

describe('aefFiles', () => {
  it('finds the airport in both years, and a window of about 200 pixels round its row and column', async () => {
    const f = serve()
    const r = await lookup(AIRPORT, YEARS, f)
    expect(r).toMatchObject({ ok: true, zone: '43N', files: [P17, P25] })
    if (!r.ok) throw new Error('not ok')
    const [x0, y0, x1, y1] = r.window
    expect([x0 <= 4269 && 4269 < x1, y0 <= 5302 && 5302 < y1]).toEqual([true, true])
    // 2 km at 10 m, and a little more where the square is turned against the grid; centred on the point (4269.2, 5302.2)
    for (const side of [x1 - x0, y1 - y0]) {
      expect(side).toBeGreaterThanOrEqual(200)
      expect(side).toBeLessThan(210)
    }
    expect(Math.abs((x0 + x1) / 2 - 4269.2)).toBeLessThan(1)
    expect(Math.abs((y0 + y1) / 2 - 5302.2)).toBeLessThan(1)
    expect(f).toHaveBeenCalledTimes(1) // the zone's file, once, for both years
    expect(f).toHaveBeenCalledWith('/aef/43N.json')
  })

  it('returns the files in the order of the years asked for', async () => {
    expect(await lookup(AIRPORT, [2025, 2017])).toMatchObject({ ok: true, files: [P25, P17] })
  })

  it('says SPANS for a square across a file edge, a zone edge, or two files cut differently in the two years', async () => {
    const [lon, lat] = fromUtm(32643, [336160, 2101022]) // on the edge between TILE and EAST
    expect(await lookup([lon, lat])).toEqual({ ok: false, reason: 'SPANS' })
    expect(await lookup([78, 17.4])).toEqual({ ok: false, reason: 'SPANS' }) // the line between zones 43 and 44
    const shifted = {
      ...ZONE,
      files: ZONE.files.map((f) => (f.path === P25 ? { ...f, west: f.west - 10 } : f)),
    }
    expect(await lookup(AIRPORT, YEARS, serve(shifted))).toEqual({ ok: false, reason: 'SPANS' })
  })

  it('says NOT_COVERED for a point in the sea, a zone with no file, and a place with a file in only one year', async () => {
    expect(await lookup(SEA)).toEqual({ ok: false, reason: 'NOT_COVERED' })
    expect(await lookup([8.54, 47.37])).toEqual({ ok: false, reason: 'NOT_COVERED' }) // zone 32: no file of ours
    expect(await lookup(AIRPORT, [2016, 2025])).toEqual({ ok: false, reason: 'NOT_COVERED' }) // no file of 2016
    expect(await lookup(KAVARATTI, YEARS)).toEqual({ ok: false, reason: 'NOT_COVERED' }) // nothing there before 2021
    expect(await lookup(KAVARATTI, [2021, 2025])).toMatchObject({ ok: true, zone: '43N' })
  })

  it('says NOT_COVERED when the answer for a zone with no file is the page itself, as the Worker gives it', async () => {
    const page = vi.fn(async () => new Response('<!doctype html><title>GrahSaboot</title>'))
    expect(await lookup(AIRPORT, YEARS, page)).toEqual({ ok: false, reason: 'NOT_COVERED' })
  })

  it('says OFFLINE when the zone file cannot be fetched, and never throws', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const broken = vi.fn(async () => new Response('', { status: 503 }))
    for (const f of [down, broken])
      expect(await lookup(AIRPORT, YEARS, f)).toEqual({ ok: false, reason: 'OFFLINE' })
  })

  it('reads the committed zone files: the airport and the sea give the same answers there', async () => {
    const real = readFileSync(new URL('../../public/aef/43N.json', import.meta.url), 'utf8')
    const f = serve(real)
    expect(await lookup(AIRPORT, YEARS, f)).toMatchObject({ ok: true, zone: '43N', files: [P17, P25] })
    expect(await lookup(SEA, YEARS, f)).toEqual({ ok: false, reason: 'NOT_COVERED' })
  })

  it('has one file per India zone, 42N to 47N, in the shape the lookup and the worker read', () => {
    for (const zone of ['42N', '43N', '44N', '45N', '46N', '47N']) {
      const z = JSON.parse(readFileSync(new URL(`../../public/aef/${zone}.json`, import.meta.url), 'utf8'))
      expect(z.zone).toBe(zone)
      expect(z.files.length).toBeGreaterThan(1000)
      for (const f of z.files as AefFile[]) {
        expect(f.path.startsWith(`${f.year}/${zone}/`) && f.path.endsWith('.tiff'), f.path).toBe(true)
        expect([f.west < f.east, f.south < f.north], f.path).toEqual([true, true])
      }
    }
  })
})
