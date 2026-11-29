// Prints rally commentary for two lab sessions, with the user's hand-labelled
// endings (answer key) applied as tap-sheet answers where the rallies match.
// usage: npx tsx scripts/rally-lab/commentary-check.ts
// Reads lab-data from the main checkout (read-only); LAB_DIR overrides it.
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { buildResult } from "../../lib/analysis/engine"
import { isTapChecked, rallyCommentary } from "../../lib/analysis/commentary"
import type { EndingHow, RallyEnding, Session, Side } from "../../lib/analysis/types"

const LAB = process.env.LAB_DIR ?? "/Users/amer/Cursor Project/Badminton League/smashlab/scripts/rally-lab/lab-data"
const FILES = ["s6058-0.json", "s6054-0.fixed.json"]

interface Pick { id: string; file: string; start: number; end: number; names: Record<string, string> }
interface Answer { ended?: string; winner?: Side; how?: EndingHow; last?: string }

const picks: Pick[] = JSON.parse(readFileSync(join(LAB, "answer-key/picks.json"), "utf8"))
const answer = (id: string): Answer | null => {
  const f = join(LAB, "answer-key/db/answers", id + ".json")
  if (!existsSync(f)) return null
  const a = JSON.parse(readFileSync(f, "utf8"))
  return a.data ?? a
}
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`

const ruleCounts: Record<string, number> = {}
for (const file of FILES) {
  const raw = JSON.parse(readFileSync(join(LAB, file), "utf8"))
  const session: Session = raw.session ?? raw
  const mine = picks.filter((p) => p.file.endsWith("/" + file))
  const names = mine[0]?.names
  if (names) {
    for (const side of ["near", "far"] as Side[]) {
      session.settings.players[side] = session.settings.players[side].map((p, i) => ({ ...p, name: names[side + i] ?? p.name }))
    }
  }
  const slotOf = (name?: string) => {
    const k = Object.entries(names ?? {}).find(([, v]) => v === name)?.[0]
    return k ? { side: k.replace(/\d/, "") as Side, playerIndex: Number(k.slice(-1)) } : null
  }
  // Your pair: the side Amer played on, else near.
  const me: Side = slotOf("AMER")?.side ?? "near"

  // First pass to find rally ids, then apply the hand labels as tap-sheet endings.
  const before = buildResult(session)
  const endings: Record<string, RallyEnding> = {}
  let matched = 0, labelled = 0
  for (const p of mine) {
    const a = answer(p.id)
    if (!a || a.ended !== "yes") continue
    labelled++
    const r = before.rallies.find((x) => Math.abs(x.start - p.start) < 1 || (p.start >= x.start - 0.3 && p.start <= x.end + 0.3))
    if (!r) { console.log(`  (no rally matches ${p.id} at ${p.start}s)`); continue }
    matched++
    endings[r.id] = { winner: a.winner ?? null, how: a.how ?? null, lastBy: slotOf(a.last) }
  }
  session.endings = endings
  const result = buildResult(session)
  const notes = rallyCommentary(session, result, { side: me })
  const tapped = result.rallies.filter(isTapChecked).length

  console.log(`\n=== ${file}  (your pair: ${me}; hand labels matched ${matched} of ${labelled}; tap-checked ${tapped} of ${result.rallies.length} rallies)`)
  for (const r of result.rallies) {
    const ns = notes.filter((n) => n.rallyId === r.id)
    for (const n of ns) {
      ruleCounts[n.rule] = (ruleCounts[n.rule] ?? 0) + 1
      const tag = n.kind === "positioning" ? `  [${n.formation}]` : `#${String(r.index + 1).padStart(2)}`
      const tip = n.tip ? `  -> ${n.tip}` : ""
      console.log(`${tag} ${fmt(r.start)} ${n.tone.padEnd(7)} ${n.confidence.padEnd(4)} ${n.rule.padEnd(19)} ${n.line}${tip}`)
    }
  }
}
console.log("\nRule counts:", Object.entries(ruleCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", "))
