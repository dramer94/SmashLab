// Calibration check for the player score (lib/analysis/score.ts): runs real club
// sessions from lab-data through buildResult and prints every player's raw inputs,
// rings, score and level, so the ANCHORS table can be tuned to put club players
// mostly in Social / Club. Also checks a few rules (levels, minimums, empty session).
// usage: npx tsx scripts/rally-lab/score-check.ts
import { readFileSync, existsSync } from "fs"
import { buildResult } from "../../lib/analysis/engine"
import { coverage, rallyIntensity } from "../../lib/analysis/coverage"
import { levelOf, playerScore, scoreInputs } from "../../lib/analysis/score"
import type { Session, Side } from "../../lib/analysis/types"

const L = "scripts/rally-lab/lab-data/"
const FILES = ["s6054-0.fixed.json", "s6055-0.fixed.json", "s6055-300.fixed.json", "s6058-0.json"]

let fails = 0
const expect = (ok: boolean, what: string) => { if (!ok) { fails++; console.log("  FAIL", what) } }

const levels: Record<string, number> = {}
for (const f of FILES) {
  if (!existsSync(L + f)) { console.log(`${f}: missing (lab-data not present), skipped`); continue }
  const s: Session = JSON.parse(readFileSync(L + f, "utf8"))
  const r = buildResult(s)
  const cov = coverage(s, r)
  const ri = rallyIntensity(s, r)
  console.log(`\n${f}  ${s.settings.format}, ${r.rallies.length} rallies, ${r.shots.length} shots, pair cover near ${cov?.pairs.near.pct}% far ${cov?.pairs.far.pct}%, rallies with movement ${ri.filter((x) => x.players.some((p) => p.ms != null)).length}`)
  const slots = s.settings.format === "doubles" ? 2 : 1
  for (const side of ["near", "far"] as Side[]) {
    for (let slot = 0; slot < slots; slot++) {
      const x = scoreInputs(s, r, side, slot)
      const sc = playerScore(s, r, side, slot)
      const raw = [
        x.attack ? `reply ${x.attack.medianS.toFixed(2)}s quick ${Math.round(x.attack.quickShare * 100)}% (n${x.attack.n})` : "attack —",
        x.moveMs != null ? `move ${x.moveMs.toFixed(2)}m/s` : "move —",
        x.coverPct != null ? `cover ${x.coverPct}%` : "cover —",
        x.stamina != null ? `stamina ${x.stamina.toFixed(2)}` : "stamina —",
        `ends ${x.won}/${x.ends}`,
      ].join(", ")
      const rings = sc ? sc.rings.map((g) => `${g.label} ${g.value ?? "—"}`).join(" · ") : ""
      console.log(`  ${side}${slot + 1}: ${sc ? `${sc.score} ${sc.level}` : "not enough play"}  [${rings}]  ${raw}`)
      if (sc) {
        levels[sc.level] = (levels[sc.level] ?? 0) + 1
        expect(sc.score >= 0 && sc.score <= 100, "score in 0..100")
        expect(sc.rings.filter((g) => g.value != null).length >= 2, "≥ 2 rings")
      }
    }
  }
}

// Rules that don't need lab data.
expect(levelOf(0) === "Starter" && levelOf(39) === "Starter" && levelOf(40) === "Social", "Starter/Social edge")
expect(levelOf(55) === "Club" && levelOf(70) === "League" && levelOf(85) === "Elite" && levelOf(100) === "Elite", "level edges")
const empty = { version: 1, track: [], onsets: [], manualShots: [], edits: {}, winners: {}, range: { start: 0, end: 10 }, settings: { format: "singles", sensitivityDb: 0, rallyGapS: 3, firstServer: "near", players: { near: [{ name: "A", weightKg: 65 }], far: [{ name: "B", weightKg: 65 }] } }, corners: [], warnings: [], detection: { near: 0, far: 0 }, hasAudio: true } as unknown as Session
const er = buildResult(empty)
expect(playerScore(empty, er, "near", 0) === null, "empty session → null")
expect(coverage(empty, er) === null, "empty session → no coverage")

// Steadiness only appears with known endings: mark every rally of 6058 as won by
// whoever hit last (as if tapped in the sheet) and check the ring turns on.
if (existsSync(L + "s6058-0.json")) {
  const s: Session = JSON.parse(readFileSync(L + "s6058-0.json", "utf8"))
  const r0 = buildResult(s)
  s.winners = Object.fromEntries(r0.rallies.map((r) => [r.id, r.shots[r.shots.length - 1].side]))
  const sc = playerScore(s, buildResult(s), "near", 0)
  const st = sc?.rings.find((g) => g.key === "steadiness")
  console.log(`\nSteadiness with tapped endings (6058 near1): ${st?.value ?? "—"} (${st?.note})`)
  expect(st?.value != null, "steadiness shows once endings are known")
}

console.log(`\nLevels: ${Object.entries(levels).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`)
console.log(fails ? `${fails} check(s) failed` : "All checks passed")
process.exit(fails ? 1 : 0)
