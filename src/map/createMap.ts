import {
  addProtocol,
  AJAXError,
  type AddProtocolAction,
  AttributionControl,
  type ExpressionSpecification as Expr,
  type GeoJSONSource,
  Map as MlMap,
  NavigationControl,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { config } from '../config.ts'
import { copy } from '../ui/copy.ts'
import type { Theme } from '../ui/theme.ts'
import { applyReadable, EXTRUSION, NIGHT } from './readable.ts'
import type { Tier } from './tier.ts'
import { clearNoData, feather, GLOBE_END, nightShade, pageDaily, polarCaps } from './today.ts'

setWorkerUrl(workerUrl)

/** The scheme the daily tiles are asked for by: MapLibre hands them to `loadDailyTile`, and NASA's address follows the `://`. */
export const DAILY_PROTOCOL = 'gs-daily'

let scratch: CanvasRenderingContext2D | undefined
/**
 * NASA draws black where a day has no picture (the polar night, the strip of a missing orbit). A daily tile is NASA's own JPEG, fetched as MapLibre
 * would, with that black made transparent (clearNoData, src/map/today.ts) so the Blue Marble under it shows there, and the edge of what is left
 * eased over a few pixels (feather) so the two pictures blend instead of meeting at a hard line. A bad answer is thrown as
 * MapLibre's own AJAXError: it passes a 404 over in silence (the parent tile shows through) and raises an error event for anything else.
 * shortcut: a browser that alters the pixels a canvas gives back (Tor Browser, Firefox's fingerprinting protection) draws the tile from the altered ones; not checked for.
 */
export const loadDailyTile: AddProtocolAction = async ({ url, headers }, abort) => {
  const real = url.slice(url.indexOf('://') + 3)
  const response = await fetch(real, { headers, signal: abort.signal })
  if (!response.ok) throw new AJAXError(response.status, response.statusText, real, await response.blob())
  const photo = await createImageBitmap(await response.blob())
  const { width, height } = photo
  try {
    abort.signal.throwIfAborted() // MapLibre drops an aborted tile's answer anyway: skip the pixel pass
    // One canvas for every tile (nothing below awaits, so no two tiles meet on it): a canvas per tile is slow to be freed on iOS.
    scratch ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    scratch.canvas.width = width // also clears it
    scratch.canvas.height = height
    scratch.drawImage(photo, 0, 0)
  } finally {
    photo.close()
  }
  const { data } = scratch.getImageData(0, 0, width, height)
  return { data: await createImageBitmap(new ImageData(feather(clearNoData(data), width), width, height)) }
}
addProtocol(DAILY_PROTOCOL, loadDailyTile)

/** The night side, in two bands drawn over the daily picture: the dusk (sun below the horizon) and the deep night (12° under it). */
const SHADES = [
  { id: 'gs-dusk', below: 0, band: 'dusk' },
  { id: 'gs-night', below: -12, band: 'night' },
] as const
/** The terminator moves about a degree in four minutes; nothing animates, the shade is just drawn again. */
const SHADE_REFRESH_MS = 300_000

/** `max` while the globe shows, nothing at `GLOBE_END`: the Blue Marble's curve, which every globe layer shares. */
const globeFade = (max: number | Expr): Expr => [
  'interpolate',
  ['linear'],
  ['zoom'],
  0,
  max,
  4,
  max,
  GLOBE_END,
  0,
]

export const styleUrl = (theme: Theme) => (theme === 'dark' ? config.styleDark : config.styleLight)

// `customAttribution` is read only when an attribution control is built, so each map's control is kept here: the satellite view
// swaps it for a new one with its extra credit (setContextCredit). `base` is what every view of the map credits.
const attribution = new WeakMap<MlMap, { control: AttributionControl; base: string[]; credit?: string }>()
const attributionControl = (base: string[], credit?: string) =>
  new AttributionControl({ compact: true, customAttribution: credit ? [...base, credit] : base })

export interface Camera {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}

/** `camera` is where a previous map left off (a tier change or context loss rebuilds the map); without one, the start view. */
export function createMap(
  container: HTMLElement,
  opts: { tier: Tier; getTheme: () => Theme; camera?: Camera | null },
): MlMap {
  // Globe fills ~88% of the stage's short side (approved mockup 01-landing); 0.5 floor while the container has no size yet.
  const fit = Math.max(
    0.5,
    Math.log2((0.44 * Math.min(container.clientWidth, container.clientHeight) * 2 * Math.PI) / 512) + 0.36,
  )
  const start = { center: [78.96, 21.5] as [number, number], zoom: opts.tier >= 2 ? fit : 3.6 }
  const map = new MlMap({
    container,
    style: styleUrl(opts.getTheme()),
    ...(opts.camera ?? start),
    maxPitch: opts.tier <= 1 ? 0 : 70, // T1 is a flat map (spec §7.6); a fly-to asks for 50-55 and is clamped
    attributionControl: false,
    pixelRatio: opts.tier <= 1 ? 1 : undefined,
    canvasContextAttributes: { antialias: opts.tier >= 3, failIfMajorPerformanceCaveat: false },
  })
  const base = [
    copy.attribution.osm,
    copy.attribution.openfreemap,
    copy.attribution.gibs,
    ...(opts.tier >= 2 ? [copy.attribution.gibsDaily] : []),
    ...(opts.tier >= 3 ? [copy.attribution.terrain] : []),
  ]
  const control = attributionControl(base)
  attribution.set(map, { control, base })
  map.addControl(control, 'bottom-right')
  map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right')
  map.on('style.load', () => applyBaseLayers(map, opts.tier, opts.getTheme()))
  if (opts.tier >= 2) {
    // A style load takes the sources away until applyBaseLayers puts them back: a tick that finds none is skipped.
    const redraw = setInterval(() => {
      const now = new Date()
      for (const { id, below } of SHADES)
        (map.getSource(id) as GeoJSONSource | undefined)?.setData(nightShade(now, below))
    }, SHADE_REFRESH_MS)
    map.on('remove', () => clearInterval(redraw))
  }
  if (opts.tier >= 3) {
    const updateTerrain = () => {
      if (!map.getSource('gs-terrain')) return
      const want = map.getZoom() >= 9
      if (want && !map.getTerrain()) map.setTerrain({ source: 'gs-terrain', exaggeration: 1.3 })
      if (!want && map.getTerrain()) map.setTerrain(null)
    }
    map.on('zoomend', updateTerrain)
    map.on('style.load', updateTerrain)
  }
  return map
}

/**
 * The Copernicus credit follows the satellite picture: in the attribution control while the picture is on, gone when it is off.
 * `year` is the year of the scene (its date), required for `on`. The control lives on the map, not in the style, so a theme
 * switch keeps the credit. It is rebuilt in the same corner, under the zoom buttons, and folded if it was folded.
 */
export function setContextCredit(map: MlMap, on: boolean, year?: number): void {
  const now = attribution.get(map)
  // Not ours, or a removed map: Map.remove() already ended every control, and ending one twice throws.
  if (!now || !map.hasControl(now.control)) return
  if (on && !Number.isInteger(year))
    throw new RangeError('setContextCredit: the credit needs the year of the scene')
  const credit = on ? copy.attribution.sentinel(year as number) : undefined
  if (credit === now.credit) return
  // MapLibre opens a new control, and MapStage folds the one on the outline step: carry the state over.
  const old = map.getContainer().querySelector('.maplibregl-ctrl-attrib.maplibregl-compact')
  const folded = !!old && !old.classList.contains('maplibregl-compact-show')
  map.removeControl(now.control)
  const control = attributionControl(now.base, credit)
  attribution.set(map, { control, base: now.base, credit })
  map.addControl(control, 'bottom-right')
  const el = map.getContainer().querySelector('.maplibregl-ctrl-attrib')
  el?.parentElement?.append(el) // a control added to a bottom corner goes first in it; the zoom buttons were added after this one
  if (folded) el?.classList.remove('maplibregl-compact-show')
}

/**
 * The two polar caps on the Blue Marble (src/map/today.ts, polarCaps): MapLibre fills each pole with a fan of triangles, and the caps are flat colour over
 * it. Then the real Earth of the latest finished day (src/map/today.ts) over them, on the Blue Marble, which stays under it: a day with no picture shows
 * through, and so does the black NASA draws where it has none (loadDailyTile), at an edge eased over a few pixels. Then the night side over all of it, in two
 * bands, so the caps darken with the rest of the night side. The caps and the shades fade out with the picture, so the satellite photo of a place is never
 * darkened. Idempotent.
 */
function addEarthToday(map: MlMap, theme: Theme) {
  // A polygon is filled on to the pole when it reaches MapLibre's last tile row, in one colour: a stack of them, each with its own opacity, is the soft rim.
  if (!map.getSource('gs-caps')) map.addSource('gs-caps', { type: 'geojson', data: polarCaps() })
  if (!map.getLayer('gs-caps'))
    map.addLayer({
      id: 'gs-caps',
      type: 'fill',
      source: 'gs-caps',
      maxzoom: GLOBE_END,
      paint: {
        'fill-color': ['get', 'color'],
        'fill-opacity': globeFade(['get', 'a']),
        'fill-antialias': false,
      },
    })
  if (!map.getSource('gs-today'))
    map.addSource('gs-today', {
      type: 'raster',
      tiles: [`${DAILY_PROTOCOL}://${pageDaily().tiles}`],
      tileSize: 256,
      maxzoom: 9,
    })
  if (!map.getLayer('gs-today')) {
    map.addLayer({
      id: 'gs-today',
      type: 'raster',
      source: 'gs-today',
      maxzoom: GLOBE_END,
      paint: { 'raster-opacity': globeFade(1), 'raster-fade-duration': 0 },
    })
  }
  const now = new Date()
  for (const { id, below, band } of SHADES) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: nightShade(now, below) })
    if (!map.getLayer(id)) {
      map.addLayer({
        id,
        type: 'fill',
        source: id,
        maxzoom: GLOBE_END,
        // No outline pass: a semi-transparent fill would show its outline as a darker line, doubled at the date line, where two halves meet.
        paint: {
          'fill-color': NIGHT[theme].color,
          'fill-opacity': globeFade(NIGHT[theme][band]),
          'fill-antialias': false,
        },
      })
    }
  }
}

/** Idempotent base layers on top of any OpenFreeMap style. Called on every style load. */
export function applyBaseLayers(map: MlMap, tier: Tier, theme: Theme) {
  map.setProjection({ type: tier >= 2 ? 'globe' : 'mercator' })
  if (tier >= 2) {
    map.setSky({
      'sky-color': theme === 'dark' ? '#09090b' : '#ffffff',
      'horizon-color': theme === 'dark' ? '#18181b' : '#e4e4e7',
      'fog-color': theme === 'dark' ? '#09090b' : '#ffffff',
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.5, 5, 0.25, 7, 0],
    })
  }
  // Roads, footprints and labels readable on the dark style (src/map/readable.ts), before our own layers go on top.
  applyReadable(map, theme)
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id
  if (!map.getSource('gs-gibs'))
    map.addSource('gs-gibs', { type: 'raster', tiles: [config.gibsTiles], tileSize: 256, maxzoom: 8 })
  // On top of the basemap, labels included: they would clutter the Blue Marble (approved mockup has none) until it fades out at z6. The satellite layers are added after this, so they stay above it.
  if (!map.getLayer('gs-gibs')) {
    map.addLayer({
      id: 'gs-gibs',
      type: 'raster',
      source: 'gs-gibs',
      paint: {
        'raster-opacity': globeFade(1),
        'raster-fade-duration': 0,
      },
    })
  }
  if (tier >= 2) addEarthToday(map, theme)
  // The Blue Marble hides the basemap labels inside the globe, but one near the horizon pokes out past its edge, where no raster can cover it: labels start at z5, half way through the fade.
  for (const l of map.getStyle().layers)
    if (l.type === 'symbol') map.setLayerZoomRange(l.id, Math.max(l.minzoom ?? 0, 5), l.maxzoom ?? 24)
  if (tier >= 3) {
    if (!map.getSource('gs-terrain'))
      map.addSource('gs-terrain', {
        type: 'raster-dem',
        tiles: [config.terrainTiles],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 15,
      })
    const hasBuildings = map.getStyle().layers.some((l) => l.type === 'fill-extrusion')
    if (!hasBuildings && map.getSource('openmaptiles') && !map.getLayer('gs-buildings')) {
      map.addLayer(
        {
          id: 'gs-buildings',
          type: 'fill-extrusion',
          source: 'openmaptiles',
          'source-layer': 'building',
          minzoom: 14,
          paint: {
            'fill-extrusion-color': EXTRUSION[theme],
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.9,
          },
        },
        firstSymbol,
      )
    }
  }
}
