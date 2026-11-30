// Shuttle-flight rally rules: the browser twin of the lab's regroup() in
// scripts/rally-lab/rally-score.ts (answer key 11/28 -> 18/28).
//
// The optional shuttle scan (tracknet.ts) finds the shuttle in every frame.
// Only a MOVING shuttle counts (a resting or hand-held one sits still), and
// what is kept is tiny: how many moving points fell in each 0.5 s bin. From
// that, the sound-based rally groups are joined, dropped and trimmed:
//
//   JOIN  two groups up to 10 s apart when the shuttle flew in >= 60% of the gap
//   DROP  a group when it flew in < 30% of its time (+-0.5 s): not a rally
//   TRIM  trailing hits with flight in < 25% of the 2 s around them
//
// Pure (no DOM), so it runs in tsx checks: scripts/rally-lab/flight-check.ts.

/** Moving-shuttle counts per bin; -1 = not scanned (off camera, outside the range). */
export interface Flight {
  /** Video time of bin 0 (a multiple of the bin length). */
  start: number
  bins: number[]
}

export const FLIGHT_DEFAULTS = {
  /** Bin length, seconds. */
  binS: 0.5,
  /** Moving points a bin needs to count as "flight seen". */
  minPoints: 2,
  /** A point is moving when a neighbour within this time... */
  neighbourS: 0.12,
  /** ...is at least this far per 1/30 s (normalised 0..1 image units). */
  minMove: 0.012,
  /** JOIN: groups at most this far apart (s)... */
  joinGapS: 10,
  /** ...with flight seen in at least this share of the gap's bins. */
  join: 0.6,
  /** DROP: flight seen in less than this share of [first - pad, last + pad]. */
  drop: 0.3,
  dropPadS: 0.5,
  /** TRIM: trailing hit with flight seen in less than this share of [hit - win, hit + win]. */
  trim: 0.25,
  trimWinS: 1,
}
export type FlightRules = typeof FLIGHT_DEFAULTS

/**
 * Bins the moving shuttle points. `scanned` are the stretches actually looked
 * at; bins outside them are -1 (unknown), so they neither prove nor disprove flight.
 */
export function buildFlight(
  points: { t: number; x: number; y: number }[],
  scanned: { start: number; end: number }[],
  rules: Partial<FlightRules> = {}
): Flight {
  const r = { ...FLIGHT_DEFAULTS, ...rules }
  const pts = [...points].sort((a, b) => a.t - b.t)
  if (!scanned.length) return { start: 0, bins: [] }
  const from = Math.min(...scanned.map((s) => s.start))
  const to = Math.max(...scanned.map((s) => s.end))
  const start = Math.floor(from / r.binS) * r.binS
  const n = Math.max(0, Math.ceil((to - start) / r.binS))
  const bins = new Array<number>(n).fill(-1)
  for (const s of scanned) {
    for (let i = Math.max(0, Math.floor((s.start - start) / r.binS)); i < Math.min(n, Math.ceil((s.end - start) / r.binS)); i++) bins[i] = 0
  }
  pts.forEach((p, i) => {
    const moving = isMoving(pts, i, r)
    const b = Math.floor((p.t - start) / r.binS)
    if (moving && b >= 0 && b < n && bins[b] >= 0) bins[b]++
  })
  return { start, bins }
}

/**
 * The "moving shuttle" rule: point i of a time-sorted list counts when a
 * neighbour within `neighbourS` is at least `minMove` away per 1/30 s.
 * A resting or hand-held shuttle sits still and fails it.
 */
export function isMoving(
  pts: { t: number; x: number; y: number }[],
  i: number,
  rules: Partial<FlightRules> = {}
): boolean {
  const r = { ...FLIGHT_DEFAULTS, ...rules }
  const p = pts[i]
  return [pts[i - 1], pts[i + 1]].some(
    (q) => !!q && Math.abs(q.t - p.t) <= r.neighbourS && Math.hypot(q.x - p.x, q.y - p.y) / (Math.abs(q.t - p.t) * 30) >= r.minMove
  )
}

/** Share of scanned bins in [a, b] with flight seen; null when none of it was scanned. */
export function flightSeen(flight: Flight, a: number, b: number, rules: Partial<FlightRules> = {}): number | null {
  const r = { ...FLIGHT_DEFAULTS, ...rules }
  let seen = 0, known = 0
  for (let i = Math.floor((a - flight.start) / r.binS); i < Math.ceil((b - flight.start) / r.binS); i++) {
    // Before the first or after the last bin = outside what was scanned.
    const v = i >= 0 && i < flight.bins.length ? flight.bins[i] : -1
    if (v < 0) continue
    known++
    if (v >= r.minPoints) seen++
  }
  return known ? seen / known : null
}

export interface ApplyFlightOptions extends Partial<FlightRules> {
  /** First-shot ids of rallies the user already answered or fixed: never joined, dropped or trimmed. */
  keep?: Set<string>
  /** True when a camera cut falls between two times (a cut always ends a rally). */
  cutBetween?: (a: number, b: number) => boolean
}

/**
 * JOIN, DROP and TRIM the rally groups (each a time-sorted list of hits) by
 * shuttle flight. Hits the user added by hand are never removed.
 */
export function applyFlight<T extends { t: number; id?: string; manual?: boolean }>(
  groups: T[][],
  flight: Flight,
  opts: ApplyFlightOptions = {}
): T[][] {
  const r = { ...FLIGHT_DEFAULTS, ...opts }
  const locked = (g: T[]) => !!(g[0]?.id && opts.keep?.has(g[0].id))
  const seen = (a: number, b: number) => flightSeen(flight, a, b, r)

  const joined: T[][] = []
  const lockedAt: boolean[] = []
  for (const g of groups) {
    if (!g.length) continue
    const prev = joined[joined.length - 1]
    const last = prev?.[prev.length - 1]
    const s = last ? seen(last.t, g[0].t) : null
    if (prev && last && !lockedAt[lockedAt.length - 1] && !locked(g) && g[0].t - last.t <= r.joinGapS &&
        !opts.cutBetween?.(last.t, g[0].t) && s != null && s >= r.join) {
      prev.push(...g)
    } else {
      joined.push([...g])
      lockedAt.push(locked(g))
    }
  }

  const out: T[][] = []
  joined.forEach((g, gi) => {
    if (lockedAt[gi]) return void out.push(g)
    const s = seen(g[0].t - r.dropPadS, g[g.length - 1].t + r.dropPadS)
    if (s != null && s < r.drop) {
      const manual = g.filter((x) => x.manual)
      if (manual.length) out.push(manual)
      return
    }
    while (g.length > 1 && !g[g.length - 1].manual) {
      const t = g[g.length - 1].t
      const w = seen(t - r.trimWinS, t + r.trimWinS)
      if (w == null || w >= r.trim) break
      g.pop()
    }
    out.push(g)
  })
  return out
}
