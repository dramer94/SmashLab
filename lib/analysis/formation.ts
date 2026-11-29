import { COURT_W } from "./geometry"
import type { Pt, Side, TrackFrame } from "./types"

/**
 * Doubles pair formation from tracked positions. Works at pair level, so it
 * does not need to know which tracked player is who (identity in doubles is
 * unreliable; positions are decent).
 *
 * Axis: x runs across the court (0..6.1 m), y along it (net at 6.7 m).
 */

export type Formation = "side-by-side" | "front-back" | "same-half" | "unknown"

/** Raw tracking jitters: positions are a median over ±SMOOTH_S. */
export const SMOOTH_S = 0.3
/** How far past the centre line both players must be to count as one half (m). */
const HALF_MARGIN = 0.25
/** A same-half stretch must last this long to count (s). */
export const SAME_HALF_MIN_S = 1

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** First frame index with t >= x. */
function lowerBound(track: TrackFrame[], x: number) {
  let lo = 0, hi = track.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (track[mid].t < x) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** One player's position, median over the frames within ±SMOOTH_S of t. */
export function smoothedAt(track: TrackFrame[], side: Side, slot: number, t: number, half = SMOOTH_S): Pt | null {
  const xs: number[] = [], ys: number[] = []
  for (let i = lowerBound(track, t - half); i < track.length && track[i].t <= t + half; i++) {
    const p = track[i][side][slot]
    if (p) { xs.push(p.x); ys.push(p.y) }
  }
  // Need a couple of sightings, or it is just one noisy frame.
  if (xs.length < 2) return null
  return { x: median(xs), y: median(ys) }
}

/** Both players of a side, smoothed. null when either is missing. */
export function pairAt(track: TrackFrame[], side: Side, t: number): [Pt, Pt] | null {
  const a = smoothedAt(track, side, 0, t)
  const b = smoothedAt(track, side, 1, t)
  return a && b ? [a, b] : null
}

/** Formation at one instant (no ≥1 s rule for same-half; see `formationRuns`). */
export function instantFormation(pair: [Pt, Pt] | null): Formation {
  if (!pair) return "unknown"
  const [a, b] = pair
  const mid = COURT_W / 2
  if (Math.max(a.x, b.x) < mid - HALF_MARGIN || Math.min(a.x, b.x) > mid + HALF_MARGIN) return "same-half"
  return Math.abs(a.y - b.y) > Math.abs(a.x - b.x) ? "front-back" : "side-by-side"
}

export interface FormationRun {
  formation: Formation
  start: number
  end: number
}

/** Stretches of one formation between t0 and t1, at the track's frame times. */
export function formationRuns(track: TrackFrame[], side: Side, t0: number, t1: number): FormationRun[] {
  const runs: FormationRun[] = []
  for (let i = lowerBound(track, t0); i < track.length && track[i].t <= t1; i++) {
    const t = track[i].t
    const f = instantFormation(pairAt(track, side, t))
    const last = runs[runs.length - 1]
    if (last && last.formation === f) last.end = t
    else runs.push({ formation: f, start: t, end: t })
  }
  return runs
}

/**
 * Formation at time t: `same-half` only when both players have been in one
 * half for at least SAME_HALF_MIN_S around t; otherwise side-by-side or
 * front-back; `unknown` when a player is missing.
 */
export function formationAt(track: TrackFrame[], side: Side, t: number): Formation {
  const f = instantFormation(pairAt(track, side, t))
  if (f !== "same-half") return f
  const run = formationRuns(track, side, t - SAME_HALF_MIN_S * 2, t + SAME_HALF_MIN_S * 2).find((r) => r.formation === "same-half" && r.start <= t && r.end >= t)
  if (run && run.end - run.start >= SAME_HALF_MIN_S) return "same-half"
  const [a, b] = pairAt(track, side, t)!
  return Math.abs(a.y - b.y) > Math.abs(a.x - b.x) ? "front-back" : "side-by-side"
}

export interface Gap {
  /** Left and right edge of the uncovered lane, metres across the court. */
  from: number
  to: number
  width: number
  lane: "left" | "middle" | "right"
}

/** Largest lane across the court width with no player in it, at time t. */
export function gapAt(track: TrackFrame[], side: Side, t: number): Gap | null {
  const pair = pairAt(track, side, t)
  if (!pair) return null
  const xs = pair.map((p) => Math.min(COURT_W, Math.max(0, p.x))).sort((a, b) => a - b)
  const edges = [0, ...xs, COURT_W]
  let best: Gap | null = null
  for (let i = 0; i < edges.length - 1; i++) {
    const w = edges[i + 1] - edges[i]
    if (!best || w > best.width) {
      const lane = i === 0 ? "left" : i === edges.length - 2 ? "right" : "middle"
      best = { from: edges[i], to: edges[i + 1], width: w, lane }
    }
  }
  return best
}
