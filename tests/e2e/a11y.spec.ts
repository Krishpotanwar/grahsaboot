import { expect, test, type Page } from '@playwright/test'
import { LOAD_MB } from '../../src/explore/cost.ts'
import { copy } from '../../src/ui/copy.ts'
import { explore } from '../../src/ui/copy-explore.ts'
import { flow } from '../../src/ui/copy-flow.ts'
import {
  openFixtureRoad,
  openFixtureSite,
  startAt,
  tabKey,
  waitForPhotos,
  waitForSettled,
} from './helpers.ts'

// What axe cannot see (the axe sweeps of every screen live beside the screens' own specs: shell, new-outline, new-create,
// search, workbench, timeline, workbench-map, report): where the keyboard starts, how a person who asked for less motion is
// treated, and whether every control can be pressed with a thumb.

const skipLink = (page: Page) => page.getByRole('link', { name: copy.common.skip })

/** On a freshly loaded page the first Tab press lands on the skip link: the way past the header to the content. */
async function firstTabIsSkipLink(page: Page) {
  await expect(page.locator('main')).toBeVisible()
  await page.keyboard.press(tabKey(page))
  await expect(skipLink(page)).toBeFocused()
}

test('the first Tab stop is the skip link on every screen, and it leads to the content', async ({ page }) => {
  await page.goto('/?tier=0')
  await firstTabIsSkipLink(page)
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()

  for (const path of ['/limits?tier=0', '/privacy?tier=0', '/nowhere?tier=0']) {
    await page.goto(path)
    await firstTabIsSkipLink(page)
  }

  await startAt(page)
  await page.reload()
  await firstTabIsSkipLink(page)

  await openFixtureSite(page)
  await waitForPhotos(page)
  const workbench = page.url()
  await page.reload()
  await firstTabIsSkipLink(page)

  await page.goto(`${workbench.split('?')[0]}/report?tier=0`)
  await expect(page.frameLocator(`iframe[title="${flow.report.title}"]`).locator('h1')).toBeVisible({
    timeout: 30_000,
  })
  await page.reload()
  await firstTabIsSkipLink(page)
})

test('a person who asked for less motion gets no transitions, and the swipe handle jumps to its notch', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1280, height: 900 })
  await openFixtureSite(page)
  await waitForPhotos(page)
  // The stylesheet's rule: every transition and animation is cut to nothing.
  const durations = await page
    .locator('button, a[href]')
    .evaluateAll((els) => els.map((e) => getComputedStyle(e).transitionDuration))
  expect(durations.length).toBeGreaterThan(5)
  for (const d of durations) expect(d.split(',').every((x) => parseFloat(x) < 0.001)).toBe(true)
  // Nothing keeps moving: every animation the page started has ended (a pulse would run for ever without the rule).
  const swipe = page.getByRole('slider', { name: flow.workbench.swipeLabel })
  await swipe.focus()
  await page.keyboard.press('ArrowRight')
  await expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length))
    .toBe(0)
})

/**
 * Every control a thumb has to press is 44 by 44 CSS px, counting the label it sits in and the area a small button's ::after
 * adds. Exempt, and why: the skip link (visually hidden until focused, then large), the native range of the timeline (a
 * 1 px screen-reader and keyboard control: the pointer's target is the barcode, a 44 px row, and focus draws a ring on it).
 */
async function offenders(page: Page) {
  return page.evaluate(() => {
    const out: string[] = []
    const sel = 'button, a[href], input, select, textarea, summary, [role=slider]'
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden') continue
      if (el.matches('a[href="#main"], a.sr-only, [class*="sr-only"]')) continue
      let w = r.width
      let h = r.height
      const label = el.closest('label')
      if (label) {
        const lr = label.getBoundingClientRect()
        w = Math.max(w, lr.width)
        h = Math.max(h, lr.height)
      }
      const after = getComputedStyle(el, '::after')
      if (after.position === 'absolute' && after.content !== 'none' && after.left.startsWith('-')) {
        w = r.width + Math.abs(parseFloat(after.left)) + Math.abs(parseFloat(after.right) || 0)
        h = r.height + Math.abs(parseFloat(after.top)) + Math.abs(parseFloat(after.bottom) || 0)
      }
      // a link inside a sentence is exempt (WCAG 2.5.8 inline exception)
      const inline = el.tagName === 'A' && el.closest('p, li') && getComputedStyle(el).display === 'inline'
      if (inline) continue
      if (w < 43.5 || h < 43.5)
        out.push(
          `${el.tagName.toLowerCase()} ${Math.round(w)}x${Math.round(h)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`,
        )
    }
    return out
  })
}

for (const [name, size] of [
  ['desktop', { width: 1280, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`every control on the home page, the workbench and the report is 44 px or more (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size)
    await page.goto('/?tier=0')
    expect(await offenders(page), 'home page').toEqual([])
    await page.goto('/limits?tier=0')
    expect(await offenders(page), 'limits page').toEqual([])

    await openFixtureRoad(page)
    await waitForSettled(page)
    // the timeline's native range is 1 px on purpose (see above): nothing else may be small
    const small = (await offenders(page)).filter((o) => !o.includes('Satellite pass'))
    expect(small, 'road workbench').toEqual([])

    await page.getByRole('link', { name: flow.workbench.report }).click()
    await expect(page.frameLocator(`iframe[title="${flow.report.title}"]`).locator('h1')).toBeVisible({
      timeout: 30_000,
    })
    expect(await offenders(page), 'report screen').toEqual([])
  })
}

// The time-lapse page: the start screen, then the player with its buttons, slider and links, on both sizes of screen.
for (const [name, size] of [
  ['desktop', { width: 1280, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`every control on the time-lapse page is 44 px or more, before and after the load (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size)
    await page.goto('/explore?lat=21.148&lon=79.0863&name=Test%20square&now=2032-03-10&tier=0') // no shared map, as in the other 44 px checks: a hidden map's own controls are not this page's
    await expect(page.getByRole('button', { name: explore.load(LOAD_MB) })).toBeVisible()
    expect(await offenders(page), 'start screen').toEqual([])
    await page.getByRole('button', { name: explore.load(LOAD_MB) }).click()
    await expect(page.locator('main p[role="status"]')).toHaveText(explore.loaded(6, 6), { timeout: 30_000 })
    await page.getByRole('button', { name: explore.pause, exact: true }).click()
    expect(await offenders(page), 'player').toEqual([])
  })
}

// WCAG 2.2 SC 2.4.11 (Focus Not Obscured), which axe does not test: a key that moves focus must land where it can be seen. The map is the
// last thing in the Tab order and is fixed behind the page, so on the home page its controls were reached with the page scrolled to its end,
// under the gallery and the footer: every stop of the map was hidden.
const hasWebgl2 = (page: Page) => page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))

interface Stop {
  name: string
  where: 'map' | 'gallery' | 'footer' | 'page'
  onScreen: boolean
  /** What is over the middle of the focused element, or null when nothing is. */
  coveredBy: string | null
}

/** Every stop of the Tab order of the page as it stands, from the first Tab until the first stop comes round again. */
async function tabStops(page: Page, max = 90): Promise<Stop[]> {
  const stops: Stop[] = []
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(tabKey(page))
    const stop = await page.evaluate((): Stop | 'left' | 'round' => {
      const w = window as unknown as { __firstStop?: Element }
      const el = document.activeElement
      if (!el || el === document.body || el === document.documentElement) return 'left'
      if (!w.__firstStop) w.__firstStop = el
      else if (el === w.__firstStop) return 'round'
      const r = el.getBoundingClientRect()
      const x = Math.min(Math.max(r.x + r.width / 2, 0), innerWidth - 1)
      const y = Math.min(Math.max(r.y + r.height / 2, 0), innerHeight - 1)
      const top = document.elementFromPoint(x, y)
      const map = el.closest('.maplibregl-map')
      const where = map ? 'map' : el.closest('article') ? 'gallery' : el.closest('footer') ? 'footer' : 'page'
      // Something of the same map (a satellite marker over the canvas, a control) is no cover; the control itself and its icon are not either.
      const covered = !!top && top !== el && !el.contains(top) && !(map && map.contains(top))
      return {
        name: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40),
        where,
        onScreen:
          r.width > 0 &&
          r.height > 0 &&
          r.bottom > 0 &&
          r.top < innerHeight &&
          r.right > 0 &&
          r.left < innerWidth,
        coveredBy: covered
          ? `${top.tagName.toLowerCase()}${top.closest('article') ? ' in a gallery card' : top.closest('footer') ? ' in the footer' : ''}`
          : null,
      }
    })
    if (stop === 'left' || stop === 'round') break
    stops.push(stop)
  }
  return stops
}

for (const [name, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`no keyboard stop of the home page is hidden, the map's included (${name})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile && name === 'desktop', 'a 1440 px wide emulated phone would need a ~9 MP canvas')
    test.slow() // a map drawn in software, beside other workers
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize(size)
    await page.goto('/?tier=2')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible()
    await expect(
      page.getByRole('region', { name: copy.sats.title }).getByRole('rowheader').first(),
    ).toBeVisible()
    await expect(page.locator('article')).toHaveCount(14) // the lazy gallery, before the walk reaches it
    const stops = await tabStops(page)
    // Not a vacuous walk: the controls of the page, the gallery's links, the footer's and the map's own stops are all in it.
    for (const [where, least] of [
      ['page', 6],
      ['gallery', 14],
      ['footer', 2],
      ['map', 4],
    ] as const)
      expect(stops.filter((s) => s.where === where).length, `stops in the ${where}`).toBeGreaterThanOrEqual(
        least,
      )
    const hidden = stops.filter((s) => !s.onScreen || s.coveredBy)
    expect(hidden, `stops that cannot be seen: ${JSON.stringify(hidden)}`).toEqual([])
  })
}

// The outline step of a new investigation puts the map behind the page too (layout 'side'): same walk, same rule.
for (const [name, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`no keyboard stop of the outline step is hidden, the map's included (${name})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile && name === 'desktop', 'a 1440 px wide emulated phone would need a ~9 MP canvas')
    test.slow() // a map drawn in software, beside other workers
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize(size)
    await startAt(page, 'tier=2&lat=21.1458&lon=79.0882')
    test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
    await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible()
    const stops = await tabStops(page)
    expect(stops.filter((s) => s.where === 'map').length, 'stops in the map').toBeGreaterThanOrEqual(4)
    const hidden = stops.filter((s) => !s.onScreen || s.coveredBy)
    expect(hidden, `stops that cannot be seen: ${JSON.stringify(hidden)}`).toEqual([])
  })
}

// Only a key brings the page back to the map: a click on one of its controls, with the page scrolled a little, leaves the page where it is.
test('a click on the map keeps the page where it is', async ({ page, browserName, isMobile }) => {
  test.slow() // a map drawn in software, beside other workers
  // The phone project draws a 1440 px wide map at 2.6 times the pixels (the other 1440 px tests skip it): it gets the phone's own width.
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  await page.goto('/?tier=2')
  test.skip(!(await hasWebgl2(page)), 'no WebGL2 in this engine')
  const zoomIn = page.locator('.maplibregl-ctrl-zoom-in')
  await expect(zoomIn).toBeVisible()
  await expect(
    page.getByRole('region', { name: copy.sats.title }).getByRole('rowheader').first(),
  ).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 40))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(40)
  await zoomIn.click()
  // Chromium gives a clicked button focus (the focus event the page could have answered); macOS Firefox and Safari do not.
  if (browserName === 'chromium') await expect(zoomIn).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(40)
})
