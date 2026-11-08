import { describe, expect, it } from 'vitest'
import {
  CAP_COLOR,
  clearNoData,
  dailyEarth,
  FEATHER,
  feather,
  NODATA_MAX,
  nightShade,
  pageDaily,
  polarCaps,
} from './today.ts'

type Shade = ReturnType<typeof nightShade>

/** Even-odd point in polygon over every ring of every polygon (a point exactly on the ±180 cut is undefined for it). */
function inside(fc: Shade, [x, y]: [number, number]): boolean {
  let hit = false
  for (const f of fc.features)
    for (const poly of f.geometry.coordinates)
      for (const ring of poly)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i]!
          const [xj, yj] = ring[j]!
          if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) hit = !hit
        }
  return hit
}

describe('Earth today', () => {
  it('asks for the day NASA has finished: yesterday from 05:30 UTC on, the day before until then', () => {
    expect(dailyEarth(new Date('2026-11-03T00:30:00Z')).date).toBe('2026-11-01')
    expect(dailyEarth(new Date('2026-11-03T23:59:00Z')).date).toBe('2026-11-02')
    expect(dailyEarth(new Date('2026-01-01T05:00:00Z')).date).toBe('2025-12-30')
    expect(dailyEarth(new Date('2026-11-03T12:00:00Z')).tiles).toContain(
      '/default/2026-11-02/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
    )
  })

  it('changes to the next day at 05:30 UTC, to the second', () => {
    expect(dailyEarth(new Date('2026-11-03T05:29:59Z')).date).toBe('2026-11-01')
    expect(dailyEarth(new Date('2026-11-03T05:30:00Z')).date).toBe('2026-11-02')
  })

  it('names one day per page load, so the label and the tiles never differ', () => {
    expect(pageDaily()).toBe(pageDaily())
  })

  it('puts the night on the far side of the sun', () => {
    const equinoxNoon = nightShade(new Date('2026-03-20T12:00:00Z'))
    expect(inside(equinoxNoon, [179, 0])).toBe(true)
    expect(inside(equinoxNoon, [0, 0])).toBe(false)
    const juneNoon = nightShade(new Date('2026-06-21T12:00:00Z'))
    expect(inside(juneNoon, [0, 89])).toBe(false) // polar day
    expect(inside(juneNoon, [0, -89])).toBe(true) // polar night
  })

  it('never draws a ring across the antimeridian', () => {
    for (const h of [0, 6, 12, 18]) {
      const fc = nightShade(new Date(Date.UTC(2026, 10, 3, h)))
      for (const f of fc.features)
        for (const poly of f.geometry.coordinates)
          for (const ring of poly) {
            for (const [lon] of ring) expect(Math.abs(lon!)).toBeLessThanOrEqual(180)
            for (let i = 1; i < ring.length; i++)
              expect(Math.abs(ring[i]![0]! - ring[i - 1]![0]!)).toBeLessThan(180)
          }
    }
  })

  it('stays finite when the sun is over the equator', () => {
    for (const f of nightShade(new Date('2026-03-20T14:46:00Z')).features)
      for (const poly of f.geometry.coordinates)
        for (const ring of poly)
          for (const p of ring) for (const v of p) expect(Number.isFinite(v)).toBe(true)
  })

  it('keeps deep night inside the night side', () => {
    const t = new Date('2026-11-03T06:00:00Z')
    const night = nightShade(t, 0)
    const deep = nightShade(t, -12)
    for (let lon = -175; lon <= 175; lon += 10)
      for (let lat = -85; lat <= 85; lat += 10)
        if (inside(deep, [lon, lat])) expect(inside(night, [lon, lat]), `${lon},${lat}`).toBe(true)
  })
})

// NASA draws black where a day has no picture (the polar night, the strip of a missing orbit); the globe makes it transparent so the
// Blue Marble shows. The values below are read from the real tiles of 4 Nov 2026: z2 y1 x1, where the missing orbit's edge runs, and z3.
describe('the no-data black of the daily Earth', () => {
  /** What `clearNoData` makes of these opaque pixels (r, g, b), as [r, g, b, a] each. */
  const cleared = (...pixels: number[][]) => {
    const out = clearNoData(Uint8ClampedArray.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!, 255])))
    return pixels.map((_, i) => Array.from(out.subarray(4 * i, 4 * i + 4)))
  }
  const GONE = [0, 0, 0, 0]

  it('makes pure black transparent, colour and all', () => {
    expect(cleared([0, 0, 0])).toEqual([GONE])
  })

  it("makes the JPEG's noise next to the black transparent: grays and specks from 1 to 8", () => {
    expect(cleared([1, 0, 0], [0, 0, 2], [3, 3, 3], [0, 0, 5], [8, 8, 8])).toEqual(Array(5).fill(GONE))
  })

  it('keeps the darkest real water and land as they are, opaque', () => {
    const real = [
      [0, 0, 9], // clear deep water, red and green clipped to 0
      [4, 7, 22],
      [10, 20, 38],
      [22, 30, 18], // dark forest
    ]
    expect(cleared(...real)).toEqual(real.map((p) => [...p, 255]))
  })

  it('draws the line at NODATA_MAX, and only when every channel is under it', () => {
    expect(cleared([NODATA_MAX, NODATA_MAX, NODATA_MAX])).toEqual([GONE])
    const over = NODATA_MAX + 1
    expect(cleared([over, 0, 0], [0, over, 0], [0, 0, over])).toEqual([
      [over, 0, 0, 255],
      [0, over, 0, 255],
      [0, 0, over, 255],
    ])
  })

  it('returns a new array and leaves the one it was given alone', () => {
    const tile = Uint8ClampedArray.from([0, 0, 0, 255, 10, 20, 38, 255])
    const out = clearNoData(tile)
    expect(out).not.toBe(tile)
    expect(Array.from(tile)).toEqual([0, 0, 0, 255, 10, 20, 38, 255])
    expect(Array.from(out)).toEqual([0, 0, 0, 0, 10, 20, 38, 255])
  })
})

// clearNoData leaves every pixel at alpha 0 or 255, and the edge between the picture and the Blue Marble under it is then a hard, jagged line.
// feather eases the alpha up from 0 at a region with no picture over FEATHER pixels, so that edge is soft.
describe('the soft edge of the daily Earth', () => {
  const PICTURE = [200, 180, 160]
  const GONE = 24
  /** `rows` rows of `width` pixels: the first `gone` columns transparent (as clearNoData leaves them), the rest opaque picture. */
  const tile = (width: number, rows: number, gone: number) =>
    Uint8ClampedArray.from(
      Array.from({ length: width * rows }, (_, i) =>
        i % width < gone ? [0, 0, 0, 0] : [...PICTURE, 255],
      ).flat(),
    )
  const alphas = (out: Uint8ClampedArray, width: number, row: number) =>
    Array.from({ length: width }, (_, x) => out[(row * width + x) * 4 + 3]!)

  it('eases the alpha up from 0 at the edge to 255 over FEATHER pixels, and no further', () => {
    const a = alphas(feather(tile(64, 9, GONE), 64), 64, 4)
    expect(a.slice(0, GONE)).toEqual(Array(GONE).fill(0))
    expect(a[GONE]).toBeGreaterThan(0)
    expect(a[GONE]).toBeLessThan(255)
    for (let x = GONE + 1; x < 64; x++) expect(a[x], `x ${x}`).toBeGreaterThanOrEqual(a[x - 1]!)
    expect(a[GONE + FEATHER]).toBe(255)
    expect(a.slice(GONE + FEATHER)).toEqual(Array(64 - GONE - FEATHER).fill(255))
  })

  it('changes only the alpha: every pixel keeps its colour, and what clearNoData cleared stays clear', () => {
    const input = tile(64, 9, GONE)
    const out = feather(input, 64)
    for (let i = 0; i < input.length; i += 4) {
      expect(Array.from(out.subarray(i, i + 3)), `pixel ${i / 4}`).toEqual(
        Array.from(input.subarray(i, i + 3)),
      )
      if (input[i + 3] === 0) expect(out[i + 3]).toBe(0)
    }
  })

  it('eases the edge on every side: a picture seen through a hole, a tile edge and a corner', () => {
    const w = 40
    const px = Uint8ClampedArray.from(
      Array.from({ length: w * w }, (_, i) => {
        const [x, y] = [i % w, Math.floor(i / w)]
        const hole = x >= 15 && x < 25 && y >= 15 && y < 25
        return hole ? [0, 0, 0, 0] : [...PICTURE, 255]
      }).flat(),
    )
    const a = (x: number, y: number) => feather(px, w)[(y * w + x) * 4 + 3]!
    for (const [x, y] of [
      [26, 20], // right of the hole
      [14, 20], // left
      [20, 26], // under
      [20, 14], // over
    ] as const) {
      expect(a(x, y), `${x},${y}`).toBeGreaterThan(0)
      expect(a(x, y), `${x},${y}`).toBeLessThan(255)
    }
    expect(a(0, 0)).toBe(255) // far from the hole, at a corner of the tile
  })

  it('makes no halo round a lone speck of no-data, as the darkest water makes: only a region has a soft edge', () => {
    const input = tile(9, 9, 0)
    input.fill(0, (4 * 9 + 4) * 4, (4 * 9 + 4) * 4 + 4) // one transparent pixel in the middle
    expect(Array.from(feather(input, 9))).toEqual(Array.from(input))
  })

  it('leaves a tile with no no-data in it alone, and a tile with no picture in it clear', () => {
    const full = tile(16, 4, 0)
    expect(Array.from(feather(full, 16))).toEqual(Array.from(full))
    const none = tile(16, 4, 16)
    expect(Array.from(feather(none, 16))).toEqual(Array(16 * 4 * 4).fill(0))
  })

  it('returns a new array and leaves the one it was given alone', () => {
    const input = tile(64, 9, GONE)
    const before = Array.from(input)
    const out = feather(input, 64)
    expect(out).not.toBe(input)
    expect(Array.from(input)).toEqual(before)
  })

  it('throws for a width that does not divide the pixels into rows, and changes nothing', () => {
    expect(() => feather(new Uint8ClampedArray(4 * 10), 3)).toThrow(RangeError)
  })
})

// The poles are drawn by MapLibre as a fan of triangles, each the colour of the tile's edge row above it (the Blue Marble's, the daily Earth's when
// it has a picture there). polarCaps are two flat caps over the Blue Marble's, each stacked so its colour fades out below the last tile row.
describe('the polar caps', () => {
  type Cap = ReturnType<typeof polarCaps>['features'][number]
  const ring = (f: Cap) => f.geometry.coordinates[0]!
  const isNorth = (f: Cap) => f.properties!.color === CAP_COLOR.north
  const stacks = () => {
    const caps = polarCaps().features
    return { caps, north: caps.filter(isNorth), south: caps.filter((f) => !isNorth(f)) }
  }
  /** The polygon's latitudes, as degrees from the equator towards its own pole. */
  const lats = (f: Cap) => ring(f).map(([, y]) => (isNorth(f) ? y! : -y!))

  it('is a stack of six polygons for each pole, and the two caps are the Blue Marble ocean and the Antarctic ice', () => {
    const { caps, north, south } = stacks()
    expect([north.length, south.length, caps.length]).toEqual([6, 6, 12])
    expect(CAP_COLOR).toEqual({ north: '#0e244e', south: '#e8e9ea' })
  })

  it('spans every longitude, from under the last row of the tile grid up to the pole, and stays above all land', () => {
    for (const f of stacks().caps) {
      const r = ring(f)
      expect(r[0]).toEqual(r.at(-1))
      const lons = r.map(([x]) => x!)
      expect([Math.min(...lons), Math.max(...lons)]).toEqual([-180, 180])
      expect(Math.max(...lats(f))).toBeGreaterThan(89) // MapLibre clamps it onto the pole
      expect(Math.min(...lats(f))).toBeLessThan(85.05) // starts under the grid's last row: from its edge MapLibre fills on to the pole
      expect(Math.min(...lats(f))).toBeGreaterThan(83.67) // Kaffeklubben Island, the northernmost land, is at 83.67
    }
  })

  it('stacks to a full cover at the pole, rising in equal steps with the lower edge: a soft rim, not a circle', () => {
    const { north, south } = stacks()
    for (const stack of [north, south]) {
      const lower = (f: Cap) => Math.min(...lats(f))
      const sorted = [...stack].sort((a, b) => lower(a) - lower(b))
      let cover = 0
      sorted.forEach((f, i) => {
        cover = 1 - (1 - cover) * (1 - (f.properties!.a as number))
        expect(cover, `step ${i + 1}`).toBeCloseTo((i + 1) / sorted.length, 9)
      })
      expect(cover).toBeCloseTo(1, 9)
    }
  })
})

// MapLibre cuts a polygon at the last row of its tile grid (85.05 degrees) and fills a pole's cap only from a polygon edge that lies on that row: a
// dark arc that reaches a pole but starts above the row is cut away whole, and the cap shows a lighter wedge there (seen on 8 Nov 2026 in the
// -12 degree band, in the owner's view of the pole). The cap is all or nothing in a sector, so an arc is let down to the row when it covers more
// than the upper half of the cap (87.5 to 90), and a smaller one (the dusk edge at an equinox, a speck at the pole) is left out.
describe('the night shade at the poles', () => {
  /** [lon, top, bottom] of every column of every polygon: the ring runs west to east along the top and back along the bottom. */
  const columns = (fc: Shade) =>
    fc.features.flatMap((f) =>
      f.geometry.coordinates.flatMap((poly) => {
        const ring = poly[0]!
        const n = (ring.length - 1) / 2
        const bottom = ring.slice(n, 2 * n).reverse()
        return ring.slice(0, n).map(([lon, hi], i) => [lon!, hi!, bottom[i]![1]!] as const)
      }),
    )

  it.each([
    ['2026-11-08T10:35:00Z', -12, 'north'], // the line passes 4.6 degrees beyond the north pole
    ['2026-05-01T10:35:00Z', -12, 'south'], // the same at the south pole
    ['2026-03-20T10:35:00Z', 0, 'north'], // the equinox: the dusk line runs through both poles
    ['2026-09-23T10:35:00Z', 0, 'south'],
  ])(
    'starts a dark arc that reaches a pole and covers most of its cap on the last row of the tile grid: %s, sun below %i, %s',
    (when, below, pole) => {
      const holes = columns(nightShade(new Date(when), below)).filter(([, hi, lo]) =>
        pole === 'north' ? hi > 89 && lo < 87.5 : lo < -89 && hi > -87.5,
      )
      expect(holes.length, 'the day has an arc of this kind to prove it on').toBeGreaterThan(5)
      for (const [lon, hi, lo] of holes)
        if (pole === 'north') expect(lo, `lon ${lon}`).toBeLessThanOrEqual(85)
        else expect(hi, `lon ${lon}`).toBeGreaterThanOrEqual(-85)
    },
  )

  it('leaves a speck of dark at a pole out: a lit sector gets no wedge of shade', () => {
    const specks = columns(nightShade(new Date('2026-03-20T10:35:00Z'), 0)).filter(
      ([, hi, lo]) => hi > 89 && lo >= 87.5,
    )
    expect(specks.length).toBeGreaterThan(100)
    for (const [lon, , lo] of specks) expect(lo, `lon ${lon}`).toBeGreaterThanOrEqual(87.5) // not let down to the grid's last row
  })

  it('changes nothing where the pole is well inside the dark: every arc already runs from under the last row to the pole', () => {
    const all = columns(nightShade(new Date('2026-12-21T10:35:00Z'), -12))
    expect(all).toHaveLength(361)
    expect(all.every(([, hi, lo]) => hi > 89 && lo < 85)).toBe(true)
  })
})
