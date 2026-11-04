import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { copy } from '../../src/ui/copy.ts'
import { fixtureItem, itemId } from '../fixtures/scene.ts'
import { CORS, tabKey } from './helpers.ts'

test.use({ viewport: { width: 1440, height: 900 } })

// Fixture orbits have epoch 2026-10-04. At this instant Sentinel-2A is the first to look at Nagpur (6 Oct 05:23 UTC) and the map
// holds three satellites on the near side of the globe (centred on India) and two on the far side.
const NOW = new Date('2026-10-05T05:40:00Z')
const ACCENT = 'rgb(228, 132, 68)'

test('lists the five satellites with live positions', async ({ page }) => {
  await page.goto('/?tier=0')
  const panel = page.getByRole('region', { name: copy.sats.title })
  for (const name of ['Sentinel-2A', 'Sentinel-2B', 'Sentinel-2C', 'Landsat 8', 'Landsat 9'])
    await expect(panel.getByText(name)).toBeVisible()
  await expect(panel.getByText(/\d+\.\d°[NS] \d+\.\d°[EW]/).first()).toBeVisible()
})

test('shows an estimated next look after picking a place, with its satellite in accent', async ({ page }) => {
  await page.clock.setFixedTime(NOW)
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  const panel = page.getByRole('region', { name: copy.sats.title })
  await expect(panel.getByText(copy.sats.live, { exact: true })).toBeVisible() // the fixture orbits are 7 hours old here
  await expect(panel.getByText(/^Next look at/)).toBeVisible()
  await expect(panel.getByText(copy.sats.estimated)).toBeVisible()
  await expect(panel.getByText(/^Sentinel-2A · /)).toBeVisible()
  await expect(panel.getByRole('rowheader', { name: 'Sentinel-2A' })).toHaveCSS('color', ACCENT)
  await expect(panel.getByRole('rowheader', { name: 'Sentinel-2B' })).not.toHaveCSS('color', ACCENT)
})

// The panel must not claim LIVE for old orbit data (the Worker serves its bundled snapshot when CelesTrak is down).
test('says when the orbits are old instead of LIVE', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-20T00:00:00Z')) // 16 days after the fixture epochs
  await page.goto('/?tier=0')
  const panel = page.getByRole('region', { name: copy.sats.title })
  await expect(panel.getByText(/^Orbits from \d{1,2} [A-Z][a-z]{2}$/)).toBeVisible()
  await expect(panel.getByText(copy.sats.live, { exact: true })).toHaveCount(0)
  await expect(panel.getByText('Sentinel-2A')).toBeVisible()
})

test('stays calm when CelesTrak data is unavailable', async ({ page }) => {
  await page.route('**/tle', (r) => r.fulfill({ status: 503, body: '{}' }))
  await page.goto('/?tier=0')
  await expect(page.getByText(copy.sats.unavailable)).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})

test('theme switch keeps satellite map layers', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(
    !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))),
    'no WebGL2',
  )
  await page.waitForFunction(() => !!(window as any).__gs?.map?.getSource('gs-sat-track'))
  await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  await page.waitForFunction(
    () =>
      (window as any).__gs.map.getStyle().layers.find((l: any) => l.id === 'bg')?.paint?.[
        'background-color'
      ] === '#FFFFFF',
  )
  await page.waitForFunction(
    () =>
      !!(window as any).__gs.map.getSource('gs-sat-track') &&
      !!(window as any).__gs.map.getLayer('gs-sat-swath'),
  )
})

// Approved mockup (01-landing): glyph + name markers hidden on the far side, dashed tracks, next-pass track in accent, place pin.
test('marks satellites, hides the far side, draws the next-pass track in accent and pins the place', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(
    !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))),
    'no WebGL2',
  )
  const markers = page.locator('.sat-marker')
  await expect(markers).toHaveCount(5)
  await expect(markers).toHaveText(['Sentinel-2A', 'Sentinel-2B', 'Sentinel-2C', 'Landsat 8', 'Landsat 9'])
  await expect(markers.first()).toHaveAttribute('aria-hidden', 'true')
  await expect(markers.first().locator('svg')).toHaveCount(1)
  await expect
    .poll(() => markers.evaluateAll((els) => els.map((e) => (e as HTMLElement).style.opacity)))
    .toEqual(['1', '1', '0', '0', '1'])

  const paint = () =>
    page.evaluate(() => {
      const m = (window as any).__gs.map
      return ['line-dasharray', 'line-width', 'line-color'].map((k) => m.getPaintProperty('gs-sat-track', k))
    })
  await page.waitForFunction(() => !!(window as any).__gs.map.getSource('gs-sat-track'))
  expect(await paint()).toEqual([
    [3, 3],
    ['case', ['get', 'hot'], 1.6, 1.1],
    ['case', ['get', 'hot'], '#e48444', 'rgba(244,244,245,0.6)'],
  ])

  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect(page.locator('.place-pin')).toHaveText(copy.search.coordsResult(21.1458, 79.0882))
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__gs.map
          .getStyle()
          .sources['gs-sat-track'].data.features.filter((f: any) => f.properties.hot)
          .map((f: any) => f.properties.norad),
      ),
    )
    .toEqual([40697])
})

// "Latest picture here": the newest Sentinel-2 scene that holds the picked place, from the last 30 days of the catalogue. The e2e build
// sends the search to the fixture server (VITE_STAC_URL), which holds no scene near NOW, so the cases above see its "none" line;
// these cases answer the search themselves.
const FIXTURE = 'http://127.0.0.1:4300'
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']
const scene = (date: string, cloud: number, over: object = {}) => ({
  ...fixtureItem(FIXTURE, { date, scl: () => 5, roof: false, cloud }),
  ...over,
})
/** A scene of the next tile east: the search widens its box to a tenth of a degree, so it comes back although it does not hold the place. */
const NEXT_TILE = {
  type: 'Polygon',
  coordinates: [
    [
      [79.2, 21.0],
      [79.6, 21.0],
      [79.6, 21.3],
      [79.2, 21.3],
      [79.2, 21.0],
    ],
  ],
}
/** Scenes, or the status to fail with (a 4xx is neither retried nor sent to the fallback catalogue, so it fails at once). */
const reply = (answer: object[] | number) =>
  typeof answer === 'number'
    ? { status: answer, headers: CORS, body: '{}' }
    : {
        status: 200,
        headers: { ...CORS, 'content-type': 'application/geo+json' },
        json: { type: 'FeatureCollection', features: answer, links: [] },
      }
/** Answers the page's catalogue search, after `gate` if given; returns the bodies the page sent. */
async function catalogue(page: Page, answer: object[] | number, gate?: Promise<unknown>) {
  const sent: Array<Record<string, unknown>> = []
  await page.route('**/stac/search', async (route) => {
    sent.push(route.request().postDataJSON())
    await gate
    await route.fulfill(reply(answer))
  })
  return sent
}
async function pick(page: Page, coords = '21.1458, 79.0882') {
  await page.getByLabel(copy.search.label).fill(coords)
  await page.getByRole('button', { name: copy.search.submit }).click()
}
const panelOf = (page: Page) => page.getByRole('region', { name: copy.sats.title })
/** The line's own box (caption, value, note), found by its caption. */
const lineOf = (page: Page) => panelOf(page).getByText(copy.sats.latest, { exact: true }).locator('..')
/** True when a live region, a status or an alert holds it: then a late answer would be read out. */
const announced = (line: Locator) =>
  line.evaluate((el) => !!el.closest('[aria-live], [role="status"], [role="alert"]'))
// The scenes below are dated in October: the page prints a day with its own engine's Intl, and for September WebKit writes "Sep"
// where Node, Chromium and Firefox write "Sept", so a text built here would not be found there. The other eleven months agree.
const value = (date: string) => copy.sats.latestValue(itemId(date), date)
/** A mark on the page's window, gone if the page reloads: a failed or dropped search must never reload the tab (main.tsx does that for a missing page file). */
const mark = (page: Page) => page.evaluate(() => ((window as any).__kept = true))
const kept = (page: Page) => page.evaluate(() => (window as any).__kept === true)

test('shows the newest picture that holds the place, with its cloud note, outside the live region', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  const sent = await catalogue(page, [
    scene('2026-10-04', 61, { geometry: NEXT_TILE }), // the newest, but of the next tile
    scene('2026-10-02', 12.4),
    scene('2026-10-01', 3),
  ])
  await page.goto('/?tier=0')
  await pick(page)
  const panel = panelOf(page)
  await expect(panel.getByText(value('2026-10-02'))).toBeVisible()
  await expect(panel.getByText(copy.sats.latestNote(12))).toBeVisible()
  await expect(panel.getByText(value('2026-10-04'))).toHaveCount(0)
  // it asked for the last 30 days, over a box the search widened to a tenth of a degree round the place
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    datetime: '2026-09-05T00:00:00Z/2026-10-05T23:59:59Z',
    bbox: [79, 21.1, 79.1, 21.2],
  })
  expect(await announced(lineOf(page))).toBe(false)
  await expect(panel.locator('[aria-live="polite"]').getByText(/^Next look at/)).toBeVisible() // the check can see a live region
})

test('says Loading under its caption while the catalogue answers, then that no picture was taken in 30 days', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  let open!: () => void
  await catalogue(page, [], new Promise<void>((r) => (open = r)))
  await page.goto('/?tier=0')
  await pick(page)
  await expect(lineOf(page).getByText(copy.common.loading)).toBeVisible()
  open()
  await expect(lineOf(page).getByText(copy.sats.latestNone)).toBeVisible()
  await expect(lineOf(page).getByText(copy.common.loading)).toHaveCount(0)
  await expect(lineOf(page).getByText(copy.sats.latestNote(null))).toHaveCount(0) // no note without a picture
  expect(await announced(lineOf(page))).toBe(false)
})

test('shows no line at all, and no error, when the catalogue search fails', async ({ page }) => {
  await page.clock.setFixedTime(NOW)
  const sent = await catalogue(page, 400)
  await page.goto('/?tier=0')
  await mark(page)
  await pick(page)
  const panel = panelOf(page)
  await expect(panel.getByText(/^Next look at/)).toBeVisible() // the rest of the panel is as it was
  await expect.poll(() => sent.length).toBe(1)
  await expect(panel.getByText(copy.sats.latest, { exact: true })).toHaveCount(0)
  await expect(panel.getByText(copy.sats.latestNone)).toHaveCount(0) // a failure is not "no picture"
  expect(await kept(page)).toBe(true) // and it did not reload the tab, which would also have cleared the line
})

// The line needs the catalogue and not the orbits: it shows under the panel's own loading or unavailable line.
for (const [what, tle, line] of [
  ['unavailable', (r: Route) => r.fulfill({ status: 503, body: '{}' }), copy.sats.unavailable],
  ['still loading', () => {}, copy.sats.loading], // never answered
] as const) {
  test(`still shows the line when the orbit feed is ${what}`, async ({ page }) => {
    await page.clock.setFixedTime(NOW)
    await page.route('**/tle', tle)
    await catalogue(page, [scene('2026-10-02', 12.4)])
    await page.goto('/?tier=0')
    await pick(page)
    const panel = panelOf(page)
    await expect(panel.getByText(line)).toBeVisible()
    await expect(panel.getByText(value('2026-10-02'))).toBeVisible()
    await expect(panel.getByText(/^Next look at/)).toHaveCount(0)
    expect(await announced(lineOf(page))).toBe(false)
  })
}

test('shows the line of the place picked last: the answer for the place left is ignored', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  let handedBack = false
  let n = 0
  await page.route('**/stac/search', async (route) => {
    if (++n > 1) return route.fulfill(reply([scene('2026-10-02', 12.4)]))
    await held // the first place's answer waits until the second one is on screen
    await route.fulfill(reply([scene('2026-10-01', 3)])).catch(() => {}) // the page has dropped that request
    handedBack = true
  })
  await page.goto('/?tier=0')
  await mark(page)
  await pick(page)
  await expect.poll(() => n).toBe(1)
  await pick(page, '21.1500, 79.0900')
  await expect(panelOf(page).getByText(value('2026-10-02'))).toBeVisible()
  release()
  await expect.poll(() => handedBack).toBe(true)
  await page.waitForTimeout(250) // time for a stale answer to land, if one could
  await expect(panelOf(page).getByText(value('2026-10-02'))).toBeVisible()
  await expect(panelOf(page).getByText(value('2026-10-01'))).toHaveCount(0)
  expect(await kept(page)).toBe(true) // dropping the first search did not reload the tab
})

// No reduced-motion emulation here, as in the other axe cases: it turns every colour change into a 0.01 ms transition, so for a
// moment after the theme flips the computed colours are the old ones and axe reads dark text on the light page.
test('passes axe in both themes with the line showing', async ({ page }) => {
  await page.clock.setFixedTime(NOW)
  await catalogue(page, [scene('2026-10-02', 12.4)])
  await page.goto('/?tier=0')
  await pick(page)
  await expect(panelOf(page).getByText(copy.sats.latestNote(12))).toBeVisible()
  const theme = () => page.locator('html').getAttribute('data-theme')
  const seen = new Set<string | null>()
  for (let i = 0; i < 2; i++) {
    const before = await theme()
    seen.add(before)
    const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
    await page.getByRole('button', { name: copy.nav.themeToggle }).click()
    await expect.poll(theme).not.toBe(before)
  }
  expect(seen.size).toBe(2)
})

// The panel with its line is about 470 px tall (more when a long place name wraps) and stands 56 px (96 on a touch screen) above the
// window's bottom edge, so in a window under about 590 px (630) its top ran under the 64 px header and hid its heading. It now stops
// at the header and scrolls inside.
test('stays below the header in a short window, and what that hides is scrolled to with the keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 540 }) // the desktop layout, with the panel over the map, for either pointer
  await page.clock.setFixedTime(NOW)
  await catalogue(page, [scene('2026-10-02', 12.4)])
  await page.goto('/?tier=1')
  test.skip(
    !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))),
    'no WebGL2',
  )
  await pick(page)
  const panel = panelOf(page)
  const note = panel.getByText(copy.sats.latestNote(12))
  await expect(panel.getByText(/^Next look at/)).toBeVisible() // the panel at its tallest: positions, next pass and the line
  await expect(note).toBeVisible()

  const header = (await page.getByRole('banner').boundingBox())!
  expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(header.height - 0.5)
  expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true) // squeezed, so the check above means something

  // What the cap hides is a scroll away, and the keyboard can get there: the panel is a stop for as long as it scrolls (asked for
  // outright, as an engine that does not make a scroll area focusable by itself needs it).
  await expect(panel).toHaveAttribute('tabindex', '0')
  for (let i = 0; i < 60 && !(await panel.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press(tabKey(page))
  await expect(panel).toBeFocused()
  await expect(note).not.toBeInViewport({ ratio: 1 })
  await page.keyboard.press('End')
  await expect(note).toBeInViewport({ ratio: 1 })
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])

  // A tall window has nothing to scroll: the panel gives the stop back.
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(panel).not.toHaveAttribute('tabindex')
  await expect(note).toBeInViewport({ ratio: 1 })
})
