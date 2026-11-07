import { expect, type Locator, type Page } from '@playwright/test'
import { copy } from '../../src/ui/copy.ts'
import { flow } from '../../src/ui/copy-flow.ts'
import { FIXTURE_DATES, fixtureItem } from '../fixtures/scene.ts'

export const CORS = { 'access-control-allow-origin': '*' }

export async function startAt(page: Page, query = 'tier=0&lat=21.1458&lon=79.0882&name=Nagpur') {
  await page.goto(`/new?${query}`)
  await expect(page.getByRole('heading', { name: flow.outline.title })).toBeVisible()
}

/**
 * The key that moves focus to the next control. WebKit on macOS, like Safari, tabs only to text fields by default: Tab skips links,
 * buttons and range inputs, and Option+Tab reaches them. Every other engine and platform tabs to all of them.
 */
export const tabKey = (page: Page): 'Alt+Tab' | 'Tab' =>
  process.platform === 'darwin' && page.context().browser()?.browserType().name() === 'webkit'
    ? 'Alt+Tab'
    : 'Tab'

/**
 * `fill` that checks the text is in the field and types it again if it is not. WebKit can leave a field empty when the fill lands in the
 * frame a lazy screen mounts (one run in about 400: the trace showed the same input, still empty, and the press after it searched for
 * nothing). Use it where the next step depends on the text, so that cause is not read as a bug of the screen.
 */
export const fillKept = (field: Locator, text: string) =>
  expect(async () => {
    await field.fill(text)
    await expect(field).toHaveValue(text, { timeout: 1_000 })
  }).toPass({ timeout: 10_000 })

async function openCoordsForm(page: Page) {
  const details = page.locator('details', { hasText: flow.outline.byCoords })
  if (!(await details.evaluate((d: HTMLDetailsElement) => d.open))) await details.locator('summary').click()
}

export async function outlineSiteByCoords(page: Page, side = 1000) {
  await openCoordsForm(page)
  await page.getByLabel(flow.outline.centre).fill('21.1458, 79.0882')
  await page.getByLabel(flow.outline.side).fill(String(side))
  await page.getByRole('button', { name: flow.outline.useSquare }).click()
}

export async function outlineRoadByCoords(page: Page) {
  await page.getByRole('radio', { name: new RegExp(flow.outline.road) }).check()
  await page.getByLabel(flow.outline.width).fill('30')
  await openCoordsForm(page)
  await page.getByLabel(flow.outline.start).fill('21.138637, 79.07698')
  await page.getByLabel(flow.outline.end).fill('21.157819, 79.095988')
  await page.getByRole('button', { name: flow.outline.useLine }).click()
}

export async function finishDatesAndOpen(page: Page, from = '2025-01-01', to = '2025-12-31') {
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel(flow.dates.from, { exact: true }).fill(from)
  await page.getByLabel(flow.dates.to, { exact: true }).fill(to)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: flow.review.open }).click()
  await expect(page).toHaveURL(/\/i\/local-[0-9a-f-]{36}$/)
}

export async function openFixtureSite(page: Page) {
  await startAt(page)
  await outlineSiteByCoords(page, 1000)
  await finishDatesAndOpen(page, '2025-01-01', '2025-12-31')
}

/** Both compared photos are on screen, so the before/after pair is chosen and loaded. */
export async function waitForPhotos(page: Page) {
  await expect(page.getByRole('img', { name: /^Before photo/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('img', { name: /^After photo/ })).toBeVisible({ timeout: 30_000 })
}

/**
 * A saved investigation has finished loading. The workbench fills in by stages: the known days first, then the whole list,
 * and the check of the date on show with its text, Details and preview. The places of the timeline, the road grid and the
 * viewer are held while the search runs, so the panels beside the photos no longer jump (see "the notes do not move" in
 * workbench.spec.ts), but a click should still wait for the last stage. So: both photos are on screen with their clear-view
 * figures (their checks are in; `photos: false` where one is meant to fail), the timeline holds all `passes` passes (the
 * fixture's, or more with `manyPasses`), the date on show has its result, and the "other passes" line is gone.
 */
export async function waitForSettled(page: Page, { passes = FIXTURE_DATES.length, photos = true } = {}) {
  if (photos) {
    await expect(page.getByRole('img', { name: /^Before photo.*% clear view/ })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByRole('img', { name: /^After photo.*% clear view/ })).toBeVisible({
      timeout: 30_000,
    })
  }
  const slider = page.getByRole('slider', { name: flow.workbench.timelineLabel })
  await expect(slider).toHaveAttribute('max', String(passes - 1), { timeout: 30_000 })
  await expect(slider).not.toHaveAttribute('aria-valuetext', new RegExp(`, ${copy.common.loading}$`), {
    timeout: 30_000,
  })
  await expect(page.getByText(flow.workbench.searchingMore)).toHaveCount(0)
}

export async function openFixtureRoad(page: Page) {
  await startAt(page)
  await outlineRoadByCoords(page)
  await finishDatesAndOpen(page, '2025-01-01', '2025-12-31')
}

/**
 * The fixture's search answers with `extra` more clear passes from 11 Jan on: copies of 10 Jan whose files are served under
 * their own dates, so every date has its own URL. Like the fixture server, a search gets the copies its window holds: one day,
 * that day's copy alone. `log` lists each picture request in the order it arrives. With `hold`, each copy's first check
 * request waits in `held` until `open()`, so the sweep stalls and the other dates stay queued.
 */
export async function manyPasses(page: Page, extra: number, hold = false) {
  const log: Array<{ date: string; file: 'TCI' | 'SCL' }> = []
  const held: Array<() => void> = []
  const seen = new Set<string>()
  const last = `2025-01-${10 + extra}`
  await page.route('**/stac/search', async (route) => {
    const body = await (await route.fetch()).json()
    const [from = '', to = ''] = ((route.request().postDataJSON()?.datetime as string) ?? '').split('/')
    for (let i = 0; i < extra; i++) {
      const date = `2025-01-${String(11 + i).padStart(2, '0')}`
      if (`${date}T05:30:00Z` >= from && `${date}T05:30:00Z` <= to)
        body.features.push(fixtureItem(new URL(route.request().url()).origin, { ...FIXTURE_DATES[0]!, date }))
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/geo+json' },
      json: body,
    })
  })
  await page.route(/\/cog\/2025-\d\d-\d\d\/(TCI|SCL)\.tif$/, async (route) => {
    const url = route.request().url()
    const m = /\/cog\/(2025-\d\d-\d\d)\/(TCI|SCL)\.tif$/.exec(url)!
    const date = m[1]!
    const file = m[2] as 'TCI' | 'SCL'
    log.push({ date, file })
    if (date <= '2025-01-10' || date > last) return route.continue()
    if (hold && file === 'SCL' && !seen.has(date)) {
      seen.add(date)
      await new Promise<void>((release) => held.push(release))
    }
    await route.fulfill({ response: await route.fetch({ url: url.replace(date, '2025-01-10') }) })
  })
  return {
    log,
    held,
    open: () => {
      hold = false
      for (const release of held) release()
    },
    dates: [
      '2025-01-10',
      ...Array.from({ length: extra }, (_, i) => `2025-01-${String(11 + i).padStart(2, '0')}`),
      '2025-03-05',
      '2025-06-15',
      '2025-12-20',
    ],
  }
}

/** The id of the newer processing version of the 10 Jan capture that `newerVersion` adds beside the fixture's own `_0_`. */
export const NEWER_10_JAN = 'S2B_44QKJ_20250110_1_L2A'

/**
 * The fixture's search also answers with a newer processing version of the 10 Jan capture: the same satellite, tile and day, a
 * later baseline, the same files. A plain search now opens it, so only a saved investigation that verified the fixture's own
 * version can keep that one. Like the fixture server, a search gets it only when its window holds the day.
 */
export async function newerVersion(page: Page) {
  await page.route('**/stac/search', async (route) => {
    const body = await (await route.fetch()).json()
    const [from = '', to = ''] = ((route.request().postDataJSON()?.datetime as string) ?? '').split('/')
    const day = FIXTURE_DATES[0]!
    if (`${day.date}T05:30:00Z` >= from && `${day.date}T05:30:00Z` <= to) {
      const item = fixtureItem(new URL(route.request().url()).origin, day)
      body.features.push({
        ...item,
        id: NEWER_10_JAN,
        properties: { ...item.properties, 's2:processing_baseline': '05.12' },
      })
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/geo+json' },
      json: body,
    })
  })
}

/** The claim's region with its disclosure open (it starts closed until there is a claim): its fields are only there to type in once open. */
export async function openClaim(page: Page) {
  const claim = page.getByRole('region', { name: flow.claim.title })
  const details = claim.locator('details')
  if (!(await details.evaluate((d: HTMLDetailsElement) => d.open))) await claim.locator('summary').click()
  await expect(details).toHaveJSProperty('open', true)
  return claim
}

/** The investigation this page's own IndexedDB holds. */
export const readStored = (page: Page, id: string) =>
  page.evaluate(async (key) => {
    const db = await new Promise<IDBDatabase>((res) => {
      const r = indexedDB.open('gs-investigations')
      r.onsuccess = () => res(r.result)
    })
    return await new Promise<Record<string, unknown>>((res) => {
      const g = db.transaction('investigations').objectStore('investigations').get(key)
      g.onsuccess = () => res(g.result)
    })
  }, id)

/** Merges `patch` into the investigation this page's own IndexedDB holds. */
export const editStored = (page: Page, id: string, patch: Record<string, unknown>) =>
  page.evaluate(
    async ([key, changes]) => {
      const db = await new Promise<IDBDatabase>((res) => {
        const r = indexedDB.open('gs-investigations')
        r.onsuccess = () => res(r.result)
      })
      const tx = db.transaction('investigations', 'readwrite')
      const st = tx.objectStore('investigations')
      const inv = await new Promise<Record<string, unknown>>((res) => {
        const g = st.get(key)
        g.onsuccess = () => res(g.result)
      })
      st.put({ ...inv, ...changes }, key)
      await new Promise((res) => (tx.oncomplete = res))
    },
    [id, patch] as [string, Record<string, unknown>],
  )

/** Opens a fixture investigation, then leaves it for the globe: a live workbench would write its default pick over an edit. */
export async function openThenEdit(
  page: Page,
  patch: Record<string, unknown>,
  open: (page: Page) => Promise<void> = openFixtureSite,
) {
  await open(page)
  const id = page.url().split('/i/')[1]!
  await page.goto('/?tier=0')
  await editStored(page, id, patch)
  return id
}
