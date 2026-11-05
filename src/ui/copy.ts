import type { Issue } from '../geo/aoi.ts'
import { fmtDate } from '../lib/format.ts'

const km = (v?: number) => (v ?? 0).toFixed(1)
/**
 * "Sentinel-2B" from an id such as S2B_43QBB_20180222_0_L2A (or a Planetary Computer id); plain "Sentinel-2" when it names no unit.
 * Here, not in copy-explore.ts: that file reads `copy` as it loads, so this one cannot import it back.
 */
export const satellite = (id: string) => `Sentinel-2${/^S2([ABC])_/.exec(id)?.[1] ?? ''}`

export const copy = {
  app: {
    name: 'GrahSaboot',
    tagline: 'Satellite proof for any place.',
    promise: 'See what changed at a place, with dated satellite photos.',
  },
  common: {
    close: 'Close',
    skip: 'Skip to content',
    loading: 'Loading',
    retry: 'Try again',
    back: 'Back',
    next: 'Continue',
    cancel: 'Cancel',
    details: 'Details',
  },
  nav: {
    home: 'GrahSaboot home',
    newInvestigation: 'Start an investigation',
    startHere: 'Start an investigation here',
    example: 'Try a worked example: Navi Mumbai airport',
    privacy: 'Privacy',
    limits: 'Limits',
    themeToggle: 'Switch theme',
  },
  footer: {
    disclaimer:
      'Satellite photos show what is visible from above. They are not proof of contracts, payments or quality.',
  },
  titles: {
    new: 'New investigation',
    explore: 'Watch it change',
    investigation: 'Investigation',
    report: 'Evidence report',
  },
  notFound: { title: 'Page not found', body: 'That address does not exist.', home: 'Go to the globe' },
  map: {
    label: 'Map. Use the search box to move it.',
    staticNotice:
      'This device cannot show the 3D map. Search, outlines by coordinates, photos and reports still work.',
    lite: 'Lite mode',
    switchFull: 'Switch to full',
  },
  globe: {
    /** The caption of the daily picture on the globe: the day it asked NASA for (never "today"), and what that picture is and is not. `date` is YYYY-MM-DD. */
    earthOn: (date: string) => ({
      title: `Earth on ${fmtDate(date)}`,
      note: 'From the VIIRS instrument on NOAA-21, served by NASA GIBS. Where NASA has no picture that day, the globe shows a fixed Blue Marble picture instead. For looking.',
    }),
  },
  search: {
    label: 'Search a place or paste coordinates',
    placeholder: 'Nagpur, or 21.1458, 79.0882',
    submit: 'Search',
    results: 'Places found',
    none: 'No place found. Try a city name, or coordinates like 21.1458, 79.0882.',
    failed: 'Search is unavailable right now. Paste coordinates instead.',
    swapped: (lat: number, lon: number) => `These look reversed. Did you mean ${lon}, ${lat}?`,
    useSwapped: 'Use the reversed coordinates',
    useAsTyped: 'Use as typed',
    coordsResult: (lat: number, lon: number) => `Point at ${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    attribution: 'Search by OpenStreetMap Nominatim',
  },
  sats: {
    title: 'Live satellites',
    // One name for both states: a switch's label stays put and aria-checked says whether they show.
    toggle: 'Show satellites',
    live: 'Live',
    orbitsFrom: (date: string) => `Orbits from ${date}`,
    unavailable: 'Satellite positions are unavailable right now. Everything else works.',
    loading: 'Finding satellites',
    nextLook: (place: string) => `Next look at ${place}`,
    estimated: 'Estimated from orbit data. A pass is not a usable photo; clouds can block it.',
    noPass: 'No pass in the next 10 days',
    latest: 'Latest picture here',
    /** "28 Oct 2026 · Sentinel-2B": the day the catalogue dates the scene (`date` is YYYY-MM-DD) and the unit its id names. */
    latestValue: (sceneId: string, date: string) => `${fmtDate(date)} · ${satellite(sceneId)}`,
    /** The figure is for the whole tile, not the place. A scene with no figure gets the caution alone: never a made-up number. */
    latestNote: (cloud: number | null) =>
      `${cloud === null ? '' : `Clouds over its whole tile: ${cloud}%. `}A catalogue picture: this place may be under cloud in it.`,
    latestNone: 'No picture of this area in the last 30 days.',
    position: (lat: number, lon: number) =>
      `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`,
  },
  /** The time-lapse as a short video for sharing (src/explore/video.ts): never evidence. */
  video: {
    save: 'Save as video',
    saveWebm: 'Save as WebM video (some apps do not play it)',
    note: 'A video of these pictures, for sharing. Not evidence.',
    making: (n: number, total: number) => `Making the video, ${n} of ${total}`,
    saved: 'Video saved.',
    notSaved: 'Video not saved.',
    failed: 'This browser could not make the video.',
    hidden: 'Recording ended because the tab was hidden.',
    /** The title the share sheet shows. The return type is spelled out because `copy` is read inside its own initializer. */
    shareTitle: (place: string): string => `${place} · ${copy.app.name}`,
    /** "28 Oct 2026 · Sentinel-2B", a picture's line in the video's band (`date` is YYYY-MM-DD). */
    when: (date: string, sceneId: string) => `${fmtDate(date)} · ${satellite(sceneId)}`,
  },
  quality: {
    CLEAR: { word: 'Clear', help: 'At least 95% of your outline is visible in this photo.' },
    PARTIAL: { word: 'Partly clear', help: 'Clouds, haze or shadows hide part of your outline.' },
    OBSCURED: { word: 'Obscured', help: 'Clouds hide almost all of your outline.' },
    NOT_COVERED: { word: 'Not covered', help: 'This photo does not cover your outline.' },
  },
  attribution: {
    osm: '© OpenStreetMap contributors',
    openfreemap: 'OpenFreeMap',
    gibs: 'NASA GIBS Blue Marble',
    gibsDaily: 'NASA GIBS VIIRS daily',
    terrain: 'Terrain: Mapzen Joerd / AWS Terrain Tiles',
    sentinel: (year: number) => `Contains modified Copernicus Sentinel data ${year}`,
    sentinelYears: (years: number[]) =>
      `Contains modified Copernicus Sentinel data ${[...new Set(years)].sort((a, b) => a - b).join(', ')}`,
  },
  pages: {
    limits: {
      title: 'Limits',
      intro: 'GrahSaboot shows dated 10 metre satellite photos. Here is what that can and cannot tell you.',
      items: [
        'Sites can be up to 9 km² and 4.25 km across. Roads can be up to 10 km long and 5 to 200 metres wide; they are checked in 2 km sections.',
        'Photos go back to 2017. Sentinel-2 passes every few days, but clouds often block the view, especially in the monsoon.',
        'At 10 metres per pixel, large buildings, roads and land clearing are visible. Small or narrow features may not be.',
        '"No clear visible change" does not prove that nothing happened. Roofs hide interiors, and work can happen between photos.',
        'Photos cannot show quality, payments, contracts or who did the work.',
        'The next-pass time is an estimate from orbit data. A pass is not a guaranteed usable photo.',
        'Verified means the pictures match the public source file at the time of checking. It does not prove any claim about a project.',
      ],
      // Lines for this page only: a report prints `items` as its own limits, and the satellite view is never in a report.
      pageOnly: [
        'The satellite view in the outline step is one recent photo, 10 metres per pixel, to help you find your place. It is not evidence: it is not saved, hashed or put in a report.',
        'In that photo a house is one to three pixels. Runways and piers are drawn over it, it can be months old (its age is shown once it is more than 75 days old), and clouds may remain (a photo that is less than 80% clear says so).',
      ],
    },
    privacy: {
      title: 'Privacy',
      intro: 'Plain-language summary of what GrahSaboot does with your data.',
      items: [
        'You can explore and investigate without an account. Unsaved work stays in this browser.',
        'Place searches are sent to OpenStreetMap Nominatim.',
        'Map tiles come from OpenFreeMap, NASA GIBS and AWS; those requests reveal your IP address and the area you are viewing.',
        'Satellite photos are read directly from public Sentinel-2 files on Amazon Web Services. Those requests reveal an approximate area, never your name or email.',
        'The optional satellite view in the outline step asks the Earth Search catalogue for recent photos of a coarse version of the area on your map (Planetary Computer is the fallback) and reads one of them from the same public files. It starts when you switch it on, or by itself when you left it on last time.',
        'Each time the Live satellites panel starts to show a place you picked on the globe, it asks the Earth Search catalogue (Planetary Computer is the fallback) for recent satellite pictures of a coarse box around that place, rounded to a tenth of a degree. That includes picking the place, coming back to the globe and showing the satellites again. The request reveals that approximate area, never your name or email.',
        'The Look closer links in the outline step and the workbench open Google Street View and Google Earth in a new tab. Nothing is sent to Google until you click one. A click sends the middle of your outline, as latitude and longitude, to Google; what Google does with it is set by its own privacy policy.',
        'Satellite positions come through our server from CelesTrak; nothing about you is sent.',
      ],
    },
  },
} as const

export function issueMessage(i: Issue): string {
  switch (i.code) {
    case 'not_closed':
      return 'Close the outline by clicking its first point again.'
    case 'too_few_points':
      return 'Add at least three corners for a site, or two points for a road.'
    case 'too_many_vertices':
      return `This outline has ${i.value} points. The limit is ${i.limit}.`
    case 'self_intersects':
      return 'The outline crosses itself. Redraw it as a simple shape.'
    case 'too_large':
      return `This outline covers ${km(i.value)} km². The limit is ${i.limit} km².`
    case 'too_small':
      return 'This outline is too small to see from orbit. Draw an area of at least about 1000 m².'
    case 'too_wide':
      return `This outline is ${km(i.value)} km across. The limit is ${i.limit} km.`
    case 'too_short':
      return `This road is ${km(i.value)} km long. It must be at least ${i.limit} km.`
    case 'too_long':
      return `This road is ${km(i.value)} km long. The limit is ${i.limit} km.`
    case 'bad_width':
      return 'Road width must be a whole number from 5 to 200 metres.'
    case 'out_of_range':
      return 'Check the coordinates: the outline must be one shape that does not cross the 180° line.'
  }
}
