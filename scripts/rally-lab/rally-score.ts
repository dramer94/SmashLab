// Scores rally detection against the hand-labelled answer key (lab-data/answer-key).
// usage: npx tsx scripts/rally-lab/rally-score.ts [variant-json]
// Re-runs the app's own sound scan on lab-data/audio/<video>.f32 (48 kHz mono f32le,
// from ffmpeg) so detection settings can be tried without the browser.
import { readFileSync, existsSync } from "fs"
import { buildResult } from "../../lib/analysis/engine"
import { detectOnsets, type OnsetOptions } from "../../lib/analysis/audio"
import type { Session } from "../../lib/analysis/types"

export type Variant = { onset?: OnsetOptions; settings?: Partial<Session["settings"]>; label?: string }
const L = "scripts/rally-lab/lab-data/"
const picks = JSON.parse(readFileSync(L + "answer-key/picks.json", "utf8"))
const answers: Record<string, { ended: string }> = {}
for (const p of picks) {
  const f = L + "answer-key/db/answers/" + p.id + ".json"
  if (existsSync(f)) { const a = JSON.parse(readFileSync(f, "utf8")); answers[p.id] = a.data ?? a }
}
const audioCache: Record<string, Float32Array> = {}
function audio(video: string) {
  const f = L + "audio/" + video.replace("IMG_", "") + ".f32"
  if (!audioCache[f]) { const b = readFileSync(f); audioCache[f] = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4) }
  return audioCache[f]
}

export function score(v: Variant, verbose = false) {
  const files = [...new Set(picks.map((p: any) => p.file + "|" + p.video))] as string[]
  const results: Record<string, ReturnType<typeof buildResult>> = {}
  let rallies = 0
  for (const fv of files) {
    const [file, video] = fv.split("|")
    const s: Session = JSON.parse(readFileSync(file, "utf8"))
    if (v.onset) {
      const sr = 48000, a = audio(video)
      const s0 = Math.floor(s.range.start * sr), s1 = Math.min(a.length, Math.ceil(s.range.end * sr))
      s.onsets = detectOnsets(a.subarray(s0, s1), sr, s.range.start, v.onset)
    }
    if (v.settings) s.settings = { ...s.settings, ...v.settings }
    results[file] = buildResult(s)
    rallies += results[file].rallies.length
  }
  let ok = 0, n = 0
  const tally: Record<string, [number, number]> = {}
  for (const p of picks) {
    const a = answers[p.id]
    if (!a || a.ended === "unsure") continue
    const r = results[p.file]
    const T = p.end, cs = Math.max(p.start - 1.5, p.end - 9)
    const endNear = r.rallies.some((x) => Math.abs(x.end - T) <= 1)
    const endBefore = r.rallies.some((x) => x.end >= cs && x.end < T - 0.5)
    const shotsIn = r.shots.some((x) => x.t >= cs + 1 && x.t <= T + 0.5)
    const good = a.ended === "yes" ? endNear
      : a.ended === "continued" ? !endNear && shotsIn
      : a.ended === "before" ? !endNear && endBefore
      : a.ended === "none" ? !shotsIn : false
    n++; if (good) ok++
    const t = (tally[a.ended] ??= [0, 0]); t[1]++; if (good) t[0]++
    if (verbose) console.log(p.id.padEnd(13), a.ended.padEnd(9), good ? "ok" : "--")
  }
  return { label: v.label ?? JSON.stringify(v), ok, n, rallies, tally }
}

if (require.main === module) {
  const v: Variant = process.argv[2] ? JSON.parse(process.argv[2]) : {}
  const r = score(v, !!process.env.VERBOSE)
  console.log(`${r.label}: ${r.ok}/${r.n} right, ${r.rallies} rallies`, JSON.stringify(r.tally))
}
