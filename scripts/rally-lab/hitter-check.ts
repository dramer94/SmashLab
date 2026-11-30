// Scores who-hit-it (side, and which doubles partner) against labelled hits:
//  - answer key (answer-key/db/answers): who hit each rally's LAST shot (ended "yes"), by name;
//  - shot key (shot-key/db/answers, if Amer has answered it): `who` per shot, by name;
//  - eye key (lab-data/hitter-key.json, optional): hits judged from frames, by track slot
//    [{ video, t, side, slot }], so it scores the pick itself even where the track's
//    identities are mixed up.
// Each label is matched to the engine's shot nearest in time (≤ 0.4 s; none = "no shot").
// Runs the app's buildResult six ways: sound only / with the shuttle scan, each with
// hitter "legacy" (old rule), "moved" (default: old rule minus off-court spectators) and
// "shuttle" (side + partner from the shuttle at the hit, hitter.ts; opt-in). The scan = lab TrackNet points
// (lab-data/tracknet/<video>.json) packed like the browser does (packShuttle + buildFlight).
// usage: npx tsx scripts/rally-lab/hitter-check.ts   (VERBOSE=1 lists every label)
import { existsSync, readdirSync, readFileSync } from "fs"
import { buildResult, type BuildOptions } from "../../lib/analysis/engine"
import { buildFlight } from "../../lib/analysis/flight"
import { packShuttle } from "../../lib/analysis/shuttle-path"
import type { AnalysisResult, Session, Side } from "../../lib/analysis/types"

const L = "scripts/rally-lab/lab-data/"
type Names = Record<string, string>
interface Label { src: "last" | "shot" | "eye"; id: string; video: string; t: number; side: Side; slot: number | null; name?: string }

const readAnswers = (dir: string): Record<string, Record<string, unknown>> => {
  const out: Record<string, Record<string, unknown>> = {}
  if (!existsSync(dir)) return out
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const a = JSON.parse(readFileSync(dir + "/" + f, "utf8"))
    out[f.replace(/\.json$/, "")] = a.data ?? a
  }
  return out
}
const slotOf = (names: Names, who: string) => {
  const k = Object.keys(names).find((k) => names[k] === who)
  return k ? { side: (k.startsWith("near") ? "near" : "far") as Side, slot: Number(k.slice(-1)) } : null
}

/** Session files covering each video (names.json), to find the one holding time t. */
const sessionsList: { file: string; video: string }[] = JSON.parse(readFileSync(L + "names.json", "utf8"))
const sessions = new Map<string, Session>()
const load = (file: string): Session => {
  if (!sessions.has(file)) sessions.set(file, JSON.parse(readFileSync(file.startsWith("scripts/") ? file : "scripts/rally-lab/" + file, "utf8")))
  return sessions.get(file)!
}
const fileFor = (video: string, t: number) => {
  const all = sessionsList.filter((s) => s.video === video).map((s) => "scripts/rally-lab/" + s.file)
  // Prefer the session whose range holds t with the most room.
  return all.filter((f) => { const r = load(f).range; return t >= r.start && t <= r.end })
    .sort((a, b) => { const ra = load(a).range, rb = load(b).range; return Math.min(rb.end - t, t - rb.start) - Math.min(ra.end - t, t - ra.start) })[0]
}

const labels: (Label & { file: string })[] = []
// 1. Last shot of each rally that ended, by name.
const picks: { id: string; file: string; video: string; end: number; names: Names }[] = JSON.parse(readFileSync(L + "answer-key/picks.json", "utf8"))
const ak = readAnswers(L + "answer-key/db/answers")
for (const p of picks) {
  const a = ak[p.id]
  if (a?.ended !== "yes" || typeof a.last !== "string") continue
  const s = slotOf(p.names, a.last)
  if (s) labels.push({ src: "last", id: p.id, video: p.video, t: p.end, ...s, name: a.last, file: p.file })
}
// 2. Shot key, by name (if answered).
const sk = readAnswers(L + "shot-key/db/answers")
const shotPicks: { id: string; video: string; t: number; names: Names }[] = existsSync(L + "shot-key/picks.json") ? JSON.parse(readFileSync(L + "shot-key/picks.json", "utf8")) : []
for (const p of shotPicks) {
  const a = sk[p.id]
  if (!a || typeof a.who !== "string" || a.who === "unsure" || a.type === "nohit") continue
  const s = slotOf(p.names, a.who)
  const file = fileFor(p.video, p.t)
  if (s && file) labels.push({ src: "shot", id: p.id, video: p.video, t: p.t, ...s, name: a.who, file })
}
// 3. Eye key, by track slot.
if (existsSync(L + "hitter-key.json")) {
  for (const e of JSON.parse(readFileSync(L + "hitter-key.json", "utf8")) as { video: string; t: number; side: Side; slot: number | null }[]) {
    const file = fileFor(e.video, e.t)
    if (file) labels.push({ src: "eye", id: `${e.video}-${e.t}`, ...e, file })
  }
}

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

function run(scan: boolean, opts: BuildOptions) {
  const results = new Map<string, AnalysisResult>()
  for (const file of new Set(labels.map((l) => l.file))) {
    const s: Session = structuredClone(load(file))
    if (scan) {
      const video = s.video.name.replace(/\..*$/, "").replace("IMG_", "")
      const pts: { t: number; x: number; y: number }[] = JSON.parse(readFileSync(L + "tracknet/" + video + ".json", "utf8"))
      const w = onCamera(s)
      const inside = pts.filter((p) => w.some((x) => p.t >= x.start && p.t <= x.end))
      s.flight = buildFlight(inside, w)
      s.shuttlePath = packShuttle(inside)
    }
    results.set(file, buildResult(s, opts))
  }
  return labels.map((l) => {
    const shots = results.get(l.file)!.shots
    let best = null as (typeof shots)[number] | null
    for (const s of shots) if (Math.abs(s.t - l.t) <= 0.4 && (!best || Math.abs(s.t - l.t) < Math.abs(best.t - l.t))) best = s
    return { l, shot: best }
  })
}

const pct = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((a / b) * 100)}%)` : "—")
const rows: string[] = []
const byMode: Record<string, ReturnType<typeof run>> = {}
for (const scan of [false, true]) for (const hitter of ["legacy", "moved", "shuttle"] as const) {
  const name = `${scan ? "with scan " : "sound only"} ${hitter.padEnd(7)}`
  const res = run(scan, { hitter })
  byMode[name] = res
  for (const src of ["all", "last", "shot", "eye"] as const) {
    const mine = res.filter((x) => src === "all" || x.l.src === src)
    if (!mine.length) continue
    const found = mine.filter((x) => x.shot)
    const sideOk = found.filter((x) => x.shot!.side === x.l.side)
    const withSlot = found.filter((x) => x.l.slot != null)
    const playerOk = withSlot.filter((x) => x.shot!.side === x.l.side && x.shot!.playerIndex === x.l.slot)
    // Partner right given the side is right: the doubles pick on its own.
    const sideRight = withSlot.filter((x) => x.shot!.side === x.l.side)
    const partnerOk = sideRight.filter((x) => x.shot!.playerIndex === x.l.slot)
    const vids = [...new Set(mine.map((x) => x.l.video))].sort().map((v) => {
      const m = found.filter((x) => x.l.video === v && x.l.slot != null)
      return `${v.replace("IMG_", "")} ${m.filter((x) => x.shot!.side === x.l.side).length}/${m.filter((x) => x.shot!.side === x.l.side && x.shot!.playerIndex === x.l.slot).length}/${m.length}`
    }).join("  ")
    rows.push(`${name}  ${src.padEnd(4)} n=${String(mine.length).padStart(2)} shot found ${pct(found.length, mine.length).padEnd(12)} side ${pct(sideOk.length, found.length).padEnd(12)} player ${pct(playerOk.length, withSlot.length).padEnd(12)} partner|side ${pct(partnerOk.length, sideRight.length).padEnd(12)}  [video side/player/n: ${vids}]`)
  }
}
console.log(rows.join("\n"))
if (process.env.VERBOSE) {
  const modes = Object.keys(byMode)
  console.log("\nlabel".padEnd(26), "truth   ", modes.map((m) => m.replace(/\s+/g, "_").padEnd(20)).join(" "))
  labels.forEach((l, i) => {
    console.log(`${l.src} ${l.id}`.padEnd(25), `${l.side}${l.slot ?? "?"}`.padEnd(8), modes.map((m) => {
      const s = byMode[m][i].shot
      return (s ? `${s.side}${s.playerIndex} ${s.side === l.side ? (s.playerIndex === l.slot ? "OK" : "s ") : "--"} @${s.t.toFixed(2)}` : "no shot").padEnd(20)
    }).join(" "))
  })
}
