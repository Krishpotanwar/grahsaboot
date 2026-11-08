import { AJAXError, type AttributionControl, type Map as MlMap } from 'maplibre-gl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../ui/copy.ts'
import type { Tier } from './tier.ts'
import { createMap, loadDailyTile, setContextCredit } from './createMap.ts'
import { nightShade } from './today.ts'

// MapLibre's Map and NavigationControl need a browser. The fakes below keep what MapLibre does to the page that the credit swap
// relies on (read in maplibre-gl 6.12 and seen in Chromium): a control added to a bottom corner is put FIRST in it, the
// attribution control starts open (`maplibregl-compact-show`), and querySelector finds a control's element. It also remembers its
// event handlers and fires `remove` from `remove()`, as MapLibre does, and holds the sources a test puts on it.
vi.mock('maplibre-gl', async (importOriginal) => {
  const real = await importOriginal<typeof import('maplibre-gl')>()
  class El {
    classes: Set<string>
    classList: { contains(c: string): boolean; add(c: string): void; remove(c: string): void }
    parentElement: { append(el: El): void } | null = null
    constructor(
      readonly kind: string,
      classes: string[],
    ) {
      this.classes = new Set(classes)
      this.classList = {
        contains: (c) => this.classes.has(c),
        add: (c) => void this.classes.add(c),
        remove: (c) => void this.classes.delete(c),
      }
    }
  }
  class Corner {
    children: El[] = []
    append(el: El) {
      this.children = this.children.filter((c) => c !== el).concat(el)
    }
  }
  class FakeMap {
    corner = new Corner()
    log: string[] = []
    controls = new Map<object, El>()
    handlers = new Map<string, Array<() => void>>()
    sources = new Map<string, { setData(data: unknown): void }>()
    on(type?: string, handler?: () => void) {
      if (type && handler) this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler])
      return this
    }
    getSource(id: string) {
      return this.sources.get(id)
    }
    addControl(control: object, position?: string) {
      const attribution = control instanceof real.AttributionControl
      const el = new El(
        attribution ? 'attribution' : 'navigation',
        attribution ? ['maplibregl-ctrl-attrib', 'maplibregl-compact', 'maplibregl-compact-show'] : [],
      )
      this.log.push(`add ${el.kind} ${position}`)
      el.parentElement = this.corner
      this.controls.set(control, el)
      this.corner.children.unshift(el)
      return this
    }
    hasControl(control: object) {
      return this.controls.has(control)
    }
    remove() {
      this.controls.clear()
      this.corner.children = []
      for (const handler of this.handlers.get('remove') ?? []) handler()
    }
    removeControl(control: object) {
      const el = this.controls.get(control)
      this.log.push(`remove ${el?.kind}`)
      this.controls.delete(control)
      this.corner.children = this.corner.children.filter((c) => c !== el)
      return this
    }
    get attribution() {
      return [...this.controls.keys()].find((c) => c instanceof real.AttributionControl)
    }
    getContainer() {
      return {
        querySelector: (selector: string) => {
          const need = selector.split('.').filter(Boolean)
          return this.corner.children.find((c) => need.every((n) => c.classes.has(n))) ?? null
        },
      }
    }
  }
  return { ...real, Map: FakeMap, NavigationControl: class {} }
})

interface FakeMapView {
  corner: { children: Array<{ kind: string; classes: Set<string> }> }
  log: string[]
  attribution: AttributionControl | undefined
  sources: Map<string, { setData(data: unknown): void }>
}
// Every map is removed after its test, as the page removes the map it replaces: that stops the night shade's timer.
const made: MlMap[] = []
afterEach(() => void made.splice(0).forEach((m) => m.remove()))
const build = (tier: Tier = 2) => {
  const m = createMap({ clientWidth: 800, clientHeight: 600 } as HTMLElement, {
    tier,
    getTheme: () => 'dark',
  })
  made.push(m)
  return m as unknown as MlMap & FakeMapView
}
const credits = (m: FakeMapView) => m.attribution!.options.customAttribution
const element = (m: FakeMapView) => m.corner.children.find((c) => c.kind === 'attribution')!
const open = (m: FakeMapView) => element(m).classes.has('maplibregl-compact-show')
const FLAT = [copy.attribution.osm, copy.attribution.openfreemap, copy.attribution.gibs]
const BASE = [...FLAT, copy.attribution.gibsDaily]
const SENTINEL = (year: number) => `Contains modified Copernicus Sentinel data ${year}`

describe('the attribution control of createMap', () => {
  it('credits OpenStreetMap, OpenFreeMap and NASA GIBS, the daily picture from tier 2 and the terrain tiles at tier 3 only', () => {
    expect(build().attribution!.options.compact).toBe(true) // the fold logic depends on it
    expect(credits(build(1))).toEqual(FLAT)
    expect(credits(build(2))).toEqual(BASE)
    expect(credits(build(3))).toEqual([...BASE, copy.attribution.terrain])
  })

  it('is added to the bottom right, under the zoom buttons', () => {
    const m = build()
    expect(m.log).toEqual(['add attribution bottom-right', 'add navigation bottom-right'])
    expect(m.corner.children.map((c) => c.kind)).toEqual(['navigation', 'attribution'])
  })
})

describe('setContextCredit', () => {
  it('adds the Copernicus credit with the year it is given, and a later year replaces it', () => {
    const m = build()
    setContextCredit(m, true, 2025)
    expect(credits(m)).toEqual([...BASE, SENTINEL(2025)])
    expect(SENTINEL(2025)).toBe(copy.attribution.sentinel(2025))
    setContextCredit(m, true, 2026)
    expect(credits(m)).toEqual([...BASE, SENTINEL(2026)])
  })

  it('takes it away for off, and keeps the credit of the terrain tiles through both', () => {
    const m = build(3)
    const terrain = [...BASE, copy.attribution.terrain]
    setContextCredit(m, true, 2025)
    expect(credits(m)).toEqual([...terrain, SENTINEL(2025)])
    setContextCredit(m, false)
    expect(credits(m)).toEqual(terrain)
  })

  it('does nothing when the credit is already as asked: a second on, or off with no credit', () => {
    const m = build()
    setContextCredit(m, false)
    expect(m.log).toHaveLength(2)
    setContextCredit(m, true, 2025)
    const log = [...m.log]
    const control = m.attribution
    setContextCredit(m, true, 2025)
    expect(m.log).toEqual(log)
    expect(m.attribution).toBe(control)
    expect(credits(m)).toEqual([...BASE, SENTINEL(2025)]) // once, not twice
  })

  it('swaps the control in the same corner, and keeps it under the zoom buttons', () => {
    const m = build()
    setContextCredit(m, true, 2025)
    setContextCredit(m, false)
    expect(m.log.slice(2)).toEqual([
      'remove attribution',
      'add attribution bottom-right',
      'remove attribution',
      'add attribution bottom-right',
    ])
    expect(m.corner.children.map((c) => c.kind)).toEqual(['navigation', 'attribution'])
  })

  it('keeps the control folded when it was folded, and open when it was open', () => {
    const m = build()
    expect(open(m)).toBe(true) // MapLibre starts it open
    setContextCredit(m, true, 2025)
    expect(open(m)).toBe(true)
    element(m).classes.delete('maplibregl-compact-show') // what MapStage does to start it as the "i" button
    setContextCredit(m, true, 2026)
    expect(open(m)).toBe(false)
    setContextCredit(m, false)
    expect(open(m)).toBe(false)
    element(m).classes.add('maplibregl-compact-show') // the person opens it
    setContextCredit(m, true, 2026)
    expect(open(m)).toBe(true)
  })

  it('does not take a control that is not compact yet (its style has not loaded) for a folded one', () => {
    const m = build()
    element(m).classes.delete('maplibregl-compact')
    element(m).classes.delete('maplibregl-compact-show')
    setContextCredit(m, true, 2025)
    expect(open(m)).toBe(true)
  })

  it('needs a whole year to credit, and changes nothing without one', () => {
    const m = build()
    for (const year of [undefined, NaN, 2025.5, Infinity]) {
      expect(() => setContextCredit(m, true, year)).toThrow(RangeError)
    }
    expect(m.log).toHaveLength(2)
    expect(credits(m)).toEqual(BASE)
    expect(() => setContextCredit(m, false)).not.toThrow() // off needs no year
  })

  it('leaves a map that createMap did not make alone, and keeps each map to itself', () => {
    expect(() => setContextCredit({} as MlMap, true, 2025)).not.toThrow()
    const [a, b] = [build(), build()]
    setContextCredit(a, true, 2025)
    expect(credits(a)).toEqual([...BASE, SENTINEL(2025)])
    expect(credits(b)).toEqual(BASE)
  })
})

describe('setContextCredit on a removed map', () => {
  it('leaves it alone: MapLibre ended its controls, and ending one twice throws', () => {
    const m = build()
    setContextCredit(m, true, 2025)
    ;(m as unknown as { remove(): void }).remove()
    const log = [...m.log]
    expect(() => setContextCredit(m, false)).not.toThrow()
    expect(m.log).toEqual(log)
  })
})

describe("the night shade of createMap's map", () => {
  const FIVE_MINUTES = 300_000
  const put = (m: FakeMapView) => {
    const set = { dusk: vi.fn(), night: vi.fn() }
    m.sources.set('gs-dusk', { setData: set.dusk })
    m.sources.set('gs-night', { setData: set.night })
    return set
  }
  const fake = (tier?: Tier) => {
    vi.useFakeTimers()
    return build(tier)
  }
  // The maps go first, while their timers are still the fake clock's.
  afterEach(() => {
    made.splice(0).forEach((m) => m.remove())
    vi.useRealTimers()
  })

  it('gives both sources a new shade every five minutes, and not before', () => {
    const set = put(fake())
    vi.advanceTimersByTime(FIVE_MINUTES - 1)
    expect(set.dusk).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect([set.dusk.mock.calls.length, set.night.mock.calls.length]).toEqual([1, 1])
    vi.advanceTimersByTime(FIVE_MINUTES)
    expect([set.dusk.mock.calls.length, set.night.mock.calls.length]).toEqual([2, 2])
  })

  it('draws the night side into the dusk and the deep night into the night, as of that time', () => {
    vi.setSystemTime(new Date('2026-11-03T06:00:00Z'))
    const set = put(fake(3))
    vi.advanceTimersByTime(FIVE_MINUTES)
    const then = new Date('2026-11-03T06:05:00Z')
    expect(set.dusk).toHaveBeenCalledWith(nightShade(then, 0))
    expect(set.night).toHaveBeenCalledWith(nightShade(then, -12))
  })

  it('skips a tick while a style reload has taken the sources away, and carries on when they are back', () => {
    const m = fake()
    expect(() => vi.advanceTimersByTime(FIVE_MINUTES)).not.toThrow() // no source yet: nothing to set
    const set = put(m)
    vi.advanceTimersByTime(FIVE_MINUTES)
    expect(set.dusk).toHaveBeenCalledTimes(1)
  })

  it('stops when the map is removed', () => {
    const m = fake()
    const set = put(m)
    expect(vi.getTimerCount()).toBe(1)
    m.remove()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(3 * FIVE_MINUTES)
    expect(set.dusk).not.toHaveBeenCalled()
  })

  it('does not start on a flat map (tier 1), which has no night side', () => {
    fake(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

// The picture itself (a JPEG, turned into pixels by the browser) is proved in the browser, tests/e2e/globe.spec.ts; what is held here is
// what MapLibre sees of the request: the address, the signal, and the error it tells "no such tile" by. With the browser's decoder and
// canvas stubbed, the last cases also hold what becomes of the decoded picture: closed on every path, and an aborted tile dropped.
describe('the protocol of the daily tiles', () => {
  afterEach(() => void vi.unstubAllGlobals())

  it('asks for the real address, with the headers and the signal MapLibre gave it', async () => {
    const fetcher = vi.fn(async () => new Response('not found', { status: 404 }))
    vi.stubGlobal('fetch', fetcher)
    const abort = new AbortController()
    const headers = { accept: 'image/webp,*/*' }
    await loadDailyTile({ url: 'gs-daily://https://nasa.example/a/2/1/3.jpg', headers }, abort).catch(
      () => {},
    )
    expect(fetcher).toHaveBeenCalledWith('https://nasa.example/a/2/1/3.jpg', {
      headers,
      signal: abort.signal,
    })
  })

  it("throws MapLibre's own error for an answer that is not a tile, so a 404 stays a silent missing tile and the parent shows through", async () => {
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404, statusText: 'Not Found' }))
    const asked = loadDailyTile({ url: 'gs-daily://https://nasa.example/a/2/1/3.jpg' }, new AbortController())
    await expect(asked).rejects.toBeInstanceOf(AJAXError)
    await expect(asked).rejects.toMatchObject({ status: 404, url: 'https://nasa.example/a/2/1/3.jpg' })
  })

  // The loader keeps one canvas for every tile, made when the first one is drawn, so each case loads a fresh copy of the module: none
  // depends on the tiles before it. What the browser hands the loader is stubbed: a decoded picture, a canvas context, the last bitmap.
  const TILE = { url: 'gs-daily://https://nasa.example/a/2/1/3.jpg' }
  const freshLoader = async () => {
    vi.resetModules()
    const { loadDailyTile: load } = await import('./createMap.ts')
    const photo = { width: 2, height: 1, close: vi.fn() }
    const made = { tag: 'the bitmap made from the pixels' }
    const context = {
      canvas: { width: 0, height: 0 },
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(8) })),
    }
    const getContext = vi.fn((): object | null => context)
    const decode = vi.fn(async (source: unknown) => (source instanceof Blob ? photo : made))
    vi.stubGlobal('fetch', async () => new Response(new Blob(['jpeg'])))
    vi.stubGlobal('createImageBitmap', decode)
    vi.stubGlobal('document', { createElement: () => ({ getContext }) })
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: unknown,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    )
    return { load, photo, made, context, getContext, decode }
  }

  it('closes the decoded picture when the canvas has no 2d context', async () => {
    const { load, photo, getContext } = await freshLoader()
    getContext.mockReturnValue(null)
    await expect(load(TILE, new AbortController())).rejects.toBeInstanceOf(TypeError)
    expect(photo.close).toHaveBeenCalledOnce()
  })

  it('closes the decoded picture when drawing it throws', async () => {
    const { load, photo, context } = await freshLoader()
    context.drawImage.mockImplementation(() => {
      throw new Error('draw failed')
    })
    await expect(load(TILE, new AbortController())).rejects.toThrow('draw failed')
    expect(photo.close).toHaveBeenCalledOnce()
  })

  it('drops a tile aborted during the decode: it rejects, the picture is closed and no pixel is read', async () => {
    const { load, photo, made, context, decode } = await freshLoader()
    const abort = new AbortController()
    decode.mockImplementation(async (source: unknown) => {
      if (!(source instanceof Blob)) return made
      abort.abort()
      return photo
    })
    await expect(load(TILE, abort)).rejects.toHaveProperty('name', 'AbortError')
    expect(photo.close).toHaveBeenCalledOnce()
    expect(context.drawImage).not.toHaveBeenCalled()
    expect(context.getImageData).not.toHaveBeenCalled()
    expect(decode).toHaveBeenCalledOnce()
  })

  it('clears the no-data black and eases the edge of what is left, before the bitmap is made', async () => {
    const { load, photo, context, decode } = await freshLoader()
    photo.width = 24 // one row: the first 12 pixels are NASA's black, the rest picture
    context.getImageData.mockReturnValue({
      data: Uint8ClampedArray.from(
        Array.from({ length: 24 }, (_, x) => (x < 12 ? [0, 0, 0, 255] : [200, 180, 160, 255])).flat(),
      ),
    })
    await load(TILE, new AbortController())
    const sent = decode.mock.calls[1]![0] as { data: Uint8ClampedArray }
    const alpha = Array.from({ length: 24 }, (_, x) => sent.data[x * 4 + 3]!)
    expect(alpha.slice(0, 12)).toEqual(Array(12).fill(0)) // cleared
    expect(alpha[12]).toBeGreaterThan(0) // the first pixel of picture is only part there ...
    expect(alpha[12]).toBeLessThan(255)
    expect(alpha.at(-1)).toBe(255) // ... and the picture is whole again a few pixels in
  })

  it("turns a tile into one bitmap made from its pixels at the picture's own size, closing the picture once", async () => {
    const { load, photo, made, context, decode } = await freshLoader()
    expect(await load(TILE, new AbortController())).toEqual({ data: made })
    expect(photo.close).toHaveBeenCalledOnce()
    expect(context.drawImage).toHaveBeenCalledWith(photo, 0, 0)
    expect(context.getImageData).toHaveBeenCalledWith(0, 0, 2, 1)
    expect(decode.mock.calls[1]![0]).toMatchObject({ width: 2, height: 1 })
  })
})
