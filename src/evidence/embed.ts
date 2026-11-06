/*
 * aef-change-v1: the change rule of the AlphaEarth change map. Two years of the AlphaEarth Foundations Satellite Embedding on one
 * grid (64 signed bytes a 10 m pixel, as `Cog.readInt8` gives them). Pure: no DOM, no network, so the Deno copy of this folder
 * gives the same answer as the browser.
 *
 *   -> per pixel, the dot product of the two years' dequantised vectors: about 1 where the year is alike, less where it changed;
 *      -128 in any band of either year is no data, which no count includes
 *   -> a pixel is changed when that is below EMBED_CUT; changed pixels count only as patches, by the patch test of change-v1
 *      (opened by a block 3 pixels, 30 m, across; 8-connected pieces of at least 30 pixels, 0.3 ha)
 *   -> given an outline (`inside`), only its pixels are flagged or counted, and patches are opened on what lies inside it, as
 *      change-v1 does; left out, the whole grid is the place
 *
 * The patch numbers are pinned here, not read from CHANGE_CONSTANTS: the words that go with this map say "patches under 0.3 ha
 * left out", and retuning change-v1 must not move them. The cut is provisional until it is calibrated on the gallery (plan Task 13).
 */
import { keptPatches } from './change.ts'
import { sha256Hex } from './frame.ts'

export const EMBED_RULE = 'aef-change-v1' as const
/** Changed = a similarity below this. It passed the change map's second look (P22) at 0.8 and at no other cut of 0.3 to 0.8. */
export const EMBED_CUT = 0.8
/** The smallest outline, in hectares, the change map is offered for: no outline until Task 13 sets it from its held-out check. */
export const AEF_MIN_HA = Infinity

const NO_DATA = -128
const BLOCK_PX = 3
const PATCH_PX = 30

/** A signed byte as a number: -128 is no data (NaN), the rest is the byte over 127.5, squared, with its sign. */
export function dequant(v: number): number {
  if (v === NO_DATA) return NaN
  const x = v / 127.5
  return Math.sign(v) * x * x // a product, not `x ** 2`: it is the same number in every engine
}
const DQ = Float64Array.from({ length: 256 }, (_, i) => dequant(i - 128))

/** The row and column (a floor either way) of the pixel holding easting `e` and northing `n`, from a GeoTIFF ModelTransformation. */
export function rowColFor(transform: readonly number[], e: number, n: number): { row: number; col: number } {
  const t = transform
  // 16 numbers, no turn or shear, a scale on both axes; the sign of the y-scale says which way the rows run (+ north, - south)
  if (t.length !== 16 || t[1] !== 0 || t[4] !== 0 || !t[0] || !t[5]) throw new Error('BAD_TRANSFORM')
  // Every number used is finite, and the answer is a pixel number: a scale of 1e-300 gives a finite quotient that is no row.
  if (![t[0], t[3], t[5], t[7], e, n].every(Number.isFinite)) throw new Error('BAD_TRANSFORM')
  const row = Math.floor((n - t[7]!) / t[5])
  const col = Math.floor((e - t[3]!) / t[0])
  if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) throw new Error('BAD_TRANSFORM')
  return { row, col }
}

/** Every array is in read order: row 0 is the SOUTH row of an AlphaEarth file (its rows run north), so flip it to draw north up. */
export interface EmbedChange {
  /** Per pixel of the whole grid, inside the outline or not; NaN where there is no data. */
  similarity: Float32Array
  /** One byte a pixel: 1 inside a patch that counts (and inside the outline). */
  patches: Uint8Array
  /** Pixels marked in `patches`. */
  changed: number
  /** Pixels of the outline with data in both years. */
  valid: number
  /** Pixels of the outline with -128 in any band of either year. */
  noData: number
}

/**
 * Compares two years of one grid `width` pixels across, `bands` bands deep, pixel after pixel and band after band (what
 * `Cog.readInt8` returns when every band is asked for). Throws SIZE_MISMATCH unless both are one size and hold whole rows.
 * `inside` is the outline, one byte a pixel (any non-zero byte is inside) in the same read order as the arrays (row 0 is the south
 * row) and as long as the grid, else SIZE_MISMATCH: outside it a pixel is neither flagged nor counted in `valid` or `noData`, and
 * patches are opened on what lies inside; left out, the whole grid is the place.
 * aef-change-v1 is defined for 10 m pixels (level 0) only: its 30-pixel minimum is 0.3 ha at no other pixel size.
 */
export function embedChange(
  a: Int8Array,
  b: Int8Array,
  width: number,
  bands = 64,
  cut = EMBED_CUT,
  inside?: Uint8Array,
): EmbedChange {
  if (
    !(Number.isInteger(width) && width > 0 && Number.isInteger(bands) && bands > 0) ||
    a.length !== b.length ||
    a.length % (bands * width)
  )
    throw new Error('SIZE_MISMATCH')
  const pixels = a.length / bands
  if (inside && inside.length !== pixels) throw new Error('SIZE_MISMATCH')
  const similarity = new Float32Array(pixels)
  const flags = new Uint8Array(pixels)
  let noData = 0
  let valid = 0
  for (let p = 0, k = 0; p < pixels; p++, k += bands) {
    let dot = 0
    for (let i = k; i < k + bands; i++) dot += DQ[a[i]! + 128]! * DQ[b[i]! + 128]! // -128 is NaN, and a sum keeps it
    similarity[p] = dot
    if (inside && !inside[p]) continue // the picture covers the whole grid; only the outline is counted
    if (Number.isNaN(dot)) noData++
    else {
      valid++
      flags[p] = similarity[p]! < cut ? 1 : 0
    }
  }
  const { mask, pixels: changed } = keptPatches(flags, width, pixels / width, BLOCK_PX, PATCH_PX)
  return { similarity, patches: mask, changed, valid, noData }
}

/** SHA-256 of the bytes of `a` as they lie in memory (signed values as two's complement), as lower-case hex. */
export function fingerprintInt8(a: Int8Array): Promise<string> {
  return sha256Hex(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
}
