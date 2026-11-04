import { useEffect, useId, useRef, useState } from 'react'
import { placeLabel } from '../map/camera.ts'
import type { Place } from '../search/nominatim.ts'
import type { LatestPhoto } from '../sats/lastPhoto.ts'
import type { PassSummary, SatPosition } from '../sats/useSatellites.ts'
import { copy } from './copy.ts'

/** The newest catalogue picture over the place: undefined while the search runs, null when there is none, 'failed' for no line at all. */
type Latest = LatestPhoto | null | 'failed' | undefined

// en-IN: the UI is English only, and Indian viewers see "IST" as in the approved mockup (other zones print GMT±n or UTC).
const fmt = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})

// Same locale as above: "6 Oct".
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' })

export function SatellitesPanel({
  sats,
  status,
  staleEpoch = null,
  place,
  passes,
  onHot,
}: {
  sats: SatPosition[]
  status: 'loading' | 'ready' | 'unavailable'
  /** Epoch (ms) of the newest orbit when it is too old to call live; shown as "Orbits from 6 Oct" instead of LIVE. */
  staleEpoch?: number | null
  place: Place | null
  passes(target: [number, number]): Promise<PassSummary[]>
  /** Told which satellite looks at the place first (NORAD id), or null; the globe draws that track in accent. */
  onHot?(norad: number | null): void
}) {
  const id = useId()
  const box = useRef<HTMLElement>(null)
  // A short window caps the panel's height (GlobeScreen) and it then scrolls inside: for as long as it does, it is a stop for the keyboard
  // (as the report's scrolling tables are). 1 px of slack: the two heights are rounded on their own.
  const [scrolls, setScrolls] = useState(false)
  useEffect(() => {
    const el = box.current!
    const watch = new ResizeObserver(() => setScrolls(el.scrollHeight - el.clientHeight > 1))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const [next, setNext] = useState<PassSummary[] | null>(null)
  useEffect(() => {
    setNext(null)
    if (!place || status !== 'ready') return
    let live = true
    passes([place.lon, place.lat]).then((p) => {
      if (live) setNext(p)
    })
    return () => {
      live = false
    }
  }, [place, status, passes])

  const [latest, setLatest] = useState<Latest>(undefined)
  useEffect(() => {
    setLatest(undefined)
    if (!place) return
    const ac = new AbortController()
    const show = (v: Latest) => {
      if (!ac.signal.aborted) setLatest(v)
    }
    // import(): the search shares a chunk with proj4, and only a picked place needs it. Needs no orbits, so it ignores `status`.
    // Not `import(...).then((m) => ...)`: Vite wraps that callback in its preload helper, and a failure inside it (an abort, a
    // catalogue that is down) would be taken for a missing page file, which src/main.tsx answers by reloading the tab.
    void (async () => {
      try {
        const { lastPhoto } = await import('../sats/lastPhoto.ts')
        show(await lastPhoto(place.lon, place.lat, new Date(), undefined, ac.signal))
      } catch {
        show('failed')
      }
    })()
    return () => ac.abort()
  }, [place])

  const hot = next
    ?.flatMap((p) => p.times.slice(0, 1).map((t) => ({ norad: p.norad, name: p.name, time: t.time })))
    .sort((a, b) => a.time - b.time)[0]
  const hotNorad = hot?.norad ?? null
  useEffect(() => {
    onHot?.(hotNorad)
  }, [hotNorad, onHot])

  return (
    <section
      ref={box}
      tabIndex={scrolls ? 0 : undefined}
      aria-labelledby={id}
      className="glass no-print w-full overflow-y-auto px-5 pb-4 pt-[18px] text-sm lg:w-[352px]"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 id={id} className="text-[1.0625rem] font-semibold tracking-[-0.01em]">
          {copy.sats.title}
        </h2>
        {status === 'ready' &&
          (staleEpoch === null ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-xs font-medium uppercase tracking-[0.12em] text-ok">
              <span className="sat-dot" aria-hidden />
              {copy.sats.live}
            </span>
          ) : (
            <span className="font-mono text-xs font-medium uppercase tracking-[0.12em] text-fg-2">
              {copy.sats.orbitsFrom(day.format(staleEpoch))}
            </span>
          ))}
      </div>
      {status === 'loading' && <p className="text-fg-2">{copy.sats.loading}</p>}
      {status === 'unavailable' && (
        <p className="text-fg-2" role="status">
          {copy.sats.unavailable}
        </p>
      )}
      {status === 'ready' && (
        <table className="num w-full border-collapse font-mono text-[0.8125rem] leading-none">
          <tbody>
            {sats.map((s) => (
              <tr key={s.norad} className="border-t border-line">
                <th
                  scope="row"
                  className={`py-2.5 text-left font-normal ${s.norad === hotNorad ? 'text-accent' : ''}`}
                >
                  {s.name}
                </th>
                <td className="py-2.5 text-right text-fg-2">{copy.sats.position(s.lat, s.lon)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div aria-live="polite">
        {place && status === 'ready' && (
          <div className="mt-3.5 grid gap-1.5 border-t border-line pt-3.5">
            <p className="font-mono text-xs uppercase tracking-[0.14em] text-fg-2">
              {copy.sats.nextLook(placeLabel(place))}
            </p>
            <p className="text-[0.9375rem] font-medium">
              {next === null ? (
                <span className="text-fg-2">{copy.common.loading}</span>
              ) : hot ? (
                `${hot.name} · ${fmt.format(hot.time)}`
              ) : (
                copy.sats.noPass
              )}
            </p>
            <p className="mt-1.5 text-xs leading-[1.45] text-fg-2">{copy.sats.estimated}</p>
          </div>
        )}
      </div>
      {/* Outside the polite region above: a catalogue line that arrives late is never read out. */}
      {place && latest !== 'failed' && (
        <div className="mt-3 grid gap-1.5">
          <p className="font-mono text-xs uppercase tracking-[0.14em] text-fg-2">{copy.sats.latest}</p>
          <p className="text-[0.9375rem] font-medium">
            {latest === undefined ? (
              <span className="text-fg-2">{copy.common.loading}</span>
            ) : latest ? (
              copy.sats.latestValue(latest.sceneId, latest.date)
            ) : (
              copy.sats.latestNone
            )}
          </p>
          {latest && (
            <p className="mt-1.5 text-xs leading-[1.45] text-fg-2">
              {copy.sats.latestNote(latest.tileCloudPct)}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
