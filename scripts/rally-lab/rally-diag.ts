// Prints, for each hand-labelled rally ending, the hits and player activity around it.
// usage: npx tsx scripts/rally-lab/rally-diag.ts
import { readFileSync, readdirSync } from "fs"
import { buildResult, activityAt } from "../../lib/analysis/engine"
const dir = "scripts/rally-lab/lab-data/answer-key/"
const picks = JSON.parse(readFileSync(dir + "picks.json", "utf8"))
const cache: Record<string, any> = {}
for (const p of picks) {
  const f = dir + "db/answers/" + p.id + ".json"
  let a: any
  try { a = JSON.parse(readFileSync(f, "utf8")); a = a.data ?? a } catch { continue }
  const s = (cache[p.file] ??= JSON.parse(readFileSync(p.file, "utf8")))
  const r = (s.__r ??= buildResult(s))
  const a0 = p.start - 12, a1 = p.end + 8
  const hits = r.shots.filter((x: any) => x.t >= a0 && x.t <= a1).map((x: any) => `${(x.t - p.end).toFixed(1)}${x.rallyIndex === p.rally ? "*" : ""}`)
  const act: string[] = []
  for (let t = Math.floor(a0); t <= a1; t += 1) { const v = activityAt(s.track, t + 0.5, 0.5, 0.5); act.push(v == null ? "." : v < 1 ? "0" : v < 2 ? "1" : v < 3 ? "2" : v < 4 ? "3" : "#") }
  console.log(`${p.id.padEnd(13)} ${String(a.ended).padEnd(9)} end=${p.end} | hits rel end: ${hits.join(" ")}\n${" ".repeat(24)}act ${a0.toFixed(0)}..: ${act.join("")}`)
}
