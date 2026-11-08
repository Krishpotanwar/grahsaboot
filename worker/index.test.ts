import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { config } from '../src/config.ts'
import worker from './index.ts'

const SATS = JSON.parse(
  readFileSync(new URL('../tests/fixtures/tle.json', import.meta.url), 'utf8'),
) as unknown[]
const ASSETS = { fetch: vi.fn(async () => new Response('<!doctype html>')) }
const ctx = { waitUntil: vi.fn() }

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('worker entry', () => {
  it('serves /api/tle with a receiver-free fetch and caches.default', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      default: {
        match: async (r: Request) => store.get(r.url)?.clone(),
        put: async (r: Request, res: Response) => void store.set(r.url, res.clone()),
      },
    })
    // workerd throws "Illegal invocation" if fetch is called as obj.fetch() (any receiver but the global).
    vi.stubGlobal('fetch', function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
      return Promise.resolve(new Response(JSON.stringify(SATS)))
    })
    const res = await worker.fetch(new Request('https://app.example/api/tle'), { ASSETS }, ctx)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(store.size).toBe(1)
  })
  it('falls back to the bundled snapshot when CelesTrak is down and nothing is cached', async () => {
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } })
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
    const snap = { fetch: vi.fn(async () => new Response(JSON.stringify(SATS))) }
    const res = await worker.fetch(new Request('https://down.example/api/tle'), { ASSETS: snap }, ctx)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-gs-stale')).toBe('1')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff') // the snapshot answer too
    expect(await res.json()).toEqual(SATS)
  })
  it('answers from the snapshot after 0.8 s when the refresh is slow, and lets the refresh finish in the background', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } })
    vi.stubGlobal('fetch', () => new Promise(() => {})) // CelesTrak never answers
    const snap = { fetch: vi.fn(async () => new Response(JSON.stringify(SATS))) }
    const pending = worker.fetch(new Request('https://slow.example/api/tle'), { ASSETS: snap }, ctx)
    await vi.advanceTimersByTimeAsync(799)
    expect(snap.fetch).not.toHaveBeenCalled() // still inside the deadline
    await vi.advanceTimersByTimeAsync(2)
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.headers.get('x-gs-stale')).toBe('1')
    expect(await res.json()).toEqual(SATS)
    expect(ctx.waitUntil).toHaveBeenCalledOnce()
  })
  it('does not hand a fast answer to waitUntil', async () => {
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(SATS)))
    const res = await worker.fetch(new Request('https://fast.example/api/tle'), { ASSETS }, ctx)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-gs-stale')).toBeNull()
    expect(ctx.waitUntil).not.toHaveBeenCalled()
  })
  it('answers unknown /api paths with a JSON 404, not the app shell', async () => {
    for (const path of ['/api/anything', '/api/', '/api/tle/x']) {
      const res = await worker.fetch(new Request(`https://app.example${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(404)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await res.json()).toEqual({ error: 'NOT_FOUND' })
    }
    expect(ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('allows only GET and HEAD on /api/tle', async () => {
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } })
    const up = vi.fn(async () => new Response(JSON.stringify(SATS)))
    vi.stubGlobal('fetch', up)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await worker.fetch(new Request('https://app.example/api/tle', { method }), { ASSETS }, ctx)
      expect(res.status, method).toBe(405)
      expect(res.headers.get('allow')).toBe('GET, HEAD')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await res.json()).toEqual({ error: 'METHOD_NOT_ALLOWED' })
    }
    expect(up).not.toHaveBeenCalled()
    for (const method of ['GET', 'HEAD']) {
      const res = await worker.fetch(new Request('https://app.example/api/tle', { method }), { ASSETS }, ctx)
      expect(res.status, method).toBe(200)
    }
  })
  it('hands every other path to the assets binding', async () => {
    const res = await worker.fetch(new Request('https://app.example/new'), { ASSETS }, ctx)
    expect(await res.text()).toBe('<!doctype html>')
    expect(ASSETS.fetch).toHaveBeenCalledOnce()
  })
})

// wrangler.jsonc has the assets answer a name that is not there with a 404 ("none"): a deleted hashed file under /assets/ or /gallery/
// is then a real 404 and never the page under the year-long header those folders carry. Those two folders do not come through this
// Worker. The addresses of the app are no files, so this Worker gives them the page, as single-page mode did.
describe('an address that is no file', () => {
  const PAGE = '<!doctype html><title>GrahSaboot</title>'
  const assets = () => ({
    fetch: vi.fn(async (req: Request) =>
      new URL(req.url).pathname === '/'
        ? new Response(PAGE, { headers: { 'content-type': 'text/html' } })
        : new Response(null, { status: 404 }),
    ),
  })

  it('gets the page of the app, for GET and HEAD, whatever the address', async () => {
    const paths = ['/new', '/privacy', '/explore?lat=18.99&lon=73.06', '/i/anything', '/nothing', '/a/b/c']
    for (const method of ['GET', 'HEAD']) {
      for (const path of paths) {
        const a = assets()
        const res = await worker.fetch(
          new Request(`https://app.example${path}`, { method }),
          { ASSETS: a },
          ctx,
        )
        expect(res.status, `${method} ${path}`).toBe(200)
        expect(res.headers.get('content-type'), `${method} ${path}`).toBe('text/html')
        if (method === 'GET') expect(await res.text(), path).toBe(PAGE)
        // the page is asked for as a request of its own with the person's own method and headers, after the address itself
        const [first, second] = a.fetch.mock.calls.map(([r]) => r)
        expect(new URL(first!.url).pathname + new URL(first!.url).search, path).toBe(path)
        expect([second!.url, second!.method], path).toEqual(['https://app.example/', method])
      }
    }
  })

  it('keeps the headers of the person who asked, the conditional ones too', async () => {
    const a = assets()
    await worker.fetch(
      new Request('https://app.example/new', { headers: { 'if-none-match': '"abc"', accept: 'text/html' } }),
      { ASSETS: a },
      ctx,
    )
    const second = a.fetch.mock.calls[1]![0]
    expect([second.headers.get('if-none-match'), second.headers.get('accept')]).toEqual([
      '"abc"',
      'text/html',
    ])
  })

  it('is left alone when it is a file: its answer, whatever it is, is the answer', async () => {
    for (const status of [200, 304, 206, 500]) {
      const a = { fetch: vi.fn(async () => new Response(null, { status })) }
      const res = await worker.fetch(new Request('https://app.example/og.png'), { ASSETS: a }, ctx)
      expect(res.status).toBe(status)
      expect(a.fetch).toHaveBeenCalledOnce()
    }
  })

  it('stays a 404 for a method that is not GET or HEAD: no page is made of a POST', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const a = assets()
      const res = await worker.fetch(
        new Request('https://app.example/nothing', { method }),
        { ASSETS: a },
        ctx,
      )
      expect(res.status, method).toBe(404)
      expect(a.fetch, method).toHaveBeenCalledOnce()
    }
  })

  it('does not reach the page for the old address, which moves first, nor for /api/', async () => {
    const a = assets()
    const moved = await worker.fetch(new Request(`${OLD}/new`), { ASSETS: a }, ctx)
    expect(moved.status).toBe(301)
    const api = await worker.fetch(new Request('https://app.example/api/nothing'), { ASSETS: a }, ctx)
    expect(api.status).toBe(404)
    expect(a.fetch).not.toHaveBeenCalled()
  })
})

const OLD = 'https://grahsaboot.grahsaboot.workers.dev'
// Shared by both moves: each must hold on every kind of path, /api/tle included.
const PATHS = [
  '/',
  '/explore?lat=18.99135&lon=73.06575&name=Navi%20Mumbai%20airport',
  '/api/tle',
  '/api/tle?x=1',
  '/i/anything',
  '/robots.txt',
]

describe('the old workers.dev address', () => {
  it('answers every path, /api/tle included, with a permanent move to the same path and query on the own domain', async () => {
    for (const path of PATHS) {
      const res = await worker.fetch(new Request(`${OLD}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(res.headers.get('location'), path).toBe(`${config.siteOrigin}${path}`)
    }
    expect(ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('cannot be steered to another host by a hostile path', async () => {
    for (const path of [
      '//evil.example/x',
      '/\\evil.example',
      '/%5Cevil.example',
      '/@evil.example/x',
      '/?next=https://evil.example',
    ]) {
      const res = await worker.fetch(new Request(`${OLD}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(new URL(res.headers.get('location')!).origin, path).toBe(config.siteOrigin)
    }
  })
  it('moves to another host, or it would loop', () => {
    expect(new URL(config.siteOrigin).hostname).not.toBe(new URL(OLD).hostname)
  })
  it('leaves the own domain served as before', async () => {
    const page = await worker.fetch(new Request(`${config.siteOrigin}/explore`), { ASSETS }, ctx)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('<!doctype html>')
    const api = await worker.fetch(new Request(`${config.siteOrigin}/api/nothing`), { ASSETS }, ctx)
    expect(api.status).toBe(404)
    expect(await api.json()).toEqual({ error: 'NOT_FOUND' })
  })
})

// www.grahsaboot.in is a second Custom Domain of this Worker (wrangler.jsonc), so it reaches this code: it only ever moves a visitor to the
// own domain, so the site has one address. One step from plain http too: a www link typed without https must not stop on a second move.
describe('the www address', () => {
  const WWW = `www.${new URL(config.siteOrigin).hostname}`

  it('answers every path, /api/tle included, with a permanent move to the same path and query on the own domain', async () => {
    for (const path of PATHS) {
      const res = await worker.fetch(new Request(`https://${WWW}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(res.headers.get('location'), path).toBe(`${config.siteOrigin}${path}`)
    }
    expect(ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('moves plain http in one step, straight to https on the own domain', async () => {
    for (const path of PATHS) {
      const res = await worker.fetch(new Request(`http://${WWW}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(res.headers.get('location'), path).toBe(`${config.siteOrigin}${path}`)
    }
    expect(ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('cannot be steered to another host by a hostile path', async () => {
    for (const path of [
      '//evil.example/x',
      '/\\evil.example',
      '/%5Cevil.example',
      '/@evil.example/x',
      '/?next=https://evil.example',
    ]) {
      const res = await worker.fetch(new Request(`https://${WWW}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(new URL(res.headers.get('location')!).origin, path).toBe(config.siteOrigin)
    }
  })
  it('leaves the own domain itself served, not moved (a move here would loop)', async () => {
    const res = await worker.fetch(new Request(`${config.siteOrigin}/explore`), { ASSETS }, ctx)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<!doctype html>')
  })
  it('moves no host that only looks like it', async () => {
    for (const host of [`${WWW}.example`, `x${WWW}`, `www.${WWW}`]) {
      const res = await worker.fetch(new Request(`https://${host}/`), { ASSETS }, ctx)
      expect(res.status, host).toBe(200)
    }
  })
})

// The own domain can be reached over plain http (a link or a typed address, the zone's "Always Use HTTPS" may be off). The app
// cannot save anything there: crypto.randomUUID and crypto.subtle exist only on https pages. So the Worker moves it, on every path.
describe('plain http on the own domain', () => {
  const HOST = new URL(config.siteOrigin).hostname

  it('answers every path, /api/tle included, with a permanent move to https, same path and query', async () => {
    for (const path of PATHS) {
      const res = await worker.fetch(new Request(`http://${HOST}${path}`), { ASSETS }, ctx)
      expect(res.status, path).toBe(301)
      expect(res.headers.get('location'), path).toBe(`https://${HOST}${path}`)
    }
    expect(ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('serves https as before (a move here would loop)', async () => {
    const res = await worker.fetch(new Request(`https://${HOST}/`), { ASSETS }, ctx)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<!doctype html>')
  })
  it('moves no other host: wrangler dev on http://localhost keeps working', async () => {
    const res = await worker.fetch(new Request('http://localhost:8787/'), { ASSETS }, ctx)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<!doctype html>')
  })
})
