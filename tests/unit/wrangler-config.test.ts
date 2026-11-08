import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { config } from '../../src/config.ts'

// wrangler.jsonc is JSON with comments and trailing commas: drop both (never inside a string), then parse.
const keepStrings = (_match: string, str?: string) => str ?? ''
const wrangler = JSON.parse(
  readFileSync('wrangler.jsonc', 'utf8')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/.*|\/\*[\s\S]*?\*\//g, keepStrings)
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, keepStrings),
)

// worker/index.test.ts proves what the Worker does with a request; these are the settings that decide which requests reach it.
describe('wrangler.jsonc', () => {
  it('serves the own domain and its www twin as Custom Domains (the Worker moves www to the own domain)', () => {
    const host = new URL(config.siteOrigin).hostname
    expect(wrangler.routes).toEqual([
      { pattern: host, custom_domain: true },
      { pattern: `www.${host}`, custom_domain: true },
    ])
  })
  it('keeps the old workers.dev address on: wrangler turns it off once routes exist, and the Worker moves it', () => {
    expect(wrangler.workers_dev).toBe(true)
  })
  it('runs the Worker first for every path but the fingerprinted files: the old address can move, the assets and the gallery pictures cost no Worker request', () => {
    expect(wrangler.assets.run_worker_first).toEqual(['/*', '!/assets/*', '!/gallery/*'])
  })
  it('has the assets answer a name that is not there with a 404: a deleted hashed file is never the page under its year-long header (the Worker gives the app its page)', () => {
    expect(wrangler.assets.not_found_handling).toBe('none')
  })
})
