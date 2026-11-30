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
