import { afterEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../ui/copy.ts'
import type { TimeLapseFrame } from './load.ts'
import { PACE_MS } from './playback.ts'
import {
  deliverVideo,
  pickVideoType,
  recordableType,
  recordTimeLapse,
  videoFileName,
  videoLayout,
  VIDEO_TYPES,
} from './video.ts'

describe('the type of video a browser can record', () => {
  it('is the first of MP4 with H.264, MP4, WebM with VP9 and WebM that the browser supports', () => {
    expect([...VIDEO_TYPES]).toEqual([
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm',
    ])
    expect(pickVideoType(() => true)).toBe('video/mp4;codecs=avc1')
    expect(pickVideoType((t) => t !== 'video/mp4;codecs=avc1')).toBe('video/mp4')
    expect(pickVideoType((t) => t.startsWith('video/webm'))).toBe('video/webm;codecs=vp9')
    expect(pickVideoType((t) => t === 'video/webm')).toBe('video/webm') // Firefox: VP8 only, so the VP9 line is false
  })

  it('is null when the browser supports none', () => {
    expect(pickVideoType(() => false)).toBeNull()
  })

  it('is null, and nothing throws, in a browser with no MediaRecorder (older Safari, in-app browsers): no button', () => {
    vi.stubGlobal('MediaRecorder', undefined)
    expect(() => recordableType()).not.toThrow()
    expect(recordableType()).toBeNull()
    vi.unstubAllGlobals()
  })

  it('asks the recorder the browser has, with the types in order, and takes its answer', () => {
    const isTypeSupported = vi.fn((t: string) => t === 'video/webm')
    vi.stubGlobal('MediaRecorder', { isTypeSupported })
    expect(recordableType()).toBe('video/webm')
    expect(isTypeSupported.mock.calls.map((c) => c[0])).toEqual([...VIDEO_TYPES])
    vi.unstubAllGlobals()
  })
})

describe('the layout of the video', () => {
  it('puts a square picture across the 720 px width, in the middle of the space above the 280 px band', () => {
    expect(videoLayout(400, 400)).toEqual({
      width: 720,
      height: 1280,
      pic: { x: 0, y: 140, w: 720, h: 720 },
      bandY: 1000,
    })
  })

  it('keeps the 2:1 aspect of a wide picture inside the width', () => {
    const { pic, bandY } = videoLayout(1024, 512)
    expect(pic).toEqual({ x: 0, y: 320, w: 720, h: 360 })
    expect(bandY).toBe(1000)
  })

  it('fits a tall picture above the band, never into it', () => {
    const { pic, bandY } = videoLayout(500, 1000)
    expect(pic.y).toBeGreaterThanOrEqual(0)
    expect(pic.y + pic.h).toBeLessThanOrEqual(bandY)
    expect(pic.x + pic.w).toBeLessThanOrEqual(720)
    expect(pic.w / pic.h).toBeCloseTo(0.5, 2)
  })
})

describe('the name of the file', () => {
  it('is grahsaboot, the place to 4 decimals and the extension of the type that was recorded', () => {
    expect(videoFileName(21.148, 79.0863, 'video/mp4;codecs=avc1')).toBe('grahsaboot-21.1480-79.0863.mp4')
    expect(videoFileName(21.148, 79.0863, 'video/mp4')).toBe('grahsaboot-21.1480-79.0863.mp4')
    expect(videoFileName(-33.8688, 151.2093, 'video/webm;codecs=vp9')).toBe(
      'grahsaboot--33.8688-151.2093.webm',
    )
    expect(videoFileName(21.148, 79.0863, 'video/webm')).toBe('grahsaboot-21.1480-79.0863.webm')
  })
})

// A canvas that remembers what it was asked to draw, and a recorder that hands back what it is given: no browser needed.
class FakeContext {
  font = ''
  fillStyle = ''
  textBaseline = ''
  drawImage = vi.fn<(source: unknown, ...rect: number[]) => void>()
  putImageData = vi.fn<(image: FakeImageData) => void>()
  fills: { fill: string; rect: number[] }[] = []
  texts: { text: string; font: string; fill: string; x: number; y: number }[] = []
  fillRect = (...rect: number[]) => {
    this.fills.push({ fill: this.fillStyle, rect })
  }
  fillText = (text: string, x: number, y: number) => {
    this.texts.push({ text, font: this.font, fill: this.fillStyle, x, y })
  }
  /** 10 px a letter: 62 letters fit the 624 px between the margins. */
  measureText = (s: string) => ({ width: s.length * 10 })
}
class FakeCanvas {
  width = 0
  height = 0
  context = new FakeContext()
  tracks = [{ stop: vi.fn() }]
  getContext = () => this.context
  captureStream = vi.fn((_fps: number) => ({ getTracks: () => this.tracks }))
}
class FakeImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}
class FakeRecorder {
  static made: FakeRecorder[] = []
  state = 'inactive'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(
    readonly stream: unknown,
    readonly options: { mimeType: string },
  ) {
    FakeRecorder.made.push(this)
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['x'.repeat(2000)]) })
    this.onstop?.()
  }
}

/** Fake timers, document, MediaRecorder and ImageData; `video()` is the 720 x 1280 canvas, `pictures()` one canvas per frame. */
function browser() {
  const canvases: FakeCanvas[] = []
  FakeRecorder.made = []
  vi.useFakeTimers()
  vi.stubGlobal('document', {
    hidden: false,
    fonts: { load: vi.fn(async () => []) },
    createElement: () => {
      const c = new FakeCanvas()
      canvases.push(c)
      return c
    },
  })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('ImageData', FakeImageData)
  return {
    video: () => canvases.find((c) => c.width === 720)!,
    pictures: () => canvases.filter((c) => c.width !== 720),
  }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const SCENE = 'S2B_43QBB_20261028_0_L2A'
const frames = (n: number): { frame: TimeLapseFrame }[] =>
  Array.from({ length: n }, (_, k) => ({
    frame: {
      sceneId: SCENE,
      date: `2026-10-${10 + k}`,
      ageDays: 1,
      clearPct: 100,
      rgba: new Uint8ClampedArray([k, 0, 0, 255]), // a 1 x 1 picture whose red is its number
      invalid: new Uint8Array(1),
    },
  }))
const CREDIT = 'Contains modified Copernicus Sentinel data 2026'
const options = (over: Partial<Parameters<typeof recordTimeLapse>[1]> = {}) => ({
  width: 1,
  height: 1,
  type: 'video/mp4;codecs=avc1',
  name: 'Navi Mumbai airport',
  credit: CREDIT,
  site: 'grahsaboot.example',
  hidden: () => false,
  ...over,
})
const END = 3 * PACE_MS + 100

describe('recording the time-lapse', () => {
  it('redraws the picture on a 1000/30 ms timer, so the stream is a steady 30 frames a second and not one frame per picture', async () => {
    const { video } = browser()
    const done = recordTimeLapse(frames(3), options())
    await vi.advanceTimersByTimeAsync(1000)
    expect(video().captureStream).toHaveBeenCalledWith(30)
    const first = video().context.drawImage.mock.calls.length
    expect(first).toBeGreaterThanOrEqual(29)
    expect(first).toBeLessThanOrEqual(32)
    await vi.advanceTimersByTimeAsync(END)
    await done
    const perSecond = video().context.drawImage.mock.calls.length / ((3 * PACE_MS) / 1000)
    expect(perSecond).toBeGreaterThanOrEqual(28)
    expect(perSecond).toBeLessThanOrEqual(32)
  })

  it('shows the oldest picture first and the next one every PACE_MS, and says which picture it is on', async () => {
    const { video, pictures } = browser()
    const onProgress = vi.fn()
    const done = recordTimeLapse(frames(3), options({ onProgress }))
    expect(onProgress).toHaveBeenCalledWith(1, 3) // at once: the button can turn into the progress line in the same click
    const on = () => video().context.drawImage.mock.lastCall![0]
    await vi.advanceTimersByTimeAsync(600)
    expect(on()).toBe(pictures()[0])
    await vi.advanceTimersByTimeAsync(PACE_MS)
    expect(on()).toBe(pictures()[1])
    await vi.advanceTimersByTimeAsync(PACE_MS)
    expect(on()).toBe(pictures()[2])
    await vi.advanceTimersByTimeAsync(PACE_MS)
    await done
    expect(onProgress.mock.calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ])
  })

  it('draws the band as the design sets it: the dark ground, the name, the date and satellite, the address, the credit', async () => {
    const { video } = browser()
    const done = recordTimeLapse(frames(3), options())
    await vi.advanceTimersByTimeAsync(100)
    const { fills, texts } = video().context
    expect(fills[0]).toEqual({ fill: '#09090b', rect: [0, 0, 720, 1280] })
    const at = (text: string) => texts.find((t) => t.text === text)!
    expect(at('Navi Mumbai airport')).toMatchObject({ fill: '#f4f4f5', x: 48 })
    expect(at('Navi Mumbai airport').font).toMatch(/^600 40px "Geist Variable"/)
    const when = at(copy.video.when('2026-10-10', SCENE))
    expect(when).toMatchObject({ fill: '#a1a1aa', x: 48 })
    expect(when.font).toMatch(/^28px "Geist Mono Variable"/)
    expect(at('grahsaboot.example')).toMatchObject({ fill: '#e48444', x: 48 })
    expect(at('grahsaboot.example').font).toMatch(/^26px "Geist Mono Variable"/)
    expect(at(CREDIT)).toMatchObject({ fill: '#a1a1aa', x: 48 })
    expect(at(CREDIT).font).toMatch(/^18px "Geist Variable"/)
    for (const t of texts) {
      expect(t.y, t.text).toBeGreaterThanOrEqual(1000) // inside the 280 px band
      expect(t.y + Number(/(\d+)px/.exec(t.font)![1]), t.text).toBeLessThanOrEqual(1280)
    }
    await vi.advanceTimersByTimeAsync(END)
    await done
  })

  it('draws the date of each picture on its own turn', async () => {
    const { video } = browser()
    const done = recordTimeLapse(frames(3), options())
    await vi.advanceTimersByTimeAsync(PACE_MS + 100)
    const said = video().context.texts.map((t) => t.text)
    expect(said).toContain(copy.video.when('2026-10-10', SCENE))
    expect(said).toContain(copy.video.when('2026-10-11', SCENE))
    expect(said).not.toContain(copy.video.when('2026-10-12', SCENE))
    await vi.advanceTimersByTimeAsync(END)
    await done
  })

  it('cuts a long place name with an ellipsis and breaks the credit over two lines, inside the width of the text', async () => {
    const { video } = browser()
    const name =
      'Chhatrapati Shivaji Maharaj International Airport Terminal 2 Andheri East Mumbai Maharashtra India'
    const credit = 'Contains modified Copernicus Sentinel data 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025'
    const done = recordTimeLapse(frames(3), options({ name, credit }))
    await vi.advanceTimersByTimeAsync(100)
    const said = video().context.texts.map((t) => t.text)
    expect(said).toContain('Chhatrapati Shivaji Maharaj International Airport Terminal 2…')
    expect(said).toContain('Contains modified Copernicus Sentinel data 2018, 2019, 2020,')
    expect(said).toContain('2021, 2022, 2023, 2024, 2025')
    for (const t of said) expect(t.length * 10, t).toBeLessThanOrEqual(624)
    await vi.advanceTimersByTimeAsync(END)
    await done
  })

  it('records the newest 8 pictures at most, so the video stays under 10 s', async () => {
    const { pictures } = browser()
    const onProgress = vi.fn()
    const done = recordTimeLapse(frames(10), options({ onProgress }))
    await vi.advanceTimersByTimeAsync(8 * PACE_MS + 100)
    await done
    expect(onProgress.mock.calls[0]).toEqual([1, 8])
    expect(onProgress.mock.calls.at(-1)).toEqual([8, 8])
    expect(pictures().map((c) => c.context.putImageData.mock.calls[0]![0].data[0])).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9,
    ])
  })

  it('hands back one Blob of the plain type, recorded with the type it was given, and lets go of the stream', async () => {
    const { video } = browser()
    const done = recordTimeLapse(frames(3), options({ type: 'video/webm;codecs=vp9' }))
    await vi.advanceTimersByTimeAsync(END)
    const blob = await done
    expect(FakeRecorder.made).toHaveLength(1)
    expect(FakeRecorder.made[0]!.options).toEqual({ mimeType: 'video/webm;codecs=vp9' })
    expect(blob.type).toBe('video/webm')
    expect(blob.size).toBe(2000)
    expect(video().tracks[0]!.stop).toHaveBeenCalled()
  })

  it('rejects with HIDDEN, and stops recording, when the tab is hidden after the first picture', async () => {
    const { video } = browser()
    let hidden = false
    const done = recordTimeLapse(frames(3), options({ hidden: () => hidden }))
    const failed = expect(done).rejects.toThrow('HIDDEN')
    await vi.advanceTimersByTimeAsync(500) // the first picture is on screen
    expect(video().context.drawImage.mock.calls.length).toBeGreaterThan(5)
    hidden = true
    await vi.advanceTimersByTimeAsync(100)
    await failed
    expect(FakeRecorder.made[0]!.state).toBe('inactive')
    expect(video().tracks[0]!.stop).toHaveBeenCalled()
    const drawn = video().context.drawImage.mock.calls.length
    await vi.advanceTimersByTimeAsync(2 * PACE_MS)
    expect(video().context.drawImage.mock.calls.length).toBe(drawn) // nothing is drawn after it
  })

  it('rejects with an AbortError, and stops recording, when the person cancels', async () => {
    const { video } = browser()
    const ac = new AbortController()
    const done = recordTimeLapse(frames(3), options({ signal: ac.signal }))
    const failed = expect(done).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(500)
    ac.abort()
    await failed
    expect(FakeRecorder.made[0]!.state).toBe('inactive')
    expect(video().tracks[0]!.stop).toHaveBeenCalled()
    const drawn = video().context.drawImage.mock.calls.length
    await vi.advanceTimersByTimeAsync(2 * PACE_MS)
    expect(video().context.drawImage.mock.calls.length).toBe(drawn)
  })

  it('rejects when the recorder reports an error, and stops recording', async () => {
    const { video } = browser()
    const done = recordTimeLapse(frames(3), options())
    const failed = expect(done).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(200)
    FakeRecorder.made[0]!.onerror!()
    await failed
    expect(FakeRecorder.made[0]!.state).toBe('inactive')
    expect(video().tracks[0]!.stop).toHaveBeenCalled()
  })

  it('rejects, and lets go of the stream, when the browser will not make the recorder', async () => {
    const { video } = browser()
    vi.stubGlobal(
      'MediaRecorder',
      class {
        constructor() {
          throw new Error('NotSupportedError')
        }
      },
    )
    await expect(recordTimeLapse(frames(3), options())).rejects.toThrow('NotSupportedError')
    expect(video().tracks[0]!.stop).toHaveBeenCalled()
  })

  // Some engines cannot record this canvas and hand over no data (a detached canvas in Safari): a file of 0 bytes is no video, so it
  // is a failure (the player says "This browser could not make the video."), never something to share or save.
  const silentRecorder = (emptyEvent: boolean) =>
    class extends FakeRecorder {
      override stop() {
        this.state = 'inactive'
        if (emptyEvent) this.ondataavailable?.({ data: new Blob([]) })
        this.onstop?.()
      }
    }

  it.each([
    ['an empty data event', true],
    ['no data event at all', false],
  ])(
    'rejects with EMPTY, not with a file of 0 bytes, when the recorder ends with %s',
    async (_what, emptyEvent) => {
      const { video } = browser()
      vi.stubGlobal('MediaRecorder', silentRecorder(emptyEvent))
      const done = recordTimeLapse(frames(3), options())
      const failed = expect(done).rejects.toThrow('EMPTY')
      await vi.advanceTimersByTimeAsync(END)
      await failed
      expect(video().tracks[0]!.stop).toHaveBeenCalled()
    },
  )

  it('rejects at once when the recorder stops by itself with nothing, and draws no more', async () => {
    const { video } = browser()
    vi.stubGlobal('MediaRecorder', silentRecorder(false))
    const done = recordTimeLapse(frames(3), options())
    const failed = expect(done).rejects.toThrow('EMPTY')
    await vi.advanceTimersByTimeAsync(500)
    FakeRecorder.made[0]!.stop()
    await failed
    const drawn = video().context.drawImage.mock.calls.length
    await vi.advanceTimersByTimeAsync(2 * PACE_MS)
    expect(video().context.drawImage.mock.calls.length).toBe(drawn)
  })
})

describe('giving the video to the person', () => {
  const blob = new Blob(['x'.repeat(2000)], { type: 'video/mp4' })
  const give = (nav: object) =>
    deliverVideo(
      blob,
      { fileName: 'grahsaboot-21.1480-79.0863.mp4', title: 'Navi Mumbai airport · GrahSaboot' },
      nav as Parameters<typeof deliverVideo>[2],
    )
  /** The page's document, with an anchor that records the download it is told to make. */
  function anchor() {
    vi.useFakeTimers()
    const a: { href?: string; download?: string; click: () => void } = { click: vi.fn() }
    vi.stubGlobal('document', { createElement: () => a })
    return a
  }

  it('opens the share sheet with the file and the place as its title when the browser offers one for this file', async () => {
    const a = anchor()
    const share = vi.fn(async () => {})
    const canShare = vi.fn(() => true)
    expect(await give({ canShare, share })).toBe('shared')
    const data = (share.mock.calls[0] as unknown as [{ files: File[]; title: string }])[0]
    expect(data.title).toBe('Navi Mumbai airport · GrahSaboot')
    expect(data.files).toHaveLength(1)
    expect(data.files[0]!.name).toBe('grahsaboot-21.1480-79.0863.mp4')
    expect(data.files[0]!.type).toBe('video/mp4')
    expect(canShare).toHaveBeenCalledWith({ files: data.files })
    expect(a.click).not.toHaveBeenCalled()
  })

  it('downloads the file, and does not throw, where there is no canShare at all (desktop Firefox, Linux Chromium)', async () => {
    const a = anchor()
    expect(await give({})).toBe('saved')
    expect(a.download).toBe('grahsaboot-21.1480-79.0863.mp4')
    expect(a.href).toMatch(/^blob:/)
    expect(a.click).toHaveBeenCalledTimes(1)
  })

  it('downloads the file when canShare says it cannot be shared', async () => {
    const a = anchor()
    const share = vi.fn(async () => {})
    expect(await give({ canShare: () => false, share })).toBe('saved')
    expect(share).not.toHaveBeenCalled()
    expect(a.click).toHaveBeenCalledTimes(1)
  })

  it('says it was cancelled, and downloads nothing, when the person closes the share sheet (AbortError)', async () => {
    const a = anchor()
    const share = vi.fn(async () => {
      throw new DOMException('Share canceled', 'AbortError')
    })
    expect(await give({ canShare: () => true, share })).toBe('cancelled')
    expect(a.click).not.toHaveBeenCalled()
  })

  it('downloads the file when the share sheet refuses for any other reason, such as a tap more than 5 s ago (NotAllowedError)', async () => {
    const a = anchor()
    for (const name of ['NotAllowedError', 'TypeError', 'DataError']) {
      const share = vi.fn(async () => {
        throw new DOMException('refused', name)
      })
      expect(await give({ canShare: () => true, share }), name).toBe('saved')
    }
    expect(a.click).toHaveBeenCalledTimes(3)
  })
})

describe('the words of the share video', () => {
  it('are the ones the design sets', () => {
    expect(copy.video.save).toBe('Save as video')
    expect(copy.video.saveWebm).toBe('Save as WebM video (some apps do not play it)')
    expect(copy.video.note).toBe('A video of these pictures, for sharing. Not evidence.')
    expect(copy.video.making(3, 8)).toBe('Making the video, 3 of 8')
    expect(copy.video.saved).toBe('Video saved.')
    expect(copy.video.notSaved).toBe('Video not saved.')
    expect(copy.video.failed).toBe('This browser could not make the video.')
    expect(copy.video.hidden).toBe('Recording ended because the tab was hidden.')
    expect(copy.video.shareTitle('Navi Mumbai airport')).toBe('Navi Mumbai airport · GrahSaboot')
  })

  it('say the date and the satellite of a picture the way the other captions do', () => {
    expect(copy.video.when('2026-10-28', 'S2B_43QBB_20261028_0_L2A')).toBe('28 Oct 2026 · Sentinel-2B')
    expect(copy.video.when('2026-11-02', 'S2C_MSIL2A_20261102T054001_R005_T43QBB_20261102T105210')).toBe(
      '2 Nov 2026 · Sentinel-2C',
    )
    expect(copy.video.when('2026-11-02', 'LC09_L2SP_144047_20261102')).toBe('2 Nov 2026 · Sentinel-2')
  })
})
