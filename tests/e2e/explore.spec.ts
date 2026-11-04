import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { LOAD_MB } from '../../src/explore/cost.ts'
import { PACE_MS } from '../../src/explore/playback.ts'
import { pickVideoType, VIDEO_TYPES } from '../../src/explore/video.ts'
import { copy } from '../../src/ui/copy.ts'
import { explore } from '../../src/ui/copy-explore.ts'
import { EXPLORE_PLACE } from '../fixtures/scene.ts'
import { tabKey } from './helpers.ts'

// The time-lapse page ("Watch it change") on the fixture server: six Februaries of one square, 2027 to 2032 (tests/fixtures/scene.ts).
// `?now=2032-03-10` (test builds only) is the day the loader counts back from, so the last frame is the scene of 21 Feb 2032 and
// each earlier year is its 11 February, the clearest scene of its window. The roof is in the pictures from 2030 on.
const NAME = 'Test square'
const QUERY = `lat=${EXPLORE_PLACE.lat}&lon=${EXPLORE_PLACE.lon}&name=${encodeURIComponent(NAME)}&now=2032-03-10`
const YEARS = [2027, 2028, 2029, 2030, 2031, 2032]
const DATE: Record<number, string> = {
  2027: '11 Feb 2027',
  2028: '11 Feb 2028',
  2029: '11 Feb 2029',
  2030: '11 Feb 2030',
  2031: '11 Feb 2031',
  2032: '21 Feb 2032',
}

const open = (page: Page, extra = '') => page.goto(`/explore?${QUERY}${extra}`)
const loadButton = (page: Page) => page.getByRole('button', { name: explore.load(LOAD_MB) })
const strip = (page: Page) => page.getByRole('list', { name: explore.stripLabel })
const stage = (page: Page) => page.getByRole('group', { name: explore.stageLabel })
const slider = (page: Page) => page.getByRole('slider', { name: explore.slider })
const play = (page: Page) => page.getByRole('button', { name: explore.play, exact: true })
const pause = (page: Page) => page.getByRole('button', { name: explore.pause, exact: true })
const picture = (page: Page) => page.getByRole('img', { name: new RegExp(`^Satellite picture of ${NAME}`) })
/** The one polite line of the page: what is spoken, and nothing else. */
const spoken = (page: Page) => page.locator('main p[role="status"]')
/** The year on show, read from the slider (its text is "2029, 11 Feb 2029"). */
const shownYear = async (page: Page) =>
  Number((await slider(page).getAttribute('aria-valuetext'))!.slice(0, 4))
/** What is drawn on the canvas, as text, to tell one picture from another. */
const drawn = (page: Page) => picture(page).evaluate((c: HTMLCanvasElement) => c.toDataURL())

/** Loaded: the load has ended and said so (the player has started its loop by itself unless it was asked for less motion). */
const loaded = (page: Page, n = YEARS.length) =>
  expect(spoken(page)).toHaveText(explore.loaded(n, YEARS.length), { timeout: 30_000 })

/** Every search and every picture request the page makes, and the imagery workers it starts and ends. */
function watch(page: Page) {
  const seen = { search: 0, tif: 0, files: new Set<string>(), created: 0, closed: 0 }
  page.on('request', (r) => {
    const url = r.url()
    if (url.endsWith('/stac/search')) seen.search++
    else if (/\/(SCL|TCI)\.tif$/.test(url)) {
      seen.tif++
      seen.files.add(new URL(url).pathname) // a file is read by several range requests
    }
  })
  page.on('worker', (w) => {
    if (!/imagery/.test(w.url())) return // MapLibre has workers of its own
    seen.created++
    w.on('close', () => seen.closed++)
  })
  return seen
}

/** Holds back every request to `url` until `release()`. A request the page gave up on meanwhile is already gone. */
async function hold(page: Page, url: string) {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const held = { arrived: 0, release: () => release() }
  await page.route(url, async (route) => {
    held.arrived++
    await gate
    await route.continue().catch(() => {})
  })
  return held
}

test('a link opens the start screen with the size and a Load button, and loads nothing until the tap', async ({
  page,
}) => {
  const seen = watch(page)
  await open(page)
  await expect(page).toHaveTitle(`${copy.titles.explore} · ${copy.app.name}`)
  await expect(page.getByRole('heading', { level: 1, name: explore.title })).toBeVisible()
  await expect(page.getByText(explore.squareAround(NAME))).toBeVisible()
  await expect(loadButton(page)).toBeVisible()
  await expect(loadButton(page)).toHaveText(`Load the pictures · about ${LOAD_MB} MB or more`)
  await expect(page.getByText(explore.waitsForTap)).toBeVisible()
  await page.waitForTimeout(1500)
  expect([seen.search, seen.tif, seen.created, seen.closed]).toEqual([0, 0, 0, 0]) // not a search, not a picture, not a worker
  await expect(picture(page)).toHaveCount(0)
})

test('Load fills the year strip as the pictures arrive, then shows all six with their credit and the hand-over link', async ({
  page,
}) => {
  const seen = watch(page)
  await open(page)
  await loadButton(page).click()
  await expect(loadButton(page)).toHaveCount(0)
  // The six slots appear before the first picture, then fill: each year with its date and how clear it is.
  await loaded(page)
  const years = strip(page).getByRole('listitem')
  await expect(years).toHaveCount(YEARS.length)
  for (const [k, y] of YEARS.entries()) {
    await expect(years.nth(k)).toContainText(String(y))
    await expect(years.nth(k)).toContainText(DATE[y]!)
    await expect(years.nth(k)).toContainText('100% clear')
  }
  await expect(picture(page)).toBeVisible()
  await expect(stage(page)).toBeVisible()
  // the pictures are for looking, and credited
  await expect(page.getByText(explore.notEvidence)).toBeVisible()
  await expect(page.getByText(explore.credit(YEARS))).toBeVisible()
  // a way on to the investigation, with the place
  await expect(page.getByRole('link', { name: explore.handOver })).toHaveAttribute(
    'href',
    `/new?lat=${EXPLORE_PLACE.lat.toFixed(6)}&lon=${EXPLORE_PLACE.lon.toFixed(6)}&name=${encodeURIComponent(NAME)}`,
  )
  // one search of the last 12 months, five of the earlier years, and a worker that ends with the load
  expect(seen.search).toBe(6)
  expect(seen.created).toBe(1)
  await expect.poll(() => seen.closed).toBe(1)
  // only the six winners are read as pictures, and no year is checked on a third scene (the third of an earlier year is its 21 Feb)
  const files = [...seen.files]
  expect(files.filter((f) => f.endsWith('/TCI.tif')).sort()).toEqual(
    [...YEARS.slice(0, 5).map((y) => `/cog/${y}-02-11/TCI.tif`), '/cog/2032-02-21/TCI.tif'].sort(),
  )
  expect(files.filter((f) => f.endsWith('/SCL.tif')).length).toBeLessThanOrEqual(12)
  for (const y of YEARS.slice(0, 5)) expect(files).not.toContain(`/cog/${y}-02-21/SCL.tif`)
})

test('draws each frame on the canvas: the same picture for the years without the roof, another once it is there', async ({
  page,
}) => {
  await open(page)
  await loadButton(page).click()
  await loaded(page)
  await stage(page).focus()
  await page.keyboard.press('Home') // stops the loop and goes to the first year
  await expect.poll(() => shownYear(page)).toBe(2027)
  const first = await drawn(page)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => shownYear(page)).toBe(2028)
  expect(await drawn(page)).toBe(first) // no roof in either
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => shownYear(page)).toBe(2029)
  const before = await drawn(page)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => shownYear(page)).toBe(2030)
  expect(await drawn(page)).not.toBe(before) // the roof
})

test('plays by itself when the load ends, one year after another, and says nothing for each frame', async ({
  page,
}) => {
  await open(page)
  await loadButton(page).click()
  await loaded(page)
  await expect(pause(page)).toBeVisible() // it is playing
  const seen = new Set<number>()
  await expect
    .poll(
      async () => {
        seen.add(await shownYear(page))
        return seen.size
      },
      { timeout: 15_000, intervals: [200] },
    )
    .toBeGreaterThanOrEqual(4)
  expect(await spoken(page).innerText()).toBe(explore.loaded(6, 6)) // still only the load line after several frames
})

test('leaving the page ends the load: no call after it, and the imagery worker is closed', async ({
  page,
}) => {
  const seen = watch(page)
  const search = await hold(page, '**/stac/search')
  await open(page)
  await loadButton(page).click()
  await expect.poll(() => search.arrived).toBe(1)
  await expect.poll(() => seen.created).toBe(1) // WebKit reports a worker a moment after it starts
  await page.getByRole('link', { name: copy.nav.home }).click()
  await expect(page).toHaveURL(/\/$|\/\?/)
  await expect.poll(() => seen.closed).toBe(1)
  search.release()
  await page.waitForTimeout(800)
  expect(seen.search).toBe(1) // the one that was in flight; the years never started
  expect(seen.tif).toBe(0)
})

test('an address with no usable place shows one plain message and a link home', async ({ page }) => {
  for (const bad of ['lat=abc&lon=10', 'lat=0x10&lon=10', 'lat=95&lon=10', 'lat=10', '']) {
    await page.goto(`/explore?${bad}`)
    await expect(page.getByRole('heading', { level: 1, name: explore.title })).toBeVisible()
    await expect(page.getByText(explore.bad)).toBeVisible()
    await expect(loadButton(page)).toHaveCount(0)
  }
  await page.getByRole('link', { name: explore.home }).click()
  await expect(page).toHaveURL(/\/$/)
})

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']
/** The page as it is, in both themes. */
async function axeInBothThemes(page: Page) {
  for (let i = 0; i < 2; i++) {
    const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
    await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  }
}

/** The cloud check of these years reads the cloudy day's file: nothing in them is clear, so each is a gap. */
const cloudyYears = (page: Page, years: number[]) =>
  page.route(new RegExp(`/cog/(${years.join('|')})-02-\\d\\d/SCL\\.tif$`), async (route) =>
    route.fulfill({
      response: await route.fetch({
        url: route
          .request()
          .url()
          .replace(/\/cog\/\d{4}-\d\d-\d\d\//, '/cog/2025-06-15/'),
      }),
    }),
  )

/** Loads the fixture square and waits until the load has ended. */
async function loadAll(page: Page, extra = '', n = YEARS.length) {
  await open(page, extra)
  await loadButton(page).click()
  await loaded(page, n)
}

test('Space, the arrows, Home and End work on the picture, each step is spoken, and the page never scrolls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 520 }) // shorter than the page: a key that scrolls would show
  await loadAll(page)
  await stage(page).focus() // may scroll the picture into view: where the page stands now is what no key may change
  const top = await page.evaluate(() => scrollY)
  await page.keyboard.press('Space') // it is playing: Space pauses
  await expect(play(page)).toBeVisible()
  await expect(spoken(page)).toHaveText(/^Paused\. Frame [1-6] of 6, .+, 100% clear$/)
  const spokenAfter = async (key: string, year: number, text: string) => {
    await page.keyboard.press(key)
    await expect.poll(() => shownYear(page), { message: key }).toBe(year)
    await expect(spoken(page)).toHaveText(text)
  }
  await spokenAfter('Home', 2027, 'Frame 1 of 6, 11 Feb 2027, 100% clear')
  await spokenAfter('ArrowRight', 2028, 'Frame 2 of 6, 11 Feb 2028, 100% clear')
  await spokenAfter('ArrowDown', 2029, 'Frame 3 of 6, 11 Feb 2029, 100% clear')
  await spokenAfter('ArrowLeft', 2028, 'Frame 2 of 6, 11 Feb 2028, 100% clear')
  await spokenAfter('ArrowUp', 2027, 'Frame 1 of 6, 11 Feb 2027, 100% clear')
  await spokenAfter('ArrowLeft', 2032, 'Frame 6 of 6, 21 Feb 2032, 100% clear') // round to the last
  await spokenAfter('ArrowRight', 2027, 'Frame 1 of 6, 11 Feb 2027, 100% clear') // and round to the first
  await spokenAfter('End', 2032, 'Frame 6 of 6, 21 Feb 2032, 100% clear')
  await page.keyboard.press('Space') // paused: Space plays
  await expect(pause(page)).toBeVisible()
  const line = await spoken(page).innerText()
  const years = new Set<number>()
  await expect
    .poll(
      async () => {
        years.add(await shownYear(page))
        return years.size
      },
      { timeout: 15_000, intervals: [200] },
    )
    .toBeGreaterThanOrEqual(3)
  expect(await spoken(page).innerText()).toBe(line) // a loop that plays says nothing
  expect(await page.evaluate(() => scrollY)).toBe(top) // not one of the keys scrolled the page
})

test('a hidden tab pauses the loop and keeps it paused', async ({ page }) => {
  await loadAll(page)
  await expect(pause(page)).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(play(page)).toBeVisible()
  const was = await shownYear(page)
  await page.waitForTimeout(PACE_MS + 400)
  expect(await shownYear(page)).toBe(was)
})

test('a key typed anywhere but on the picture is the page’s, and a shortcut with a modifier is the browser’s', async ({
  page,
}) => {
  await loadAll(page)
  await pause(page).click()
  const was = await shownYear(page)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'Space']) await page.keyboard.press(key)
  expect(await shownYear(page)).toBe(was)
  await expect(play(page)).toBeVisible() // Space did not play it either
  await stage(page).focus()
  await page.keyboard.press('Alt+ArrowRight') // history Forward: not a step
  await page.keyboard.press('Control+Home')
  expect(await shownYear(page)).toBe(was)
})

test('Play, Pause, Previous and Next, and a labelled slider, do what the keys do, and the slider stops a loop it is reached in', async ({
  page,
}) => {
  await loadAll(page)
  await pause(page).click()
  await expect(spoken(page)).toHaveText(/^Paused\. Frame [1-6] of 6, /)
  await play(page).click()
  await expect(pause(page)).toBeVisible()
  await pause(page).click()
  await page.getByRole('button', { name: explore.previous }).click()
  await expect(spoken(page)).toHaveText(/^Frame [1-6] of 6, .+, 100% clear$/)
  await page.getByRole('button', { name: explore.next }).click()
  await play(page).click()
  await slider(page).focus() // a slider that has focus is read out as it moves: the loop stops for it
  await expect(play(page)).toBeVisible()
  await slider(page).press('End')
  await expect.poll(() => shownYear(page)).toBe(2032)
  await expect(spoken(page)).toHaveText('Frame 6 of 6, 21 Feb 2032, 100% clear')
  await slider(page).press('Home')
  await expect.poll(() => shownYear(page)).toBe(2027)
  await expect(slider(page)).toHaveAttribute('aria-valuetext', '2027, 11 Feb 2027')
  await expect(slider(page)).toHaveAttribute('max', '5')
})

test('a person who asked for less motion gets no Play and no loop, and steps instead', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await loadAll(page)
  await expect(play(page)).toHaveCount(0)
  await expect(pause(page)).toHaveCount(0)
  expect(await shownYear(page)).toBe(2032) // the newest, where it stopped
  await page.waitForTimeout(PACE_MS * 2 + 500)
  expect(await shownYear(page)).toBe(2032) // nothing moved by itself
  await expect(page.getByText(explore.keysHintStill)).toBeAttached() // the keys line, without Space (hidden on a touch screen)
  await page.getByRole('button', { name: explore.next }).click() // round to the first
  await expect.poll(() => shownYear(page)).toBe(2027)
  await expect(spoken(page)).toHaveText('Frame 1 of 6, 11 Feb 2027, 100% clear')
  await stage(page).focus()
  await page.keyboard.press('Space') // nothing to play: not a key of the page's either
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => shownYear(page)).toBe(2028)
  await page.waitForTimeout(PACE_MS + 300)
  expect(await shownYear(page)).toBe(2028)
})

test('a year with no clear picture is a labelled gap, and the other five still play', async ({ page }) => {
  await cloudyYears(page, [2028])
  await loadAll(page, '', 5)
  const years = strip(page).getByRole('listitem')
  await expect(years.nth(1)).toContainText('2028')
  await expect(years.nth(1)).toContainText(explore.gap['no-clear-picture'])
  await expect(years.nth(1)).not.toContainText('Feb 2028')
  await expect(slider(page)).toHaveAttribute('max', '4')
  await expect(pause(page)).toBeVisible() // five are enough to play
  await expect(page.getByText(explore.tooFew)).toHaveCount(0)
  await expect(page.getByText(explore.credit([2027, 2029, 2030, 2031, 2032]))).toBeVisible()
})

test('fewer than 3 clear years show the plain line, the gaps and the pictures there are, and no Play', async ({
  page,
}) => {
  await cloudyYears(page, [2027, 2028, 2029, 2030])
  await loadAll(page, '', 2)
  await expect(page.getByText(explore.tooFew)).toBeVisible()
  await expect(strip(page).getByText(explore.gap['no-clear-picture'])).toHaveCount(4)
  await expect(play(page)).toHaveCount(0)
  await expect(pause(page)).toHaveCount(0)
  expect(await shownYear(page)).toBe(2032)
  await page.getByRole('button', { name: explore.previous }).click() // two pictures can still be stepped
  await expect.poll(() => shownYear(page)).toBe(2031)
  await expect(page.getByText(explore.credit([2031, 2032]))).toBeVisible()
  await axeInBothThemes(page)
})

test('a place no scene holds says so, with no Try again', async ({ page }) => {
  await page.goto('/explore?lat=18.99135&lon=73.06575&name=Navi%20Mumbai%20airport&now=2032-03-10')
  await loadButton(page).click()
  await expect(page.getByRole('alert')).toHaveText(explore.failed.NO_SCENES, { timeout: 30_000 })
  await expect(page.getByRole('button', { name: copy.common.retry })).toHaveCount(0)
  await expect(picture(page)).toHaveCount(0)
})

test('a catalogue that cannot be reached says so, and Try again loads once it can', async ({ page }) => {
  await page.route('**/stac/search', (route) => route.abort())
  await open(page)
  await loadButton(page).click()
  await expect(page.getByRole('alert')).toHaveText(explore.failed.OFFLINE, { timeout: 60_000 })
  await page.unroute('**/stac/search')
  await page.getByRole('button', { name: copy.common.retry }).click()
  await loaded(page)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(picture(page)).toBeVisible()
})

for (const tier of [0, 3]) {
  test(`the player is one plain canvas at tier ${tier}: the pictures play and no map is on the page`, async ({
    page,
  }) => {
    await loadAll(page, `&tier=${tier}`)
    await expect(picture(page)).toBeVisible()
    await expect(page.locator('canvas.maplibregl-canvas')).toBeHidden()
    await expect(pause(page)).toBeVisible()
    await expect.poll(() => shownYear(page), { timeout: 15_000 }).not.toBe(2027)
  })
}

test('the pictures come from the one data host of the build: no request leaves 127.0.0.1', async ({
  page,
}) => {
  const hosts = new Set<string>()
  page.on('request', (r) => hosts.add(new URL(r.url()).hostname))
  await loadAll(page)
  await page.getByRole('link', { name: explore.handOver }).hover()
  expect([...hosts]).toEqual(['127.0.0.1'])
})

test('the picture shows a ring when it has the keyboard, and the page passes axe in both themes at every stage', async ({
  page,
}) => {
  await open(page)
  await axeInBothThemes(page) // the start screen
  await loadButton(page).click()
  await loaded(page)
  await pause(page).click()
  await axeInBothThemes(page) // the player with its six years
  for (let i = 0; i < 20 && !(await stage(page).evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press(tabKey(page)) // WebKit on macOS reaches links and buttons with Option+Tab
  await expect(stage(page)).toBeFocused()
  const ring = await stage(page).evaluate((e) => {
    const s = getComputedStyle(e)
    return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) }
  })
  expect(ring.style).not.toBe('none')
  expect(ring.width).toBeGreaterThanOrEqual(2)
  await page.goto('/explore?lat=abc&lon=10')
  await expect(page.getByText(explore.bad)).toBeVisible()
  await axeInBothThemes(page) // the plain message
})

// Save as video: a short vertical video of the six pictures, for sharing. What a browser can record is its own (Chromium makes MP4,
// Firefox WebM), so the file is held to the type `pickVideoType` picks there, never to one format. A browser that can record
// nothing has no button, and each test below then ends on that.
const VIDEO_BUTTON = /^Save as .*video/
/** The type this browser records, found the way the page finds it: `pickVideoType` over the browser's own `isTypeSupported`. */
async function recordable(page: Page) {
  const supported: string[] = await page.evaluate(
    (types) =>
      typeof MediaRecorder === 'undefined' ? [] : types.filter((t) => MediaRecorder.isTypeSupported(t)),
    [...VIDEO_TYPES],
  )
  return pickVideoType((t) => supported.includes(t))
}
const saveVideo = (page: Page, type: string) =>
  page.getByRole('button', {
    name: type.startsWith('video/webm') ? copy.video.saveWebm : copy.video.save,
    exact: true,
  })
const cancelVideo = (page: Page) => page.getByRole('button', { name: copy.common.cancel, exact: true })
/** A line the page shows. The polite line has the same words, so it is left out: it is not there to be looked at. */
const shownLine = (page: Page, text: string | RegExp) =>
  page.locator('main p:not([role="status"])', { hasText: text })
/** How many files the page has offered for download so far. */
const downloads = (page: Page) => {
  const seen = { count: 0 }
  page.on('download', () => seen.count++)
  return seen
}

/** Loads the fixture and returns the type this browser records, or null (and then checks that there is no button to find). */
async function loadForVideo(page: Page) {
  await loadAll(page)
  const type = await recordable(page)
  if (!type) await expect(page.getByRole('button', { name: VIDEO_BUTTON })).toHaveCount(0)
  return type
}

test('Save as video makes the video, downloads it named for the place, says so, and gives the button its focus back', async ({
  page,
}) => {
  const type = await loadForVideo(page)
  if (!type) return
  const button = saveVideo(page, type)
  await expect(page.getByText(copy.video.note)).toBeVisible()
  // its own line under the strip: the width of the picture under 640 px, a button's width above
  const [b, s] = [await button.boundingBox(), await stage(page).boundingBox()]
  if (page.viewportSize()!.width < 640) expect(b!.width).toBeCloseTo(s!.width, 0)
  else expect(b!.width).toBeLessThan(s!.width)

  const download = page.waitForEvent('download')
  await button.click()
  await expect(cancelVideo(page)).toBeFocused() // the button that was pressed is gone
  await expect(shownLine(page, /^Making the video, [1-6] of 6$/)).toBeVisible()
  await expect(spoken(page)).toHaveText(copy.video.making(1, YEARS.length)) // said when it starts, not for each picture
  const file = await download
  const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm'
  expect(file.suggestedFilename()).toBe(
    `grahsaboot-${EXPLORE_PLACE.lat.toFixed(4)}-${EXPLORE_PLACE.lon.toFixed(4)}.${ext}`,
  )
  const bytes = readFileSync((await file.path())!)
  test.info().annotations.push({ type: 'video', description: `${type}, ${bytes.length} bytes` })
  expect(bytes.length).toBeGreaterThan(10_000)
  // what is inside is what the name says: an MP4 has `ftyp` at byte 4, a WebM starts with the EBML header
  if (ext === 'mp4') expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp')
  else expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3])
  await expect(spoken(page)).toHaveText(copy.video.saved)
  await expect(button).toBeFocused()
  await expect(cancelVideo(page)).toHaveCount(0)
})

test('Cancel while the video is made says it was not saved, downloads nothing and gives the button back', async ({
  page,
}) => {
  const type = await loadForVideo(page)
  if (!type) return
  const files = downloads(page)
  await saveVideo(page, type).click()
  await expect(cancelVideo(page)).toBeFocused()
  await cancelVideo(page).click()
  await expect(spoken(page)).toHaveText(copy.video.notSaved)
  await expect(saveVideo(page, type)).toBeFocused()
  await expect(cancelVideo(page)).toHaveCount(0)
  await expect(shownLine(page, copy.video.notSaved)).toHaveCount(0) // a cancel is not a problem to show
  await page.waitForTimeout(PACE_MS) // and nothing arrives afterwards
  expect(files.count).toBe(0)
})

test('a tab hidden while the video is made ends the recording with its line, spoken and shown, and gives no file', async ({
  page,
}) => {
  const type = await loadForVideo(page)
  if (!type) return
  const files = downloads(page)
  await saveVideo(page, type).click()
  await expect(cancelVideo(page)).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(spoken(page)).toHaveText(copy.video.hidden)
  await expect(shownLine(page, copy.video.hidden)).toBeVisible()
  await expect(saveVideo(page, type)).toBeFocused()
  await page.waitForTimeout(PACE_MS)
  expect(files.count).toBe(0)
})

test('a browser whose recorder fails says so, spoken and shown, keeps the button and gives no file', async ({
  page,
}) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.captureStream = () => {
      throw new Error('no capture')
    }
  })
  const type = await loadForVideo(page)
  if (!type) return
  const files = downloads(page)
  await saveVideo(page, type).click()
  await expect(spoken(page)).toHaveText(copy.video.failed)
  await expect(shownLine(page, copy.video.failed)).toBeVisible()
  await expect(saveVideo(page, type)).toBeFocused()
  expect(files.count).toBe(0)
})

test('a recorder that hands over nothing says the video could not be made, never that it was saved, and gives no file', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (typeof MediaRecorder === 'undefined') return
    // the real recorder, with nowhere to send its data: it stops having made nothing
    const Silent = class extends MediaRecorder {}
    Object.defineProperty(Silent.prototype, 'ondataavailable', { set() {} })
    window.MediaRecorder = Silent
  })
  const type = await loadForVideo(page)
  if (!type) return
  const files = downloads(page)
  await saveVideo(page, type).click()
  await expect(spoken(page)).toHaveText(copy.video.failed, { timeout: 20_000 }) // once the recording has ended
  await expect(shownLine(page, copy.video.failed)).toBeVisible()
  await expect(saveVideo(page, type)).toBeFocused()
  await expect(page.getByText(copy.video.saved)).toHaveCount(0)
  expect(files.count).toBe(0)
})

test('a person who asked for less motion still gets Save as video: the video is theirs to ask for, and the page still does not move', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const type = await loadForVideo(page)
  if (!type) return
  await expect(saveVideo(page, type)).toBeVisible()
  await expect(play(page)).toHaveCount(0) // no loop, as for them everywhere else
  await expect(pause(page)).toHaveCount(0)
})

test('a browser with no MediaRecorder gets no Save as video button and nothing breaks: the player is as it was', async ({
  page,
}) => {
  await page.addInitScript(() => {
    delete (window as { MediaRecorder?: unknown }).MediaRecorder
  })
  await loadAll(page)
  await expect(pause(page)).toBeVisible()
  await expect(page.getByRole('button', { name: VIDEO_BUTTON })).toHaveCount(0)
  await expect(page.getByText(copy.video.note)).toHaveCount(0)
  await expect(picture(page)).toBeVisible()
})

// The map behind the page is hidden on every page that is not about the map (a device that can build one still builds it), and its
// credit must be hidden with it. MapLibre's open credit box sets `visibility: visible` on itself, which used to beat the hidden
// stage's own: a white box showed through the page, on a phone right where the Save as video button scrolls past.
for (const tier of [1, 3]) {
  test(`at tier ${tier} the hidden map's credit stays hidden on the time-lapse page, and is there again where the map shows`, async ({
    page,
  }, testInfo) => {
    // The phone project draws tier 3 at 2.6 times the pixels, in software: a hosted runner is too slow for it (the satellites switch
    // test skips there too). Beside other workers a laptop took 20 s of its 60 and then timed out, with the page still the route
    // skeleton. test.slow() does not stretch the explicit waits below, so they are long themselves.
    test.skip(
      !!process.env.CI && testInfo.project.name === 'mobile' && tier === 3,
      'a hosted runner draws the phone project at tier 3 too slowly',
    )
    test.slow()
    await page.setViewportSize({ width: 390, height: 844 })
    // Pinned in storage, not in the address: the home link drops the address's tier, and a map that is not pinned is rebuilt one
    // tier lower when its frames are slow (a software renderer's are), which would swap the credit under this test.
    await page.addInitScript((t) => localStorage.setItem('gs-tier-override', String(t)), tier)
    await page.goto(`/explore?${QUERY}`)
    const credit = page.locator('.maplibregl-ctrl-attrib')
    // An engine with no WebGL2 builds no map (the page falls back to tier 0): there is no credit, and so none to see.
    if (!(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')))) {
      await expect(credit).toBeHidden()
      return
    }
    await expect(credit).toHaveCount(1, { timeout: 45_000 }) // the map is built behind the page
    await expect(credit).toBeHidden({ timeout: 45_000 })
    await page.getByRole('link', { name: copy.nav.home }).click() // the globe: the same map, shown
    await expect(credit).toBeVisible({ timeout: 45_000 })
  })
}

test('on a phone that builds the map, the Save as video button and the year cards stay readable where the hidden map’s credit used to sit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loadAll(page, '&tier=2')
  const type = await recordable(page)
  // dead centre of the screen: the white box sat at 390 to 454 px down it, and the button (or a card) read at 1.09:1 on it
  await (type ? saveVideo(page, type) : strip(page)).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await axeInBothThemes(page)
})

// The WebM label is the long one ("Save as WebM video (some apps do not play it)"). Firefox gets it; Chromium only when it is made
// to say no to MP4, as here. It does not fit one line at some widths, and then the button grows to two lines (it is never less than
// 44 px high) instead of clipping its text. The widths follow one another on one page, as when a person resizes a window or turns a
// phone: WebKit once kept the row one line high after 414 to 390 px, which a page loaded afresh at each width never shows.
const WIDTHS = [1440, 1024, 768, 700, 660, 641, 640, 639, 414, 390, 360, 320]
test('the WebM label fits its button at every width: its text stays inside it and the button is at least 44 px high', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (typeof MediaRecorder === 'undefined') return
    const supported = MediaRecorder.isTypeSupported.bind(MediaRecorder)
    MediaRecorder.isTypeSupported = (t) => !t.includes('mp4') && supported(t)
  })
  const type = await loadForVideo(page)
  if (!type) return
  expect(type).toMatch(/^video\/webm/) // the label under test
  const button = saveVideo(page, type)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    const fit = await button.evaluate((b) => {
      const box = b.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(b)
      const lines = [...range.getClientRects()]
      return {
        height: box.height,
        clipped: b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth,
        above: Math.min(...lines.map((l) => l.top - box.top)),
        below: Math.min(...lines.map((l) => box.bottom - l.bottom)),
        beside: Math.min(...lines.flatMap((l) => [l.left - box.left, box.right - l.right])),
      }
    })
    expect(fit.height, `${width}px: the button is at least 44 px high`).toBeGreaterThanOrEqual(44)
    expect(fit.clipped, `${width}px: nothing overflows the button`).toBe(false)
    expect(fit.above, `${width}px: room above the text`).toBeGreaterThanOrEqual(4)
    expect(fit.below, `${width}px: room below the text`).toBeGreaterThanOrEqual(4)
    expect(fit.beside, `${width}px: room beside the text`).toBeGreaterThanOrEqual(4)
  }
})
