import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { LOAD_MB } from '../../src/explore/cost.ts'
import { GLOBE_END } from '../../src/map/today.ts'
import { copy } from '../../src/ui/copy.ts'
import { explore } from '../../src/ui/copy-explore.ts'
import { flow } from '../../src/ui/copy-flow.ts'
import { CORS, tabKey } from './helpers.ts'

const hasWebgl2 = (page: Page) => page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))
const styleReady = (page: Page) => page.waitForFunction(() => (window as any).__gs?.map?.isStyleLoaded())

test('globe renders at tier 2 with attribution', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
  await styleReady(page)
  expect(await page.evaluate(() => (window as any).__gs.map.getProjection().type)).toBe('globe')
  await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap')
})

// Pins two real failures: MapLibre's CSS collapsing the fixed stage to 0 px, and page layers swallowing map input.
test('the globe fills its area, receives pointer input and zooms with the wheel', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const box = (await page.locator('.map-stage canvas').boundingBox())!
  expect(box.height).toBeGreaterThan(300)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.tagName, [cx, cy])).toBe('CANVAS')
  const z0 = await page.evaluate(() => (window as any).__gs.map.getZoom())
  await page.mouse.move(cx, cy)
  await page.mouse.wheel(0, -600)
  await expect.poll(() => page.evaluate(() => (window as any).__gs.map.getZoom())).toBeGreaterThan(z0 + 0.2)
})

test('tier 0 shows a plain notice and no map, but the main actions still work', async ({ page }) => {
  await page.goto('/?tier=0')
  await expect(page.getByText(copy.map.staticNotice)).toBeVisible()
  await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0)
  await expect(page.getByRole('link', { name: copy.nav.newInvestigation }).first()).toBeVisible()
})

// With no map there is nothing to put beside the text: one column, with the panel under the search instead of stranded bottom right.
test('tier 0 on a desktop is one column with the satellites panel in it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the two-column desktop layout starts at 1024 px')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?tier=0')
  const panel = page.getByRole('region', { name: copy.sats.title })
  await expect(panel.getByText('Sentinel-2A')).toBeVisible()
  const h1 = (await page.getByRole('heading', { level: 1 }).boundingBox())!
  const box = (await panel.boundingBox())!
  expect(Math.abs(box.x - h1.x)).toBeLessThan(2)
  expect(box.y).toBeGreaterThan(h1.y + h1.height)
})

test('reduced motion disables auto-rotation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const a = await page.evaluate(() => (window as any).__gs.map.getCenter().lng)
  await page.waitForTimeout(1500)
  const b = await page.evaluate(() => (window as any).__gs.map.getCenter().lng)
  expect(Math.abs(b - a)).toBeLessThan(0.01)
})

test('theme toggle swaps the map style', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  await page.waitForFunction(
    () =>
      (window as any).__gs.map.getStyle().layers.find((l: any) => l.id === 'bg')?.paint?.[
        'background-color'
      ] === '#FFFFFF',
  )
  await page.waitForFunction(() => !!(window as any).__gs.map.getLayer('gs-gibs'))
})

// The chip sits left of the pin, so a long name used to start off the left edge of a 360 px phone.
test('the place chip stays on screen on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  const chip = page.locator('.place-pin span')
  await expect(chip).toBeVisible()
  await page.waitForFunction(() => !(window as any).__gs.map.isMoving())
  expect((await chip.boundingBox())!.x).toBeGreaterThanOrEqual(0)
})

// Project rule: touch targets are at least 44 px. MapLibre draws its own zoom, compass and attribution buttons at 29 and 24 px.
test('the map controls are 44 px touch targets on a touch screen', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a coarse pointer is only emulated by the mobile project')
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  for (const sel of ['zoom-in', 'zoom-out', 'compass', 'attrib-button']) {
    const box = (await page.locator(`.maplibregl-ctrl-${sel}`).boundingBox())!
    expect(box.width, sel).toBeGreaterThanOrEqual(44)
    expect(box.height, sel).toBeGreaterThanOrEqual(44)
  }
  // Collapsed, as after the first drag, the attribution button must still sit inside the map, or its lower part is clipped and cannot be tapped.
  await page.evaluate(() => (window as any).__gs.map.fire('drag'))
  const button = (await page.locator('.maplibregl-ctrl-attrib-button').boundingBox())!
  const map = (await page.locator('.maplibregl-map').boundingBox())!
  expect(button.y + button.height).toBeLessThanOrEqual(map.y + map.height)
})

// A landscape phone's map band is ~135 px tall: 44 px controls would not fit it and zoom-in would end up off the screen, the one-finger alternative to pinching.
test('the zoom buttons stay on screen on a landscape phone', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a coarse pointer is only emulated by the mobile project')
  await page.setViewportSize({ width: 844, height: 360 })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const map = (await page.locator('.maplibregl-map').boundingBox())!
  for (const sel of ['zoom-in', 'zoom-out', 'compass']) {
    const b = (await page.locator(`.maplibregl-ctrl-${sel}`).boundingBox())!
    expect(b.y, sel).toBeGreaterThanOrEqual(map.y)
    expect(b.y + b.height, sel).toBeLessThanOrEqual(map.y + map.height)
  }
})

// On a tablet the panel sits in the map's bottom-right corner, right where the (now larger) zoom, compass and attribution controls are.
test('the satellites panel clears the map controls on a tablet', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a coarse pointer is only emulated by the mobile project')
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const panel = page.getByRole('region', { name: copy.sats.title })
  await expect(panel.getByText('Sentinel-2A')).toBeVisible()
  const p = (await panel.boundingBox())!
  for (const sel of ['.maplibregl-ctrl-group', '.maplibregl-ctrl-attrib']) {
    const c = (await page.locator(sel).boundingBox())!
    const apart =
      p.x + p.width <= c.x || c.x + c.width <= p.x || p.y + p.height <= c.y || c.y + c.height <= p.y
    expect(apart, sel).toBe(true)
  }
})

// The terrain tiles' licence asks for credit, but only a tier-3 map uses them.
test('terrain attribution shows at tier 3 and not at tier 2', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap')
  await expect(page.locator('.maplibregl-ctrl-attrib')).not.toContainText(copy.attribution.terrain)
  await page.goto('/?tier=3')
  await styleReady(page)
  await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText(copy.attribution.terrain)
})

// The Blue Marble covers the basemap labels (the approved mockup has none) until it fades out; its polar caps, the daily Earth and the two
// shades of the night side lie on it (the caps under the picture, so the shades darken them), and the satellite layers stay above all of
// them, also after a style reload.
test('the Blue Marble draws over the basemap labels, the polar caps, the daily Earth and the night shade on it, the satellite layers over all', async ({
  page,
}) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  // The fixture style also has land, water and road layers under the labels (the readable-map patch needs real ids): only the labels
  // and our own layers are in the order that matters here.
  const order = () =>
    page.evaluate(
      () =>
        (window as any).__gs.map
          .getStyle()
          .layers.map((l: any) => l.id)
          .filter((id: string) => id === 'labels' || id.startsWith('gs-')) as string[],
    )
  const want = [
    'labels',
    'gs-gibs',
    'gs-caps',
    'gs-today',
    'gs-dusk',
    'gs-night',
    'gs-sat-swath',
    'gs-sat-track',
  ]
  await page.waitForFunction(() => !!(window as any).__gs?.map?.getLayer('gs-sat-track'))
  expect(await order()).toEqual(want)
  // A label near the horizon pokes out past the globe's edge, where no raster can cover it, so basemap labels only start at z5.
  const labelsFrom = () =>
    page.evaluate(
      () => (window as any).__gs.map.getStyle().layers.find((l: any) => l.id === 'labels').minzoom as number,
    )
  expect(await labelsFrom()).toBe(5)
  await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  await page.waitForFunction(
    () =>
      (window as any).__gs.map.getStyle().layers.find((l: any) => l.id === 'bg')?.paint?.[
        'background-color'
      ] === '#FFFFFF' && !!(window as any).__gs.map.getLayer('gs-sat-track'),
  )
  expect(await order()).toEqual(want)
  expect(await labelsFrom()).toBe(5)
})

// Ruled start zoom: the globe fills ~88% of the stage's short side. The map is created before the first layout is set, so this also pins the hidden stage sharing the globe's box (phones).
test('the globe starts sized to the stage', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const { zoom, w, h } = await page.evaluate(() => {
    const m = (window as any).__gs.map
    const c = m.getContainer()
    return { zoom: m.getZoom(), w: c.clientWidth, h: c.clientHeight }
  })
  expect(zoom).toBeCloseTo(Math.log2((0.44 * Math.min(w, h) * 2 * Math.PI) / 512) + 0.36, 2)
})

// Pins a real failure: map.remove() fires webglcontextlost, which used to downgrade the tier again and cascade to tier 0.
test('switch to full rebuilds the map at tier 3 and stays there', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByRole('button', { name: copy.map.switchFull }).click()
  await page.waitForFunction(() => !!(window as any).__gs.map.getStyle()?.sources['gs-terrain'])
  await expect(page.getByText(copy.map.staticNotice)).toHaveCount(0)
})

// A rebuilt map (tier change, WebGL context loss) must come back where the user was, not at the start view.
test('switch to full keeps the camera where the user flew to', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.waitForFunction(() => (window as any).__gs.map.getZoom() > 12)
  const view = () =>
    page.evaluate(() => {
      const m = (window as any).__gs.map
      const c = m.getCenter()
      return { lng: c.lng as number, lat: c.lat as number, zoom: m.getZoom() as number }
    })
  const before = await view()
  await page.getByRole('button', { name: copy.map.switchFull }).click()
  await page.waitForFunction(() => !!(window as any).__gs.map.getStyle()?.sources['gs-terrain'])
  const after = await view()
  expect(Math.abs(after.lng - before.lng)).toBeLessThan(0.01)
  expect(Math.abs(after.lat - before.lat)).toBeLessThan(0.01)
  expect(after.zoom).toBeCloseTo(before.zoom, 1)
})

// Pins a real failure: a fixed zoom-3 stop meant the globe never turned on large screens, where the start zoom already exceeds 3.
test('coming back to the globe from a place does not spin the zoomed-in map', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect
    .poll(
      () =>
        page.evaluate(() => !(window as any).__gs.map.isMoving() && (window as any).__gs.map.getZoom() > 10),
      {
        timeout: 20_000,
      },
    )
    .toBe(true)
  await page.getByRole('link', { name: copy.nav.startHere }).click()
  await page.getByRole('link', { name: copy.nav.home }).click()
  await expect(page.getByLabel(copy.search.label)).toBeVisible()
  const lng = () => page.evaluate(() => (window as any).__gs.map.getCenter().lng as number)
  // Coming back home, the map eases back to the place: let that finish before the first reading.
  await expect
    .poll(() => page.evaluate(() => !(window as any).__gs.map.isMoving()), { timeout: 20_000 })
    .toBe(true)
  const before = await lng()
  await page.waitForTimeout(1000)
  expect(await lng()).toBeCloseTo(before, 6)
})

// WCAG 2.4.3: the skip link is the first Tab stop, ahead of the map canvas and its controls (axe cannot see this).
test('the first Tab stop is the skip link, not the map', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.keyboard.press(tabKey(page))
  await expect(page.getByRole('link', { name: copy.common.skip })).toBeFocused()
})

// Spec §7.6: tier 1 is a flat map, so the fly-to's 50-55 degree tilt must not apply to it.
test('tier 1 stays flat when it flies to a place', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=1')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible() // maxPitch 0 must not make createMap throw (that drops to tier 0)
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.waitForFunction(() => (window as any).__gs.map.getZoom() > 12)
  expect(await page.evaluate(() => (window as any).__gs.map.getPitch())).toBe(0)
})

// WCAG 2.4.7: the canvas fills the map box and MapLibre clips overflow, so a ring drawn outside it never shows. It must be drawn inside.
test('the keyboard focus ring on the map is visible', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  const canvas = page.locator('canvas.maplibregl-canvas')
  const box = (await canvas.boundingBox())!
  const corner = { x: box.x, y: box.y, width: 8, height: 8 }
  const before = await page.screenshot({ clip: corner })
  for (let i = 0; i < 30 && !(await canvas.evaluate((c) => c === document.activeElement)); i++)
    await page.keyboard.press('Tab')
  await expect(canvas).toBeFocused()
  // Poll: under load the frame with the ring can be a moment behind the focus event.
  await expect
    .poll(async () => (await page.screenshot({ clip: corner })).equals(before), { timeout: 5000 })
    .toBe(false)
})

// The map outlives the globe screen, so the pick must too: the pin, the next pass and "start here" come back with it.
test('the picked place is still there after a trip to another page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  const pin = page.locator('.place-pin')
  await expect(pin).toHaveText(copy.search.coordsResult(21.1458, 79.0882))
  await page.getByRole('link', { name: copy.nav.startHere }).click()
  await page.getByRole('link', { name: copy.nav.home }).click()
  await expect(pin).toHaveText(copy.search.coordsResult(21.1458, 79.0882))
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toBeVisible()
  await expect(page.getByText(/^Next look at/)).toBeVisible()
})

test('the globe auto-rotates on a large screen', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a 2200 px wide emulated phone (DPR 2.6) would need a ~12 MP canvas')
  // The spin lasts 30 s from mount. GitHub's runner draws a 2200 px canvas in software: the style took about 32 s to load (47 s for this test, a few seconds on a laptop), so the spin was over before the poll began.
  test.skip(
    !!process.env.CI,
    'a hosted runner loads the style of a 2200 px canvas after the 30 s spin has ended',
  )
  await page.setViewportSize({ width: 2200, height: 1300 })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  const lng = () => page.evaluate(() => (window as any).__gs.map.getCenter().lng as number)
  // Where the globe starts is read as soon as there is a map, not once its style has loaded: a software renderer can take longer than the spin to get that far.
  await page.waitForFunction(() => !!(window as any).__gs?.map)
  const start = await lng()
  await styleReady(page)
  expect(await page.evaluate(() => (window as any).__gs.map.getZoom())).toBeGreaterThan(3)
  await expect.poll(lng, { timeout: 15_000 }).not.toBe(start)
})

// The time-lapse (src/explore): "Watch it change" beside "Start here" once a place is picked, which says what it costs and loads at
// once; and a quiet link to the worked example, which waits for a tap like any link. The fixture scenes are dated 2027 to 2032, so
// the page's clock is set to the day after the last of them.
test('once a place is picked, "Watch it change" sits beside "Start here", says its size and loads at once; a reload waits for a tap', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2032-03-10T12:00:00Z'))
  await page.goto('/?tier=0')
  const watch = page.getByRole('link', { name: explore.watch(LOAD_MB) })
  await expect(page.getByRole('link', { name: copy.nav.newInvestigation }).first()).toBeVisible()
  await expect(watch).toHaveCount(0) // no place yet
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect(watch).toBeVisible()
  await expect(watch).toHaveText(`Watch it change · about ${LOAD_MB} MB or more`)
  const start = page.getByRole('link', { name: copy.nav.startHere })
  expect(await start.evaluate((a) => a.parentElement)).toBe(await watch.evaluate((a) => a.parentElement)) // the same row
  await watch.click()
  await expect(page).toHaveURL(/\/explore\?lat=21\.145800&lon=79\.088200&name=/)
  await expect(page).toHaveTitle(`${copy.titles.explore} · ${copy.app.name}`)
  await expect(page.locator('main')).toBeFocused() // the shell moves focus on a change of page
  await expect(page.getByRole('button', { name: explore.load(LOAD_MB) })).toHaveCount(0) // no second tap
  await expect(page.locator('main p[role="status"]')).toHaveText(explore.loaded(6, 6), { timeout: 30_000 })
  await page.reload() // the flag lives in memory: a reload is like a link
  await expect(page.getByRole('button', { name: explore.load(LOAD_MB) })).toBeVisible()
  await page.waitForTimeout(800)
  await expect(page.locator('main p[role="status"]')).toHaveText('')
})

test('the quiet link opens the time-lapse of the worked example and waits for a tap on Load', async ({
  page,
}) => {
  const searches: string[] = []
  page.on('request', (r) => r.url().endsWith('/stac/search') && searches.push(r.url()))
  await page.goto('/?tier=0')
  const link = page.getByRole('link', { name: explore.exampleLink })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(
    /\/explore\?lat=18\.991350&lon=73\.065750&name=Navi%20Mumbai%20International%20Airport$/,
  )
  await expect(page.getByText(explore.squareAround('Navi Mumbai International Airport'))).toBeVisible()
  await expect(page.getByRole('button', { name: explore.load(LOAD_MB) })).toBeVisible()
  await page.waitForTimeout(800)
  expect(searches).toEqual([]) // pressed in the app, but nothing was said of the cost on the link: it waits
})

// Earth today (src/map/today.ts): the latest finished daily picture from NASA on the Blue Marble, the night side shaded over both, and a caption
// that names the day asked for. The page's clock is fixed (to the instant the satellite tests use, so the fixture orbits are fresh),
// so the day, the caption and the shade are the same on every run. The e2e build sends the daily tiles to the fixture server under
// the real layer's name, which is what these tests route.
const NOW = new Date('2026-10-05T05:40:00Z')
const ASKED = '2026-10-04' // the day asked for at NOW: 29.5 h earlier is 00:10 on the 4th
const LAYER = 'VIIRS_NOAA21_CorrectedReflectance_TrueColor'
const DAILY = `**/${LAYER}/**`
const BLUE_MARBLE = /\/tiles\/\d+\/\d+\/\d+\.png$/
const BLACK_TILE = readFileSync(new URL('../fixtures/black-tile.jpg', import.meta.url)) // 256 x 256, every pixel black
const HALF_BLACK_TILE = readFileSync(new URL('../fixtures/half-black-tile.jpg', import.meta.url)) // 256 x 256, the west half pure black, the east half gold
// A 1 x 1 blue PNG: stretched over a tile it is a flat Blue Marble.
const BLUE_TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWMQiToBAAG8ATcmn+E1AAAAAElFTkSuQmCC',
  'base64',
)
const earth = (day = ASKED) => copy.globe.earthOn(day)
const caption = (page: Page) => page.getByText(earth().title, { exact: true })
const note = (page: Page) => page.getByText(earth().note)
/** The day the daily tiles of the live map ask NASA for. */
const tilesDay = (page: Page) =>
  page.evaluate(
    () => /\d{4}-\d{2}-\d{2}/.exec((window as any).__gs.map.getStyle().sources['gs-today'].tiles[0])![0],
  )
const hasLayer = (page: Page, id: string) =>
  page.evaluate((layer) => !!(window as any).__gs.map.getLayer(layer), id)
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']

/** Console errors and uncaught errors, but not the browser's report of a daily tile that failed to load: that is these cases' point. */
function watch(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.location().url.includes(LAYER)) errors.push(`console: ${m.text()}`)
  })
  return errors
}

for (const [what, answer] of [
  ['404 for every daily tile', { status: 404, body: 'not found' }],
  ['an all-black picture for every daily tile', { status: 200, contentType: 'image/jpeg', body: BLACK_TILE }],
] as const) {
  test(`NASA answering ${what}: the globe still draws and the caption still names the day`, async ({
    page,
  }) => {
    const errors = watch(page)
    let asked = 0
    await page.clock.setFixedTime(NOW)
    await page.route(DAILY, (route) => {
      asked++
      return route.fulfill(answer)
    })
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
    await styleReady(page)
    expect(await page.evaluate(() => (window as any).__gs.map.getProjection().type)).toBe('globe')
    await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap')
    await expect.poll(() => asked).toBeGreaterThan(0) // the layer did ask, so the answer was really met
    expect(await hasLayer(page, 'gs-gibs')).toBe(true) // the Blue Marble is under it still
    await expect(caption(page)).toBeVisible()
    await expect(note(page)).toBeVisible()
    expect(errors).toEqual([])
  })
}

// NASA draws black where a day has no picture (the polar night, the strip of a missing orbit): the globe must show the Blue Marble there.
// Every daily tile here is half pure black and half gold, over a Blue Marble that is flat blue. The globe is read as it is drawn, at points
// within 50 degrees of its centre (always across a whole tile of the daily layer, whatever the zoom and the engine, so both halves are met):
// it holds the gold where NASA has a picture and the blue where it has none, and not one black point.
test('where NASA has no picture the globe shows the Blue Marble, not the black, and the caption stays', async ({
  page,
}) => {
  const errors = watch(page)
  await page.clock.setFixedTime(NOW)
  await page.route(DAILY, (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'image/jpeg', body: HALF_BLACK_TILE }),
  )
  await page.route(BLUE_MARBLE, (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'image/png', body: BLUE_TILE }),
  )
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await page.waitForFunction(() => (window as any).__gs.map.loaded()) // every tile has come in
  const share = await page.evaluate(() => {
    const map = (window as any).__gs.map
    map.redraw() // the canvas keeps no picture between frames: it is copied in the task that draws it
    const canvas = map.getCanvas() as HTMLCanvasElement
    const snapshot = document.createElement('canvas')
    snapshot.width = canvas.width
    snapshot.height = canvas.height
    const context = snapshot.getContext('2d', { willReadFrequently: true })!
    context.drawImage(canvas, 0, 0)
    const scale = canvas.width / canvas.getBoundingClientRect().width // css px to canvas px
    const { lng, lat } = map.getCenter()
    const count = { black: 0, gold: 0, blue: 0, all: 0 }
    for (const dLat of [-15, 0, 15])
      for (let dLng = -50; dLng <= 50; dLng += 2) {
        const at = map.project([lng + dLng, lat + dLat])
        const px = context.getImageData(Math.round(at.x * scale), Math.round(at.y * scale), 1, 1).data
        const [r, g, b] = [px[0]!, px[1]!, px[2]!]
        if (Math.max(r, g, b) < 40) count.black++
        else if (r > 200 && g > 150 && b < 100) count.gold++
        else if (r < 80 && b > 150) count.blue++
        count.all++
      }
    return { black: count.black / count.all, gold: count.gold / count.all, blue: count.blue / count.all }
  })
  expect(share.black, 'the share of the globe that is black').toBe(0)
  expect(share.gold, 'the share that is NASA picture').toBeGreaterThan(0.25)
  expect(share.blue, 'the share that is the Blue Marble').toBeGreaterThan(0.25)
  await expect(caption(page)).toBeVisible()
  await expect(note(page)).toBeVisible()
  expect(errors).toEqual([])
})

test('there is no caption and no daily request below tier 2, where the daily picture is not drawn', async ({
  page,
}) => {
  let asked = 0
  await page.clock.setFixedTime(NOW)
  await page.route(DAILY, (route) => {
    asked++
    return route.abort()
  })
  for (const tier of [0, 1]) {
    await page.goto(`/?tier=${tier}`)
    await expect(page.locator('main').getByRole('link', { name: copy.nav.newInvestigation })).toBeVisible()
    if (tier === 1) {
      test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
      await styleReady(page)
      expect(await hasLayer(page, 'gs-gibs')).toBe(true) // a map, with the Blue Marble
      expect(await hasLayer(page, 'gs-today')).toBe(false)
    }
    await expect(page.getByText(/^Earth on /)).toHaveCount(0)
  }
  expect(asked).toBe(0)
})

// The three layers are gone by z6 (opacity 0) and hidden from there, so a view of a place asks NASA for nothing: a tile is 20 to 60 KB and
// none is cached.
test('the daily picture asks for no tiles once the view is close enough that it has faded out', async ({
  page,
}) => {
  let asked = 0
  await page.clock.setFixedTime(NOW)
  await page.route(DAILY, (route) => {
    asked++
    return route.fulfill({ status: 200, contentType: 'image/jpeg', body: BLACK_TILE })
  })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await expect.poll(() => asked).toBeGreaterThan(0) // the globe asked for its tiles
  const jump = (center: [number, number]) =>
    page.evaluate((c) => (window as any).__gs.map.jumpTo({ center: c, zoom: 12 }), center)
  await jump([79.0882, 21.1458])
  await styleReady(page)
  const before = asked
  await jump([72.8777, 19.076]) // a place the first jump did not ask tiles for
  await styleReady(page)
  await page.waitForTimeout(500)
  expect(asked).toBe(before)
})

// applyBaseLayers runs again on every style load: the layer is built again, and must ask for the day the caption names even when
// the page has been open past midnight UTC.
test('after a theme switch the daily tiles still ask for the day the caption names', async ({ page }) => {
  await page.clock.setFixedTime(NOW)
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  expect(await tilesDay(page)).toBe(ASKED)
  await expect(caption(page)).toBeVisible()
  await page.clock.setFixedTime(new Date('2026-10-07T00:10:00Z')) // the tab stayed open
  await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  await page.waitForFunction(
    () =>
      (window as any).__gs.map.getStyle().layers.find((l: any) => l.id === 'bg')?.paint?.[
        'background-color'
      ] === '#FFFFFF' && !!(window as any).__gs.map.getLayer('gs-today'),
  )
  const day = await tilesDay(page)
  expect(day).toBe(ASKED)
  await expect(page.getByText(earth(day).title, { exact: true })).toBeVisible()
})

// A day with no picture is a tile that fails, with the Blue Marble under it: that is not a map that failed. A Blue Marble tile that
// fails before the map has been idle is (the outline step says so). The map is the globe of the home page here, where both layers
// ask for tiles, and the answer is read on the outline step, the page that shows it. Exactly one tile of the layer fails, once the
// page listens for the error, and every other tile of it waits for ever. The 10 s are jumped over only once the map has heard the
// failure, however slowly this canvas draws. From then on the tiles of the other layer wait for ever too, so the map is never idle:
// an idle map cannot have failed, and the next idle would clear the failure before the outline step shows it.
for (const [what, layer, other, failed] of [
  ['a daily tile fails', DAILY, BLUE_MARBLE, false],
  ['a Blue Marble tile fails', BLUE_MARBLE, DAILY, true],
] as const) {
  test(`the outline step ${failed ? 'says' : 'never says'} the map could not load when ${what}`, async ({
    page,
  }) => {
    await page.clock.install()
    let release!: () => void
    const listening = new Promise<void>((r) => (release = r))
    let failedOne = false
    let late = false
    await page.route(layer, async (route) => {
      await listening
      if (failedOne) return // the rest of this layer's tiles wait for ever
      failedOne = true
      await route.fulfill({ status: 500, body: 'error' }).catch(() => (failedOne = false)) // a tile that left the view is gone: try the next
    })
    await page.route(other, (route) => (late ? undefined : route.continue()))
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await page.waitForFunction(() => !!(window as any).__gs?.map)
    await page.evaluate(() => {
      const w = window as any
      w.__errors = 0
      w.__gs.map.on('error', () => w.__errors++) // after the page's own listener, which has run by then
    })
    release()
    await page.waitForFunction(() => (window as any).__errors > 0) // the map has heard a tile fail
    await page.clock.fastForward(11_000) // past the 10 s that a failing map is given
    late = true
    await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
    await page.getByRole('button', { name: copy.search.submit }).click()
    await page.getByRole('link', { name: copy.nav.startHere }).click()
    await expect(page.getByRole('heading', { name: flow.outline.title })).toBeVisible()
    if (failed) await expect(page.getByRole('alert')).toHaveText(flow.outline.mapFailed)
    else {
      await page.waitForTimeout(300) // the alert would show within a frame
      await expect(page.getByRole('alert')).toHaveCount(0)
    }
  })
}

type Box = { x: number; y: number; width: number; height: number }
const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
/** Whether `later` comes after `earlier` in the page's reading order. */
const reads = async (earlier: Locator, later: Locator) =>
  earlier.evaluate(
    (a, b) => !!(a.compareDocumentPosition(b as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
    await later.elementHandle(),
  )

for (const size of [
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
]) {
  test(`at ${size.width} px the caption is bottom left over the globe, clear of the panel and the map controls, and after the headline and the main button`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile && size.width > 1024, 'a 1440 px wide emulated phone would need a ~9 MP canvas')
    await page.clock.setFixedTime(NOW)
    await page.setViewportSize(size)
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await styleReady(page)
    const panel = page.getByRole('region', { name: copy.sats.title })
    await expect(panel.getByText('Sentinel-2A')).toBeVisible()
    await expect(caption(page)).toBeVisible()
    const [t, n] = (await Promise.all([caption(page).boundingBox(), note(page).boundingBox()])) as [Box, Box]
    const block = {
      x: Math.min(t.x, n.x),
      y: Math.min(t.y, n.y),
      width: Math.max(t.x + t.width, n.x + n.width) - Math.min(t.x, n.x),
      height: Math.max(t.y + t.height, n.y + n.height) - Math.min(t.y, n.y),
    }
    expect(block.x, 'inside the globe column, not over the text').toBeGreaterThan(size.width * 0.38)
    expect(block.y + block.height, 'near the bottom').toBeGreaterThan(size.height * 0.75)
    for (const other of [
      panel,
      page.locator('.maplibregl-ctrl-group'),
      page.locator('.maplibregl-ctrl-attrib'),
    ])
      expect(apart(block, (await other.boundingBox())!)).toBe(true)
    const wrap = await note(page).evaluate((el) => {
      const w = el.closest('.pointer-events-none')!
      const probe = document.createElement('span') // 34ch in the font of the box that is held to it
      probe.style.cssText = 'position:absolute;visibility:hidden;width:34ch'
      w.append(probe)
      const ch34 = probe.getBoundingClientRect().width
      probe.remove()
      return { width: w.getBoundingClientRect().width, ch34, live: !!el.closest('[aria-live], [role]') }
    })
    expect(wrap.width, 'at most 34ch wide').toBeLessThanOrEqual(wrap.ch34 + 0.5)
    expect(wrap.live, 'plain text, not a live region').toBe(false)
    // pointer-events none: the globe under the caption still takes the pointer
    expect(
      await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.tagName, [t.x + 4, t.y + 4]),
    ).toBe('CANVAS')
    const captionLine = caption(page)
    expect(await reads(page.getByRole('heading', { level: 1 }), captionLine)).toBe(true)
    expect(
      await reads(page.locator('main').getByRole('link', { name: copy.nav.newInvestigation }), captionLine),
    ).toBe(true)
  })
}

test('on a phone the caption is in the text column, after the headline and the main button and just above the lite-mode line', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await expect(caption(page)).toBeVisible()
  await expect(caption(page)).toHaveCount(1) // one place, not one in each layout
  const [t, n] = (await Promise.all([caption(page).boundingBox(), note(page).boundingBox()])) as [Box, Box]
  expect(Math.min(t.x, n.x)).toBeGreaterThanOrEqual(0)
  expect(Math.max(t.x + t.width, n.x + n.width)).toBeLessThanOrEqual(390) // the note wraps, it does not run off the screen
  expect(await reads(page.getByRole('heading', { level: 1 }), caption(page))).toBe(true)
  expect(
    await reads(page.locator('main').getByRole('link', { name: copy.nav.newInvestigation }), caption(page)),
  ).toBe(true)
  // the caption's block is followed at once by the lite-mode line
  expect(await caption(page).evaluate((el) => el.parentElement!.nextElementSibling!.textContent)).toContain(
    copy.map.lite,
  )
})

test('the caption is there at tier 3 too, where there is no lite-mode line', async ({ page }) => {
  await page.clock.setFixedTime(NOW)
  await page.goto('/?tier=3')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  await styleReady(page)
  await expect(caption(page)).toBeVisible()
  await expect(note(page)).toBeVisible()
  await expect(page.getByText(copy.map.lite)).toHaveCount(0)
})

// The caption names the daily picture, so it is on screen only while that picture can be seen: the globe layers are hidden from GLOBE_END
// up, which is every place view, and the caption comes back when the view zooms out again. Both placements, over the globe and in the
// text column.
for (const [name, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the caption goes when the view is close enough that the daily picture has faded out, and comes back on zooming out (${name})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile && name === 'desktop', 'a 1440 px wide emulated phone would need a ~9 MP canvas')
    await page.emulateMedia({ reducedMotion: 'reduce' }) // the flight to a searched place is a jump
    await page.clock.setFixedTime(NOW)
    await page.setViewportSize(size)
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await styleReady(page)
    const zoomTo = (zoom: number) => page.evaluate((z) => (window as any).__gs.map.jumpTo({ zoom: z }), zoom)
    const shown = async (yes: boolean) => {
      for (const part of [caption(page), note(page)]) await expect(part).toHaveCount(yes ? 1 : 0)
    }
    await shown(true)
    await zoomTo(GLOBE_END - 0.1) // the layers are still on the map, nearly faded
    await shown(true)
    await zoomTo(GLOBE_END) // hidden from here
    await shown(false)
    await zoomTo(GLOBE_END - 1)
    await shown(true)
    await expect(caption(page)).toBeVisible()
    await page.getByLabel(copy.search.label).fill('21.1458, 79.0882') // a searched place: the map ends far past GLOBE_END
    await page.getByRole('button', { name: copy.search.submit }).click()
    await page.waitForFunction((end) => (window as any).__gs.map.getZoom() > end, GLOBE_END)
    await shown(false)
    await zoomTo(1)
    await shown(true)
    await expect(caption(page)).toBeVisible()
  })
}

for (const [name, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the globe screen passes axe in both themes with the caption showing (${name})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile && name === 'desktop', 'a 1440 px wide emulated phone would need a ~9 MP canvas')
    await page.clock.setFixedTime(NOW)
    await page.setViewportSize(size)
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await styleReady(page)
    await expect(caption(page)).toBeVisible()
    for (let i = 0; i < 2; i++) {
      const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
      expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
      await page.getByRole('button', { name: copy.nav.themeToggle }).click()
      await expect(caption(page)).toBeVisible()
    }
  })
}
