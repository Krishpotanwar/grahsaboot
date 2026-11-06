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
const lookup = (
  at: [number, number],
  years = YEARS,
  f: Parameters<typeof aefFiles>[4] = serve(),
  signal?: AbortSignal,
) => aefFiles(at[0], at[1], 2000, years, f, signal)

describe('aefFiles', () => {
  it('finds the airport in both years, and the window of its square in the file', async () => {
    const f = serve()
    // The point is row 5302, column 4269 of TILE (probed 2026-11-03), inside the window. The window is 204 by 202 pixels: 2 km at
    // 10 m, and a little more where the square is turned against the grid. Its edges are 4167.996, 5201.535, 4370.483 and 5402.835
    // pixels: the first two are floors, the last two ceilings.
    expect(await lookup(AIRPORT, YEARS, f)).toEqual({
      ok: true,
      zone: '43N',
      files: [P17, P25],
      window: [4167, 5201, 4371, 5403],
    })
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/aef/43N.json']) // the zone's file, once, for both years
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

  it('says OFFLINE when the zone file cannot be fetched, and does not throw', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const broken = vi.fn(async () => new Response('', { status: 503 }))
    for (const f of [down, broken])
      for (const signal of [undefined, new AbortController().signal])
        // a signal that is not aborted changes nothing
        expect(await lookup(AIRPORT, YEARS, f, signal)).toEqual({ ok: false, reason: 'OFFLINE' })
  })

  it('uses only the entries of a zone file that are files: junk is NOT_COVERED, never a TypeError', async () => {
    const air = { year: 2017, path: P17, ...TILE }
    // A null threw a TypeError; the last two would be picked for the airport in 2017 if they were taken for files.
    const junk = [null, 7, 'x', [], { ...air, path: 5 }, { ...air, path: 'west-as-text', west: '254240' }]
    for (const files of [[null], junk])
      expect(await lookup(AIRPORT, YEARS, serve({ files }))).toEqual({ ok: false, reason: 'NOT_COVERED' })
    const mixed = serve({ ...ZONE, files: [...junk, ...ZONE.files] })
    expect(await lookup(AIRPORT, YEARS, mixed)).toMatchObject({ ok: true, files: [P17, P25] })
  })

  it('throws a RangeError for arguments no place can have (a caller bug), and fetches nothing', async () => {
    const f = serve()
    const [lon, lat] = AIRPORT
    const bad: Array<[number, number, number, [number, number]]> = [
      [lon, lat, 0, YEARS],
      [lon, lat, -5, YEARS],
      [lon, lat, NaN, YEARS],
      [NaN, lat, 2000, YEARS],
      [lon, Infinity, 2000, YEARS],
      [lon, lat, 2000, [2025, 2017]], // the years are before, then after
      [lon, lat, 2000, [2025, 2025]],
      [lon, lat, 2000, [2017.5, 2025]], // and whole numbers: text years are in order as text, and would find no file
      [lon, lat, 2000, ['2017', '2025'] as unknown as [number, number]],
    ]
    for (const args of bad) await expect(aefFiles(...args, f), args.join()).rejects.toThrow(RangeError)
    expect(f).not.toHaveBeenCalled()
  })

  it('passes the signal on to the fetch, and a cancel rejects with the abort error: it is not OFFLINE', async () => {
    const ctl = new AbortController()
    // Like a real fetch: it never answers, and rejects with the signal's reason once the signal is aborted (at once if it is).
    const hang = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_, reject) => {
          const s = init?.signal
          if (s?.aborted) reject(s.reason)
          else s?.addEventListener('abort', () => reject(s.reason))
        }),
    )
    const pending = lookup(AIRPORT, YEARS, hang, ctl.signal)
    expect(hang).toHaveBeenCalledWith('/aef/43N.json', { signal: ctl.signal })
    ctl.abort()
    await expect(pending).rejects.toBe(ctl.signal.reason)
    expect(ctl.signal.reason.name).toBe('AbortError')
    await expect(lookup(AIRPORT, YEARS, hang, ctl.signal)).rejects.toBe(ctl.signal.reason) // already aborted at the call
  })

  it('lets an abort win over any answer, from a fetch that ignores the signal too', async () => {
    const ctl = new AbortController()
    ctl.abort(new Error('the outline moved'))
    const notFound = vi.fn(async () => new Response('', { status: 404 }))
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    // The airport's answer, NOT_COVERED, and OFFLINE: none of them is returned after the cancel.
    for (const f of [serve(), notFound, down])
      await expect(lookup(AIRPORT, YEARS, f, ctl.signal)).rejects.toBe(ctl.signal.reason)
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
