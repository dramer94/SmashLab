// Court coverage and rally intensity from the player track (pure, no React).
// coverage(): which 0.61 m squares of their own half each player (and pair) stood in
//   for at least 0.4 s during rallies. rallyIntensity(): metres per second each player
//   moved in each rally, using the same jitter rule as engine.ts pathStats
//   (0.25 m hysteresis, moves faster than 8.5 m/s ignored as tracking jumps).
import { COURT_W, dist, NET_Y } from "./geometry"
import type { AnalysisResult, Pt, Rally, Session, Side, TrackFrame } from "./types"

export const CELL_M = 0.61
export const COLS = Math.round(COURT_W / CELL_M) // 10
export const ROWS = Math.ceil(NET_Y / CELL_M - 1e-6) // 11 (the last row is a little short)
/** Time a player must spend in a square during rallies for it to count. */
const CELL_MIN_S = 0.4
/** Rally window padding either side of first / last hit. */
const PAD_S = 0.5
/** A gap in the track longer than this is not credited to any square. */
const MAX_STEP_S = 0.5

export interface Coverage {
  /** Seconds spent in each square, row-major from the net outwards (row 0 touches the net). */
  seconds: number[]
  /** Squares that count (≥ 0.4 s). */
  covered: boolean[]
  /** Share of the half's squares covered, 0..100 (rounded). */
  pct: number
}

export interface CoverageResult {
  players: { side: Side; slot: number; cov: Coverage }[]
  pairs: Record<Side, Coverage>
}

export interface RallyWindow {
  rally: Rally
  t0: number
  t1: number
}

export function rallyWindows(result: AnalysisResult): RallyWindow[] {
  return result.rallies.map((r) => ({ rally: r, t0: r.start - PAD_S, t1: r.end + PAD_S }))
}

/** Square index for a court point on the given half, or -1 when it is on the other half / off court. */
function cellOf(side: Side, p: Pt): number {
  if (p.x < 0 || p.x > COURT_W) return -1
  const depth = side === "near" ? p.y - NET_Y : NET_Y - p.y
  if (depth < 0 || depth > NET_Y) return -1
  const c = Math.min(COLS - 1, Math.floor(p.x / CELL_M))
  const r = Math.min(ROWS - 1, Math.floor(depth / CELL_M))
  return r * COLS + c
}

function finish(seconds: number[]): Coverage {
  const covered = seconds.map((s) => s >= CELL_MIN_S)
  const n = covered.filter(Boolean).length
  return { seconds, covered, pct: Math.round((n / seconds.length) * 100) }
}

/** First track index with t >= t0. */
function lowerBound(track: TrackFrame[], t0: number) {
  let lo = 0, hi = track.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (track[mid].t < t0) lo = mid + 1
    else hi = mid
  }
  return lo
}

function seconds(track: TrackFrame[], windows: RallyWindow[], side: Side, slot: number): number[] {
  const out = new Array(COLS * ROWS).fill(0)
  for (const w of windows) {
    for (let i = lowerBound(track, w.t0); i < track.length - 1 && track[i].t <= w.t1; i++) {
      const p = track[i][side][slot]
      if (!p) continue
      const dt = Math.min(track[i + 1].t, w.t1) - track[i].t
      if (dt <= 0 || dt > MAX_STEP_S) continue
      const c = cellOf(side, p)
      if (c >= 0) out[c] += dt
    }
  }
  return out
}

/** Coverage per player and per pair, or null when nobody was tracked. */
export function coverage(session: Session, result: AnalysisResult): CoverageResult | null {
  const track = session.track
  if (!track?.length || !result.rallies.length) return null
  const slots = session.settings.format === "doubles" ? 2 : 1
  const windows = rallyWindows(result)
  const players: CoverageResult["players"] = []
  const pairs = {} as Record<Side, Coverage>
  for (const side of ["near", "far"] as Side[]) {
    const mine: number[][] = []
    for (let slot = 0; slot < slots; slot++) {
      const s = seconds(track, windows, side, slot)
      mine.push(s)
      players.push({ side, slot, cov: finish(s) })
    }
    // A pair covers a square when either partner does.
    const merged = mine[0].map((_, i) => Math.max(...mine.map((m) => m[i])))
    pairs[side] = finish(merged)
  }
  if (players.every((p) => p.cov.seconds.every((s) => s === 0))) return null
  return { players, pairs }
}

/** Distance moved between t0 and t1 with the pathStats jitter rule, and the tracked time. */
export function movedIn(track: TrackFrame[], side: Side, slot: number, t0: number, t1: number) {
  let distance = 0
  let anchor: Pt | null = null
  let anchorT = 0
  let firstT = -1
  let lastT = -1
  for (let i = lowerBound(track, t0); i < track.length && track[i].t <= t1; i++) {
    const f = track[i]
    const p = f[side][slot]
    if (!p) continue
    if (firstT < 0) firstT = f.t
    lastT = f.t
    if (!anchor) { anchor = p; anchorT = f.t; continue }
    const d = dist(anchor, p)
    const dt = f.t - anchorT
    if (dt > 1.5) { anchor = p; anchorT = f.t; continue }
    if (d >= 0.25) {
      if (d / Math.max(dt, 0.05) <= 8.5) distance += d
      anchor = p
      anchorT = f.t
    }
  }
  return { distance, trackedS: firstT < 0 ? 0 : lastT - firstT }
}

export interface RallyIntensity {
  rallyIndex: number
  id: string
  start: number
  winner: Side
  /** Metres per second per player in this rally; null when not tracked enough. */
  players: { side: Side; slot: number; ms: number | null }[]
}

/** Metres per second each player moved in each rally (window ±0.5 s). */
export function rallyIntensity(session: Session, result: AnalysisResult): RallyIntensity[] {
  const track = session.track ?? []
  const slots = session.settings.format === "doubles" ? 2 : 1
  return rallyWindows(result).map(({ rally, t0, t1 }) => {
    const players: RallyIntensity["players"] = []
    for (const side of ["near", "far"] as Side[]) {
      for (let slot = 0; slot < slots; slot++) {
        const { distance, trackedS } = movedIn(track, side, slot, t0, t1)
        // Need most of the window seen, else the number is a guess.
        const ok = trackedS >= 1 && trackedS >= 0.6 * (t1 - t0)
        players.push({ side, slot, ms: ok ? Math.round((distance / trackedS) * 100) / 100 : null })
      }
    }
    return { rallyIndex: rally.index, id: rally.id, start: rally.start, winner: rally.winner, players }
  })
}

/** Court rectangle (metres) of square `index` on a half, for drawing. Row r spans [r*CELL_M, min((r+1)*CELL_M, NET_Y)] from the net. */
export function cellRect(side: Side, index: number) {
  const r = Math.floor(index / COLS)
  const c = index % COLS
  const d0 = r * CELL_M
  const d1 = Math.min(NET_Y, d0 + CELL_M)
  const x = c * CELL_M
  const w = Math.min(COURT_W, x + CELL_M) - x
  return side === "near" ? { x, y: NET_Y + d0, w, h: d1 - d0 } : { x, y: NET_Y - d1, w, h: d1 - d0 }
}
