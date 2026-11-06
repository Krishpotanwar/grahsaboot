import {
  fromArrayBuffer,
  fromUrl,
  type BlockedSourceOptions,
  type GeoTIFF,
  type RemoteSourceOptions,
} from 'geotiff'
import { levelFromTransform } from './frame.ts'
import type { LevelInfo, Window } from './types.ts'

// 16 KB blocks hold a file's headers, so a check or a picture is 2 requests, not 12 to 14. geotiff's cache keeps
// two generations of 512 blocks: up to 16 MB per open file. `fromUrl` is typed without the two block options
// (geotiff 3.0.5), so they travel in a constant of the joined type.
const READ: RemoteSourceOptions & BlockedSourceOptions = {
  allowFullFile: false,
  blockSize: 16384,
  cacheSize: 512,
}

export interface Cog {
  sizes: Array<{ width: number; height: number }>
  read(level: number, win: Window, samples: number[], signal?: AbortSignal): Promise<Uint8Array>
  /** `read` for a file of signed bytes (AlphaEarth); throws NOT_INT8 on any other, as `read` throws NOT_UINT8 on a signed one. */
  readInt8(level: number, win: Window, samples: number[], signal?: AbortSignal): Promise<Int8Array>
}

async function wrap(tiff: GeoTIFF): Promise<Cog> {
  const n = await tiff.getImageCount()
  const images = await Promise.all(Array.from({ length: n }, (_, i) => tiff.getImage(i)))
  // One body for both reads: each then checks the array type the file's sample format gave.
  const raster = async (level: number, win: Window, samples: number[], signal?: AbortSignal) => {
    const im = images[level]
    if (!im) throw new Error(`NO_LEVEL:${level}`)
    signal?.throwIfAborted()
    const data = await im.readRasters({ window: win, samples, interleave: true, signal })
    signal?.throwIfAborted()
    return data
  }
  return {
    sizes: images.map((im) => ({ width: im.getWidth(), height: im.getHeight() })),
    async read(level, win, samples, signal) {
      const data = await raster(level, win, samples, signal)
      if (!(data instanceof Uint8Array)) throw new Error('NOT_UINT8')
      return data
    },
    async readInt8(level, win, samples, signal) {
      const data = await raster(level, win, samples, signal)
      if (!(data instanceof Int8Array)) throw new Error('NOT_INT8')
      return data
    },
  }
}

export async function openCogUrl(url: string, signal?: AbortSignal): Promise<Cog> {
  const cog = await wrap(await fromUrl(url, READ, signal))
  signal?.throwIfAborted()
  return cog
}

export async function openCogBuffer(buf: ArrayBuffer): Promise<Cog> {
  return wrap(await fromArrayBuffer(buf))
}

export function levelInfoFor(
  asset: { transform: number[]; shape: [number, number] },
  cog: Cog,
  level: number,
): LevelInfo {
  const size = cog.sizes[level]
  if (!size) throw new Error(`NO_LEVEL:${level}`)
  const expectW = asset.shape[1] / 2 ** level
  // Written as !(x <= 1) so a NaN shape fails instead of comparing false.
  if (!(Math.abs(size.width - expectW) <= 1)) throw new Error('COG_LAYOUT')
  if (!(Math.abs(size.height - asset.shape[0] / 2 ** level) <= 1)) throw new Error('COG_LAYOUT')
  return levelFromTransform(asset.transform, asset.shape, level, size.width, size.height)
}
