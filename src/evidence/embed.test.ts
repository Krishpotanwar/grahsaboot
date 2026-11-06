import { describe, expect, it } from 'vitest'
import { keptPatches } from './change.ts'
import {
  AEF_MIN_HA,
  EMBED_CUT,
  EMBED_RULE,
  dequant,
  embedChange,
  fingerprintInt8,
  rowColFor,
} from './embed.ts'
import { sha256Hex } from './frame.ts'

type Where = (x: number, y: number) => boolean
type Px = readonly [number, number]

const W = 20
/** A `w` x `h` picture of 2-band pixels: `at(x, y)` gives the two bytes of the pixel in column x, row y. */
function pic(w: number, h: number, at: (x: number, y: number) => Px): Int8Array {
  const out = new Int8Array(w * h * 2)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(at(x, y), (y * w + x) * 2)
  return out
}
const ALIKE: Px = [127, 0] // a vector of nearly unit length: against itself 0.98
const ACROSS: Px = [0, 127] // at right angles to ALIKE: similarity 0
const rect =
  (x0: number, y0: number, w: number, h: number): Where =>
  (x, y) =>
    x >= x0 && x < x0 + w && y >= y0 && y < y0 + h
const either =
  (...parts: Where[]): Where =>
  (x, y) =>
    parts.some((p) => p(x, y))
/** Year one is ALIKE everywhere; year two is ACROSS where `where` holds (similarity 0) and ALIKE elsewhere (0.98). */
const pair = (where: Where): [Int8Array, Int8Array] => [
  pic(W, W, () => ALIKE),
  pic(W, W, (x, y) => (where(x, y) ? ACROSS : ALIKE)),
]
const run = (where: Where) => embedChange(...pair(where), W, 2)
const sum = (m: Uint8Array) => m.reduce((s, v) => s + v, 0)
/** 1 where `where` holds, on the W x W grid. */
const maskOf = (where: Where) =>
  Uint8Array.from({ length: W * W }, (_, i) => (where(i % W, Math.floor(i / W)) ? 1 : 0))

describe('aef-change-v1: its names and numbers', () => {
  it('is named, cuts at 0.8 for now, and has no minimum size yet', () => {
    expect(EMBED_RULE).toBe('aef-change-v1')
    expect(EMBED_CUT).toBe(0.8) // provisional: the calibration on the gallery sets the real one
    expect(AEF_MIN_HA).toBe(Infinity)
  })
})

describe('dequant', () => {
  it('turns the signed byte back into a number: -128 is no data, the rest is signed and squared', () => {
    expect(dequant(-128)).toBeNaN()
    expect(dequant(0)).toBe(0)
    expect(dequant(127)).toBeCloseTo(0.99216, 4)
    expect(dequant(-64)).toBeCloseTo(-0.25196, 4)
    expect(dequant(-127)).toBe(-dequant(127))
  })
})

describe('rowColFor', () => {
  const up = [10, 0, 0, 254240, 0, 10, 0, 2048000, 0, 0, 0, 0, 0, 0, 0, 1] // the airport file: rows run north (y-scale +10)
  const down = [10, 0, 0, 254240, 0, -10, 0, 2129920, 0, 0, 0, 0, 0, 0, 0, 1] // the same ground, rows run south
  const set = (t: number[], i: number, v: number) => t.map((x, k) => (k === i ? v : x))

  it('finds the airport (probed 2026-11-03) in a file whose rows run north, and in the same file mirrored', () => {
    expect(rowColFor(up, 296932, 2101022)).toEqual({ row: 5302, col: 4269 })
    expect(rowColFor(down, 296932, 2101022)).toEqual({ row: 2889, col: 4269 }) // 8191 - 5302
  })
  it('floors: a point on a pixel edge is in the pixel that starts there, and a point before the file is negative', () => {
    expect(rowColFor(up, 254240 + 10, 2048000 + 5302 * 10)).toEqual({ row: 5302, col: 1 })
    expect(rowColFor(down, 254240, 2129920 - 2889 * 10)).toEqual({ row: 2889, col: 0 })
    expect(rowColFor(up, 254239, 2047999)).toEqual({ row: -1, col: -1 })
  })
  it('refuses a transform it cannot use: not 16 numbers, a turn or a shear, or no scale', () => {
    for (const bad of [
      up.slice(0, 15),
      set(up, 1, 0.5),
      set(up, 4, 0.5),
      set(up, 0, 0),
      set(up, 5, 0),
      set(up, 5, NaN),
    ])
      expect(() => rowColFor(bad, 296932, 2101022)).toThrow('BAD_TRANSFORM')
  })
  it('refuses an origin, a scale or a point that is not finite, and a scale so small that the answer is no pixel', () => {
    const [e, n] = [296932, 2101022]
    const bad: Array<[number[], number, number]> = [
      [set(up, 3, NaN), e, n],
      [set(up, 7, NaN), e, n],
      [set(up, 3, Infinity), e, n],
      [set(up, 7, -Infinity), e, n],
      [set(up, 0, Infinity), e, n],
      [set(up, 5, -Infinity), e, n],
      [up, NaN, n],
      [up, e, Infinity],
      // 42692 / 1e-300 is a finite 4e304, which is no column: the answer must be a pixel number, not only finite
      [set(up, 0, 1e-300), e, n],
      [set(up, 5, 1e-300), e, n],
    ]
    for (const [t, x, y] of bad) expect(() => rowColFor(t, x, y)).toThrow('BAD_TRANSFORM')
  })
})

describe('embedChange: the similarity of two years', () => {
  it('gives about 1 for the same unit vector, 0 at right angles and about -1 for opposite ones', () => {
    const a = Int8Array.of(127, 0, 127, 0, 127, 0)
    const b = Int8Array.of(127, 0, 0, 127, -127, 0)
    const { similarity } = embedChange(a, b, 3, 2)
    expect(similarity).toBeInstanceOf(Float32Array)
    expect(similarity[0]).toBeCloseTo(1, 1)
    expect(similarity[1]).toBeCloseTo(0, 6)
    expect(similarity[2]).toBeCloseTo(-1, 1)
  })
  it('reads every one of 64 bands, which is what it does unless told otherwise', () => {
    const w = 12
    const block = rect(3, 3, 6, 6)
    const a = new Int8Array(w * w * 64)
    const b = new Int8Array(w * w * 64)
    for (let p = 0; p < w * w; p++) {
      a[p * 64 + 63] = 127 // the signal sits in the last band only
      b[p * 64 + 63] = block(p % w, Math.floor(p / w)) ? -127 : 127
    }
    const r = embedChange(a, b, w)
    expect([r.changed, r.valid, r.noData]).toEqual([36, 144, 0])
    expect(r.similarity[0]).toBeCloseTo(1, 1)
  })
  it('leaves its two pictures as they were', () => {
    const [a, b] = pair(rect(5, 5, 6, 6))
    const [a0, b0] = [a.slice(), b.slice()]
    embedChange(a, b, W, 2)
    expect([a, b]).toEqual([a0, b0])
  })
})

describe('embedChange: no data', () => {
  it('counts a pixel with -128 in any band of either year as no data: neither valid nor changed', () => {
    const [a, b] = pair(() => false)
    a[(3 * W + 3) * 2] = -128 // year one, the pixel in column 3, row 3, band 0
    b[(5 * W + 5) * 2 + 1] = -128 // year two, column 5, row 5, band 1
    const r = embedChange(a, b, W, 2)
    expect([r.noData, r.valid, r.changed]).toEqual([2, W * W - 2, 0])
    expect(r.similarity[3 * W + 3]).toBeNaN()
    expect(r.similarity[5 * W + 5]).toBeNaN()
    expect(r.similarity[0]).toBeCloseTo(1, 1)
  })
  it('never calls a no-data pixel changed, even where the other year differs', () => {
    const block = rect(5, 5, 6, 6)
    const [a, b] = pair(block)
    for (let y = 5; y < 11; y++) for (let x = 5; x < 11; x++) a[(y * W + x) * 2] = -128
    const r = embedChange(a, b, W, 2)
    expect([r.noData, r.valid, r.changed]).toEqual([36, W * W - 36, 0])
    expect(sum(r.patches)).toBe(0)
  })
  it('throws SIZE_MISMATCH when the pictures do not fit each other or the width', () => {
    const a = new Int8Array(40)
    expect(() => embedChange(a, new Int8Array(38), 5, 2)).toThrow('SIZE_MISMATCH') // two sizes
    expect(() => embedChange(a, a, 7, 2)).toThrow('SIZE_MISMATCH') // 20 pixels do not make rows of 7
    expect(() => embedChange(a, a, 0, 2)).toThrow('SIZE_MISMATCH')
    expect(() => embedChange(a, a, 2.5, 2)).toThrow('SIZE_MISMATCH')
    expect(() => embedChange(a, a, 5, 0)).toThrow('SIZE_MISMATCH')
    expect(embedChange(a, a, 5, 2).valid).toBe(20) // 5 x 4 pixels fit
  })
})

describe('embedChange: the patches that count', () => {
  const noCorner: Where = (x, y) => rect(5, 5, 6, 5)(x, y) && !(x === 5 && y === 5) // 29 pixels, all of them opened blocks
  const CASES: Array<[string, number, Where]> = [
    ['a lone pixel', 0, rect(5, 5, 1, 1)],
    ['a 5 x 5 block, 25 pixels', 0, rect(5, 5, 5, 5)],
    ['a line one pixel thick, however long', 0, rect(0, 9, W, 1)],
    ['a band two pixels thick, however long', 0, rect(0, 9, W, 2)],
    ['a 6 x 6 block', 36, rect(5, 5, 6, 6)],
    ['a 6 x 5 block, exactly 30 pixels', 30, rect(5, 5, 6, 5)],
    ['a 6 x 5 block with a corner gone, 29 pixels', 0, noCorner],
    ['a band three pixels thick and 20 long, 60 pixels', 60, rect(0, 9, W, 3)],
  ]
  it.each(CASES)('%s: %i pixels changed', (_name, kept, where) => {
    const r = run(where)
    expect(r.changed).toBe(kept)
    expect(r.patches).toEqual(kept ? maskOf(where) : new Uint8Array(W * W))
  })
  it('opens a patch by a 3-pixel block, so a thin tail on it is not marked', () => {
    const block = rect(5, 5, 6, 6)
    const r = run(either(block, rect(11, 7, 5, 1)))
    expect(r.changed).toBe(36)
    expect(r.patches).toEqual(maskOf(block))
  })
  it('joins pieces that touch at a corner, so two 4 x 4 blocks of 16 make one patch of 32', () => {
    const [one, other] = [rect(0, 0, 4, 4), rect(4, 4, 4, 4)]
    expect(run(either(one, other)).changed).toBe(32)
    expect(run(one).changed).toBe(0)
  })
  it('adds up patches that are apart', () => {
    expect(run(either(rect(1, 1, 6, 6), rect(11, 11, 6, 6))).changed).toBe(72)
  })
})

describe('embedChange: inside an outline', () => {
  /** Changed pixels where `where` holds, counted only where `inside` holds. */
  const within = (where: Where, inside: Where) => embedChange(...pair(where), W, 2, EMBED_CUT, maskOf(inside))

  it('does not count a change outside the outline, nor its pixels as valid or no data', () => {
    const block = rect(5, 5, 6, 6)
    const r = within(block, rect(12, 0, 8, W))
    expect([r.changed, r.valid, r.noData]).toEqual([0, 8 * W, 0])
    expect(sum(r.patches)).toBe(0)
    expect(r.similarity[7 * W + 7]).toBeCloseTo(0, 6) // the picture still covers the whole grid
    expect(run(block).changed).toBe(36) // the same two years with no outline
  })
  it('judges a patch the outline cuts by the part inside it only', () => {
    // 36 pixels in all and 18 of them inside: under 30, so none count
    expect(within(rect(5, 5, 6, 6), (x) => x < 8).changed).toBe(0)
    // 60 pixels in all and 36 of them inside: those count, and only those
    const r = within(rect(2, 5, 10, 6), (x) => x < 8)
    expect(r.changed).toBe(36)
    expect(r.patches).toEqual(maskOf(rect(2, 5, 6, 6)))
  })
  it('counts valid and no-data pixels inside the outline only', () => {
    const [a, b] = pair(() => false)
    a[(3 * W + 3) * 2] = -128 // inside: year one, column 3, row 3
    b[(5 * W + 5) * 2 + 1] = -128 // inside: year two, column 5, row 5
    a[(12 * W + 12) * 2] = -128 // outside
    const r = embedChange(a, b, W, 2, EMBED_CUT, maskOf(rect(0, 0, 10, 10)))
    expect([r.noData, r.valid]).toEqual([2, 98])
    expect(r.similarity[12 * W + 12]).toBeNaN() // the picture is not cut to the outline
    const whole = embedChange(a, b, W, 2)
    expect([whole.noData, whole.valid]).toEqual([3, W * W - 3])
  })
  it('counts everything when the outline is the whole grid, and nothing when it is empty', () => {
    const [a, b] = pair(rect(5, 5, 6, 6))
    const ones = embedChange(a, b, W, 2, EMBED_CUT, new Uint8Array(W * W).fill(1))
    expect(ones).toEqual(embedChange(a, b, W, 2))
    // any non-zero byte is inside, not only 1
    for (const v of [2, 255])
      expect(embedChange(a, b, W, 2, EMBED_CUT, new Uint8Array(W * W).fill(v))).toEqual(ones)
    const none = embedChange(a, b, W, 2, EMBED_CUT, new Uint8Array(W * W))
    expect([none.changed, none.valid, none.noData, sum(none.patches)]).toEqual([0, 0, 0, 0])
  })
  it('throws SIZE_MISMATCH for an outline that is not one byte a pixel', () => {
    const [a, b] = pair(() => false)
    for (const n of [W * W - 1, W * W + 1, 0])
      expect(() => embedChange(a, b, W, 2, EMBED_CUT, new Uint8Array(n))).toThrow('SIZE_MISMATCH')
  })
})

describe('embedChange: the cut', () => {
  it('marks a pixel only when its similarity is below the cut, 0.8 unless one is given', () => {
    const block = rect(5, 5, 6, 6)
    const alike = pic(W, W, () => ALIKE)
    const lead = (v: number) => pic(W, W, (x, y) => (block(x, y) ? [v, 0] : ALIKE))
    // against 127 a first band of 113 gives 0.779 and one of 115 gives 0.807: either side of 0.8
    expect(embedChange(alike, lead(113), W, 2).changed).toBe(36)
    expect(embedChange(alike, lead(115), W, 2).changed).toBe(0)
    const [a, b] = pair(block) // a similarity of exactly 0 in the block
    expect(embedChange(a, b, W, 2, 0).changed).toBe(0) // "below" is strict
    expect(embedChange(a, b, W, 2, 1e-6).changed).toBe(36)
    expect(embedChange(a, b, W, 2, 0.99).changed).toBe(W * W) // everything alike is under 0.99 as well
  })
})

describe('keptPatches (the patch test of change-v1, which embedChange shares)', () => {
  it('marks the pixels of the patches that count, counts them, and leaves its input alone', () => {
    const [w, h] = [12, 10]
    const flags = new Uint8Array(w * h)
    const put = (x0: number, y0: number, bw: number, bh: number) => {
      for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) flags[y * w + x] = 1
    }
    put(0, 0, 6, 6) // counts
    put(7, 0, 4, 4) // 16 pixels: too few
    put(11, 9, 1, 1) // a lone pixel
    const before = flags.slice()
    const r = keptPatches(flags, w, h, 3, 30)
    expect([r.patches, r.pixels, sum(r.mask)]).toEqual([1, 36, 36])
    expect(r.mask.every((v, i) => v === (i % w < 6 && Math.floor(i / w) < 6 ? 1 : 0))).toBe(true)
    expect(flags).toEqual(before)
  })
})

describe('fingerprintInt8', () => {
  it('is the SHA-256 of the signed bytes as they lie in memory', async () => {
    expect(await fingerprintInt8(Int8Array.of(1))).toBe(
      '4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a',
    )
    // -128, -1, 0, 127 are the bytes 128, 255, 0, 127
    expect(await fingerprintInt8(Int8Array.of(-128, -1, 0, 127))).toBe(
      '695fa9d95b35a0430e8401440e3ca896bfdaedfbce2b3a16c5f68c0bd67a48b2',
    )
    expect(await fingerprintInt8(Int8Array.of(-128, -1, 0, 127))).toBe(
      await sha256Hex(Uint8Array.of(128, 255, 0, 127)),
    )
  })
  it('covers only the bytes of a view, not the memory around it', async () => {
    const whole = Int8Array.of(9, -1, 0, 1, 127, 9)
    expect(await fingerprintInt8(whole.subarray(1, 5))).toBe(
      await fingerprintInt8(Int8Array.of(-1, 0, 1, 127)),
    )
    expect(await fingerprintInt8(whole)).not.toBe(await fingerprintInt8(whole.subarray(1, 5)))
  })
})
