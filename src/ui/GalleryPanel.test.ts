// GalleryPanel rendered to a string (no DOM): what each card says and links to, and that a bad entry is left out instead of breaking the home page.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../data/examples.ts'
import { GALLERY } from '../data/gallery.ts'
import { fmtDate } from '../lib/format.ts'
import { copy } from './copy.ts'
import { explore } from './copy-explore.ts'
import { GalleryPanel, galleryCards } from './GalleryPanel.tsx'

const ids = Object.keys(GALLERY)
const navi = GALLERY['navi-mumbai-airport']!
const html = (cases?: typeof GALLERY) => renderToString(createElement(GalleryPanel, { cases }))
/** Every opening tag of one element, so the one that matters can be read by its own attributes. */
const tags = (markup: string, name: string) => markup.match(new RegExp(`<${name}\\b[^>]*>`, 'g')) ?? []
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;')

describe('galleryCards', () => {
  it('makes a card for every case, in the gallery order, named from the worked example of the same id', () => {
    const cards = galleryCards()
    expect(cards.map((c) => c.id)).toEqual(ids)
    expect(cards).toHaveLength(14)
    for (const c of cards) expect(c.name, c.id).toBe(EXAMPLES[c.id]!.name)
  })

  it('leaves out a case that is not a worked example, and a name that only exists on Object.prototype', () => {
    const cases = { ghost: navi, constructor: navi, 'navi-mumbai-airport': navi }
    expect(galleryCards(cases).map((c) => c.id)).toEqual(['navi-mumbai-airport'])
    expect(galleryCards({ ghost: navi })).toEqual([])
  })

  it('puts the date and the place in the alt text of every picture', () => {
    for (const card of galleryCards())
      GALLERY[card.id]!.frames.forEach((f, i) => {
        const { alt } = card.pictures[i]!
        expect(alt, `${card.id} ${f.date}`).toContain(fmtDate(f.date))
        expect(alt, `${card.id} ${f.date}`).toContain(EXAMPLES[card.id]!.name)
      })
    expect(galleryCards()[0]!.pictures.map((p) => p.alt)).toEqual([
      'Satellite picture of Navi Mumbai airport site, 22 Feb 2018',
      'Satellite picture of Navi Mumbai airport site, 12 Dec 2025',
    ])
  })

  it('takes the size of each picture from the frames list, not a fixed square', () => {
    for (const card of galleryCards()) {
      const frames = GALLERY[card.id]!.frames
      expect(
        card.pictures.map((p) => [p.width, p.height]),
        card.id,
      ).toEqual(frames.map((f) => [f.width, f.height]))
      expect(
        card.pictures.map((p) => p.src),
        card.id,
      ).toEqual(frames.map((f) => `/gallery/${f.file}`))
    }
    // the sizes differ from case to case (364 to 382 px), so a fixed 400 would be wrong for most of them
    expect(new Set(galleryCards().map((c) => c.pictures[0]!.width)).size).toBeGreaterThan(1)
  })

  it('captions each picture with its day, and credits each year shown once', () => {
    const [first] = galleryCards()
    expect(first!.pictures.map((p) => p.date)).toEqual(['22 Feb 2018', '12 Dec 2025'])
    expect(first!.credit).toBe('Contains modified Copernicus Sentinel data 2018, 2025')
    // two pictures of one year are one credit
    const same = { ...navi, frames: [navi.frames[0]!, { ...navi.frames[1]!, date: '2018-12-12' }] }
    expect(galleryCards({ 'navi-mumbai-airport': same })[0]!.credit).toBe(
      copy.attribution.sentinelYears([2018]),
    )
  })

  it('marks as quiet exactly the cases whose rule found nothing', () => {
    const quiet = galleryCards().filter((c) => c.quiet)
    expect(quiet.map((c) => c.id)).toEqual(ids.filter((id) => GALLERY[id]!.expect === 'empty'))
    expect(quiet).toHaveLength(2)
  })
})

describe('GalleryPanel', () => {
  const markup = html()
  const articles = markup.split('<article').slice(1)

  it('is one region named by its heading, with a heading for each card under it', () => {
    expect(markup).toMatch(/^<section aria-labelledby="([^"]+)"/)
    const labelled = /^<section aria-labelledby="([^"]+)"/.exec(markup)![1]!
    expect(markup).toContain(`<h2 id="${labelled}"`)
    expect(markup).toContain(explore.gallery.title)
    expect(tags(markup, 'h2')).toHaveLength(1)
    expect(tags(markup, 'h3')).toHaveLength(14)
    expect(markup).not.toContain('<h1')
  })

  it('shows 14 cards, each with the name, its look-for sentence, its credit and a link that opens the worked example', () => {
    expect(articles).toHaveLength(14)
    ids.forEach((id, i) => {
      const card = articles[i]!
      expect(card, id).toContain(escaped(EXAMPLES[id]!.name))
      expect(card, id).toContain(escaped(GALLERY[id]!.lookFor))
      expect(card, id).toContain(
        copy.attribution.sentinelYears(GALLERY[id]!.frames.map((f) => Number(f.date.slice(0, 4)))),
      )
      const links = tags(card, 'a')
      expect(links, id).toHaveLength(1)
      expect(attr(links[0]!, 'href'), id).toBe(`/new?example=${id}`)
      expect(card, id).toContain(`>${explore.gallery.runLive}<`)
      expect(attr(links[0]!, 'aria-label'), id).toBe(explore.gallery.runLiveFor(EXAMPLES[id]!.name))
    })
  })

  it('loads every picture lazily and states its own width and height, so the page keeps the room', () => {
    const imgs = tags(markup, 'img')
    expect(imgs).toHaveLength(ids.reduce((n, id) => n + GALLERY[id]!.frames.length, 0))
    const frames = ids.flatMap((id) => GALLERY[id]!.frames)
    imgs.forEach((img, i) => {
      expect(attr(img, 'loading'), img).toBe('lazy')
      expect(attr(img, 'src'), img).toBe(`/gallery/${frames[i]!.file}`)
      expect([attr(img, 'width'), attr(img, 'height')], img).toEqual([
        String(frames[i]!.width),
        String(frames[i]!.height),
      ])
      expect(attr(img, 'alt'), img).toContain(fmtDate(frames[i]!.date))
    })
  })

  it("says the report's sentence on the quiet places and on no other card, and labels only them", () => {
    expect(markup.split(explore.gallery.quiet)).toHaveLength(3) // two cards
    expect(markup.split(explore.gallery.quietNote)).toHaveLength(3)
    ids.forEach((id, i) => {
      const quiet = GALLERY[id]!.expect === 'empty'
      expect(articles[i]!.includes(explore.gallery.quiet), id).toBe(quiet)
      expect(articles[i]!.includes(explore.gallery.quietNote), id).toBe(quiet)
    })
  })

  it("says that the pictures are for looking, not evidence, in the gallery's own line and not the time-lapse's", () => {
    expect(markup).toContain(explore.gallery.notEvidence)
    // "not saved, hashed or put in a report" is true of the time-lapse's pictures and false of these files
    expect(markup).not.toContain(explore.notEvidence)
  })

  it('survives a bad entry: the card is left out and the rest still show', () => {
    const withGhost = html({ ghost: navi, ...GALLERY })
    expect(withGhost.split('<article')).toHaveLength(15)
    expect(withGhost).not.toContain('example=ghost')
    expect(html({ ghost: navi })).toBe('') // nothing left to show: no empty panel with a title
  })
})
