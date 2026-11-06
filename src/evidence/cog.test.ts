import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { levelInfoFor, openCogBuffer, openCogUrl } from './cog.ts'
import { sha256Hex } from './frame.ts'
import type { Window } from './types.ts'
import {
  TCI_SHAPE,
  TCI_TRANSFORM,
  makeAef,
  makeTci,
  tciPixel,
  toArrayBuffer,
} from '../../tests/fixtures/scene.ts'
import { startFixtureServer } from '../../tests/fixtures/server.ts'
import { writeTiledTiff } from '../../tests/fixtures/tiff.ts'

const ASSET = { transform: TCI_TRANSFORM, shape: TCI_SHAPE }

/** A square RGB file, one level per entry of `sides`. Its bytes depend on their position: a misplaced block changes the hash. */
function rgbTiff(sides: number[], tile: number): Uint8Array {
  const levels = sides.map((side) => {
    const data = new Uint8Array(side * side * 3)
    for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 9)) & 255
    return { width: side, height: side, samples: 3 as const, tile, data }
  })
  return writeTiledTiff(levels, { epsg: 32644, originX: 300000, originY: 2341000, resX: 10, resY: 10 })
}

/** One file over HTTP with range support; `ranges` keeps the Range header of every request it gets. */
async function serveRanges(file: Uint8Array) {
  const ranges: string[] = []
  const server = createServer((req, res) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (!m) return void res.writeHead(416).end()
    ranges.push(req.headers.range!)
    const start = Number(m[1])
    const end = Math.min(Number(m[2]), file.length - 1)
    res.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${file.length}`,
      'content-length': end - start + 1,
    })
    res.end(file.subarray(start, end + 1))
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/file.tif`,
    ranges,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  }
}

/** The AlphaEarth-like file's values: signed, nearly every one different, and -128 (no data) at the corner. */
const aef = (x: number, y: number, k: number) =>
  x + y + k === 0 ? -128 : ((x * 31 + y * 17 + k * 53) % 255) - 127

/** The values of a read: geotiff hangs `width` and `height` on the arrays it returns, which `toEqual` would compare too. */
const values = (a: Int8Array) => Array.from(a)

/** What `aef` gives over the window `win` of a level whose pixels are `step` pixels of level 0 apart, for the bands, pixel after pixel. */
function aefValues(win: Window, bands: number[], step = 1): number[] {
  const out: number[] = []
  for (let y = win[1]; y < win[3]; y++)
    for (let x = win[0]; x < win[2]; x++) for (const k of bands) out.push(aef(x * step, y * step, k))
  return out
}

describe('cog', () => {
  let srv: { url: string; close(): Promise<void> }
  beforeAll(async () => {
    srv = await startFixtureServer(0)
  })
  afterAll(async () => {
    await srv.close()
  })

  it('exposes level sizes and reads an exact window', async () => {
    const cog = await openCogBuffer(toArrayBuffer(makeTci(false)))
    expect(cog.sizes).toEqual([
      { width: 256, height: 256 },
      { width: 128, height: 128 },
    ])
    const bytes = await cog.read(0, [92, 94, 203, 211], [0, 1, 2])
    expect(bytes.length).toBe(111 * 117 * 3)
    expect([...bytes.subarray(0, 3)]).toEqual(tciPixel(92, 94, false))
  })
  it('derives level geometry from STAC transform plus real sizes', async () => {
    const cog = await openCogBuffer(toArrayBuffer(makeTci(false)))
    expect(levelInfoFor(ASSET, cog, 0)).toMatchObject({
      originX: 300000,
      originY: 2341000,
      resX: 10,
      resY: 10,
    })
    expect(levelInfoFor(ASSET, cog, 1).resX).toBe(20)
    expect(() => levelInfoFor({ transform: TCI_TRANSFORM, shape: [1000, 1000] }, cog, 1)).toThrow(
      'COG_LAYOUT',
    )
    expect(() => levelInfoFor(ASSET, cog, 3)).toThrow('NO_LEVEL:3')
  })
  it('rejects a pyramid whose height is not 2x per level', async () => {
    const cog = await openCogBuffer(toArrayBuffer(makeTci(false)))
    expect(() => levelInfoFor({ transform: TCI_TRANSFORM, shape: [1000, 256] }, cog, 1)).toThrow('COG_LAYOUT')
  })
  it('rejects a NaN shape: NaN must not slip past the size comparison', async () => {
    const cog = await openCogBuffer(toArrayBuffer(makeTci(false)))
    expect(() => levelInfoFor({ transform: TCI_TRANSFORM, shape: [256, NaN] }, cog, 0)).toThrow('COG_LAYOUT')
    expect(() => levelInfoFor({ transform: TCI_TRANSFORM, shape: [NaN, 256] }, cog, 0)).toThrow('COG_LAYOUT')
  })
  it('reads identical bytes over HTTP range requests', async () => {
    const local = await openCogBuffer(toArrayBuffer(makeTci(true)))
    const remote = await openCogUrl(`${srv.url}/cog/2025-12-20/TCI.tif`)
    const win: [number, number, number, number] = [92, 94, 203, 211]
    expect(await sha256Hex(await remote.read(0, win, [0, 1, 2]))).toBe(
      await sha256Hex(await local.read(0, win, [0, 1, 2])),
    )
  })
  it('opens a file and reads one window in at most 3 range requests', async () => {
    // Four 16 KB blocks: the header, the directories and the window take one request each (the bare reader needs 8).
    const srv = await serveRanges(rgbTiff([128, 64], 64))
    try {
      const cog = await openCogUrl(srv.url)
      const bytes = await cog.read(0, [16, 16, 112, 112], [0, 1, 2])
      expect(bytes.length).toBe(96 * 96 * 3)
      expect(srv.ranges.length).toBeLessThanOrEqual(3)
    } finally {
      await srv.close()
    }
  })
  it('reads a window larger than the block cache to the same bytes as a local read', async () => {
    // 2560 x 2560 RGB is 19.7 MB, more than the cache keeps (two generations of 512 blocks of 16 KB):
    // blocks are evicted mid-read.
    const file = rgbTiff([2560], 512)
    const win: Window = [0, 0, 2560, 2560]
    const srv = await serveRanges(file)
    try {
      const remote = await openCogUrl(srv.url)
      const local = await openCogBuffer(toArrayBuffer(file))
      expect(await sha256Hex(await remote.read(0, win, [0, 1, 2]))).toBe(
        await sha256Hex(await local.read(0, win, [0, 1, 2])),
      )
    } finally {
      await srv.close()
    }
  })
})

describe('cog readInt8 (AlphaEarth: signed bytes, one plane a band)', () => {
  const FILE = makeAef(8, 4, aef)

  it('reads a window of chosen bands as the signed bytes they are, pixel after pixel', async () => {
    const cog = await openCogBuffer(toArrayBuffer(FILE))
    const win: Window = [1, 2, 6, 7] // crosses the 4-pixel tiles both ways
    const got = await cog.readInt8(0, win, [0, 2])
    expect(got).toBeInstanceOf(Int8Array)
    expect(values(got)).toEqual(aefValues(win, [0, 2]))
    expect(values(await cog.readInt8(0, [0, 0, 1, 1], [0]))).toEqual([-128]) // the no-data byte keeps its sign
  })
  it('reads a smaller level', async () => {
    const cog = await openCogBuffer(toArrayBuffer(FILE))
    expect(values(await cog.readInt8(1, [0, 0, 4, 4], [3]))).toEqual(aefValues([0, 0, 4, 4], [3], 2))
  })
  it('reads the same values over HTTP range requests', async () => {
    const srv = await serveRanges(FILE)
    try {
      const remote = await openCogUrl(srv.url)
      const win: Window = [2, 3, 8, 8]
      expect(values(await remote.readInt8(0, win, [0, 1, 2, 3]))).toEqual(aefValues(win, [0, 1, 2, 3]))
    } finally {
      await srv.close()
    }
  })
  it('throws NOT_INT8 on an unsigned file, and read throws NOT_UINT8 on a signed one', async () => {
    const tci = await openCogBuffer(toArrayBuffer(makeTci(false)))
    await expect(tci.readInt8(0, [0, 0, 4, 4], [0, 1, 2])).rejects.toThrow('NOT_INT8')
    const cog = await openCogBuffer(toArrayBuffer(FILE))
    await expect(cog.read(0, [0, 0, 4, 4], [0])).rejects.toThrow('NOT_UINT8')
  })
  it('stops for a level that is not there and for a cancelled read, as read does', async () => {
    const cog = await openCogBuffer(toArrayBuffer(FILE))
    await expect(cog.readInt8(2, [0, 0, 1, 1], [0])).rejects.toThrow('NO_LEVEL:2')
    const stop = new AbortController()
    stop.abort()
    await expect(cog.readInt8(0, [0, 0, 1, 1], [0], stop.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
