// One coach report per named player, combining every analysed part they appear in.
// usage: npx tsx combine-coach.ts <config.json> <out.json>
// config: [{ "file": "lab-data/s6054-0.json", "video": "IMG_6054", "names": { "near0": "AMER", "near1": "...", "far0": "...", "far1": "..." } }]
// Keys are side+slot as tracked in that session; a missing key = player not named (left out).
import { readFileSync, writeFileSync } from "node:fs"
import { buildResult, SHOT_LABELS } from "../../lib/analysis/engine.ts"
import { coachReport, type CoachTip } from "../../lib/analysis/coach.ts"
import { addCounts, emptyCounts, gamePlan, partnerPlan, playerCounts, profile, ratings, traits, average, conceptOf, weaknessStep, type Counts, type Profile } from "../../lib/analysis/scout.ts"
import type { Session, Side } from "../../lib/analysis/types.ts"

type Part = { file: string; video: string; names: Record<string, string> }
const [cfgPath, outPath] = process.argv.slice(2)
const parts: Part[] = JSON.parse(readFileSync(cfgPath, "utf8"))

/** Faster than this from a club phone video is a measuring error, not a smash. */
const MAX_KMH = 260
const mmss = (s: number) => `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`

interface PartReport {
  video: string
  range: string
  side: Side
  slot: number
  summary: string
  numbers: { label: string; value: string }[]
  tips: (CoachTip & { video: string })[]
  heat: [number, number][]
  highlights: { t: number; label: string; video: string; file: string; focus: string; names: Record<string, string> }[]
  shots: number
  byType: Record<string, number>
  smashKmh: number[]
  distanceM: number
  rallies: number
}
const byPlayer = new Map<string, PartReport[]>()
const counts = new Map<string, Counts>()
const partners = new Map<string, Set<string>>()
const opponents = new Map<string, Set<string>>() // "A|B" pairs faced

for (const part of parts) {
  const session: Session = JSON.parse(readFileSync(part.file, "utf8"))
  for (const side of ["near", "far"] as Side[]) {
    session.settings.players[side] = session.settings.players[side].map((p, slot) => ({ ...p, name: part.names[`${side}${slot}`] ?? p.name }))
  }
  const result = buildResult(session)
  for (const [key, name] of Object.entries(part.names)) {
    const side = key.slice(0, -1) as Side
    const slot = Number(key.slice(-1))
    const rep = coachReport(session, result, side, slot)
    counts.set(name, addCounts(counts.get(name) ?? emptyCounts(), playerCounts(session, result, side, slot)))
    const other = side === "near" ? "far" : "near"
    const mate = part.names[`${side}${1 - slot}`]
    if (mate) partners.set(name, (partners.get(name) ?? new Set()).add(mate))
    const opp = [part.names[`${other}0`], part.names[`${other}1`]].filter(Boolean).sort().join("|")
    if (opp) opponents.set(name, (opponents.get(name) ?? new Set()).add(opp))
    const mine = result.shots.filter((s) => s.side === side && s.playerIndex === slot && s.type !== "serve")
    const byType: Record<string, number> = {}
    for (const s of mine) byType[s.type] = (byType[s.type] ?? 0) + 1
    const stats = result.players.find((p) => p.side === side && p.playerIndex === slot)
    // Moment times are video times; label them with the video so they can be found.
    const where = { video: part.video, file: part.file, focus: key, names: part.names }
    const tag = (t: CoachTip) => ({ ...t, video: part.video, moments: t.moments.map((m) => ({ ...m, ...where, label: `${part.video} ${mmss(m.t)}` })) })
    // Highlights: this player's smashes (fastest first), else their attacking shots.
    const smashes = mine.filter((s) => s.type === "smash").sort((a, b) => (b.speedKmh ?? 0) - (a.speedKmh ?? 0))
    const attack = mine.filter((s) => ["drive", "push", "drop", "net"].includes(s.type))
    const highlights = (smashes.length ? smashes : attack).slice(0, 2).map((s) => ({ t: s.t - 2, label: `${SHOT_LABELS[s.type]} · ${part.video} ${mmss(s.t)}`, ...where }))
    // Where they stood during rallies, every 0.5 s, turned so their half is always the bottom one.
    const inRally = (t: number) => result.rallies.some((r) => t >= r.start - 0.3 && t <= r.end + 0.6)
    const heat: [number, number][] = []
    session.track.forEach((f, i) => {
      const p = f[side][slot]
      if (!p || i % 5 || !inRally(f.t)) return
      const q = side === "near" ? p : { x: 6.1 - p.x, y: 13.4 - p.y }
      heat.push([Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100])
    })
    const list = byPlayer.get(name) ?? []
    list.push({
      video: part.video,
      range: `${mmss(session.range.start)}–${mmss(session.range.end)}`,
      side, slot,
      summary: rep.summary,
      numbers: rep.numbers,
      tips: [...rep.strengths, ...rep.improve].map(tag),
      highlights,
      heat,
      shots: mine.length,
      byType,
      smashKmh: mine.filter((s) => s.type === "smash" && s.speedKmh != null && s.speedKmh <= MAX_KMH).map((s) => s.speedKmh!),
      distanceM: stats?.distanceM ?? 0,
      rallies: result.rallies.length,
    })
    byPlayer.set(name, list)
  }
}

const profiles: Record<string, Profile> = Object.fromEntries([...counts].map(([n, c]) => [n, profile(c)]))
const rated = ratings(profiles)
const groupAvg = average(Object.values(profiles))
// What to aim for next time, for the coach's "work on" tips.
const target = (title: string, p: Profile): { text: string; met: boolean } | null => {
  const r = (x: number | null) => (x == null ? "?" : `${Math.round(x * 100)}%`)
  const t = (text: string, met: boolean) => ({ text, met })
  if (/partner space/.test(title) && p.close != null) return t(`Under 1.3 m from your partner: ${r(p.close)} of the time now → aim for under 6%`, p.close < 0.06)
  if (/gap between you/.test(title) && p.wide != null) return t(`Over 5.5 m from your partner: ${r(p.wide)} now → aim for under 10%`, p.wide < 0.1)
  if (/moving earlier|first to the shuttle/.test(title) && p.move != null && groupAvg.move != null) return t(`Moving in rallies: ${p.move.toFixed(2)} m/s now → aim for ${groupAvg.move.toFixed(2)} m/s (the group's average)`, p.move >= groupAvg.move)
  if (/net when you can|own the net/.test(title) && p.net != null) { const goal = Math.max(groupAvg.net ?? 0.15, p.net + 0.05); return t(`Time near the net: ${r(p.net)} now → aim for ${r(goal)}`, p.net >= (groupAvg.net ?? 0.15)) }
  if (/Lift less|flatter shot/.test(title) && p.lift != null) return t(`Clears and lifts: ${r(p.lift)} of your shots now → aim for under 30%`, p.lift < 0.3)
  if (/smash from the back|Attack more from the back/.test(title) && p.smashBack != null) return t(`Smashes from the back: ${r(p.smashBack)} now → aim for 40%`, p.smashBack >= 0.4)
  return null
}
const out = [...byPlayer.entries()].map(([name, reps]) => {
  // A tip that shows up in several parts is a pattern, not a one-off.
  const groups = new Map<string, { kind: string; title: string; parts: (CoachTip & { video: string })[] }>()
  for (const r of reps) for (const t of r.tips) {
    const g = groups.get(t.title) ?? { kind: t.kind, title: t.title, parts: [] }
    g.parts.push(t)
    groups.set(t.title, g)
  }
  const ranked = [...groups.values()].map((g) => {
    const best = g.parts.reduce((a, b) => (b.weight > a.weight ? b : a))
    return {
      kind: g.kind,
      title: g.title,
      seenIn: g.parts.length,
      ofParts: reps.length,
      relative: g.parts.every((p) => p.relative),
      evidence: `${best.video}: ${best.evidence}`,
      why: best.why,
      drill: best.drill,
      moments: g.parts.flatMap((p) => p.moments).slice(0, 4),
      // Repeated beats one-off; a real finding beats a "compared with the others" one.
      score: g.parts.length * 10 + g.parts.reduce((a, p) => a + p.weight, 0) - (g.parts.every((p) => p.relative) ? 5 : 0),
    }
  }).sort((a, b) => b.score - a.score)
  const byType: Record<string, number> = {}
  for (const r of reps) for (const [k, v] of Object.entries(r.byType)) byType[k] = (byType[k] ?? 0) + v
  const smash = reps.flatMap((r) => r.smashKmh)
  const strengths = ranked.filter((t) => t.kind === "strength").slice(0, 3)
  // Drop a tip from one part when all their videos together already meet its target.
  const improve = ranked.filter((t) => t.kind === "improve")
    .map((t) => ({ ...t, goal: target(t.title, profiles[name]) }))
    .filter((t) => !t.goal?.met)
    .map(({ goal, ...t }) => ({ ...t, target: goal?.text ?? null, concept: conceptOf(t.title) }))
    .filter((t, i, a) => !t.concept || a.findIndex((x) => x.concept === t.concept) === i)
  const tr = traits(name, profiles, rated)
  // Fill the plan from their weakest areas across all videos, skipping what a tip already covers.
  for (const w of tr.weaknesses) {
    if (improve.length >= 3) break
    const step = weaknessStep(w.key, profiles[name], groupAvg)
    if (!step || improve.some((t) => t.concept === step.concept)) continue
    improve.push({ kind: "improve", title: step.title, seenIn: 0, ofParts: reps.length, relative: true, evidence: `Across all your videos: ${w.detail}.`, why: step.why, drill: step.drill, moments: [], score: 0, target: step.target, concept: step.concept })
  }
  improve.splice(3)
  const mates = [...(partners.get(name) ?? [])].map((m) => ({ name: m, plan: partnerPlan(name, m, profiles, rated) }))
  const opps = [...(opponents.get(name) ?? [])].map((pair) => ({ pair: pair.split("|"), ...gamePlan(pair.split("|") as [string, string], profiles, rated) }))
  return {
    name,
    videos: [...new Set(reps.map((r) => r.video))],
    parts: reps.map(({ tips, highlights, heat, ...r }) => r),
    heat: reps.flatMap((r) => r.heat),
    highlights: reps.flatMap((r) => r.highlights).slice(0, 3),
    totals: {
      shots: reps.reduce((a, r) => a + r.shots, 0),
      byType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [SHOT_LABELS[k as keyof typeof SHOT_LABELS] ?? k, v])),
      smashes: byType.smash ?? 0,
      smashPace: profiles[name].smashPace,
      distanceM: Math.round(reps.reduce((a, r) => a + r.distanceM, 0)),
    },
    summary: improve.length
      ? `Main thing to work on: ${improve[0].title.toLowerCase()} (seen in ${improve[0].seenIn} of ${reps.length} parts).${strengths.length ? ` Keep doing: ${strengths[0].title.toLowerCase()}.` : ""}`
      : strengths.length ? `Nothing stood out to fix. Keep doing: ${strengths[0].title.toLowerCase()}.` : "Not enough tracked play to give advice.",
    strengths,
    improve,
    skills: tr.all,
    traits: { strengths: tr.strengths, weaknesses: tr.weaknesses },
    partners: mates,
    opponents: opps,
    profile: profiles[name],
    thin: profiles[name].shots < 15,
  }
})
writeFileSync(outPath, JSON.stringify(out, null, 2))
for (const p of out) console.log(`${p.name.padEnd(10)} ${p.parts.length} parts, ${p.totals.shots} shots — ${p.summary}`)
