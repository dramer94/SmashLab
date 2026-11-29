// Picks rallies for the hand-labelled answer key (commentary accuracy).
// usage: npx tsx scripts/rally-lab/pick-rallies.ts <out.json> <session.json>:<VIDEO>:<n> ...
// Spreads picks evenly through each session; skips rallies under 2 shots or near off-camera stretches.
import { readFileSync, writeFileSync } from "fs"
import { buildResult } from "../../lib/analysis/engine"
const [out, ...specs] = process.argv.slice(2)
const names = JSON.parse(readFileSync("scripts/rally-lab/lab-data/names.json", "utf8"))
const picks: unknown[] = []
for (const spec of specs) {
  const [file, video, n] = spec.split(":")
  const s = JSON.parse(readFileSync(file, "utf8"))
  const r = buildResult(s)
  const off = (t: number) => (s.offCamera ?? []).some((c: { start: number; end: number }) => t >= c.start - 2 && t <= c.end + 2)
  const ok = r.rallies.filter((x) => x.shots.length >= 2 && !off(x.start) && !off(x.end + 2))
  const want = Number(n)
  const step = ok.length / want
  const nm = names.find((x: { file: string }) => file.endsWith(x.file.replace("lab-data/", ""))).names
  const idx = [...new Set(Array.from({ length: Math.min(want, ok.length) }, (_, i) => Math.floor(i * step + step / 2)))]
  for (const k of idx) {
    const x = ok[k]
    const last = x.shots[x.shots.length - 1]
    picks.push({
      id: `${video}-${Math.round(x.start)}`, video, file, rally: x.index, start: +x.start.toFixed(2), end: +x.end.toFixed(2), shots: x.shots.length,
      names: nm,
      guess: { winner: x.winner, winnerSource: x.winnerSource, lastSide: last.side, lastPlayer: last.playerIndex, landing: x.landing },
    })
  }
  console.log(video, file, "rallies", r.rallies.length, "usable", ok.length)
}
writeFileSync(out, JSON.stringify(picks, null, 1))
console.log(picks.length, "picked")
