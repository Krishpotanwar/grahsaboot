import { memo, useId, useState } from 'react'
import { EXAMPLES } from '../data/examples.ts'
import { GALLERY, type GalleryCase } from '../data/gallery.ts'
import { fmtDate } from '../lib/format.ts'
import { Link } from '../lib/router.tsx'
import { copy } from './copy.ts'
import { explore } from './copy-explore.ts'

export interface GalleryPicture {
  src: string
  /** The file's own size: the markup states it, so the page holds the room before the file arrives. */
  width: number
  height: number
  alt: string
  /** The day as the page writes it, "22 Feb 2018". */
  date: string
}

/** One card of the gallery with every word and number its markup needs: the panel only lays it out. */
export interface GalleryCard {
  id: string
  name: string
  /** A place where the change rule, run on its two pictures, found nothing to report. */
  quiet: boolean
  lookFor: string
  credit: string
  pictures: GalleryPicture[]
}

/** The cards of `cases` in their order. A case that is not a worked example is left out: the home page never throws over one bad entry. */
export function galleryCards(cases: Record<string, GalleryCase> = GALLERY): GalleryCard[] {
  return Object.entries(cases).flatMap(([id, c]) => {
    // Own keys only: an id such as "constructor" is not an example.
    const example = Object.hasOwn(EXAMPLES, id) ? EXAMPLES[id] : undefined
    if (!example) return []
    return [
      {
        id,
        name: example.name,
        quiet: c.expect === 'empty',
        lookFor: c.lookFor,
        credit: copy.attribution.sentinelYears(c.frames.map((f) => Number(f.date.slice(0, 4)))),
        pictures: c.frames.map((f) => ({
          src: `/gallery/${f.file}`,
          width: f.width,
          height: f.height,
          alt: explore.pictureLabel(example.name, fmtDate(f.date)),
          date: fmtDate(f.date),
        })),
      },
    ]
  })
}

/** A picture of a card. A file that fails to load is shown as its alt text, in a box of the same shape, so nothing moves. */
function Picture({ src, width, height, alt }: GalleryPicture) {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <p
      style={{ aspectRatio: `${width} / ${height}` }}
      className="flex items-center justify-center bg-line p-2 text-center text-xs text-fg-2"
    >
      {alt}
    </p>
  ) : (
    <img
      src={src}
      width={width}
      height={height}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-auto w-full bg-line"
    />
  )
}

function Card({ card }: { card: GalleryCard }) {
  return (
    <article className="flex h-full flex-col gap-3 border border-line bg-panel p-4">
      {card.quiet && (
        <p className="font-mono text-xs uppercase tracking-[0.06em] text-fg-2">{explore.gallery.quiet}</p>
      )}
      <h3 className="text-[1.0625rem] font-semibold leading-snug tracking-[-0.01em]">{card.name}</h3>
      <div className="grid grid-cols-2 gap-2">
        {card.pictures.map((p) => (
          <figure key={p.src} className="flex flex-col gap-1.5">
            <Picture {...p} />
            <figcaption className="text-xs leading-[1.45] text-fg-2">{p.date}</figcaption>
          </figure>
        ))}
      </div>
      <p className="text-sm leading-[1.45]">{card.lookFor}</p>
      {card.quiet && <p className="text-sm leading-[1.45] text-fg-2">{explore.gallery.quietNote}</p>}
      <p className="text-xs leading-[1.45] text-fg-2">{card.credit}</p>
      <Link
        to={`/new?example=${card.id}`}
        aria-label={explore.gallery.runLiveFor(card.name)}
        className="mt-auto inline-flex h-11 select-none items-center self-start rounded-[6px] border border-control px-4 font-medium text-fg transition-transform duration-100 hover:bg-line active:scale-[0.98]"
      >
        {explore.gallery.runLive}
      </Link>
    </article>
  )
}

/**
 * The gallery of the home screen: its own band under the first screen, not a part of the text column. The column keeps its place (its
 * text is centred in it on a large screen) however late this arrives, and the existing items of the screen keep theirs. It reads files of the
 * site and asks the catalogue for nothing, so it opens at once and needs no map. The screen renders again every second (the satellite
 * tick) and this takes no props there, so `memo` lets it skip all 14 cards each time.
 */
export const GalleryPanel = memo(function GalleryPanel({
  cases = GALLERY,
}: {
  cases?: Record<string, GalleryCase>
}) {
  const id = useId()
  const cards = galleryCards(cases)
  if (cards.length === 0) return null
  return (
    <section
      aria-labelledby={id}
      className="no-print pointer-events-auto relative z-10 border-t border-line bg-bg px-4 py-10 lg:px-6"
    >
      <div className="mx-auto flex max-w-[1200px] flex-col gap-6">
        <div className="flex max-w-[65ch] flex-col gap-2">
          <h2 id={id} className="text-2xl font-semibold tracking-[-0.02em]">
            {explore.gallery.title}
          </h2>
          <p className="text-fg-2">{explore.gallery.intro}</p>
          <p className="text-sm text-fg-2">{explore.gallery.notEvidence}</p>
        </div>
        <ul role="list" className="grid gap-4 md:grid-cols-2">
          {cards.map((card) => (
            <li key={card.id}>
              <Card card={card} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
})
