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
      top.push([lon, hi])
      bottom.push([lon, lo])
    }
  }
  close()
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: polys } }],
  }
}
