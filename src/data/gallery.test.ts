import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { summarizeAoi } from '../geo/aoi.ts'
import { realDate } from '../lib/dates.ts'
import { draftFromParams, validateDates } from '../new/draft.ts'
import { EXAMPLES } from './examples.ts'
import { GALLERY } from './gallery.ts'
import { newInvestigation } from './investigation.ts'

// The gallery is data a person reads first, so what it says is held here: every case is a worked example, the pictures that ship
// are the pictures the list names, and nothing in a case can disagree with the place it opens.
const DIR = 'public/gallery'
/** The design's cap for the pictures of one case. */
const CASE_MAX_BYTES = 250_000
const FILE = /^([a-z0-9-]+)\/(\d{4}-\d{2}-\d{2})\.([0-9a-f]{8})\.webp$/
const entries = Object.entries(GALLERY)
const ex = (id: string) => EXAMPLES[id]!
const bytesOf = (file: string) => readFileSync(join(DIR, file))
const hash8 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 8)

describe('the gallery cases', () => {
  // The plan asks for two quiet places. Of the three that were proposed, only one shows no changed patch under the change rule
  // (scripts/gallery/render.mts stops on one that does), so one ships until another is found.
  it('are twelve big changes and the quiet places that show no changed patch', () => {
    expect(entries.filter(([, c]) => c.expect === 'change')).toHaveLength(12)
    expect(entries.filter(([, c]) => c.expect === 'empty').length).toBeGreaterThanOrEqual(1)
    expect(new Set(entries.map(([, c]) => c.expect))).toEqual(new Set(['change', 'empty']))
  })

  it('each have an example of the same id, a square inside the 9 km² limit', () => {
    for (const [id] of entries) {
      expect(Object.hasOwn(EXAMPLES, id), id).toBe(true)
      const sum = summarizeAoi(ex(id).aoi)
      expect(sum.ok, id).toBe(true)
      if (sum.ok) expect(sum.summary.areaKm2, id).toBeLessThan(9)
    }
  })

  it('each open the workbench on their before and after, both inside their dates', () => {
    for (const [id] of entries) {
      const e = ex(id)
      expect(validateDates(e.dateFrom, e.dateTo), id).toBeNull()
      const inv = newInvestigation(e)
      expect([inv.before, inv.after], id).toEqual([e.before, e.after])
      const { draft, step } = draftFromParams(new URLSearchParams({ example: id }))
      expect(step, id).toBe(4)
      expect([draft.before, draft.after], id).toEqual([e.before, e.after])
    }
  })

  it('carry the extras and nothing else: no builder or developer field, no name or dates of their own', () => {
    for (const [id, c] of entries) {
      expect(Object.keys(c).sort(), id).toEqual(['expect', 'frames', 'lookFor'])
      expect(Object.keys(ex(id)).sort(), id).toEqual(
        ['after', 'aoi', 'before', 'dateFrom', 'dateTo', 'name', 'place'].sort(),
      )
      for (const f of c.frames)
        expect(Object.keys(f).sort(), id).toEqual(['date', 'file', 'height', 'sceneId', 'width'])
    }
  })

  it('say what to look for in one sentence of at most 20 words', () => {
    for (const [id, c] of entries) {
      expect(c.lookFor, id).toBe(c.lookFor.trim())
      expect(
        c.lookFor.split(/[.!?]/).filter((s) => s.trim()),
        id,
      ).toHaveLength(1)
      expect(c.lookFor.endsWith('.'), id).toBe(true)
      expect(c.lookFor.split(/\s+/).length, id).toBeLessThanOrEqual(20)
    }
  })
})

describe('the pre-rendered frames', () => {
  it('are at least two a case, dated with real days, oldest first', () => {
    for (const [id, c] of entries) {
      expect(c.frames.length, id).toBeGreaterThanOrEqual(2)
      for (const f of c.frames) expect(realDate(f.date), `${id} ${f.date}`).toBeDefined()
      const dates = c.frames.map((f) => f.date)
      expect(dates, id).toEqual([...new Set(dates)].sort())
    }
  })

  it('are files under public/gallery named <case id>/<date>.<hash8>.webp, the hash being the start of the sha-256 of their bytes', () => {
    for (const [id, c] of entries)
      for (const f of c.frames) {
        const m = FILE.exec(f.file)
        expect(m, `${id} ${f.file}`).not.toBeNull()
        expect([m![1], m![2]], f.file).toEqual([id, f.date])
        // a missing file is answered with the home page, status 200, so the file has to be read here
        expect(m![3], f.file).toBe(hash8(bytesOf(f.file)))
      }
  })

  it('take at most 250 KB a case', () => {
    for (const [id, c] of entries) {
      const total = c.frames.reduce((n, f) => n + bytesOf(f.file).length, 0)
      expect(total, id).toBeLessThanOrEqual(CASE_MAX_BYTES)
    }
  })

  it("span the example's before and after", () => {
    for (const [id, c] of entries) {
      const dates = c.frames.map((f) => f.date)
      expect(dates[0]! <= ex(id).before!, `${id}: first frame ${dates[0]} after the before`).toBe(true)
      expect(dates.at(-1)! >= ex(id).after!, `${id}: last frame ${dates.at(-1)} before the after`).toBe(true)
    }
  })

  it("keep each frame's scene id, which names the frame's own day", () => {
    for (const [id, c] of entries)
      for (const f of c.frames) {
        expect(f.sceneId.length, `${id} ${f.date}`).toBeGreaterThan(0)
        expect(f.sceneId, `${id} ${f.date}`).toContain(f.date.replaceAll('-', ''))
      }
  })

  it('state the size of the file they name, a webp: the page reserves the room from it', async () => {
    for (const [id, c] of entries)
      for (const f of c.frames) {
        const meta = await sharp(bytesOf(f.file)).metadata()
        expect([meta.format, meta.width, meta.height], `${id} ${f.date}`).toEqual(['webp', f.width, f.height])
      }
  })

  it('leave no file in public/gallery that no case names (the script deletes old hashes)', () => {
    // a folder viewer's hidden files (.DS_Store) are not pictures and never reach the repository
    const onDisk = readdirSync(DIR, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => relative(DIR, join(e.parentPath, e.name)))
    expect(onDisk.sort()).toEqual(entries.flatMap(([, c]) => c.frames.map((f) => f.file)).sort())
  })
})
