import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { config } from '../../src/config.ts'

const html = readFileSync('index.html', 'utf8')
const meta = (k: string) => new RegExp(`<meta (?:property|name)="${k}" content="([^"]+)"`).exec(html)?.[1]

describe('link previews and crawl files', () => {
  it('has the preview tags, with an absolute image on the site origin', () => {
    expect(meta('og:title')).toBe('GrahSaboot · Satellite proof for any place')
    expect(meta('og:description')).toBe('Compare dated Sentinel-2 satellite photos of any site or road. Free.')
    expect(meta('og:type')).toBe('website')
    expect(meta('og:image')).toBe(`${config.siteOrigin}/og.png`)
    expect(meta('og:image:width')).toBe('1280')
    expect(meta('og:image:height')).toBe('640')
    expect(meta('twitter:card')).toBe('summary_large_image')
  })
  it('has no fixed canonical or og:url, which would point every route at the home page', () => {
    expect(html).not.toMatch(/rel="canonical"|property="og:url"/)
  })
  it('lets crawlers in, keeps them out of private and developer pages, and names the sitemap', () => {
    expect(readFileSync('public/robots.txt', 'utf8')).toBe(
      `User-agent: *\nAllow: /\nDisallow: /i/\nDisallow: /dev/\nDisallow: /api/\nSitemap: ${config.siteOrigin}/sitemap.xml\n`,
    )
  })
  it('lists exactly the public pages', () => {
    const locs = [...readFileSync('public/sitemap.xml', 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    expect(locs).toEqual(['/', '/limits', '/privacy'].map((p) => `${config.siteOrigin}${p}`))
  })
  it('ships the 1280 x 640 PNG preview', () => {
    const b = readFileSync('public/og.png')
    expect(b.subarray(1, 4).toString()).toBe('PNG')
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([1280, 640])
  })
})
