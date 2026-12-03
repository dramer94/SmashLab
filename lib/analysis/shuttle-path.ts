// The shuttle's path kept from the TrackNet scan, small enough to share.
//
// The scan finds the shuttle in up to 30 frames a second. Kept: only MOVING
// points (flight.ts `isMoving`, so a resting or hand-held shuttle is left out),
// one per 1/15 s, as runs of evenly spaced points in 1/1000 of the frame.
// Gaps up to 0.2 s inside a run are filled in a straight line; a longer gap
// starts a new run. Measured on three club videos: 8–10 KB of JSON per 5 minutes
// (ceiling if the shuttle flew and was seen 60 % of the time: ~22 KB).
//
// Pure (no DOM): scripts can import it.
import { isMoving } from "./flight"
import type { Session, ShuttlePath } from "./types"

export interface ShuttlePoint { t: number; x: number; y: number }

const FPS = 15
/** Longest gap (in 1/15 s steps) filled inside one run. */
const MAX_FILL = 3

export function packShuttle(points: { t: number; x: number; y: number }[]): ShuttlePath {
  const pts = [...points].sort((a, b) => a.t - b.t)
  // One moving point per 1/15 s slot (the first one seen).
  const slots: { k: number; x: number; y: number }[] = []
  pts.forEach((p, i) => {
    if (!isMoving(pts, i)) return
    const k = Math.round(p.t * FPS)
    if (slots.length && slots[slots.length - 1].k >= k) return
    slots.push({ k, x: Math.round(Math.max(0, Math.min(1, p.x)) * 1000), y: Math.round(Math.max(0, Math.min(1, p.y)) * 1000) })
  })
  const runs: ShuttlePath["runs"] = []
  let cur: { k0: number; last: { k: number; x: number; y: number }; xy: number[] } | null = null
  const close = () => {
    if (cur && cur.xy.length >= 4) runs.push({ t: Math.round((cur.k0 / FPS) * 1000) / 1000, xy: cur.xy })
    cur = null
  }
  for (const s of slots) {
    const gap: number = cur ? s.k - cur.last.k : Infinity
    if (!cur || gap > MAX_FILL + 1) {
      close()
      cur = { k0: s.k, last: s, xy: [s.x, s.y] }
      continue
    }
    for (let j = 1; j < gap; j++) {
      const f = j / gap
      cur.xy.push(Math.round(cur.last.x + (s.x - cur.last.x) * f), Math.round(cur.last.y + (s.y - cur.last.y) * f))
    }
    cur.xy.push(s.x, s.y)
    cur.last = s
  }
  close()
  return { v: 1, fps: FPS, runs }
}

export function unpackShuttle(path: ShuttlePath): ShuttlePoint[] {
  const out: ShuttlePoint[] = []
  for (const r of path.runs) {
    for (let i = 0; i + 1 < r.xy.length; i += 2) {
      out.push({ t: Math.round((r.t + i / 2 / path.fps) * 1000) / 1000, x: r.xy[i] / 1000, y: r.xy[i + 1] / 1000 })
    }
  }
  return out
}

/**
 * Picture distance per 1/15 s above which a step is a false jump (the scan
 * hopping to a ceiling light, a white shoe or a shirt logo), in frame widths with
 * y scaled to 16:9. Real steps: median ~0.03; a near-court smash ~0.15.
 */
const JUMP = 0.18
const dist = (a: ShuttlePoint, b: ShuttlePoint) => Math.hypot(a.x - b.x, (a.y - b.y) * 9 / 16)

/** True when b can't follow a: too far in the picture for the time between them. */
export function isJump(a: ShuttlePoint, b: ShuttlePoint): boolean {
  return dist(a, b) > JUMP * Math.max(1, (b.t - a.t) * FPS)
}

/**
 * Removes the scan's false points: single points that jump out and straight back
 * (spikes), then short islands (< 4 points) cut off by false jumps on both sides.
 * For DRAWING only (overlay model): the hitter pick needs the raw points near the
 * racquet, where a real direction change can look like a jump. Pure; keeps the order.
 */
export function cleanShuttle(points: ShuttlePoint[]): ShuttlePoint[] {
  // packShuttle fills gaps of up to 0.27 s with a straight line. When the scan lost
  // the shuttle and picked up a light, that fill is a long ruler-straight bridge
  // (equal steps) spanning more than one false jump: drop it and break there.
  const cut = new Set<ShuttlePoint>()
  const step = 1 / FPS + 0.01
  const same = (a: ShuttlePoint, b: ShuttlePoint, c: ShuttlePoint) =>
    c.t - b.t < step && b.t - a.t < step && Math.abs(c.x - b.x - (b.x - a.x)) <= 0.002 && Math.abs(c.y - b.y - (b.y - a.y)) <= 0.002
  const fillDrop = new Set<ShuttlePoint>()
  for (let i = 0; i + 2 < points.length; ) {
    let j = i + 1
    while (j + 1 < points.length && same(points[j - 1], points[j], points[j + 1])) j++
    if (j - i >= 2 && dist(points[i], points[j]) > JUMP) {
      for (let k = i + 1; k < j; k++) fillDrop.add(points[k])
      cut.add(points[j])
    }
    i = Math.max(i + 1, j)
  }
  let pts = fillDrop.size ? points.filter((p) => !fillDrop.has(p)) : points
  for (let pass = 0; pass < 2; pass++) {
    pts = pts.filter((p, i, a) => {
      if (i === 0 || i === a.length - 1) return true
      const prev = a[i - 1], next = a[i + 1]
      if (next.t - prev.t > 0.3) return true
      const out = dist(prev, p), back = dist(p, next), across = dist(prev, next)
      // Out and straight back: a long one (both steps false jumps), or a shorter one
      // (> 0.06) that lands back within a quarter of the way. A real shuttle never does.
      return !((isJump(prev, p) && isJump(p, next) && across < Math.min(out, back) / 2) ||
        (out > 0.06 && back > 0.06 && across < Math.min(out, back) / 4))
    })
  }
  // Pieces between jumps (or gaps > 0.25 s); a short piece fenced by a jump is false.
  const pieces: { pts: ShuttlePoint[]; jumpIn: boolean; jumpOut: boolean }[] = []
  for (const p of pts) {
    const last = pieces[pieces.length - 1]
    const prev = last?.pts[last.pts.length - 1]
    if (prev && p.t - prev.t <= 0.25 && !isJump(prev, p) && !cut.has(p)) last.pts.push(p)
    else {
      const jump = !!prev && (cut.has(p) || p.t - prev.t <= 0.25)
      if (last) last.jumpOut = jump
      pieces.push({ pts: [p], jumpIn: jump, jumpOut: false })
    }
  }
  // A fenced piece that barely moves is a light or a white mark, not a flying shuttle.
  // (Most of its points within 0.03 of its middle point; one stray point allowed.)
  const still = (c: ShuttlePoint[]) => {
    const mid = (k: "x" | "y") => [...c].sort((a, b) => a[k] - b[k])[c.length >> 1][k]
    const m = { t: 0, x: mid("x"), y: mid("y") }
    return c.filter((p) => dist(p, m) < 0.03).length >= c.length * 0.75
  }
  return pieces.filter((c) => !(c.jumpIn || c.jumpOut) || (c.pts.length >= 4 && !still(c.pts))).flatMap((c) => c.pts)
}

const memo = new WeakMap<ShuttlePath, ShuttlePoint[]>()

/**
 * Time-sorted shuttle points for drawing: the scan's path when there is one,
 * else the older sparse `session.shuttle`. `dense` says which.
 */
export function shuttlePoints(session: Session): { points: ShuttlePoint[]; dense: boolean } {
  const path = session.shuttlePath
  if (path?.v === 1 && path.runs?.length) {
    let pts = memo.get(path)
    if (!pts) {
      pts = unpackShuttle(path)
      memo.set(path, pts)
    }
    return { points: pts, dense: true }
  }
  return { points: session.shuttle ?? [], dense: false }
}

function lowerBound(arr: { t: number }[], t: number) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Points with a <= t < b (time-sorted input). */
export function pointsBetween(points: ShuttlePoint[], a: number, b: number): ShuttlePoint[] {
  return points.slice(lowerBound(points, a), lowerBound(points, b))
}

/** Fewest points a flight graph needs; with less, no graph is drawn. */
export const MIN_PROFILE_POINTS = 8

/**
 * The shuttle's on-screen height over the `windowS` seconds up to `t`:
 * `h` is 0 at the bottom of the frame, 1 at the top. No units: it is where the
 * shuttle is in the picture, not its height above the floor. Null when fewer
 * than MIN_PROFILE_POINTS points fall in the window.
 */
export function flightProfile(points: ShuttlePoint[], t: number, windowS = 3): { t: number; h: number }[] | null {
  const seg = pointsBetween(points, t - windowS, t + 0.001)
  if (seg.length < MIN_PROFILE_POINTS) return null
  return seg.map((p) => ({ t: p.t, h: 1 - p.y }))
}
