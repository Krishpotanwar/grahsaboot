import { GALLERY_FRAMES } from './gallery-frames.ts'

/**
 * The gallery of the home page: big changes anyone can see at 10 m, and two quiet places, each shown with a few real pictures. A
 * case is a worked example (src/data/examples.ts holds its name, place, square and dates, so `/new?example=<id>` opens the workbench
 * on the very pair shown here) plus the few things only the gallery needs, below. The pictures are real Sentinel-2 passes, rendered
 * once by scripts/gallery/render.mts and shipped as files, so the page opens at once with no catalogue request. They are for looking:
 * never fingerprinted as evidence, never in a report (tests/unit/context-boundary.test.ts keeps the report away from this file).
 */

/** One picture of a case, a real pass over its square. Its file is `/gallery/<file>`. */
export interface GalleryFrame {
  /** The day of the pass, `YYYY-MM-DD`. */
  date: string
  /** The catalogue's id of the scene it was cut from. */
  sceneId: string
  /** Under /gallery/: `<case id>/<date>.<hash8>.webp`, where hash8 is the first 8 hex digits of the file's sha-256. */
  file: string
  width: number
  height: number
}

export interface GalleryCase {
  /**
   * What the change rule of the report (src/evidence/change.ts) says of the pair, when it is run live: 'change' states a changed area,
   * 'empty' finds nothing. scripts/gallery/render.mts measures every case on the time-lapse's grid and on the report's, and renders
   * nothing for a case that says something else.
   */
  expect: 'change' | 'empty'
  /** The one sentence that says what to look for. Descriptive: it names what is on the ground, never a verdict. */
  lookFor: string
  /** The pictures, oldest first, from the generated list: spanning the example's before and after. */
  frames: GalleryFrame[]
}

/** In the order the home page shows them. */
const EXTRAS = {
  'navi-mumbai-airport': {
    expect: 'change',
    lookFor:
      'Look at the creek, fields and bare hill in 2018, then the runway and buildings on the same ground.',
  },
  'atal-setu-sewri': {
    expect: 'change',
    lookFor:
      'Look at the shore and murky water off Sewri in 2018, then the long road curving out over the water.',
  },
  'mumbai-coastal-road-haji-ali': {
    expect: 'change',
    lookFor: 'Look at the sea edge off Haji Ali in 2018, then the new road and the land beside it.',
  },
  'noida-international-airport': {
    expect: 'change',
    lookFor: 'Look at the green fields near Jewar in 2019, then the runway and apron along the bottom edge.',
  },
  'mallanna-sagar-reservoir': {
    expect: 'change',
    lookFor: 'Look at the farmland in 2018, then the long pale embankment and the dark water beside it.',
  },
  'pavagada-solar-park': {
    expect: 'change',
    lookFor:
      'Look at the fields and tracks in 2018, then the dark rectangular blocks that begin along the right edge.',
  },
  'gevra-coal-mine-korba': {
    expect: 'change',
    lookFor:
      'Look at the pit lake and pale heaps in March 2018, then the ringed, terraced heaps in February 2025.',
  },
  'wayanad-landslide-2024': {
    expect: 'change',
    lookFor:
      'Look at the narrow stream valley in February 2024, then the wide pale strip along it in January 2025.',
  },
  'chamoli-flood-2021': {
    expect: 'change',
    lookFor: 'Look at the dark river and the dam works in January 2021, then the pale debris in the valley.',
  },
  'gerd-ethiopia': {
    expect: 'change',
    lookFor:
      'Look at the river in its gorge in 2018, then the long straight wall and the dark lake behind it.',
  },
  'hk-third-runway': {
    expect: 'change',
    lookFor: 'Look at the sea north of the airport in 2017, then the new flat land with a runway on it.',
  },
  'fagradalsfjall-lava-2021': {
    expect: 'change',
    lookFor:
      'Look at the green-brown ground in September 2020, then the black ground with pale patches in October 2021.',
  },
  'kudremukh-forest': {
    expect: 'empty',
    lookFor:
      'Look at the dark forest and the grass slopes between its patches in February 2018 and in February 2025.',
  },
  'sgnp-forest': {
    expect: 'empty',
    lookFor:
      'Look at the dark forest and the brown ground between its patches in February 2018 and in March 2025.',
  },
} satisfies Record<string, Omit<GalleryCase, 'frames'>>

export const GALLERY: Record<string, GalleryCase> = Object.fromEntries(
  Object.entries(EXTRAS).map(([id, extras]) => [id, { ...extras, frames: GALLERY_FRAMES[id] ?? [] }]),
)
