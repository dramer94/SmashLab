// Court zones: where each side sent the shuttle, as a % of its shots.
//
// "Sent to" = where the opponent hit the reply (the next shot's `pos`, from
// player tracking). The last shot of a rally uses `rally.landing` when the
// shuttle scan saw it come down. Shots with neither are left out, so this
// needs only player tracking, no shot types and no shuttle scan.
//
// Each half has 4 zones: front / back (split halfway between net and
// baseline) × left / right (as the camera sees it). Pure (no DOM).
import { COURT_W, NET_Y, sideOf } from "./geometry"
import type { AnalysisResult, Pt, Session, Side } from "./types"

export interface SentEvent {
  t: number
  by: Side
  /** 0 front-left, 1 front-right, 2 back-left, 3 back-right (camera's left / right). */
  zone: number
}

export interface Zone {
  /** Zone rectangle on court, metres (far baseline at y = 0). */
  x: number
  y: number
  w: number
  h: number
  count: number
  /** Whole-number share of this side's placed shots; the 4 add up to 100. */
  pct: number
}

export interface SentZones {
  /** Side that hit the shots. */
  by: Side
  /** Half the shots went to (the other side's). */
  half: Side
  /** Shots with a known destination. */
  n: number
  zones: Zone[]
}

/** Fewest placed shots before a side's zones are shown. */
export const MIN_ZONE_SHOTS = 4

const other = (s: Side): Side => (s === "far" ? "near" : "far")

export function zoneOf(p: Pt): number {
  const col = p.x < COURT_W / 2 ? 0 : 1
  const back = Math.abs(p.y - NET_Y) > NET_Y / 2
  // Facing the camera, the far half's "left" is still the picture's left.
  return (back ? 2 : 0) + col
}

export function zoneRect(half: Side, zone: number): { x: number; y: number; w: number; h: number } {
  const w = COURT_W / 2, h = NET_Y / 2
  const x = (zone % 2) * w
  const back = zone >= 2
  const y = half === "far" ? (back ? 0 : h) : back ? NET_Y + h : NET_Y
  return { x, y, w, h }
}

/** Every shot with a known destination, time-sorted. */
export function sentEvents(result: AnalysisResult): SentEvent[] {
  const out: SentEvent[] = []
  for (const r of result.rallies) {
    r.shots.forEach((s, i) => {
      const next = r.shots[i + 1]
      let to: Pt | null = null
      if (next) {
        if (next.side !== s.side && next.pos) to = next.pos
      } else if (r.landing) to = { x: r.landing.x, y: r.landing.y }
      if (!to || sideOf(to) !== other(s.side)) return
      out.push({ t: s.t, by: s.side, zone: zoneOf(to) })
    })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** Largest-remainder rounding so the shares add up to exactly 100. */
function percents(counts: number[]): number[] {
  const n = counts.reduce((a, b) => a + b, 0)
  const raw = counts.map((c) => (c / n) * 100)
  const out = raw.map(Math.floor)
  const order = raw.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0])
  const rem = 100 - out.reduce((a, b) => a + b, 0)
  for (let k = 0; k < rem; k++) out[order[k % 4][1]]++
  return out
}

/** Zones per side from events up to time `upTo` (all by default); sides with too few shots are left out. */
export function zonesFromEvents(events: SentEvent[], upTo = Infinity): SentZones[] {
  const out: SentZones[] = []
  for (const by of ["far", "near"] as Side[]) {
    const counts = [0, 0, 0, 0]
    for (const e of events) {
      if (e.t > upTo) break
      if (e.by === by) counts[e.zone]++
    }
    const n = counts.reduce((a, b) => a + b, 0)
    if (n < MIN_ZONE_SHOTS) continue
    const pct = percents(counts)
    const half = other(by)
    out.push({ by, half, n, zones: counts.map((count, z) => ({ ...zoneRect(half, z), count, pct: pct[z] })) })
  }
  return out
}

/** `session` is accepted for symmetry with the other panels; only the result is needed. */
export function sentZones(result: AnalysisResult, _session?: Session, upTo = Infinity): SentZones[] {
  return zonesFromEvents(sentEvents(result), upTo)
}
