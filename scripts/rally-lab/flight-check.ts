// Proves the app's flight rules (lib/analysis/flight.ts, wired into buildResult)
// match the lab's regroup() in rally-score.ts: injects session.flight built from
// the lab's TrackNet runs (lab-data/tracknet/<video>.json) into each answer-key
// session and scores the app's own rallies. Lab result: 18/28.
// usage: npx tsx scripts/rally-lab/flight-check.ts   (VERBOSE=1 for each rally;
// POINTS_6058=<file.json> uses other shuttle points, e.g. from the browser scan)
import { readFileSync, existsSync } from "fs"
import { buildResult } from "../../lib/analysis/engine"
import { buildFlight } from "../../lib/analysis/flight"
import type { Session } from "../../lib/analysis/types"

const L = "scripts/rally-lab/lab-data/"
const picks: { id: string; file: string; video: string; start: number; end: number }[] = JSON.parse(readFileSync(L + "answer-key/picks.json", "utf8"))
const answers: Record<string, { ended: string }> = {}
for (const p of picks) {
  const f = L + "answer-key/db/answers/" + p.id + ".json"
  if (existsSync(f)) { const a = JSON.parse(readFileSync(f, "utf8")); answers[p.id] = a.data ?? a }
}

/** The range minus the off-camera stretches: what the browser scan looks at. */
function onCamera(s: Session) {
  const out: { start: number; end: number }[] = []
  let t = s.range.start
  for (const c of [...(s.offCamera ?? [])].sort((a, b) => a.start - b.start)) {
    if (c.start > t) out.push({ start: t, end: Math.min(c.start, s.range.end) })
    t = Math.max(t, c.end)
  }
  if (t < s.range.end) out.push({ start: t, end: s.range.end })
  return out
}

export function check(useFlight: boolean, verbose = false) {
  const results: Record<string, ReturnType<typeof buildResult>> = {}
  let rallies = 0
  for (const fv of [...new Set(picks.map((p) => p.file + "|" + p.video))]) {
    const [file, video] = fv.split("|")
    const s: Session = JSON.parse(readFileSync(file, "utf8"))
    if (useFlight) {
      const pts: { t: number; x: number; y: number }[] = JSON.parse(readFileSync(process.env["POINTS_" + video.replace("IMG_", "")] ?? L + "tracknet/" + video.replace("IMG_", "") + ".json", "utf8"))
      const scanned = onCamera(s)
      s.flight = buildFlight(pts.filter((p) => scanned.some((w) => p.t >= w.start && p.t <= w.end)), scanned)
    }
    results[file] = buildResult(s)
    rallies += results[file].rallies.length
  }
  // Same marking as rally-score.ts.
  let ok = 0, n = 0
  const tally: Record<string, [number, number]> = {}
  for (const p of picks) {
    const a = answers[p.id]
    if (!a || a.ended === "unsure") continue
    const groups = results[p.file].rallies.map((x) => x.shots.map((s) => s.t))
    const T = p.end, cs = Math.max(p.start - 1.5, p.end - 9)
    const ends = groups.map((g) => g[g.length - 1])
    const endNear = ends.some((e) => Math.abs(e - T) <= 1)
    const endBefore = ends.some((e) => e >= cs && e < T - 0.5)
    const shotsIn = groups.some((g) => g.some((t) => t >= cs + 1 && t <= T + 0.5))
    const good = a.ended === "yes" ? endNear
      : a.ended === "continued" ? !endNear && shotsIn
      : a.ended === "before" ? !endNear && endBefore
      : a.ended === "none" ? !shotsIn : false
    n++; if (good) ok++
    const t = (tally[a.ended] ??= [0, 0]); t[1]++; if (good) t[0]++
    if (verbose) console.log(p.id.padEnd(13), a.ended.padEnd(9), good ? "ok" : "--")
  }
  return { ok, n, rallies, tally }
}

if (require.main === module) {
  for (const f of [false, true]) {
    const r = check(f, !!process.env.VERBOSE && f)
    console.log(`${f ? "with flight" : "sound only "}: ${r.ok}/${r.n} right, ${r.rallies} rallies`, JSON.stringify(r.tally))
  }
}
