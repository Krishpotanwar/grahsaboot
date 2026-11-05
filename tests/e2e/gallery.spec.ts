import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { EXAMPLES } from '../../src/data/examples.ts'
import { GALLERY } from '../../src/data/gallery.ts'
import { copy } from '../../src/ui/copy.ts'
import { explore } from '../../src/ui/copy-explore.ts'
import { flow } from '../../src/ui/copy-flow.ts'
import { tabKey } from './helpers.ts'

// The gallery of the home page (src/ui/GalleryPanel.tsx): real places, two dated pictures each, shown at once from files of the site, with
// no request to the catalogue. It sits in its own band under the first screen, so the page's existing layout is the one the globe tests hold.

const SIZE = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const
const ids = Object.keys(GALLERY)

const panel = (page: Page) => page.getByRole('region', { name: explore.gallery.title })
const cards = (page: Page) => panel(page).getByRole('article')
/** The card whose link opens this worked example. */
const byId = (page: Page, id: string) =>
  cards(page).filter({ has: page.locator(`a[href="/new?example=${id}"]`) })
const runLive = (page: Page, id: string) =>
  byId(page, id).getByRole('link', { name: explore.gallery.runLive })

// What this page's own IndexedDB holds: opening a worked example must write the investigation, with the pair the pictures show.
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const open = indexedDB.open('gs-investigations')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const all = open.result.transaction('investigations').objectStore('investigations').getAll()
          all.onsuccess = () => resolve(all.result)
          all.onerror = () => reject(all.error)
        }
      }),
  )

/**
 * A day as the page writes it, built in the page by the engine that shows it: WebKit writes "4 Sep 2020" where Node, Chromium and Firefox write
 * "4 Sept 2020" (each engine's own month names), so a text built in Node fails there for the one September date of the gallery. The options are
 * those of `fmtDate` (src/lib/format.ts); every test below compares the result with what the page shows, so a change of the app's options fails.
 */
const written = (page: Page, ymd: string) =>
  page.evaluate(
    (d) =>
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${d}T00:00:00Z`)),
    ymd,
  )

/** A gate: what is held at it is answered once `open()` is called. */
function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

test('the gallery is on the home page at once: 14 cards in the order of the data, and no request to the catalogue', async ({
  page,
}) => {
  const searches: string[] = []
  page.on('request', (r) => /\/stac\/|earth-search|planetarycomputer/.test(r.url()) && searches.push(r.url()))
  await page.goto('/?tier=0')
  await expect(page.getByRole('heading', { level: 2, name: explore.gallery.title })).toBeVisible()
  await expect(cards(page)).toHaveCount(14)
  await expect(panel(page).getByRole('heading', { level: 3 })).toHaveText(ids.map((id) => EXAMPLES[id]!.name))
  await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0) // tier 0: no map, and the gallery does not need one
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.app.promise)
  await page.waitForTimeout(800)
  expect(searches).toEqual([])
})

test('the panel and its frames list are a file of their own: no other script of the home page holds a picture name', async ({
  page,
}) => {
  const scripts = new Set<string>()
  page.on('request', (r) => /\/assets\/[^/]+\.js$/.test(r.url()) && scripts.add(r.url()))
  await page.goto('/?tier=0')
  await expect(cards(page)).toHaveCount(14)
  const frame = GALLERY[ids[0]!]!.frames[0]!.file
  const holders: string[] = []
  for (const url of scripts)
    if ((await (await page.request.get(url)).text()).includes(frame)) holders.push(url)
  expect(scripts.size).toBeGreaterThan(2) // the entry, the screen, the panel: not a vacuous scan
  expect(holders).toHaveLength(1)
  expect(holders[0]).toMatch(/\/assets\/GalleryPanel-[\w-]+\.js$/)
})

test('every card shows its two dated pictures with alt text and their own size, the look-for sentence, the credit and the link', async ({
  page,
}) => {
  await page.goto('/?tier=0')
  await expect(cards(page)).toHaveCount(14)
  for (const [id, c] of Object.entries(GALLERY)) {
    const card = byId(page, id)
    const name = EXAMPLES[id]!.name
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(name)
    await expect(card.getByText(c.lookFor, { exact: true })).toBeVisible()
    const years = c.frames.map((f) => Number(f.date.slice(0, 4)))
    await expect(card.getByText(copy.attribution.sentinelYears(years), { exact: true })).toBeVisible()
    await expect(card.locator('img')).toHaveCount(c.frames.length)
    for (const [i, f] of c.frames.entries()) {
      const img = card.locator('img').nth(i)
      const day = await written(page, f.date)
      await expect(img).toHaveAttribute('alt', explore.pictureLabel(name, day))
      await expect(img).toHaveAttribute('src', `/gallery/${f.file}`)
      await expect(img).toHaveAttribute('width', String(f.width))
      await expect(img).toHaveAttribute('height', String(f.height))
      await expect(img).toHaveAttribute('loading', 'lazy')
      await expect(card.getByText(day, { exact: true })).toBeVisible()
    }
    await expect(runLive(page, id)).toHaveAttribute('href', `/new?example=${id}`)
    await expect(runLive(page, id)).toHaveAccessibleName(explore.gallery.runLiveFor(name))
  }
})

test('only the quiet places carry the label, and they say what the report says of a pair with no changed patch', async ({
  page,
}) => {
  await page.goto('/?tier=0')
  await expect(cards(page)).toHaveCount(14)
  await expect(panel(page).getByText(explore.gallery.quiet, { exact: true })).toHaveCount(2)
  await expect(panel(page).getByText(explore.gallery.quietNote, { exact: true })).toHaveCount(2)
  for (const [id, c] of Object.entries(GALLERY)) {
    const quiet = c.expect === 'empty'
    await expect(byId(page, id).getByText(explore.gallery.quiet, { exact: true })).toHaveCount(quiet ? 1 : 0)
    await expect(byId(page, id).getByText(explore.gallery.quietNote, { exact: true })).toHaveCount(
      quiet ? 1 : 0,
    )
  }
  // The gallery's own line, not the time-lapse's ("not saved, hashed or put in a report"), which is false of these files.
  await expect(panel(page).getByText(explore.gallery.notEvidence, { exact: true })).toBeVisible()
  await expect(panel(page).getByText(explore.notEvidence)).toHaveCount(0)
})

test('a picture that fails to load shows its alt text in its place, and the rest of the card still shows', async ({
  page,
}) => {
  const id = 'chamoli-flood-2021'
  const [gone, kept] = GALLERY[id]!.frames
  const name = EXAMPLES[id]!.name
  await page.route(`**/gallery/${gone!.file}`, (route) =>
    route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }),
  )
  await page.goto('/?tier=0')
  const card = byId(page, id)
  await card.scrollIntoViewIfNeeded()
  const lost = explore.pictureLabel(name, await written(page, gone!.date))
  await expect(card.getByText(lost, { exact: true })).toBeVisible()
  await expect(card.locator('img')).toHaveCount(1) // the failed one is text now
  await expect(card.locator('img')).toHaveAttribute(
    'alt',
    explore.pictureLabel(name, await written(page, kept!.date)),
  )
  await expect
    .poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0)
  await expect(card.getByText(GALLERY[id]!.lookFor, { exact: true })).toBeVisible()
  await expect(runLive(page, id)).toBeVisible()
})

test('Run it live opens the worked example, and the workbench opens on the pair the pictures show', async ({
  page,
}) => {
  const id = 'chamoli-flood-2021'
  const e = EXAMPLES[id]!
  await page.goto('/?tier=0')
  await runLive(page, id).click()
  await expect(page).toHaveURL(new RegExp(`/new\\?example=${id}$`))
  await expect(page.getByRole('heading', { name: flow.review.title })).toBeVisible()
  await expect(page.getByLabel(flow.review.name)).toHaveValue(e.name)
  await page.getByRole('button', { name: flow.review.open }).click()
  await expect(page).toHaveURL(/\/i\/local-[0-9a-f-]{36}$/)
  expect(await stored(page)).toMatchObject([
    { name: e.name, dateFrom: e.dateFrom, dateTo: e.dateTo, before: e.before, after: e.after },
  ])
})

test('nothing moves: not the first screen when the gallery arrives, not a card when its pictures arrive', async ({
  page,
}) => {
  const chunk = gate()
  const pictures = gate()
  await page.route('**/assets/GalleryPanel-*.js', async (route) => {
    await chunk.opened
    await route.continue().catch(() => {})
  })
  await page.route('**/gallery/**/*.webp', async (route) => {
    await pictures.opened
    await route.continue().catch(() => {})
  })
  await page.setViewportSize(SIZE.desktop)
  await page.goto('/?tier=0')
  // The column has its final height once the satellites panel has filled in.
  await expect(
    page.getByRole('region', { name: copy.sats.title }).getByRole('rowheader').first(),
  ).toBeVisible()
  await expect(panel(page)).toHaveCount(0) // the premise: the gallery is not there yet
  const firstScreen = () =>
    page.evaluate(() =>
      ['h1', 'main a[href="/new"]', 'main [role="switch"]', 'main section[aria-labelledby]'].map((s) => {
        const r = document.querySelector(s)!.getBoundingClientRect()
        return [s, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
      }),
    )
  const before = await firstScreen()
  expect(before.length).toBeGreaterThan(3)
  chunk.open()
  await expect(cards(page)).toHaveCount(14)
  expect(await firstScreen()).toEqual(before)

  // Every picture is still held: each card has its room already.
  const layout = () =>
    page.evaluate(() => ({
      page: document.documentElement.scrollHeight,
      tops: [...document.querySelectorAll('main section[aria-labelledby] article')].map((a) =>
        Math.round(a.getBoundingClientRect().top + scrollY),
      ),
    }))
  const held = await layout()
  expect(held.tops).toHaveLength(14)
  const card = byId(page, ids[0]!)
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('img').first()).toBeVisible()
  expect(
    await card
      .locator('img')
      .first()
      .evaluate((img: HTMLImageElement) => img.complete),
  ).toBe(false)
  pictures.open()
  await expect
    .poll(() =>
      card.locator('img').evaluateAll((all) => all.every((i: any) => i.complete && i.naturalWidth > 0)),
    )
    .toBe(true)
  expect(await layout()).toEqual(held)
})

// Narrow and tablet widths: the cards go from one column to two at 768 px, and neither may push the page sideways.
for (const width of [320, 768]) {
  test(`the band keeps inside the screen: nothing scrolls sideways (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/?tier=0')
    await expect(cards(page)).toHaveCount(14)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const outside = await page.evaluate(
      () =>
        [...document.querySelectorAll('main section[aria-labelledby] article')].filter((a) => {
          const r = a.getBoundingClientRect()
          return r.left < 0 || r.right > innerWidth
        }).length,
    )
    expect(outside).toBe(0)
  })
}

for (const [name, size] of Object.entries(SIZE)) {
  test(`the gallery passes axe in both themes (${name})`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/?tier=0')
    await expect(cards(page)).toHaveCount(14)
    for (let i = 0; i < 2; i++) {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
      expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
      await page.getByRole('button', { name: copy.nav.themeToggle }).click()
    }
  })
}

test('the link is reached with Tab, shows a focus ring, is 44 px, and a person who asked for less motion gets no transition', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize(SIZE.desktop)
  await page.goto('/?tier=0')
  const link = runLive(page, ids[0]!)
  await expect(link).toBeVisible()
  for (let i = 0; i < 80 && !(await link.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press(tabKey(page))
  await expect(link).toBeFocused()
  await expect(link).toHaveCSS('outline-style', 'solid')
  await expect(link).toHaveCSS('outline-width', '2px')
  expect(parseFloat(await link.evaluate((el) => getComputedStyle(el).transitionDuration))).toBeLessThan(0.001)
  const box = (await link.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
})
