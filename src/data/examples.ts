import type { AoiInput } from '../geo/aoi.ts'
import type { Place } from '../search/nominatim.ts'
import { squareAround } from '../geo/square.ts'

/**
 * Worked examples: real places with large, unambiguous visible change inside the Sentinel-2 archive, and two quiet places where
 * none is visible. `before` and `after` are real clear passes the workbench opens on (see `newInvestigation`), so the example shows
 * photos at once. The gallery of the home page (src/data/gallery.ts) shows these places, by id, with pictures of that same pair.
 */
export const EXAMPLES: Record<
  string,
  {
    name: string
    aoi: AoiInput
    dateFrom: string
    dateTo: string
    place: Place
    before?: string
    after?: string
  }
> = {
  'navi-mumbai-airport': {
    name: 'Navi Mumbai airport site',
    // Centre from OpenStreetMap Nominatim (2026-10-05). The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(73.06575, 18.99135, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-12-31',
    before: '2018-02-22',
    after: '2025-12-12',
    place: { name: 'Navi Mumbai International Airport', lat: 18.99135, lon: 73.06575, bbox: null },
  },
  'atal-setu-sewri': {
    name: 'Atal Setu (Mumbai Trans Harbour Link), Sewri end',
    // Centre from the OpenStreetMap way "Mumbai Trans Harbour Link" (Overpass, 2026-11-05: 18.9992, 72.8621), moved 60 m, at the
    // Sewri end. A 2.9 km square (8.4 km², under the 9 km² limit): the sea link is thinner than the change rule's 30 m, so the
    // square is wide enough to hold the works on the shore as well.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(72.8626, 18.9995, 2900)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2024-02-29',
    before: '2018-02-22',
    after: '2024-02-11',
    place: {
      name: 'Atal Setu (Mumbai Trans Harbour Link), Sewri end',
      lat: 18.9995,
      lon: 72.8626,
      bbox: null,
    },
  },
  'mumbai-coastal-road-haji-ali': {
    name: 'Mumbai Coastal Road at the Haji Ali interchange',
    // Centre from OpenStreetMap Nominatim, "Mumbai Coastal Road, Haji Ali" (2026-11-05: 18.9773, 72.8049), moved 0.2 km NE onto the
    // reclaimed land. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(72.807, 18.978, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-01-31',
    before: '2018-02-22',
    after: '2025-01-21',
    place: { name: 'Mumbai Coastal Road at the Haji Ali interchange', lat: 18.978, lon: 72.807, bbox: null },
  },
  'noida-international-airport': {
    name: 'Noida International Airport, Jewar',
    // Centre from OpenStreetMap Nominatim, the aerodrome (2026-11-05: 28.1717, 77.6089), moved 1.5 km N onto the north edge of the
    // airfield: a square on the whole airfield is mostly changed ground, and the change rule then cannot tell a change from a
    // difference in overall colour. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(77.6089, 28.185, 2000)] },
    },
    dateFrom: '2019-01-01',
    dateTo: '2026-03-31',
    before: '2019-03-06',
    after: '2026-03-06',
    place: { name: 'Noida International Airport, Jewar', lat: 28.185, lon: 77.6089, bbox: null },
  },
  'mallanna-sagar-reservoir': {
    name: 'Mallanna Sagar reservoir, Siddipet',
    // Centre from the OpenStreetMap Nominatim water polygon (2026-11-05: 17.9636, 78.7384), moved 2.3 km W onto the embankment and
    // the farmland beside it, so that the water is not half of the square. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(78.71665, 17.9636, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-03-31',
    before: '2018-02-23',
    after: '2025-03-13',
    place: { name: 'Mallanna Sagar reservoir, Siddipet', lat: 17.9636, lon: 78.71665, bbox: null },
  },
  'pavagada-solar-park': {
    name: 'Pavagada Solar Park, Tumakuru',
    // Centre from the OpenStreetMap Nominatim park polygon (2026-11-05: 14.2365, 77.4207), moved 1.7 km W and 0.9 km S, to the west
    // edge of the panel blocks: a square on the panels is mostly changed ground, and the change rule then cannot tell a change from a
    // difference in overall colour. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(77.40491, 14.2284, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-02-28',
    before: '2018-02-23',
    after: '2025-02-26',
    place: { name: 'Pavagada Solar Park, Tumakuru', lat: 14.2284, lon: 77.40491, bbox: null },
  },
  'gevra-coal-mine-korba': {
    name: 'Gevra open-cast coal mine, Korba',
    // Centre from the Global Energy Monitor mine point (2026-11-05: 22.3363, 82.5457), moved 5.2 km E along its 10 km pit.
    // The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(82.5967, 22.3363, 2000)] },
    },
    dateFrom: '2018-01-01',
    dateTo: '2025-02-28',
    before: '2018-03-02',
    after: '2025-02-23',
    place: { name: 'Gevra open-cast coal mine, Korba', lat: 22.3363, lon: 82.5967, bbox: null },
  },
  'wayanad-landslide-2024': {
    name: 'Wayanad landslide path, Mundakkai to Chooralmala',
    // Centre between Mundakkai (11.4702, 76.1507) and Chooralmala (11.4992, 76.1599), both from OpenStreetMap Nominatim
    // (2026-11-05). The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(76.152, 11.485, 2000)] },
    },
    dateFrom: '2023-12-01',
    dateTo: '2025-01-31',
    before: '2024-02-10',
    after: '2025-01-05',
    place: { name: 'Wayanad landslide path, Mundakkai to Chooralmala', lat: 11.485, lon: 76.152, bbox: null },
  },
  'chamoli-flood-2021': {
    name: 'Dhauliganga valley at Tapovan, Chamoli',
    // Centre from OpenStreetMap Nominatim, the destroyed hydropower plant site at Tapovan (2026-11-05). The 2 km square fits the
    // 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(79.628, 30.4929, 2000)] },
    },
    dateFrom: '2020-11-01',
    dateTo: '2021-03-31',
    before: '2021-01-26',
    after: '2021-03-02',
    place: { name: 'Dhauliganga valley at Tapovan, Chamoli', lat: 30.4929, lon: 79.628, bbox: null },
  },
  'gerd-ethiopia': {
    name: 'Grand Ethiopian Renaissance Dam',
    // Centre from Wikipedia (11.2153, 35.0931) and the OpenStreetMap dam way (11.2144, 35.0925), read 2026-11-05, moved 1.0 km W
    // onto the gorge and the west end of the wall, so that the lake is not half of the square. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(35.08383, 11.215, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-02-28',
    before: '2018-02-14',
    after: '2025-02-17',
    place: { name: 'Grand Ethiopian Renaissance Dam', lat: 11.215, lon: 35.08383, bbox: null },
  },
  'hk-third-runway': {
    name: 'Hong Kong airport third runway',
    // Centre from OpenStreetMap Nominatim, the airport (2026-11-05: 22.3126, 113.9173), moved 1.9 km N onto the reclaimed land. The
    // 3 km square is 8.99 km², just inside the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(113.92, 22.33, 3000)] },
    },
    dateFrom: '2017-10-01',
    dateTo: '2023-11-30',
    before: '2017-12-31',
    after: '2023-11-20',
    place: { name: 'Hong Kong airport third runway', lat: 22.33, lon: 113.92, bbox: null },
  },
  'fagradalsfjall-lava-2021': {
    name: 'Geldingadalir lava field, Fagradalsfjall',
    // Centre from OpenStreetMap Nominatim, Geldingadalir (2026-11-05: 63.8902, -22.2748), moved 0.3 km NE onto the lava field. The
    // 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(-22.27, 63.892, 2000)] },
    },
    dateFrom: '2020-07-01',
    dateTo: '2021-10-31',
    before: '2020-09-04',
    after: '2021-10-31',
    place: { name: 'Geldingadalir lava field, Fagradalsfjall', lat: 63.892, lon: -22.27, bbox: null },
  },
  'kudremukh-forest': {
    name: 'Kudremukh National Park, forest and grass slopes',
    // Centre from the OpenStreetMap Nominatim park (2026-11-05: 13.2540, 75.1831), moved 0.3 km E and 0.4 km S. A quiet place:
    // protected evergreen forest on the Western Ghats. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(75.1861, 13.25, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-02-28',
    before: '2018-02-21',
    after: '2025-02-19',
    place: { name: 'Kudremukh National Park, forest and grass slopes', lat: 13.25, lon: 75.1861, bbox: null },
  },
  'sgnp-forest': {
    name: 'Sanjay Gandhi National Park, forest interior',
    // Centre from the OpenStreetMap Nominatim park centre (2026-11-05: 19.2178, 72.9176), moved 0.4 km SW. A quiet place: protected
    // forest. The 2 km square fits the 9 km² limit.
    aoi: {
      kind: 'site',
      geometry: { type: 'Polygon', coordinates: [squareAround(72.915, 19.215, 2000)] },
    },
    dateFrom: '2017-12-01',
    dateTo: '2025-03-31',
    before: '2018-02-27',
    after: '2025-03-07',
    place: { name: 'Sanjay Gandhi National Park, forest interior', lat: 19.215, lon: 72.915, bbox: null },
  },
}
