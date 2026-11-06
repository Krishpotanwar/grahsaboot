import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../src/data/examples.ts'
import { GALLERY } from '../../src/data/gallery.ts'
import { makeDisplayGrid } from '../../src/evidence/display.ts'
import { fromMercator, toMercator } from '../../src/evidence/utm.ts'
import { summarizeAoi, type Bbox } from '../../src/geo/aoi.ts'
import { squareAround } from '../../src/geo/square.ts'
import { handle, isOwnOrigin, listCases, pictureCorners, saveCase } from '../../dev/outlinesFile.ts'

// The dev page that fixes the drafted changed areas (dev/outlines.html): its server side is these pure functions.
const ID = 'navi-mumbai-airport'
const NOW = new Date('2026-11-06T10:42:00.000Z')
const OWN = 'http://127.0.0.1:5190'
const SOURCE = "draft: the report's change rule on the two pictures, trimmed by eye"
const r6 = (v: number) => Math.round(v * 1e6) / 1e6

const bboxOf = (id: string): Bbox => {
  const s = summarizeAoi(EXAMPLES[id]!.aoi)
  if (!s.ok) throw new Error(`${id}: not a valid square`)
  return s.summary.bbox
}
/** A closed rectangle over the fractions a to b of a square (the airport's unless another is given), at the 6 decimals a truth file holds. */
const rect = (a: number, b: number, bbox: Bbox = bboxOf(ID)): number[][] => {
  const [w, s, e, n] = bbox
  const x = (f: number) => r6(w + (e - w) * f)
  const y = (f: number) => r6(s + (n - s) * f)
  return [
    [x(a), y(a)],
    [x(b), y(a)],
    [x(b), y(b)],
    [x(a), y(b)],
    [x(a), y(a)],
  ]
}
const poly = (...rings: number[][][]) => ({ type: 'Polygon', coordinates: rings })
const feat = (geometry: object, properties: object = {}) => ({ type: 'Feature', properties, geometry })
const truth = (features: object[], extra: object = {}) => ({
  type: 'FeatureCollection',
  case: ID,
  expect: 'change',
  years: [2018, 2025],
  pictures: ['2018-02-22', '2025-12-12'],
  status: 'draft',
  source: SOURCE,
  features,
  ...extra,
})

let dir: string
const file = (id = ID) => join(dir, `${id}.geojson`)
const stored = (id = ID) => JSON.parse(readFileSync(file(id), 'utf8'))
/** `saveCase` as the page calls it: a body that is a string goes through as it is. */
const put = (body: unknown, id = ID) =>
  saveCase(dir, id, typeof body === 'string' ? body : JSON.stringify(body), NOW)
/** What a refused save threw: its status and the words the page shows. A save that is accepted fails the test. */
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => Promise.reject(new Error('the save was accepted')),
    (e: Error & { status: number }) => e,
  )

/** The JSON a response holds (a picture's body is bytes). */
const json = (r: { body: unknown }) => JSON.parse(String(r.body))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outlines-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("the picture's corners", () => {
  // Copied from scripts/gallery/render.mts (`makeDisplayGrid(bbox, SIDE_PX, 0)` in render(), and squareBox): the frame is the square's
  // own pixels on the 400-pixel grid, rounded inwards. That script cannot be imported (importing it runs it).
  const cut = (bbox: Bbox) => {
    const grid = makeDisplayGrid(bbox, 400, 0)
    const [x0, y0] = toMercator([bbox[0], bbox[1]])
    const [x1, y1] = toMercator([bbox[2], bbox[3]])
    const px = (grid.maxX - grid.minX) / grid.width
    const py = (grid.maxY - grid.minY) / grid.height
    const left = Math.ceil((x0 - grid.minX) / px)
    const top = Math.ceil((grid.maxY - y1) / py)
    return {
      grid,
      px,
      py,
      left,
      top,
      width: Math.floor((x1 - grid.minX) / px) - left,
      height: Math.floor((grid.maxY - y0) / py) - top,
    }
  }

  it("are the frame's own pixels on the grid render.mts cuts it from, top left first and clockwise", () => {
    const { grid, px, py, left, top, width, height } = cut(bboxOf(ID))
    const [x0, x1] = [grid.minX + left * px, grid.minX + (left + width) * px]
    const [y0, y1] = [grid.maxY - top * py, grid.maxY - (top + height) * py]
    const want = [
      fromMercator([x0, y0]),
      fromMercator([x1, y0]),
      fromMercator([x1, y1]),
      fromMercator([x0, y1]),
    ]
    pictureCorners(bboxOf(ID)).forEach((c, i) => {
      expect(c[0]).toBeCloseTo(want[i]![0], 9)
      expect(c[1]).toBeCloseTo(want[i]![1], 9)
    })
  })

  it.each(['navi-mumbai-airport', 'mallanna-sagar-reservoir', 'sgnp-forest'])(
    'span the pixels of the pictures the gallery shipped and lie inside the square by under a pixel: %s',
    (id) => {
      const bbox = bboxOf(id)
      const [tl, tr, br, bl] = pictureCorners(bbox)
      const { px, py } = cut(bbox)
      const [x0, y0] = toMercator(tl)
      const [x1, y1] = toMercator(br)
      const frame = GALLERY[id]!.frames[0]!
      expect([Math.round((x1 - x0) / px), Math.round((y0 - y1) / py)]).toEqual([frame.width, frame.height])
      expect([tr[1], bl[0]]).toEqual([tl[1], tl[0]]) // a rectangle in this projection
      const [w, s, e, n] = bbox
      const pixelDeg = (px / 6378137) * (180 / Math.PI)
      expect(tl[0] - w).toBeGreaterThanOrEqual(0)
      expect(tl[0] - w).toBeLessThan(pixelDeg)
      expect(e - br[0]).toBeGreaterThanOrEqual(0)
      expect(e - br[0]).toBeLessThan(pixelDeg)
      expect(br[1]).toBeGreaterThanOrEqual(s)
      expect(tl[1]).toBeLessThanOrEqual(n)
    },
  )
})

describe('listing the cases', () => {
  it('lists each gallery case that has a truth file, with its pictures and corners, and ignores other files', async () => {
    writeFileSync(file(), JSON.stringify(truth([])))
    writeFileSync(join(dir, 'notes.txt'), 'x')
    writeFileSync(join(dir, 'Not A Name.geojson'), '{}')
    mkdirSync(join(dir, 'pictures'))
    const frames = GALLERY[ID]!.frames
    expect(await listCases(dir)).toEqual([
      {
        id: ID,
        name: EXAMPLES[ID]!.name,
        expect: 'change',
        years: [2018, 2025],
        status: 'draft',
        pictures: [
          { date: '2018-02-22', url: `/gallery/${frames[0]!.file}` },
          { date: '2025-12-12', url: `/gallery/${frames[1]!.file}` },
        ],
        corners: pictureCorners(bboxOf(ID)),
      },
    ])
  })

  it('lists nothing when the folder is not there yet', async () => {
    expect(await listCases(join(dir, 'missing'))).toEqual([])
  })

  it('says so in plain words when a file names a picture the gallery does not have', async () => {
    writeFileSync(file(), JSON.stringify(truth([], { pictures: ['2018-02-22', '2024-01-01'] })))
    await expect(listCases(dir)).rejects.toThrow(/2024-01-01/)
  })
})

describe('places outside the gallery', () => {
  const OUT = 'noida-international-airport-2019-2025'
  const NOIDA = 'noida-international-airport' // the gallery case whose square the place uses, as the second look's file does
  const SQUARE = { lon: 77.6089, lat: 28.185, sideM: 2000 }
  const NAME = 'Noida International Airport, Jewar (2019 to 2025)'
  const DATES = ['2019-03-06', '2025-03-05']
  /** A truth file of a place that is no gallery case: it carries its own name and square. */
  const outside = (extra: object = {}) =>
    truth([], { case: OUT, name: NAME, square: SQUARE, years: [2019, 2025], pictures: DATES, ...extra })
  /** The picture files of a place, under pictures/<id>/. */
  const pictures = (id = OUT) => {
    mkdirSync(join(dir, 'pictures', id), { recursive: true })
    for (const d of DATES) writeFileSync(join(dir, 'pictures', id, `${d}.webp`), `picture of ${id} on ${d}`)
  }
  const place = (id = OUT, extra: object = {}) => {
    pictures(id)
    writeFileSync(file(id), JSON.stringify(outside({ case: id, ...extra })))
  }
  const get = (url: string, method = 'GET') => handle({ method, url, host: '127.0.0.1:5190' }, dir, NOW)

  it('is listed with the name and square of its file, its pictures from the pictures folder, and corners from its square', async () => {
    place()
    expect(await listCases(dir)).toEqual([
      {
        id: OUT,
        name: NAME,
        expect: 'change',
        years: [2019, 2025],
        status: 'draft',
        pictures: DATES.map((date) => ({ date, url: `/api/outlines/${OUT}/pictures/${date}.webp` })),
        corners: pictureCorners(bboxOf(NOIDA)), // the gallery's own square, so the same corners
      },
    ])
  })

  it('takes its corners from its own square: moved 500 m north, the corners move with it', async () => {
    const moved = { ...SQUARE, lat: SQUARE.lat + 500 / 111195.08 }
    place(OUT, { square: moved })
    const ring = squareAround(moved.lon, moved.lat, moved.sideM)
    const want = summarizeAoi({ kind: 'site', geometry: { type: 'Polygon', coordinates: [ring] } })
    if (!want.ok) throw new Error('not a valid square')
    const [listed] = await listCases(dir)
    expect(listed!.corners).toEqual(pictureCorners(want.summary.bbox))
    expect(listed!.corners).not.toEqual(pictureCorners(bboxOf(NOIDA)))
  })

  it('is listed after the gallery cases, which keep the gallery order, and by id among themselves', async () => {
    // made in an order that is neither sorted nor the reverse of it, so that the order of the folder cannot pass for the sort
    for (const id of ['m-place', 'zeta-place', 'alpha-place', 'constructor']) place(id)
    const quiet = truth([], { case: 'sgnp-forest', pictures: ['2018-02-27', '2025-03-07'] })
    writeFileSync(file('sgnp-forest'), JSON.stringify(quiet))
    writeFileSync(file(), JSON.stringify(truth([])))
    const listed = await listCases(dir)
    expect(listed.map((c) => c.id)).toEqual([
      ID,
      'sgnp-forest',
      'alpha-place',
      'constructor',
      'm-place',
      'zeta-place',
    ])
    // "constructor" is a place of its own, not a gallery case
    expect(listed.slice(2).map((c) => c.name)).toEqual([NAME, NAME, NAME, NAME])
  })

  it.each([
    ['no name', { name: undefined }],
    ['an empty name', { name: ' ' }],
    ['no square', { square: undefined }],
    ['a square without a side', { square: { lon: 77.6, lat: 28.2 } }],
    ['a square that is not numbers', { square: { lon: 'x', lat: 28.2, sideM: 2000 } }],
  ])('is not a truth file with %s: it needs a name and a square', async (_what, extra) => {
    place(OUT, extra)
    await expect(listCases(dir)).rejects.toThrow(/name and a square/)
    const e = await refusal(put(truth([]), OUT))
    expect([e.status, e.message]).toEqual([500, expect.stringMatching(/name and a square/)])
  })

  it('is refused when its square is not a valid square', async () => {
    place(OUT, { square: { ...SQUARE, sideM: 50_000 } })
    await expect(listCases(dir)).rejects.toThrow(/square/)
  })

  it('is refused, naming the file, when a picture of it is not there', async () => {
    place()
    rmSync(join(dir, 'pictures', OUT, `${DATES[1]}.webp`))
    await expect(listCases(dir)).rejects.toThrow(`pictures/${OUT}/${DATES[1]}.webp`)
  })

  it('is refused when a picture is not named by a date, so that no path is made from it', async () => {
    place(OUT, { pictures: ['../x', DATES[1]] })
    await expect(listCases(dir)).rejects.toThrow(/date/)
  })

  it('has its pictures served, and only those: files under pictures/<id>/, by an id and a date', async () => {
    place()
    writeFileSync(join(dir, 'secret.webp'), 'not a picture of a place')
    const ok = await get(`/api/outlines/${OUT}/pictures/${DATES[0]}.webp`)
    expect([ok.status, ok.type, String(ok.body)]).toEqual([
      200,
      'image/webp',
      `picture of ${OUT} on ${DATES[0]}`,
    ])
    expect(Buffer.isBuffer(ok.body)).toBe(true)
    const refused: Array<[string, number]> = [
      [`/api/outlines/${OUT}/pictures/2020-01-01.webp`, 404], // a picture that is not there
      [`/api/outlines/other-place/pictures/${DATES[0]}.webp`, 404],
      [`/api/outlines/${OUT}/pictures/..%2F..%2Fsecret.webp`, 400], // not a date
      [`/api/outlines/${OUT}/pictures/20190306.webp`, 400],
      [`/api/outlines/${OUT}/pictures/${DATES[0]}.png`, 404],
      ['/api/outlines/..%2F/pictures/2019-03-06.webp', 400], // not a name
      ['/api/outlines/NO/pictures/2019-03-06.webp', 400],
      [`/api/outlines/${OUT}/pictures/../../secret.webp`, 400], // the path is made clean first: it names a place "secret.webp"
    ]
    for (const [url, status] of refused) {
      const res = await get(url)
      expect([url, res.status, typeof json(res).error]).toEqual([url, status, 'string'])
    }
    expect((await get(`/api/outlines/${OUT}/pictures/${DATES[0]}.webp`, 'POST')).status).toBe(404)
  })

  it('is saved within its own square, keeps its name and square, and refuses a corner far from that square', async () => {
    place()
    const out = await put(truth([feat(poly(rect(0.2, 0.3, bboxOf(NOIDA))))], { case: OUT }), OUT)
    const keys = [
      'type',
      'case',
      'name',
      'square',
      'expect',
      'years',
      'pictures',
      'status',
      'fixedAt',
      'source',
      'features',
    ]
    expect(Object.keys(out)).toEqual(keys)
    expect(Object.keys(stored(OUT))).toEqual(keys)
    expect(stored(OUT)).toMatchObject({ name: NAME, square: SQUARE, status: 'fixed', pictures: DATES })
    // the airport is hundreds of kilometres from this square
    const far = await refusal(put(truth([feat(poly(rect(0.2, 0.3)))], { case: OUT }), OUT))
    expect([far.status, far.message]).toEqual([400, expect.stringMatching(/1 km/)])
  })
})

describe('saving', () => {
  const draftA = feat(poly(rect(0.2, 0.3)), { n: 1, how: 'change rule' })
  const draftB = feat(poly(rect(0.5, 0.6)), { n: 2, how: 'added by eye' })

  it('marks the file fixed, keeps what the page may not change, and gives moved and new areas "owner"', async () => {
    writeFileSync(file(), JSON.stringify(truth([draftA, draftB])))
    const moved = rect(0.5, 0.62)
    const out = await put({
      type: 'FeatureCollection',
      case: ID,
      expect: 'quiet', // not the page's to change
      years: [1999, 2000],
      features: [
        feat(poly(rect(0.2, 0.3)), { how: 'added by eye' }), // untouched: a claim about it is not trusted either
        feat(poly(moved)),
        feat(poly(rect(0.7, 0.8)), { how: 'change rule' }), // new: the server decides
      ],
    })
    expect(out).toEqual(stored())
    expect(stored()).toMatchObject({
      case: ID,
      expect: 'change',
      years: [2018, 2025],
      pictures: ['2018-02-22', '2025-12-12'],
      status: 'fixed',
      fixedAt: NOW.toISOString(),
    })
    expect(stored().features.map((f: { properties: object }) => f.properties)).toEqual([
      { n: 1, how: 'change rule' },
      { n: 2, how: 'owner' },
      { n: 3, how: 'owner' },
    ])
    expect(stored().features[1].geometry.coordinates[0]).toEqual(moved)
  })

  it('adds "; fixed by the owner" to the source once, however often it is saved', async () => {
    writeFileSync(file(), JSON.stringify(truth([draftA])))
    await put(truth([draftA]))
    await put(truth([draftA]))
    expect(stored().source).toBe(`${SOURCE}; fixed by the owner`)
  })

  it('writes UTF-8 pretty JSON, a corner to a line, rounded to 6 decimals, and leaves no temporary file', async () => {
    writeFileSync(file(), JSON.stringify(truth([])))
    const ring = rect(0.2, 0.3).map(([x, y]) => [x! + 1e-9, y! + 4e-9])
    await put(truth([feat(poly(ring))]))
    const text = readFileSync(file(), 'utf8')
    expect(text).toMatch(/^\{\n {2}"type": "FeatureCollection",\n/)
    expect(text).toMatch(/\n {12}\[\d+\.\d{1,6}, \d+\.\d{1,6}\],?\n/)
    expect(text.endsWith('}\n')).toBe(true)
    expect(stored().features[0].geometry.coordinates[0]).toEqual(rect(0.2, 0.3))
    expect(readdirSync(dir)).toEqual([`${ID}.geojson`])
  })

  it('takes an empty list ("nothing changed here"), a hole and a MultiPolygon', async () => {
    writeFileSync(file(), JSON.stringify(truth([draftA])))
    await put(truth([]))
    expect(stored()).toMatchObject({ status: 'fixed', features: [] })
    const holed = poly(rect(0.1, 0.9), rect(0.4, 0.5))
    const multi = { type: 'MultiPolygon', coordinates: [[rect(0.1, 0.2)], [rect(0.3, 0.4)]] }
    await put(truth([feat(holed), feat(multi)]))
    const types = stored().features.map((f: { geometry: { type: string } }) => f.geometry.type)
    expect(types).toEqual(['Polygon', 'MultiPolygon'])
    expect(stored().features[0].geometry.coordinates).toHaveLength(2)
  })

  it('takes a corner up to 1 km outside the square', async () => {
    writeFileSync(file(), JSON.stringify(truth([])))
    const [w, s] = bboxOf(ID)
    const ring = [
      [w - 0.005, s],
      [w, s],
      [w, s + 0.001],
      [w - 0.005, s],
    ]
    await expect(put(truth([feat(poly(ring))]))).resolves.toMatchObject({ status: 'fixed' })
  })
})

describe('refusing', () => {
  const ok = feat(poly(rect(0.2, 0.3)))
  const bad = (name: string, body: unknown, status: number, words: RegExp) => ({ name, body, status, words })
  const refused = [
    bad('not JSON', '{nope', 400, /JSON/),
    bad('another place', truth([ok], { case: 'sgnp-forest' }), 400, /another place/i),
    bad('no list of areas', { type: 'FeatureCollection', case: ID }, 400, /areas/i),
    bad('a point', truth([feat({ type: 'Point', coordinates: [73.06, 18.99] })]), 400, /Area 1/),
    bad('a ring that is not closed', truth([ok, feat(poly(rect(0.2, 0.3).slice(0, 4)))]), 400, /Area 2/),
    bad(
      'a ring of three positions',
      truth([
        feat(
          poly(
            rect(0.2, 0.3)
              .slice(0, 2)
              .concat([rect(0.2, 0.3)[0]!]),
          ),
        ),
      ]),
      400,
      /Area 1/,
    ),
    bad(
      'a corner that is not a number',
      truth([
        feat(
          poly([
            [73.06, 18.99],
            [73.061, 18.99],
            ['x', 18.991],
            [73.06, 18.99],
          ] as never),
        ),
      ]),
      400,
      /two numbers/,
    ),
    bad(
      'a corner that is not finite',
      JSON.stringify(truth([ok])).replace(/\d+\.\d+/, '1e999'),
      400,
      /two numbers/,
    ),
    bad(
      'a corner over 1 km outside the square',
      truth([feat(poly(rect(0.2, 0.3).map(([x, y]) => [x! + 0.05, y!])))]),
      400,
      /1 km/,
    ),
    bad('a body over 1 MB', ' '.repeat(1024 * 1024 + 1), 413, /1 MB/),
  ]

  it.each(refused)('$name', async ({ body, status, words }) => {
    writeFileSync(file(), JSON.stringify(truth([ok])))
    const before = readFileSync(file(), 'utf8')
    const e = await refusal(put(body))
    expect([e.status, e.message]).toEqual([status, expect.stringMatching(words)])
    expect(readFileSync(file(), 'utf8')).toBe(before)
    expect(readdirSync(dir)).toEqual([`${ID}.geojson`])
  })

  it('answers 400 for a name that is not a name, and 404 for a name that has no file', async () => {
    for (const id of ['../x', 'NAVI', 'a b', ''])
      expect((await refusal(put(truth([]), id))).status, id).toBe(400)
    for (const id of ['kudremukh-forest', 'not-a-case', 'constructor'])
      expect((await refusal(put(truth([]), id))).status, id).toBe(404)
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('the page may only be saved from its own address', () => {
  it.each([
    [OWN, '127.0.0.1:5190', true],
    ['http://localhost:5173', 'localhost:5173', true],
    ['http://[::1]:5173', '[::1]:5173', true],
    ['http://10.211.55.10:5173', '10.211.55.10:5173', true], // the VM's number, with the page opened from the Mac
    ['http://evil.example', '127.0.0.1:5190', false],
    ['http://127.0.0.1:5191', '127.0.0.1:5190', false],
    ['http://localhost:5190', '127.0.0.1:5190', false],
    ['null', '127.0.0.1:5190', false],
    [undefined, '127.0.0.1:5190', false],
    [OWN, undefined, false],
  ])('%s at %s: %s', (origin, host, want) => {
    expect(isOwnOrigin(origin, host)).toBe(want)
  })

  const req = (method: string, url: string, extra: object = {}) => ({
    method,
    url,
    host: '127.0.0.1:5190',
    ...extra,
  })

  it('refuses a PUT from another origin, or from none, with 403 and leaves the file alone', async () => {
    writeFileSync(file(), JSON.stringify(truth([])))
    const before = readFileSync(file(), 'utf8')
    for (const origin of ['http://evil.example', undefined]) {
      const res = await handle(
        req('PUT', `/api/outlines/${ID}`, { origin, body: JSON.stringify(truth([])) }),
        dir,
        NOW,
      )
      expect(res.status).toBe(403)
      expect(json(res)).toEqual({ error: expect.any(String) })
    }
    expect(readFileSync(file(), 'utf8')).toBe(before)
  })

  it('routes the list, one file and a save, and answers anything else with a JSON error', async () => {
    writeFileSync(file(), JSON.stringify(truth([])))
    const list = await handle(req('GET', '/api/outlines'), dir, NOW)
    expect([list.status, json(list)[0].id]).toEqual([200, ID])
    const one = await handle(req('GET', `/api/outlines/${ID}`), dir, NOW)
    expect([one.status, String(one.body)]).toEqual([200, readFileSync(file(), 'utf8')])
    const body = JSON.stringify(truth([]))
    const saved = await handle(req('PUT', `/api/outlines/${ID}`, { origin: OWN, body }), dir, NOW)
    expect([saved.status, json(saved).status]).toEqual([200, 'fixed'])
    const others = [
      ['GET', '/api/outlines/nope', 404],
      ['GET', '/api/outlines/NO', 400],
      ['POST', `/api/outlines/${ID}`, 404],
      ['GET', '/elsewhere', 404],
    ] as const
    for (const [method, url, status] of others) {
      const res = await handle(req(method, url), dir, NOW)
      expect([res.status, typeof json(res).error]).toEqual([status, 'string'])
    }
  })
})
