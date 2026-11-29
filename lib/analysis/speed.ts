/**
 * Shot speeds from a phone video are rough estimates: a few frames of timing
 * error swing them by tens of km/h, and the lab saw 306–371 km/h "smashes"
 * (a mis-tracked hit, not a world record). So every shot speed shown to a user
 * goes through here: readings outside the believable range count as "not
 * measurable" (left out of fastest / averages, shown as "—"), and the rest are
 * rounded to 10 and shown as "≈ N km/h" with an "estimate" label.
 *
 * This does not change how a speed is computed (engine.initialSpeedKmh), only
 * which readings are trusted and how they are shown.
 */

/** Fastest believable club shot from phone video, km/h. Above this is a tracking error. */
export const SPEED_MAX_KMH = 260
/** Slowest reading worth showing, km/h. Below this the timing is noise. */
export const SPEED_MIN_KMH = 20

/** The reading if it is believable, else null. */
export function measurableKmh(v: number | null | undefined): number | null {
  return v != null && Number.isFinite(v) && v >= SPEED_MIN_KMH && v <= SPEED_MAX_KMH ? v : null
}

/** Rounded to the nearest 10 km/h, or null when not measurable. */
export function roundKmh(v: number | null | undefined): number | null {
  const m = measurableKmh(v)
  return m == null ? null : Math.round(m / 10) * 10
}

/** "≈ 180 km/h", or "—" when not measurable. */
export function fmtKmh(v: number | null | undefined): string {
  const r = roundKmh(v)
  return r == null ? "—" : `≈ ${r} km/h`
}

/** Highest believable reading among `vs`, or null. */
export function maxKmh(vs: (number | null | undefined)[]): number | null {
  let best: number | null = null
  for (const v of vs) {
    const m = measurableKmh(v)
    if (m != null && (best == null || m > best)) best = m
  }
  return best
}

/** Mean of the believable readings, rounded to 1 km/h, or null. */
export function avgKmh(vs: (number | null | undefined)[]): number | null {
  const ok = vs.map(measurableKmh).filter((v): v is number => v != null)
  return ok.length ? Math.round(ok.reduce((a, b) => a + b, 0) / ok.length) : null
}
