/**
 * Vite config for the page that fixes the drafted changed areas (dev/outlines.html), and for nothing else: `npm run outlines`, then
 * open http://localhost:5173/ (it goes to /dev/outlines.html). Its middleware is the only writer of `status: "fixed"`; the work is
 * in dev/outlinesFile.ts. The folder is tests/fixtures/aef-calibration, or the one OUTLINES_DIR names (a temporary copy for a check).
 * Never part of the product build: vite.config.ts and src/ do not know it, and `vite build` never reaches dev/.
 */
import type { IncomingMessage } from 'node:http'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { DEFAULT_DIR, handle, MAX_BODY } from './outlinesFile.ts'

const dir = resolve(process.env.OUTLINES_DIR ?? DEFAULT_DIR)

/** The body of a request, up to a little over the limit: what comes after is dropped, and saveCase answers 413 for the rest. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = []
    let kept = 0
    req.on('data', (chunk: Buffer) => {
      if (kept > MAX_BODY) return
      chunks.push(chunk)
      kept += chunk.length
    })
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')))
    req.on('error', fail)
  })
}

const outlinesApi = (): Plugin => ({
  name: 'outlines-api',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = req.url ?? '/'
      if (url === '/') {
        res.statusCode = 302
        res.setHeader('location', '/dev/outlines.html')
        res.end()
        return
      }
      if (!url.startsWith('/api/outlines')) return next()
      let status = 500
      let body = JSON.stringify({ error: 'The server could not do that.' })
      try {
        const method = req.method ?? 'GET'
        const out = await handle(
          {
            method,
            url,
            origin: req.headers.origin,
            host: req.headers.host,
            body: method === 'PUT' ? await readBody(req) : '',
          },
          dir,
        )
        ;({ status, body } = out)
      } catch (e) {
        server.config.logger.error(`outlines: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (status >= 500) server.config.logger.error(`outlines: ${status} ${body}`)
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(body)
    })
  },
})

export default defineConfig({
  // A page of its own: no fallback to the app's index.html, and the app's modules are never scanned or pre-bundled for it.
  appType: 'mpa',
  optimizeDeps: { entries: ['dev/outlines.html'] },
  // Its own cache folder, so this server never rewrites what `npm run dev` pre-bundled.
  cacheDir: 'node_modules/.vite-outlines',
  plugins: [outlinesApi()],
})
