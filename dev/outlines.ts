/**
 * The page that fixes the drafted changed areas (dev/outlines.html). Dev only, never part of the product build: `npm run outlines`.
 * Each place shows its two gallery pictures on an empty map (no tiles, no network beyond the dev server) with its drafted areas drawn
 * by terra-draw, the way the workbench's outline step draws (src/map/draw.ts), so they can be corrected by hand. Save is a PUT to
 * the middleware in dev/outlines.config.ts, the only writer of the truth files. Corners are edited with a mouse (a one-person tool).
 * It reads truth files and gallery pictures only, never AlphaEarth data.
 */
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { Map as MlMap, NavigationControl, setWorkerUrl, type ImageSource } from 'maplibre-gl'
import {
  TerraDraw,
  TerraDrawModeUndoRedo,
  TerraDrawPolygonMode,
  TerraDrawSelectMode,
  TerraDrawSessionUndoRedo,
  type GeoJSONStoreFeatures,
} from 'terra-draw'
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter'
import type { Polygon, Position } from 'geojson'
import type { CaseInfo, TruthFile } from './outlinesFile.ts'

setWorkerUrl(workerUrl)

type Id = string | number
type Area = GeoJSONStoreFeatures<Polygon>

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const el = {
  cases: $('cases'),
  title: $('title'),
  years: $('years'),
  showing: $('showing'),
  hint: $('hint'),
  status: $('status'),
  before: $<HTMLButtonElement>('show-before'),
  after: $<HTMLButtonElement>('show-after'),
  draw: $<HTMLButtonElement>('draw'),
  remove: $<HTMLButtonElement>('delete'),
  undo: $<HTMLButtonElement>('undo'),
  none: $<HTMLButtonElement>('none'),
  save: $<HTMLButtonElement>('save'),
}

const YELLOW = '#ffe600'
const CYAN = '#00e5ff'
const WHITE = '#ffffff'
const BLACK = '#000000'
const PICTURES = ['before', 'after'] as const

// --- the map: an empty style, so nothing is fetched but the pictures and the page's own API ---------------------------------------
const map = new MlMap({
  container: 'map',
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'backdrop', type: 'background', paint: { 'background-color': '#303030' } }],
  },
  attributionControl: false,
  renderWorldCopies: false,
  dragRotate: false,
  pitchWithRotate: false,
  maxPitch: 0,
})
map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
map.touchZoomRotate.disableRotation()
// The browser's own menu would sit on top of "right-click a corner to remove it".
map.getCanvas().addEventListener('contextmenu', (e) => e.preventDefault())
const ready = new Promise<void>((ok) => map.once('load', () => ok()))
map.on('error', (e) => say(`A picture could not be loaded: ${message(e.error)}`, 'bad'))

// --- the areas: terra-draw holds one-ring polygons only (no holes, no MultiPolygon) -------------------------------------------
// An area's holes are "cut-outs", drawn in blue and tied to their area by `part`, and written back as its holes. A drawn-in-the-page
// area has no `part`. Select mode moves, adds and removes corners; polygon mode draws a new area.
const isCutOut = (f: GeoJSONStoreFeatures) => f.properties.hole === true
const draw = new TerraDraw({
  adapter: new TerraDrawMapLibreGLAdapter({ map }),
  modes: [
    new TerraDrawSelectMode({
      pointerDistance: 20,
      // Not the keys for delete (the button also takes an area's cut-outs with it), rotate or scale (Ctrl+R would stop reloading).
      keyEvents: { deselect: 'Escape', delete: null, rotate: null, scale: null },
      flags: {
        polygon: {
          feature: { coordinates: { draggable: true, deletable: true, midpoints: { draggable: true } } },
        },
      },
      styles: {
        selectedPolygonColor: YELLOW,
        selectedPolygonFillOpacity: 0.15,
        selectedPolygonOutlineColor: WHITE,
        selectedPolygonOutlineWidth: 3,
        selectionPointColor: WHITE,
        selectionPointWidth: 6,
        selectionPointOutlineColor: BLACK,
        selectionPointOutlineWidth: 2,
        midPointColor: YELLOW,
        midPointWidth: 5,
        midPointOutlineColor: BLACK,
        midPointOutlineWidth: 1.5,
      },
    }),
    new TerraDrawPolygonMode({
      pointerDistance: 20,
      styles: {
        fillColor: YELLOW,
        fillOpacity: 0.1,
        outlineColor: (f) => (isCutOut(f) ? CYAN : YELLOW),
        outlineWidth: 3,
        closingPointColor: WHITE,
        closingPointWidth: 7,
        closingPointOutlineColor: BLACK,
        closingPointOutlineWidth: 2,
      },
    }),
  ],
  // Mode level takes the last corner back while a polygon is being drawn; session level takes back a finished change.
  undoRedo: { modeLevel: new TerraDrawModeUndoRedo(), sessionLevel: new TerraDrawSessionUndoRedo() },
})

const areas = (): Area[] =>
  draw
    .getSnapshot()
    .filter(
      (f): f is Area =>
        f.geometry.type === 'Polygon' &&
        f.properties.mode === 'polygon' &&
        f.properties.currentlyDrawing !== true,
    )
/** What the areas are, whatever their order: the page is "changed" when this differs from what was loaded or saved. */
const keyOf = (): string =>
  areas()
    .map((f) =>
      JSON.stringify([f.properties.part ?? null, f.properties.hole === true, f.geometry.coordinates]),
    )
    .sort()
    .join('|')

function toDraw(features: unknown[]): Area[] {
  return features.flatMap((f, i) => {
    const g = (f as { geometry: { type: string; coordinates: unknown } }).geometry
    const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as Position[][][]
    return polygons.flatMap((rings, p) =>
      rings.map((ring, r): Area => ({
        type: 'Feature',
        properties: { mode: 'polygon', part: `${i}.${p}`, hole: r > 0 },
        geometry: { type: 'Polygon', coordinates: [ring] },
      })),
    )
  })
}

/** What is sent to save: each area and its cut-outs are one polygon again. A cut-out whose area is gone goes with it. */
function toFeatures(): object[] {
  const parts = new Map<string, { outline?: Position[]; holes: Position[][] }>()
  for (const f of areas()) {
    const key = String(f.properties.part ?? f.id)
    const part = parts.get(key) ?? { holes: [] }
    parts.set(key, part)
    if (isCutOut(f)) part.holes.push(f.geometry.coordinates[0]!)
    else part.outline = f.geometry.coordinates[0]!
  }
  return [...parts.values()].flatMap((p) =>
    p.outline
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: { type: 'Polygon', coordinates: [p.outline, ...p.holes] },
          },
        ]
      : [],
  )
}

// --- the page's state -----------------------------------------------------------------------------------------------------------
let cases: CaseInfo[] = []
let current: CaseInfo | undefined
let side: 0 | 1 = 0
/** What the areas were when the place was opened or last saved. */
let baseline = ''
let selected: Id | undefined
let drawing = false
let saving = false
/** Set when the file holds an outline this page cannot show: saving is off, so that nothing is lost. */
let problem = ''
let opening = 0

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const dirty = (): boolean => current !== undefined && keyOf() !== baseline
const when = (date: string, month: 'short' | 'long'): string =>
  new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' })
const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

function say(text: string, kind: 'ok' | 'bad' | '' = ''): void {
  el.status.textContent = text
  el.status.dataset.kind = kind
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, init)
  } catch {
    throw new Error("The page's server did not answer. Is `npm run outlines` still running?")
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`)
  return data as T
}

// --- pictures --------------------------------------------------------------------------------------------------------------------
function setPictures(c: CaseInfo): void {
  c.pictures.forEach((p, i) => {
    const id = PICTURES[i]!
    const source = map.getSource<ImageSource>(id)
    if (source) source.updateImage({ url: p.url, coordinates: c.corners })
    else {
      map.addSource(id, { type: 'image', url: p.url, coordinates: c.corners })
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } })
    }
  })
  const lons = c.corners.map((p) => p[0])
  const lats = c.corners.map((p) => p[1])
  map.fitBounds(
    [
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ],
    { padding: 20, animate: false },
  )
}

function showPicture(i: 0 | 1): void {
  side = i
  PICTURES.forEach((id, j) => map.setLayoutProperty(id, 'visibility', j === i ? 'visible' : 'none'))
  render()
}

// --- opening, saving -------------------------------------------------------------------------------------------------------------
async function openCase(c: CaseInfo): Promise<void> {
  const mine = ++opening
  let file: TruthFile
  try {
    file = await api<TruthFile>(`/api/outlines/${c.id}`)
  } catch (e) {
    say(`This place could not be opened: ${message(e)}`, 'bad')
    return
  }
  if (mine !== opening) return
  current = c
  drawing = false
  selected = undefined
  draw.setMode('select')
  draw.clear()
  setPictures(c)
  problem = ''
  try {
    const shown = toDraw(file.features)
    const refused = shown.length ? draw.addFeatures(shown).filter((r) => !r.valid) : []
    if (refused.length)
      problem = `${refused.length} of the ${shown.length} outlines in this file cannot be shown here (${refused[0]!.reason}).`
  } catch (e) {
    problem = `This file holds an outline the page cannot read (${message(e)}).`
  }
  if (problem) problem += ' Saving is switched off, so that nothing is lost.'
  draw.clearUndoRedoHistory()
  baseline = keyOf()
  showPicture(0)
  const n = areas().filter((f) => !isCutOut(f)).length
  say(
    problem ||
      (n
        ? `${n} changed ${n === 1 ? 'area is' : 'areas are'} outlined.`
        : 'No changed area is outlined here.'),
    problem ? 'bad' : '',
  )
}

async function choose(c: CaseInfo): Promise<void> {
  if (c === current) return
  if (dirty() && !confirm('You have changes that are not saved. Leave this place without saving them?'))
    return
  await openCase(c)
}

async function save(): Promise<void> {
  const c = current
  if (!c || problem || saving) return
  // An area that is not finished is not an area yet: it would be left out and "Saved" would still be said.
  if (drawing)
    return say(
      'Finish the area you are drawing (click its last corner again), or press Stop drawing, before saving.',
      'bad',
    )
  saving = true
  render()
  const sent = keyOf()
  try {
    const file = await api<TruthFile>(`/api/outlines/${c.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'FeatureCollection', case: c.id, features: toFeatures() }),
    })
    c.status = 'fixed'
    if (c === current) baseline = sent
    say(`Saved at ${clock(file.fixedAt ?? new Date().toISOString())}.`, 'ok')
  } catch (e) {
    say(`Not saved: ${message(e)}`, 'bad')
  } finally {
    saving = false
    render()
  }
}

// --- the buttons -----------------------------------------------------------------------------------------------------------------
el.before.addEventListener('click', () => showPicture(0))
el.after.addEventListener('click', () => showPicture(1))
el.draw.addEventListener('click', () => {
  drawing = !drawing
  draw.setMode(drawing ? 'polygon' : 'select')
  render()
})
el.remove.addEventListener('click', () => {
  if (selected === undefined) return
  const part = draw.getSnapshotFeature(selected)?.properties.part
  const ids = areas()
    .filter((f) => f.id === selected || (part !== undefined && f.properties.part === part && isCutOut(f)))
    .map((f) => f.id as Id)
  const gone = ids.length > 1 ? 'The area and its cut-outs are deleted.' : 'The area is deleted.'
  draw.removeFeatures(ids)
  say(`${gone} Undo brings them back.`)
})
el.undo.addEventListener('click', () => {
  draw.undo()
  render()
})
el.none.addEventListener('click', () => {
  if (!confirm('This removes every outlined area of this place. Do you want to do that?')) return
  drawing = false
  draw.setMode('select')
  draw.removeFeatures(areas().map((f) => f.id as Id))
  say('Every area is removed. Undo brings them back. Save keeps this place as having no changed area.')
})
el.save.addEventListener('click', () => void save())
window.addEventListener('beforeunload', (e) => {
  if (dirty()) e.preventDefault()
})

draw.on('change', render)
draw.on('history', render)
draw.on('select', (id) => {
  selected = id
  render()
})
draw.on('deselect', () => {
  selected = undefined
  render()
})
draw.on('finish', (id, { mode, action }) => {
  if (mode === 'polygon' && action === 'draw') {
    drawing = false
    draw.setMode('select')
    draw.selectFeature(id)
  }
  render()
})

// --- what the page says ----------------------------------------------------------------------------------------------------------
function hint(): string {
  if (drawing)
    return 'Click the map to place each corner. Click the last corner again, or press Enter, to finish. Press Esc to cancel.'
  const cutOuts = areas().some(isCutOut)
    ? ' A blue outline inside an area is a cut-out: ground inside the area that did not change.'
    : ''
  if (selected !== undefined)
    return `Drag a corner to move it. Click a small dot on an edge to add a corner. Right-click a corner to remove it.${cutOuts}`
  return (
    (areas().length
      ? 'Click an area to select it, then change its corners.'
      : 'No changed area is outlined here. Draw one if you can see a change.') + cutOuts
  )
}

function render(): void {
  for (const b of el.cases.querySelectorAll<HTMLButtonElement>('button')) {
    const c = cases.find((x) => x.id === b.dataset.id)
    if (!c) continue
    b.setAttribute('aria-current', String(c === current))
    const chip = b.querySelector<HTMLElement>('.chip')!
    chip.dataset.status = c.status
    chip.textContent = c.status === 'fixed' ? 'Fixed' : 'Draft'
  }
  if (!current) return
  const [before, after] = current.pictures
  el.title.textContent = current.name
  el.years.textContent = `Pictures from ${current.years[0]} and ${current.years[1]}.`
  el.before.textContent = `Before: ${when(before!.date, 'short')}`
  el.after.textContent = `After: ${when(after!.date, 'short')}`
  el.before.setAttribute('aria-pressed', String(side === 0))
  el.after.setAttribute('aria-pressed', String(side === 1))
  el.showing.textContent = `Showing the ${side ? 'After' : 'Before'} picture, taken ${when(current.pictures[side]!.date, 'long')}.`
  el.draw.textContent = drawing ? 'Stop drawing' : 'Draw a new area'
  el.remove.disabled = selected === undefined
  el.undo.disabled = !draw.canUndo()
  el.none.disabled = areas().length === 0
  el.save.disabled = problem !== '' || saving
  el.hint.textContent = hint()
}

async function start(): Promise<void> {
  try {
    const [list] = await Promise.all([api<CaseInfo[]>('/api/outlines'), ready])
    cases = list
    if (!list.length) {
      el.title.textContent = 'No places yet'
      say('There are no drafted areas to check yet. Make the drafts first, then reload this page.', 'bad')
      return
    }
    // The pictures go on the map first, so that terra-draw's layers (added when it starts) lie on top of them.
    setPictures(list[0]!)
    draw.start()
    // A dark line under terra-draw's outline, so that the bright one shows on both pictures. The names are the adapter's own.
    if (map.getLayer('td-polygon-outline'))
      map.addLayer(
        {
          id: 'casing',
          type: 'line',
          source: 'td-polygon',
          layout: { 'line-join': 'round' },
          paint: { 'line-color': BLACK, 'line-opacity': 0.9, 'line-width': 7 },
        },
        'td-polygon-outline',
      )
    el.cases.replaceChildren(
      ...list.map((c) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'case'
        button.dataset.id = c.id
        const name = Object.assign(document.createElement('span'), { textContent: c.name })
        button.append(name, Object.assign(document.createElement('span'), { className: 'chip' }))
        button.addEventListener('click', () => void choose(c))
        const item = document.createElement('li')
        item.append(button)
        return item
      }),
    )
    // For the headless check (scratch script), nothing else reads it.
    Object.assign(window, { __outlines: { map, draw } })
    await openCase(list[0]!)
  } catch (e) {
    say(`The page could not start: ${message(e)}`, 'bad')
  }
}
void start()
