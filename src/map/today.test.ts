import { describe, expect, it } from 'vitest'
import { dailyEarth, nightShade, pageDaily } from './today.ts'

type Shade = ReturnType<typeof nightShade>

/** Even-odd point in polygon over every ring of every polygon (a point exactly on the ±180 cut is undefined for it). */
function inside(fc: Shade, [x, y]: [number, number]): boolean {
  let hit = false
  for (const f of fc.features)
    for (const poly of f.geometry.coordinates)
      for (const ring of poly)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i]!
          const [xj, yj] = ring[j]!
          if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) hit = !hit
        }
  return hit
}

describe('Earth today', () => {
  it('asks for the day NASA has finished: yesterday from 05:30 UTC on, the day before until then', () => {
    expect(dailyEarth(new Date('2026-11-03T00:30:00Z')).date).toBe('2026-11-01')
    expect(dailyEarth(new Date('2026-11-03T23:59:00Z')).date).toBe('2026-11-02')
    expect(dailyEarth(new Date('2026-01-01T05:00:00Z')).date).toBe('2025-12-30')
    expect(dailyEarth(new Date('2026-11-03T12:00:00Z')).tiles).toContain(
      '/default/2026-11-02/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
    )
  })

  it('changes to the next day at 05:30 UTC, to the second', () => {
    expect(dailyEarth(new Date('2026-11-03T05:29:59Z')).date).toBe('2026-11-01')
    expect(dailyEarth(new Date('2026-11-03T05:30:00Z')).date).toBe('2026-11-02')
  })

  it('names one day per page load, so the label and the tiles never differ', () => {
    expect(pageDaily()).toBe(pageDaily())
  })

  it('puts the night on the far side of the sun', () => {
    const equinoxNoon = nightShade(new Date('2026-03-20T12:00:00Z'))
    expect(inside(equinoxNoon, [179, 0])).toBe(true)
    expect(inside(equinoxNoon, [0, 0])).toBe(false)
    const juneNoon = nightShade(new Date('2026-06-21T12:00:00Z'))
    expect(inside(juneNoon, [0, 89])).toBe(false) // polar day
    expect(inside(juneNoon, [0, -89])).toBe(true) // polar night
  })

  it('never draws a ring across the antimeridian', () => {
    for (const h of [0, 6, 12, 18]) {
      const fc = nightShade(new Date(Date.UTC(2026, 10, 3, h)))
      for (const f of fc.features)
        for (const poly of f.geometry.coordinates)
          for (const ring of poly) {
            for (const [lon] of ring) expect(Math.abs(lon!)).toBeLessThanOrEqual(180)
            for (let i = 1; i < ring.length; i++)
              expect(Math.abs(ring[i]![0]! - ring[i - 1]![0]!)).toBeLessThan(180)
          }
    }
  })

  it('stays finite when the sun is over the equator', () => {
    for (const f of nightShade(new Date('2026-03-20T14:46:00Z')).features)
      for (const poly of f.geometry.coordinates)
        for (const ring of poly)
          for (const p of ring) for (const v of p) expect(Number.isFinite(v)).toBe(true)
  })

  it('keeps deep night inside the night side', () => {
    const t = new Date('2026-11-03T06:00:00Z')
    const night = nightShade(t, 0)
    const deep = nightShade(t, -12)
    for (let lon = -175; lon <= 175; lon += 10)
      for (let lat = -85; lat <= 85; lat += 10)
        if (inside(deep, [lon, lat])) expect(inside(night, [lon, lat]), `${lon},${lat}`).toBe(true)
  })
})
