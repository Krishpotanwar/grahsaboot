// The share video: the time-lapse's pictures as a short vertical video, made in the browser for sharing, never evidence. Under each
// picture a band says what it is: the place, the day and satellite, the site's address and the Copernicus credit.
import { copy } from '../ui/copy.ts'
import type { TimeLapseFrame } from './load.ts'
import { PACE_MS } from './playback.ts'

/** In the order tried: MP4 with H.264 plays in WhatsApp and LinkedIn; WebM is what Firefox can make. */
export const VIDEO_TYPES = [
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm',
] as const

/** The first type the browser can record, or null when it can record none. */
export const pickVideoType = (isTypeSupported: (t: string) => boolean): string | null =>
  VIDEO_TYPES.find((t) => isTypeSupported(t)) ?? null

/** The type this browser records, or null: with no `MediaRecorder` (older Safari, in-app browsers) there is no video button at all. */
export const recordableType = (): string | null =>
  typeof MediaRecorder === 'undefined' ? null : pickVideoType((t) => MediaRecorder.isTypeSupported(t))

const WIDTH = 720
const HEIGHT = 1280
const BAND = 280
const MARGIN = 48
const TEXT_W = WIDTH - 2 * MARGIN
/** At most 8 pictures: 8 x PACE_MS is 9.6 s, under 10. */
const MAX_FRAMES = 8
/** A steady 30 frames a second: a canvas that changes once per picture records under 2, and LinkedIn asks for 10 to 60. */
const FPS = 30

interface VideoLayout {
  width: 720
  height: 1280
  pic: { x: number; y: number; w: number; h: number }
  bandY: number
}

/** The picture fills the width, keeps its aspect and sits in the middle of the space above the band (a tall one is fitted into it). */
export function videoLayout(srcW: number, srcH: number): VideoLayout {
  const bandY = HEIGHT - BAND
  const scale = Math.min(WIDTH / srcW, bandY / srcH)
  const w = Math.round(srcW * scale)
  const h = Math.round(srcH * scale)
  return {
    width: WIDTH,
    height: HEIGHT,
    pic: { x: Math.round((WIDTH - w) / 2), y: Math.round((bandY - h) / 2), w, h },
    bandY,
  }
}

// The band is one dark design in both themes: the dark theme's tokens (src/styles.css), fixed here on purpose.
const SANS = '"Geist Variable", ui-sans-serif, system-ui, sans-serif'
const MONO = '"Geist Mono Variable", ui-monospace, monospace'
const GROUND = '#09090b'
/** Each line of text: its font, its colour and where its first line starts, from the top of the band. */
const NAME = { font: `600 40px ${SANS}`, fill: '#f4f4f5', y: 42 }
const WHEN = { font: `28px ${MONO}`, fill: '#a1a1aa', y: 98 }
const SITE = { font: `26px ${MONO}`, fill: '#e48444', y: 138 }
const CREDIT = { font: `18px ${SANS}`, fill: '#a1a1aa', y: 196 }
const LEADING = 24 // between the lines of the credit

/** `text` broken into at most `max` lines of `width` px in the font the context has; what does not fit ends the last line with "…". */
function fitLines(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > width) {
      lines.push(line)
      line = word
    } else line = next
  }
  lines.push(line)
  return lines.length <= max ? lines : [...lines.slice(0, max - 1), `${lines[max - 1]}…`]
}

const context = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('NO_CANVAS')
  return ctx
}

interface RecordOptions {
  /** The display grid every picture is on. */
  width: number
  height: number
  /** A type `pickVideoType` chose. */
  type: string
  name: string
  credit: string
  /** Where the pictures can be seen again: the site's address. */
  site: string
  signal?: AbortSignal
  /** Asked on every redraw. A hidden tab stops painting, so a recording that goes on would have gaps: true ends it with `Error('HIDDEN')`. */
  hidden: () => boolean
  /** Called as each picture's turn starts: `n` of `total`, from 1 (the first call is made before this function first waits). */
  onProgress?: (n: number, total: number) => void
}

/** The canvas the video is drawn on, and `draw(k)`, which paints picture `k` and its band on it. */
function composer(shots: readonly { frame: TimeLapseFrame }[], o: RecordOptions) {
  const { pic, bandY } = videoLayout(o.width, o.height)
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = context(canvas)
  ctx.textBaseline = 'top'
  // Each picture goes onto a canvas of its own once; a redraw only scales it.
  const pictures = shots.map(({ frame }) => {
    const c = document.createElement('canvas')
    c.width = o.width
    c.height = o.height
    context(c).putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), o.width, o.height), 0, 0)
    return c
  })
  ctx.font = NAME.font
  const name = fitLines(ctx, o.name, TEXT_W, 1)
  ctx.font = CREDIT.font
  const credit = fitLines(ctx, o.credit, TEXT_W, 2)
  const whens = shots.map(({ frame }) => copy.video.when(frame.date, frame.sceneId))

  const text = (row: { font: string; fill: string; y: number }, lines: string[]) => {
    ctx.font = row.font
    ctx.fillStyle = row.fill
    // The last argument squeezes a line that is still too wide (one long word) rather than draw it past the margin.
    lines.forEach((l, i) => ctx.fillText(l, MARGIN, bandY + row.y + i * LEADING, TEXT_W))
  }
  const draw = (k: number) => {
    ctx.fillStyle = GROUND
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    ctx.drawImage(pictures[k]!, pic.x, pic.y, pic.w, pic.h)
    text(NAME, name)
    text(WHEN, [whens[k]!])
    text(SITE, [o.site])
    text(CREDIT, credit)
  }
  return { canvas, draw, count: pictures.length }
}

/**
 * Records `canvas` while `draw` paints it: picture `k` for PACE_MS each, redrawn 30 times a second so the stream is steady. A
 * timer drives it, not requestAnimationFrame, which a hidden tab stops. Every way out stops the recorder and lets go of the stream.
 */
async function record(
  canvas: HTMLCanvasElement,
  draw: (k: number) => void,
  count: number,
  o: RecordOptions,
): Promise<Blob> {
  const stream = canvas.captureStream(FPS)
  try {
    const rec = new MediaRecorder(stream, { mimeType: o.type })
    return await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data)
      }
      rec.onstop = () => {
        const video = new Blob(chunks, { type: o.type.split(';')[0] })
        // A recorder that handed over no data (an engine that cannot record this canvas) has made no video: a failure, not a file to save.
        if (video.size) resolve(video)
        else fail(new Error('EMPTY'))
      }
      let timer: ReturnType<typeof setInterval>
      const end = () => {
        clearInterval(timer)
        o.signal?.removeEventListener('abort', cancel)
        if (rec.state !== 'inactive') rec.stop()
      }
      const fail = (e: unknown) => {
        rec.ondataavailable = rec.onstop = null // what a stopped recorder hands over is no longer wanted
        end()
        reject(e)
      }
      const cancel = () => fail(o.signal?.reason)
      rec.onerror = () => fail(new Error('RECORDER'))
      o.signal?.addEventListener('abort', cancel, { once: true })

      const started = Date.now()
      let on = 0
      const tick = () => {
        if (o.hidden()) return fail(new Error('HIDDEN'))
        const k = Math.floor((Date.now() - started) / PACE_MS)
        if (k >= count) return end()
        draw(k)
        if (k !== on) {
          on = k
          o.onProgress?.(k + 1, count)
        }
      }
      draw(0)
      rec.start()
      timer = setInterval(tick, Math.round(1000 / FPS))
    })
  } finally {
    stream.getTracks().forEach((t) => t.stop())
  }
}

/**
 * Records the newest 8 pictures at most, one per PACE_MS, from a canvas that is not on the page (`OffscreenCanvas` has no
 * `captureStream`). Rejects with the signal's reason when it aborts, with `Error('HIDDEN')` when `hidden()` turns true, and with
 * whatever the browser throws when it cannot record.
 */
export async function recordTimeLapse(
  frames: readonly { frame: TimeLapseFrame }[],
  o: RecordOptions,
): Promise<Blob> {
  const shots = frames.slice(-MAX_FRAMES)
  o.onProgress?.(1, shots.length)
  // Canvas text uses a web font only once it is loaded; one that fails falls back to the next family in the stack.
  await Promise.allSettled([
    document.fonts.load(NAME.font, o.name),
    document.fonts.load(WHEN.font),
    document.fonts.load(CREDIT.font, o.credit),
  ])
  o.signal?.throwIfAborted()
  const { canvas, draw, count } = composer(shots, o)
  return record(canvas, draw, count, o)
}

/** The file's name: grahsaboot, the place to 4 decimals (about 10 m) and the extension of the type that was recorded. */
export const videoFileName = (lat: number, lon: number, type: string): string =>
  `grahsaboot-${lat.toFixed(4)}-${lon.toFixed(4)}.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`

/** `shared`: the share sheet took it. `saved`: downloaded. `cancelled`: the person closed the share sheet. */
type Delivery = 'shared' | 'saved' | 'cancelled'
type Sharer = Partial<Pick<Navigator, 'canShare' | 'share'>>

function save(file: File) {
  const url = URL.createObjectURL(file)
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000) // the browser reads the file after the click
}

/**
 * Opens the share sheet when the browser offers one for this file, else downloads it. `canShare` is missing on desktop Firefox and
 * Linux Chromium, and where it exists it says yes to any file: the limits show in `share`, which refuses a type or size it will not
 * take, and a tap that is too old (Chrome's lasts about 5 s and a recording takes longer). Every refusal but the person closing the
 * sheet (AbortError) is answered with the download.
 */
export async function deliverVideo(
  blob: Blob,
  o: { fileName: string; title: string },
  nav: Sharer = navigator,
): Promise<Delivery> {
  const file = new File([blob], o.fileName, { type: blob.type })
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share!({ files: [file], title: o.title })
      return 'shared'
    } catch (e) {
      if ((e as Error | undefined)?.name === 'AbortError') return 'cancelled'
    }
  }
  save(file)
  return 'saved'
}
