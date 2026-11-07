import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { copy } from '../../src/ui/copy.ts'
import { CORS, fillKept } from './helpers.ts'

// WCAG 2.4.3: the pressed result or fix button unmounts, so a mouse or keyboard user gets focus back in the input. A touch screen does not: focusing a text field there reopens the on-screen keyboard over the map.
const checkFocusAfterPick = (page: Page, isMobile: boolean) =>
  isMobile
    ? expect(page.getByLabel(copy.search.label)).not.toBeFocused()
    : expect(page.getByLabel(copy.search.label)).toBeFocused()

test('search Nagpur, pick it, and start an investigation there', async ({ page, isMobile }) => {
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('Nagpur')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.getByRole('button', { name: 'Nagpur, Maharashtra, India' }).click()
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toHaveAttribute(
    'href',
    '/new?lat=21.145800&lon=79.088200&name=Nagpur',
  )
  await checkFocusAfterPick(page, isMobile)
})

test('swapped Indian coordinates get a hint, a one-tap fix and a use-as-typed escape', async ({
  page,
  isMobile,
}) => {
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('79.0882, 21.1458')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect(page.getByText(copy.search.swapped(79.0882, 21.1458))).toBeVisible()
  await page.getByRole('button', { name: copy.search.useSwapped }).click()
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toHaveAttribute(
    'href',
    `/new?lat=21.145800&lon=79.088200&name=${encodeURIComponent(copy.search.coordsResult(21.1458, 79.0882))}`,
  )
  await checkFocusAfterPick(page, isMobile)
  // A real Arctic point must stay usable: the same input, taken exactly as typed.
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.getByRole('button', { name: copy.search.useAsTyped }).click()
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toHaveAttribute(
    'href',
    `/new?lat=79.088200&lon=21.145800&name=${encodeURIComponent(copy.search.coordsResult(79.0882, 21.1458))}`,
  )
})

// WCAG 2.4.3: a disabled button would drop focus to <body>; the busy Search button stays focusable, and a second press does nothing.
test('the Search button keeps keyboard focus while a search runs', async ({ page }) => {
  let calls = 0
  await page.route('**/nominatim/search*', async (route) => {
    calls++
    await new Promise((r) => setTimeout(r, 700))
    await route.continue()
  })
  await page.goto('/?tier=0')
  await fillKept(page.getByLabel(copy.search.label), 'Nagpur')
  const search = page.getByRole('button', { name: copy.search.submit })
  await search.focus()
  await page.keyboard.press('Enter')
  await expect(search).toHaveAttribute('aria-disabled', 'true')
  await expect(search).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Nagpur, Maharashtra, India' })).toBeVisible()
  expect(calls).toBe(1)
})

test('unknown places say so plainly', async ({ page }) => {
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('Zzzxq')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect(page.getByText(copy.search.none)).toBeVisible()
})

// A search that fails must say so and give the box back; one that never answers must not keep it for ever.
const NOMINATIM = '**/nominatim/search*'

test('a place search that Nominatim refuses says so, and the Search button works again', async ({ page }) => {
  // The 503 carries the CORS header a real answer has: the page sees a refusal, not a blocked request.
  await page.route(NOMINATIM, (route) => route.fulfill({ status: 503, headers: CORS, body: 'unavailable' }))
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('Nagpur')
  const search = page.getByRole('button', { name: copy.search.submit })
  await search.click()
  await expect(page.getByText(copy.search.failed)).toBeVisible()
  await expect(search).toHaveAttribute('aria-disabled', 'false')
})

test('a place search that never answers ends in the failed line after 10 s and frees the Search button', async ({
  page,
}) => {
  await page.clock.install()
  let asked = 0
  await page.route(NOMINATIM, () => void asked++) // accepted, never answered
  await page.goto('/?tier=0')
  await fillKept(page.getByLabel(copy.search.label), 'Nagpur')
  const search = page.getByRole('button', { name: copy.search.submit })
  await search.click()
  await expect(search).toHaveAttribute('aria-disabled', 'true')
  await page.clock.fastForward(7_000)
  await expect(page.getByText(copy.search.failed)).toHaveCount(0) // not before the limit
  await expect(search).toHaveAttribute('aria-disabled', 'true')
  await page.clock.fastForward(4_000)
  await expect(page.getByText(copy.search.failed)).toBeVisible()
  await expect(search).toHaveAttribute('aria-disabled', 'false')
  expect(asked).toBe(1)
})

test('pasted coordinates still work while a place search is pending', async ({ page }) => {
  await page.route(NOMINATIM, () => {}) // accepted, never answered
  await page.goto('/?tier=0')
  const input = page.getByLabel(copy.search.label)
  const search = page.getByRole('button', { name: copy.search.submit })
  await fillKept(input, 'Nagpur')
  await search.click()
  await expect(search).toHaveAttribute('aria-disabled', 'true')
  await input.fill('21.1458, 79.0882')
  // Forced: Playwright waits for an aria-disabled button to be enabled, and a finger can press the grey button at once.
  await search.click({ force: true })
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toHaveAttribute(
    'href',
    `/new?lat=21.145800&lon=79.088200&name=${encodeURIComponent(copy.search.coordsResult(21.1458, 79.0882))}`,
  )
  await expect(search).toHaveAttribute('aria-disabled', 'false')
})

test('a search still pending when coordinates are picked is ended there and does not answer afterwards', async ({
  page,
}) => {
  await page.clock.install()
  await page.route(NOMINATIM, () => {}) // accepted, never answered
  await page.goto('/?tier=0')
  const input = page.getByLabel(copy.search.label)
  const search = page.getByRole('button', { name: copy.search.submit })
  await fillKept(input, 'Nagpur')
  await search.click()
  await expect(search).toHaveAttribute('aria-disabled', 'true')
  const ended = page.waitForEvent('requestfailed', {
    predicate: (r) => r.url().includes('/nominatim/search'),
    timeout: 5_000,
  })
  await input.fill('21.1458, 79.0882')
  await search.click({ force: true })
  await ended // the pick ended the request itself, it was not left to the time limit
  await expect(page.getByRole('link', { name: copy.nav.startHere })).toHaveAttribute(
    'href',
    `/new?lat=21.145800&lon=79.088200&name=${encodeURIComponent(copy.search.coordsResult(21.1458, 79.0882))}`,
  )
  await page.clock.fastForward(11_000) // past the 10 s limit, which the ended search must not report
  await page.waitForTimeout(300) // the failed line would show within a frame of the limit
  await expect(page.getByText(copy.search.failed)).toHaveCount(0)
  await expect(search).toHaveAttribute('aria-disabled', 'false')
})

test('selecting a place flies the globe there', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?tier=2')
  test.skip(
    !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))),
    'no WebGL2',
  )
  await page.waitForFunction(() => (window as any).__gs?.map?.isStyleLoaded())
  await page.getByLabel(copy.search.label).fill('21.1458, 79.0882')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.waitForFunction(() => Math.abs((window as any).__gs.map.getCenter().lng - 79.0882) < 0.01)
})

// Pins a real failure: the globe's auto-rotation called setCenter every frame, which cancelled the fly-to on the next one.
test('a fly-to is not cancelled by the globe auto-rotation', async ({ page }) => {
  await page.goto('/?tier=2')
  test.skip(
    !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))),
    'no WebGL2',
  )
  await page.waitForFunction(() => (window as any).__gs?.map?.isStyleLoaded())
  const lng = () => page.evaluate(() => (window as any).__gs.map.getCenter().lng as number)
  const start = await lng()
  await expect.poll(lng, { timeout: 15_000 }).not.toBe(start) // it is rotating
  await page.getByLabel(copy.search.label).fill('Nagpur')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await page.getByRole('button', { name: 'Nagpur, Maharashtra, India' }).click()
  await page.waitForFunction(() => {
    const m = (window as any).__gs.map
    return Math.abs(m.getCenter().lng - 79.0882) < 0.1 && m.getZoom() > 8
  })
})

test('the search panel passes axe in both themes, with results showing', async ({ page }) => {
  await page.goto('/?tier=0')
  await page.getByLabel(copy.search.label).fill('Nagpur')
  await page.getByRole('button', { name: copy.search.submit }).click()
  await expect(page.getByRole('button', { name: 'Nagpur, Maharashtra, India' })).toBeVisible()
  for (let i = 0; i < 2; i++) {
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
    await page.getByRole('button', { name: copy.nav.themeToggle }).click()
  }
})
