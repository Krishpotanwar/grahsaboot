import { config } from '../config.ts'

// "Earth today" on the globe: the latest finished daily NASA picture, and the night side shaded. Pure: no map, no DOM.

/**
 * The zoom where the satellite picture of a place takes over and the globe layers (Blue Marble, daily Earth, night shade) are gone: they are hidden
 * from here, so they load no tiles, and the daily Earth's caption goes with them. It lives here and not in createMap.ts because the screen reads it,
 * and createMap.ts imports MapLibre, which a device on tier 0 must never download (src/map/satLayers.ts).
 */
export const GLOBE_END = 6

const DAY = 86_400_000
const RAD = Math.PI / 180
// shortcut: 29.5 h is inferred from one 20-minute poll plus geometry (a GIBS day runs date line to date line and is final about 05:30 UTC the next day); re-measure over a week, docs/ops/probes.md P20.
const LAG = 29.5 * 3_600_000

/**
 * The UTC day NASA has finished, and the daily tiles for it: yesterday from 05:30 UTC on, the day before until then (an
 * unfinished day is black over the strip the satellites have not reached yet). The caption names this same date.
 */
export function dailyEarth(now: Date): { tiles: string; date: string } {
  const date = new Date(now.getTime() - LAG).toISOString().slice(0, 10)
  return { tiles: config.gibsDaily.replace('{date}', date), date }
}

let page: { tiles: string; date: string } | undefined
/** One date per page load: the layer is rebuilt on every style load (a theme switch), and the caption and tiles must agree. */
export const pageDaily = () => (page ??= dailyEarth(new Date()))

/**
 * Where NASA has no picture (the polar night, the strip of a missing orbit) a daily tile is black, and its JPEG leaves noise beside the black:
 * grays and specks up to 8 of 255 in the tiles of 4 Nov 2026 (z2 y1 x1, at the edge of a missing orbit, and z3). The real water and land begin
 * just above (the darkest water reads (0, 0, 9)), so a pixel with every channel at or under this is no picture.
 * shortcut: one threshold, not a model of the edge, so a few specks of the darkest water go transparent and a thin fringe of gray up to about
 * 12 stays beside an edge; re-read real tiles if NASA changes its JPEG settings or the layer.
 */
export const NODATA_MAX = 8

/** `rgba` with the no-data pixels made transparent (all four bytes 0, so a blend over the Blue Marble stays clean). A new array: `rgba` is left alone. */
export function clearNoData(rgba: Uint8ClampedArray): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(rgba)
  for (let i = 0; i < out.length; i += 4)
    if (out[i]! <= NODATA_MAX && out[i + 1]! <= NODATA_MAX && out[i + 2]! <= NODATA_MAX) out.fill(0, i, i + 4)
  return out
}

/**
 * How many pixels wide the soft edge is where today's picture meets the Blue Marble under it. A tile is 256 pixels wide and the globe draws about one
 * tile pixel to one screen pixel, so this is a few screen pixels: wide enough to read as a blend, not as a cut.
 */
export const FEATHER = 8

/**
 * `rgba`, already cleared by clearNoData, with the alpha of each picture pixel eased from 0 at a region with no picture up to 255 over FEATHER pixels
 * (clearNoData alone leaves 0 or 255, and a hard, jagged edge). Only the alpha changes. A no-data pixel starts the ramp only when its four neighbours
 * are no-data too (or off the tile), so a lone speck of dark water makes no halo. A new array: `rgba` is left alone.
 * shortcut: one tile at a time, so a ramp cannot see no-data across a tile border (an edge that runs exactly along one stays hard), and the distance is
 * a 3-4 chamfer, a few percent off a true circle; both are far under what the eye reads at a few pixels.
 */
export function feather(rgba: Uint8ClampedArray, width: number): Uint8ClampedArray<ArrayBuffer> {
  const n = rgba.length / 4
  if (!Number.isInteger(n / width))
    throw new RangeError(`feather: ${n} pixels are not whole rows of ${width}`)
  const out = new Uint8ClampedArray(rgba)
  const height = n / width
  const far = 3 * (FEATHER + 1) // the ramp's end, in chamfer units (3 a step, 4 a diagonal step)
  const gone = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height || out[(y * width + x) * 4 + 3] === 0
  const dist = new Uint8Array(n).fill(far)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (gone(x, y) && gone(x - 1, y) && gone(x + 1, y) && gone(x, y - 1) && gone(x, y + 1))
        dist[y * width + x] = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      let d = dist[i]!
      if (x > 0) d = Math.min(d, dist[i - 1]! + 3)
      if (y > 0) {
        d = Math.min(d, dist[i - width]! + 3)
        if (x > 0) d = Math.min(d, dist[i - width - 1]! + 4)
        if (x < width - 1) d = Math.min(d, dist[i - width + 1]! + 4)
      }
      dist[i] = d
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x
      let d = dist[i]!
      if (x < width - 1) d = Math.min(d, dist[i + 1]! + 3)
      if (y < height - 1) {
        d = Math.min(d, dist[i + width]! + 3)
        if (x < width - 1) d = Math.min(d, dist[i + width + 1]! + 4)
        if (x > 0) d = Math.min(d, dist[i + width - 1]! + 4)
      }
      dist[i] = d
    }
  for (let i = 0; i < n; i++) out[i * 4 + 3] = Math.min(out[i * 4 + 3]!, Math.round((255 * dist[i]!) / far))
  return out
}

/** The sun's declination and the longitude it is overhead at (NOAA's low-precision formulas), in degrees. */
function sun(now: Date): { dec: number; lon: number } {
  const start = Date.UTC(now.getUTCFullYear(), 0, 1)
  const hours = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600
  const g = ((2 * Math.PI) / 365) * (Math.floor((now.getTime() - start) / DAY) + (hours - 12) / 24)
  const eot =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g))
  const dec =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g)
  return { dec: dec / RAD, lon: ((((-15 * (hours - 12 + eot / 60)) % 360) + 540) % 360) - 180 }
}

const LAT_MAX = 89.9
const LAT_STEP = 0.5
/**
 * MapLibre's tile grid ends at 85.0511 degrees. It cuts a polygon there and fills a pole's cap (from 85 to the pole) only from a polygon edge on that
 * last row, so a dark arc that reaches a pole but starts above the row would be cut away whole and leave a lighter wedge in the cap. The cap is all or
 * nothing in a sector: an arc that covers more than the cap's upper half (`CAP_HALF` to 90) is let down to the row, a smaller one (a speck at the
 * pole, the dusk edge at an equinox) is left out, so a lit sector gets no wedge of shade.
 */
const GRID_END = 85
const CAP_HALF = 87.5

/**
 * Where the sun is below `sunAltitudeDeg` (0: the night side; -12: deep night). Each meridian meets that region in one arc, so
 * every 1° column is a latitude interval; neighbouring columns join into one ring, west to east along the top and back along
 * the bottom, so no ring crosses ±180. shortcut: a 1° by 0.5° scan, about 260k sine tests (both bands), run every 5 minutes;
 * the edge is good to half a degree, which a globe at this zoom cannot show.
 */
export function nightShade(now: Date, sunAltitudeDeg = 0): GeoJSON.FeatureCollection<GeoJSON.MultiPolygon> {
  const s = sun(now)
  const sinDec = Math.sin(s.dec * RAD)
  const cosDec = Math.cos(s.dec * RAD)
  const limit = Math.sin(sunAltitudeDeg * RAD)
  const dark = (lon: number, lat: number) =>
    Math.sin(lat * RAD) * sinDec + Math.cos(lat * RAD) * cosDec * Math.cos((lon - s.lon) * RAD) < limit
  const polys: GeoJSON.Position[][][] = []
  let top: GeoJSON.Position[] = []
  let bottom: GeoJSON.Position[] = []
  const close = () => {
    if (top.length > 1) polys.push([[...top, ...bottom.reverse(), top[0]!]])
    top = []
    bottom = []
  }
  for (let lon = -180; lon <= 180; lon++) {
    let lo: number | null = null
    let hi: number | null = null
    for (let lat = -LAT_MAX; lat <= LAT_MAX + 1e-9; lat += LAT_STEP)
      if (dark(lon, lat)) {
        lo ??= lat
        hi = lat
      }
    if (lo === null || hi === null) close()
    else {
      const northCap = hi > LAT_MAX - LAT_STEP && lo < CAP_HALF // reaches the north pole and covers most of its cap
      const southCap = lo < LAT_STEP - LAT_MAX && hi > -CAP_HALF
      top.push([lon, southCap ? Math.max(hi, -GRID_END) : hi])
      bottom.push([lon, northCap ? Math.min(lo, GRID_END) : lo])
    }
  }
  close()
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: polys } }],
  }
}

/** The two caps, measured from the Blue Marble's polar rows at zoom 0 (NASA GIBS BlueMarble_ShadedRelief_Bathymetry, tile 0/0/0): the Arctic ocean, the Antarctic ice. */
export const CAP_COLOR = { north: '#0e244e', south: '#e8e9ea' } as const
const CAP_STEPS = 6
/** The first polygon of a cap starts here and the last just under the tile grid's end: above Kaffeklubben Island (83.67), the northernmost land, so no land is tinted. */
const CAP_FROM = 83.75
const CAP_TO = 84.9

/**
 * MapLibre draws a pole as a fan of triangles, each the colour of the tile's edge row above it (the Blue Marble's, the daily Earth's where it has a
 * picture there): stripes that run into the pole. These two caps are drawn over the Blue Marble's, under the daily Earth and the night shade (so the
 * shade darkens them with the rest of the night side): each a stack of polygons whose lower edges step up from CAP_FROM to CAP_TO. Every polygon
 * runs on to the pole, where MapLibre fills it in one colour, and the opacities 1/6, 1/5, ... 1 stack to 1/6, 2/6, ... 1: a flat cap with a soft rim.
 */
export function polarCaps(): GeoJSON.FeatureCollection<GeoJSON.Polygon> {
  const features: GeoJSON.Feature<GeoJSON.Polygon>[] = []
  for (const sign of [1, -1])
    for (let step = 0; step < CAP_STEPS; step++) {
      const from = sign * (CAP_FROM + (step * (CAP_TO - CAP_FROM)) / (CAP_STEPS - 1))
      const to = sign * LAT_MAX
      features.push({
        type: 'Feature',
        properties: { color: sign > 0 ? CAP_COLOR.north : CAP_COLOR.south, a: 1 / (CAP_STEPS - step) },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-180, from],
              [180, from],
              [180, to],
              [-180, to],
              [-180, from],
            ],
          ],
        },
      })
    }
  return { type: 'FeatureCollection', features }
}
