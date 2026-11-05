import { Eye, EyeSlash } from '@phosphor-icons/react'
import type { Map as MlMap, Marker } from 'maplibre-gl'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { loadAccounts } from '../accounts/enabled.ts'
import { EXAMPLES } from '../data/examples.ts'
import { LOAD_MB } from '../explore/cost.ts'
import { exploreHref, startKey } from '../explore/params.ts'
import { armStart } from '../explore/startFlag.ts'
import { Link } from '../lib/router.tsx'
import { useMediaQuery } from '../lib/useMediaQuery.ts'
import { flyToPlace, placeToQuery } from '../map/camera.ts'
import { useMapLayout, useMapStage } from '../map/MapStage.tsx'
import {
  addPlacePin,
  installSatLayers,
  syncSatMarkers,
  uninstallSatLayers,
  updateSatLayers,
} from '../map/satLayers.ts'
import { GLOBE_END, pageDaily } from '../map/today.ts'
import type { Place } from '../search/nominatim.ts'
import { readSatsHidden, writeSatsHidden } from '../sats/hidden.ts'
import { useSatellites } from '../sats/useSatellites.ts'
import { copy } from '../ui/copy.ts'
import { explore } from '../ui/copy-explore.ts'
import { Button, IconButton } from '../ui/kit.tsx'
import { Optional } from '../ui/Optional.tsx'
import { SatellitesPanel } from '../ui/SatellitesPanel.tsx'
import { SearchBox } from '../ui/SearchBox.tsx'

// Null in a build without accounts: the list is then not rendered, requested or loaded at all.
const load = loadAccounts
const LazyMine = load ? lazy(() => load().then((m) => ({ default: m.MyInvestigations }))) : null
// The gallery and its frames list are a file of their own: the first screen does not wait for them.
const LazyGallery = lazy(() => import('../ui/GalleryPanel.tsx').then((m) => ({ default: m.GalleryPanel })))

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const EXAMPLE_PLACE = EXAMPLES['navi-mumbai-airport']!.place

// The map outlives this screen (it remounts on every visit to /), so the picked place has to as well: the pin and the next pass come back with it.
let lastPlace: Place | null = null

// An outline in the page's own colour, one pixel round every letter: invisible on the page, readable where the caption runs over the edge of the globe, in both themes.
const HALO =
  '[text-shadow:1px_0_0_var(--gs-bg),-1px_0_0_var(--gs-bg),0_1px_0_var(--gs-bg),0_-1px_0_var(--gs-bg),1px_1px_0_var(--gs-bg),-1px_-1px_0_var(--gs-bg),1px_-1px_0_var(--gs-bg),-1px_1px_0_var(--gs-bg),0_0_4px_var(--gs-bg)]'

/** What the daily picture on the globe is: the day it asked NASA for, and what that day's picture can and cannot show. Plain text, not a live region. */
function EarthOn() {
  const { title, note } = copy.globe.earthOn(pageDaily().date)
  return (
    <div className="flex flex-col gap-1.5">
      <p className="font-mono text-xs uppercase tracking-[0.14em] text-fg-2">{title}</p>
      <p className="text-xs leading-[1.45] text-fg-2">{note}</p>
    </div>
  )
}

/**
 * Whether the daily picture can be seen on `map`: the globe layers are hidden from GLOBE_END up (any view of a place), and a map not built yet shows nothing.
 * It listens to `zoom`, not `zoomend`, so the caption goes with the picture and not when a flight to a searched place lands. React keeps this yes or no,
 * not the zoom, so a flight or a pinch renders the screen once, where it crosses, and not on every frame.
 */
function useDailyVisible(map: MlMap | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      map?.on('zoom', onChange)
      return () => {
        map?.off('zoom', onChange)
      }
    },
    [map],
  )
  return useSyncExternalStore(
    subscribe,
    () => !!map && map.getZoom() < GLOBE_END,
    () => false,
  )
}

export default function GlobeScreen() {
  useMapLayout('globe')
  const { map, stage, tier, setTierOverride, installLayers } = useMapStage()
  const desktop = useMediaQuery('(min-width: 1024px)')
  const dailyVisible = useDailyVisible(map)
  const [place, setPlace] = useState<Place | null>(lastPlace)
  const [hot, setHot] = useState<number | null>(null)
  // Hiding takes the panel, markers, tracks and swaths away; the positions keep running, so showing them again needs no request.
  const [satsHidden, setSatsHidden] = useState(readSatsHidden)
  // Positions run at every tier (T0 and T1 show the text list); only the map layers need T2+.
  const { sats, status, stale, tracks, swaths, passes } = useSatellites(true)
  const markers = useRef(new Map<number, Marker>())
  const latest = useRef({ tracks, swaths, hot })
  latest.current = { tracks, swaths, hot }

  // Slow auto-rotation on the landing globe: stops on interaction, once any camera move is under way (setCenter would cancel a fly-to), after 30 s, once zoomed 1.4 levels past its start, or under reduced motion.
  // The map outlives this screen, so coming back from a place finds it zoomed in: never start below globe zoom (fit tops out ~3.9 on 4K).
  useEffect(() => {
    if (!map || tier < 2 || reducedMotion() || map.getZoom() > 5) return
    const z0 = map.getZoom()
    let raf = 0
    let stopped = false
    let last = performance.now()
    const started = last
    const stop = () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
    const tick = (now: number) => {
      if (stopped) return
      if (now - started > 30_000 || map.getZoom() > z0 + 1.4 || map.isMoving()) return stop()
      const c = map.getCenter()
      map.setCenter([c.lng + ((now - last) / 1000) * 2, c.lat])
      last = now
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    map.on('mousedown', stop)
    map.on('touchstart', stop)
    map.on('wheel', stop)
    return () => {
      stop()
      map.off('mousedown', stop)
      map.off('touchstart', stop)
      map.off('wheel', stop)
    }
  }, [map, tier])

  // The map is the last thing in the Tab order and is fixed behind the page, so once the page has scrolled, the gallery and the footer cover it, with its keyboard
  // stops: a key that lands on it (not a click: that is not :focus-visible) brings the page back to the top, where the map is in view. Only here, where the map is behind.
  useEffect(() => {
    if (!stage) return
    const show = (e: FocusEvent) => {
      if (window.scrollY > 0 && (e.target as Element).matches(':focus-visible')) window.scrollTo(0, 0)
    }
    stage.addEventListener('focusin', show)
    return () => stage.removeEventListener('focusin', show)
  }, [stage])

  // Satellite layers (T2+). The installer re-applies the latest data after a style reload (theme switch); hidden, it is not registered, so a reload does not bring the layers back.
  useEffect(
    () =>
      map && tier >= 2 && !satsHidden
        ? installLayers(
            'sats',
            (m) => {
              installSatLayers(m)
              updateSatLayers(m, latest.current.tracks, latest.current.swaths, latest.current.hot)
            },
            uninstallSatLayers,
          )
        : undefined,
    [map, tier, installLayers, satsHidden],
  )
  useEffect(() => {
    if (map && tier >= 2) updateSatLayers(map, tracks, swaths, hot)
  }, [map, tier, tracks, swaths, hot])
  useEffect(() => {
    if (!map || tier < 2 || satsHidden) return
    const ctl = new AbortController()
    void syncSatMarkers(map, markers.current, sats, ctl.signal)
    return () => ctl.abort()
  }, [map, tier, sats, satsHidden])
  // Also runs when the satellites are hidden: the markers come off the map then, not only when the map goes.
  useEffect(() => {
    const all = markers.current
    return () => {
      for (const m of all.values()) m.remove()
      all.clear()
    }
  }, [map, satsHidden])
  // Pin on the picked place, at every tier that has a map.
  useEffect(() => {
    if (!map || !place) return
    const pin = addPlacePin(map, place)
    return () => {
      void pin.then((m) => m.remove())
    }
  }, [map, place])

  const select = (p: Place) => {
    lastPlace = p
    setPlace(p)
    if (map) flyToPlace(map, p, reducedMotion())
  }
  const toggleSats = () => {
    writeSatsHidden(!satsHidden)
    setSatsHidden(!satsHidden)
  }
  const panel = satsHidden ? null : (
    <SatellitesPanel
      sats={sats}
      status={status}
      staleEpoch={stale}
      place={place}
      passes={passes}
      onHot={setHot}
    />
  )

  return (
    <>
      <div
        className={`grid min-h-[calc(100dvh-64px)] ${tier > 0 ? 'lg:grid-cols-[38%_1fr]' : 'lg:mx-auto lg:max-w-[40rem]'}`}
      >
        <section
          className={`pointer-events-auto relative z-10 flex flex-col gap-6 bg-bg p-6 pb-10 lg:mt-0 lg:justify-center lg:p-12 ${tier > 0 ? 'mt-[calc(max(55dvh,320px)_-_64px)] justify-end' : ''}`}
        >
          <h1 className="max-w-[18ch] text-[clamp(2.25rem,5vw,3.75rem)] font-bold leading-none tracking-[-0.04em]">
            {copy.app.promise}
          </h1>
          <SearchBox onSelect={select} />
          <div className="flex flex-wrap gap-3">
            <Link
              to={place ? placeToQuery(place) : '/new'}
              className="inline-flex h-11 select-none items-center rounded-[6px] bg-fg px-4 font-medium text-bg transition-transform duration-100 hover:opacity-90 active:scale-[0.98]"
            >
              {place ? copy.nav.startHere : copy.nav.newInvestigation}
            </Link>
            {/* Beside the start button at every tier, icon only and ahead of the links, so it stays on the first line of the row. */}
            <IconButton
              label={copy.sats.toggle}
              role="switch"
              aria-checked={!satsHidden}
              onClick={toggleSats}
            >
              {satsHidden ? <EyeSlash size={20} weight="bold" /> : <Eye size={20} weight="bold" />}
            </IconButton>
            {place && (
              // Our own button says what it costs and starts at once; a link to the same page waits for a tap (src/explore/startFlag.ts).
              <Link
                to={exploreHref(place)}
                onClick={() => armStart(startKey(place))}
                className="inline-flex h-11 select-none items-center rounded-[6px] border border-control px-4 font-medium text-fg transition-transform duration-100 hover:bg-panel active:scale-[0.98]"
              >
                {explore.watch(LOAD_MB)}
              </Link>
            )}
          </div>
          {/* The two quiet links, one group: -mx-4 lines their text up with the heading, and the hover fill still has room in the p-6. */}
          <div className="-mx-4 -mt-3 flex flex-col items-start">
            <Link
              to="/new?example=navi-mumbai-airport"
              className="inline-flex min-h-11 items-center text-balance rounded-[6px] px-4 text-fg-2 hover:bg-panel hover:text-fg"
            >
              {copy.nav.example}
            </Link>
            <Link
              to={exploreHref(EXAMPLE_PLACE)}
              className="inline-flex min-h-11 items-center text-balance rounded-[6px] px-4 text-fg-2 hover:bg-panel hover:text-fg"
            >
              {explore.exampleLink}
            </Link>
          </div>
          {LazyMine && (
            // Signed in: what this account has saved. Nothing at all (no gap) while signed out or before the list arrives.
            <Optional>
              <Suspense fallback={null}>
                <LazyMine />
              </Suspense>
            </Optional>
          )}
          {tier === 0 && (
            <p className="max-w-[60ch] text-sm text-fg-2" role="status">
              {copy.map.staticNotice}
            </p>
          )}
          {/* The daily picture is on the globe from tier 2, while it can be seen: its caption sits here on a small screen, and over the globe on a large one. */}
          {tier >= 2 && dailyVisible && !desktop && <EarthOn />}
          {(tier === 1 || tier === 2) && (
            <div className="flex items-center gap-3 text-sm text-fg-2">
              <span className="font-mono uppercase tracking-[0.06em]">{copy.map.lite}</span>
              <Button size="sm" variant="ghost" onClick={() => setTierOverride(3)}>
                {copy.map.switchFull}
              </Button>
            </div>
          )}
          {(!desktop || tier === 0) && panel}
        </section>
        {tier > 0 && (
          <div className="relative hidden lg:block">
            {/* The panel is held to the screen, not to this column, which grows with the text beside it: it must stay clear of MapLibre's controls whatever is added there. */}
            <div className="sticky top-16 h-[calc(100dvh-4rem)]">
              {/* right-14 / bottom-14 keep the panel off MapLibre's zoom buttons and attribution (bottom right of the map); a touch screen has 44 px controls, so it clears them by more. */}
              {/* max-h is this column's height less that same bottom offset (3.5rem, 6rem on touch), so in a short window the panel stops at the header and scrolls inside, and never runs under it. */}
              {desktop && panel && (
                <div className="pointer-events-auto absolute bottom-14 right-14 z-20 flex max-h-[calc(100%_-_3.5rem)] flex-col pointer-coarse:bottom-24 pointer-coarse:right-18 pointer-coarse:max-h-[calc(100%_-_6rem)]">
                  {panel}
                </div>
              )}
              {/* Bottom left, where nothing of MapLibre is; the globe under it still takes the pointer. At most 34ch wide, and narrower where the column is: 29rem is its own 24 px, a 16 px gap and the panel (352 px) with its offset from the edge (up to 72 px on a touch screen). */}
              {tier >= 2 && dailyVisible && desktop && (
                <div
                  className={`pointer-events-none absolute bottom-14 left-6 z-20 max-w-[min(34ch,calc(100%_-_29rem))] ${HALO}`}
                >
                  <EarthOn />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {/* Under the first screen, not in its text column: the column keeps its place (the text is centred in it) whenever this arrives, and the sats panel and the caption keep theirs. */}
      <Optional>
        <Suspense fallback={null}>
          <LazyGallery />
        </Suspense>
      </Optional>
    </>
  )
}
