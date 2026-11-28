import { dist, depthFromNet } from "./geometry"
import type { AnalysisResult, Session, ShotType, Side } from "./types"

/**
 * Scouting: a player's game as counts (so several videos add up), how it compares
 * with the group, and from that: strengths, weaknesses, how to play with a partner
 * and how to play against an opponent. Rules only, from the analysis numbers.
 */

const ATTACK: ShotType[] = ["smash", "drop", "net", "drive", "push"]
const LIFTS: ShotType[] = ["clear", "lift"]

/** Counts for one player; add two of these to combine videos. */
export interface Counts {
  rallyS: number
  distM: number
  half: number
  net: number
  back: number
  shots: number
  byType: Partial<Record<ShotType, number>>
  fromBack: number
  smashFromBack: number
  smashFlights: number[]
  pairN: number
  pairClose: number
  pairWide: number
  sideBySide: number
  frontBack: number
}

export const emptyCounts = (): Counts => ({
  rallyS: 0, distM: 0, half: 0, net: 0, back: 0, shots: 0, byType: {}, fromBack: 0, smashFromBack: 0,
  smashFlights: [], pairN: 0, pairClose: 0, pairWide: 0, sideBySide: 0, frontBack: 0,
})

export function addCounts(a: Counts, b: Counts): Counts {
  const byType = { ...a.byType }
  for (const [k, v] of Object.entries(b.byType)) byType[k as ShotType] = (byType[k as ShotType] ?? 0) + (v ?? 0)
  return {
    rallyS: a.rallyS + b.rallyS, distM: a.distM + b.distM, half: a.half + b.half, net: a.net + b.net, back: a.back + b.back,
    shots: a.shots + b.shots, byType, fromBack: a.fromBack + b.fromBack, smashFromBack: a.smashFromBack + b.smashFromBack,
    smashFlights: [...a.smashFlights, ...b.smashFlights], pairN: a.pairN + b.pairN, pairClose: a.pairClose + b.pairClose,
    pairWide: a.pairWide + b.pairWide, sideBySide: a.sideBySide + b.sideBySide, frontBack: a.frontBack + b.frontBack,
  }
}

/** Counts for one tracked player in one analysed clip (rally time only). */
export function playerCounts(session: Session, result: AnalysisResult, side: Side, slot: number): Counts {
  const c = emptyCounts()
  const doubles = session.settings.format === "doubles"
  const inRally = (t: number) => result.rallies.some((r) => t >= r.start - 0.3 && t <= r.end + 0.6)
  let prev: { t: number; p: { x: number; y: number } } | null = null
  for (const f of session.track) {
    const p = f[side][slot]
    if (!p || !inRally(f.t)) { prev = null; continue }
    if (prev && f.t - prev.t < 0.4) {
      c.rallyS += f.t - prev.t
      const d = dist(prev.p, p)
      if (d / (f.t - prev.t) <= 8.5) c.distM += d
    }
    prev = { t: f.t, p }
    if (side === "near" ? p.y >= 6.7 : p.y <= 6.7) {
      c.half++
      const depth = depthFromNet(p)
      if (depth < 2.5) c.net++
      if (depth > 4.5) c.back++
    }
    if (doubles) {
      const q = f[side][1 - slot]
      if (q) {
        c.pairN++
        const d = dist(p, q)
        const dd = Math.abs(depthFromNet(p) - depthFromNet(q))
        const dx = Math.abs(p.x - q.x)
        if (d < 1.3) c.pairClose++
        if (d > 5.5) c.pairWide++
        if (dd < 1.2 && dx > 1.8) c.sideBySide++
        else if (dd > 1.5 && dx < 2.5) c.frontBack++
      }
    }
  }
  for (const s of result.shots) {
    if (s.side !== side || (doubles && s.playerIndex !== slot) || s.type === "serve") continue
    c.shots++
    c.byType[s.type] = (c.byType[s.type] ?? 0) + 1
    const back = s.pos && depthFromNet(s.pos) > 4.3
    if (back) c.fromBack++
    if (s.type === "smash") {
      if (back) c.smashFromBack++
      if (s.flightS != null && s.flightS > 0.15) c.smashFlights.push(s.flightS)
    }
  }
  return c
}

/** The numbers people talk about, from counts. Null = not enough seen. */
export interface Profile {
  move: number | null // m/s in rallies
  net: number | null // share of rally time near the net
  back: number | null
  attack: number | null // share of shots that keep the shuttle down or attack
  lift: number | null
  smashRate: number | null // smashes per shot
  smashBack: number | null // smashes per shot from the back
  smashPace: number | null // median smash flight time (s), lower = faster
  close: number | null // share of time < 1.3 m from partner
  wide: number | null // share of time > 5.5 m from partner
  shots: number
}

const ratio = (a: number, b: number, min: number) => (b >= min ? a / b : null)

export function profile(c: Counts): Profile {
  const t = (k: ShotType[]) => k.reduce((a, x) => a + (c.byType[x] ?? 0), 0)
  const fl = [...c.smashFlights].sort((a, b) => a - b)
  return {
    move: c.rallyS >= 20 ? c.distM / c.rallyS : null,
    net: ratio(c.net, c.half, 60),
    back: ratio(c.back, c.half, 60),
    attack: ratio(t(ATTACK), c.shots, 10),
    lift: ratio(t(LIFTS), c.shots, 10),
    smashRate: ratio(c.byType.smash ?? 0, c.shots, 10),
    smashBack: ratio(c.smashFromBack, c.fromBack, 5),
    smashPace: fl.length >= 3 ? fl[Math.floor(fl.length / 2)] : null,
    close: ratio(c.pairClose, c.pairN, 60),
    wide: ratio(c.pairWide, c.pairN, 60),
    shots: c.shots,
  }
}

/** Six things a club player is judged on, each 0–100 = rank within the group (100 = best). */
export const SKILLS = [
  { key: "movement", label: "Movement", from: (p: Profile) => p.move, higher: true },
  { key: "net", label: "Net presence", from: (p: Profile) => p.net, higher: true },
  { key: "attack", label: "Keeps it down", from: (p: Profile) => p.attack, higher: true },
  { key: "smash", label: "Smash threat", from: (p: Profile) => (p.smashRate == null ? null : p.smashRate + (p.smashBack ?? 0) * 0.5), higher: true },
  { key: "pace", label: "Smash pace", from: (p: Profile) => p.smashPace, higher: false },
  { key: "spacing", label: "Partner spacing", from: (p: Profile) => (p.close == null ? null : p.close + (p.wide ?? 0)), higher: false },
] as const
export type SkillKey = (typeof SKILLS)[number]["key"]

export function ratings(profiles: Record<string, Profile>): Record<string, Partial<Record<SkillKey, number>>> {
  const out: Record<string, Partial<Record<SkillKey, number>>> = {}
  for (const n of Object.keys(profiles)) out[n] = {}
  for (const s of SKILLS) {
    const vals = Object.entries(profiles).map(([n, p]) => [n, s.from(p)] as const).filter((x): x is readonly [string, number] => x[1] != null)
    if (vals.length < 3) continue
    for (const [n, v] of vals) {
      const better = vals.filter(([, w]) => (s.higher ? w < v : w > v)).length
      const equal = vals.filter(([, w]) => w === v).length - 1
      out[n][s.key] = Math.round(((better + equal / 2) / (vals.length - 1)) * 100)
    }
  }
  return out
}

const pct = (x: number) => `${Math.round(x * 100)}%`
const skillLabel = (k: SkillKey) => SKILLS.find((s) => s.key === k)!.label

export interface Trait { key: SkillKey; label: string; score: number; detail: string }

function detail(k: SkillKey, p: Profile, avg: Profile): string {
  switch (k) {
    case "movement": return `${p.move!.toFixed(2)} m/s in rallies (group ${avg.move?.toFixed(2)})`
    case "net": return `${pct(p.net!)} of rally time near the net (group ${pct(avg.net ?? 0)})`
    case "attack": return `${pct(p.attack!)} of shots kept down or attacking (group ${pct(avg.attack ?? 0)})`
    case "smash": return `${pct(p.smashRate!)} of shots are smashes${p.smashBack != null ? `, ${pct(p.smashBack)} from the back` : ""}`
    case "pace": return `smashes reach the other side in ${p.smashPace!.toFixed(2)} s (group ${avg.smashPace?.toFixed(2)} s)`
    case "spacing": return `${pct(p.close!)} of the time too close to your partner, ${pct(p.wide ?? 0)} too far`
  }
}

export function traits(name: string, profiles: Record<string, Profile>, rated: ReturnType<typeof ratings>) {
  const p = profiles[name], r = rated[name] ?? {}
  const avg = average(Object.values(profiles))
  const list = (Object.entries(r) as [SkillKey, number][]).map(([key, score]) => ({ key, label: skillLabel(key), score, detail: detail(key, p, avg) }))
  // A rank alone can rest on a tiny difference (0.76 vs 0.78 m/s): call it a strength or
  // weakness only when the player is at least 10% away from the group average.
  const clear = (k: SkillKey) => {
    const s = SKILLS.find((x) => x.key === k)!
    const v = s.from(p), a = s.from(avg)
    if (v == null || a == null) return false
    return Math.abs(v - a) >= Math.max(Math.abs(a) * 0.1, k === "spacing" ? 0.03 : 0.01)
  }
  return {
    strengths: list.filter((x) => x.score >= 60 && clear(x.key)).sort((a, b) => b.score - a.score).slice(0, 3),
    weaknesses: list.filter((x) => x.score <= 40 && clear(x.key)).sort((a, b) => a.score - b.score).slice(0, 3),
    all: list,
  }
}

export function average(ps: Profile[]): Profile {
  const m = (f: (p: Profile) => number | null) => {
    const v = ps.map(f).filter((x): x is number => x != null)
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
  }
  return {
    move: m((p) => p.move), net: m((p) => p.net), back: m((p) => p.back), attack: m((p) => p.attack), lift: m((p) => p.lift),
    smashRate: m((p) => p.smashRate), smashBack: m((p) => p.smashBack), smashPace: m((p) => p.smashPace),
    close: m((p) => p.close), wide: m((p) => p.wide), shots: 0,
  }
}

export interface Tactic { title: string; why: string; kind: "attack" | "avoid" | "target" | "role" }

/** How two partners should split the court, from what each does well. */
export function partnerPlan(me: string, mate: string, profiles: Record<string, Profile>, rated: ReturnType<typeof ratings>): Tactic[] {
  const a = profiles[me], b = profiles[mate], ra = rated[me] ?? {}, rb = rated[mate] ?? {}
  const out: Tactic[] = []
  const backScore = (p: Profile, r: Partial<Record<SkillKey, number>>) => (r.smash ?? 50) + (r.pace ?? 50) + (p.back ?? 0) * 100
  const frontScore = (p: Profile, r: Partial<Record<SkillKey, number>>) => (r.net ?? 50) + (r.movement ?? 50)
  const aBack = backScore(a, ra) - frontScore(a, ra), bBack = backScore(b, rb) - frontScore(b, rb)
  if (Math.abs(aBack - bBack) >= 20) {
    const [hitter, netter] = aBack > bBack ? [me, mate] : [mate, me]
    out.push({ kind: "role", title: `When you attack: ${hitter} at the back, ${netter} at the net`, why: `${hitter} smashes more often and faster; ${netter} is the better of you two at the front. Get into that shape the moment the opponents lift.` })
  } else {
    out.push({ kind: "role", title: "Whoever smashes stays back; the partner takes the net", why: "Neither of you is clearly the back-court or the net player, so decide by the shot: the smasher stays back and the partner moves in for the reply." })
  }
  if ((a.net ?? 1) < 0.12 && (b.net ?? 1) < 0.12) out.push({ kind: "role", title: "Somebody has to own the net", why: `Both of you spend little time near the net (${pct(a.net ?? 0)} and ${pct(b.net ?? 0)}). After your serve or your partner's smash, the player in front steps up to the tape.` })
  const close = ((a.close ?? 0) + (b.close ?? 0)) / 2
  if (close > 0.1) out.push({ kind: "role", title: "Call 'mine' or 'yours' on middle shuttles", why: `You two were under 1.3 m apart ${pct(close)} of the time. Agree now: the forehand player takes the middle.` })
  const wide = ((a.wide ?? 0) + (b.wide ?? 0)) / 2
  if (wide > 0.15) out.push({ kind: "role", title: "Close the middle gap", why: `You were more than 5.5 m apart ${pct(wide)} of the time, which leaves the middle open.` })
  const ta = traits(me, profiles, rated), tb = traits(mate, profiles, rated)
  for (const w of ta.weaknesses) {
    const cover = tb.strengths.find((s) => s.key === w.key)
    if (cover) out.push({ kind: "role", title: `Let ${mate} lead on ${w.label.toLowerCase()}`, why: `It's one of ${mate}'s strengths (${cover.detail}) and one of your weaker areas (${w.detail}).` })
  }
  return out.slice(0, 4)
}

/** How to play against one opponent pair. */
export function gamePlan(opp: [string, string], profiles: Record<string, Profile>, rated: ReturnType<typeof ratings>): { target: Tactic | null; tactics: Tactic[] } {
  const avg = average(Object.values(profiles))
  const score = (n: string) => {
    const r = Object.values(rated[n] ?? {})
    return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 50
  }
  const tactics: Tactic[] = []
  let target: Tactic | null = null
  const [x, y] = opp
  if (Math.abs(score(x) - score(y)) >= 12) {
    const weak = score(x) < score(y) ? x : y, strong = weak === x ? y : x
    target = { kind: "target", title: `Play 2-on-1 to ${weak}`, why: `${weak} scores lower than ${strong} across movement, net play, attack and smash in this analysis. Send most shots their way and keep ${strong} out of the rally.` }
  }
  for (const n of opp) {
    const p = profiles[n], r = rated[n] ?? {}
    if (!p) continue
    if (p.net != null && avg.net != null && p.net < avg.net * 0.75) tactics.push({ kind: "attack", title: `Drop and net to ${n}`, why: `${n} spends only ${pct(p.net)} of rally time near the net (group ${pct(avg.net)}). Make them run forward.` })
    if (p.net != null && avg.net != null && p.net > avg.net * 1.3) tactics.push({ kind: "attack", title: `Push past ${n} at the net`, why: `${n} likes the front (${pct(p.net)} near the net). Flat pushes into the mid-court behind them, or a high lift to the back, pull them out of position.` })
    if ((r.movement ?? 50) <= 30) tactics.push({ kind: "attack", title: `Move ${n} to the corners`, why: `${n} moves the least of the group in rallies (${p.move?.toFixed(2)} m/s). Corner to corner: drop, then clear.` })
    if (p.lift != null && avg.lift != null && p.lift > avg.lift * 1.25) tactics.push({ kind: "attack", title: `Wait for ${n}'s lift, then attack`, why: `${pct(p.lift)} of ${n}'s shots are clears or lifts. Stand front-back ready to smash when the shuttle comes to them.` })
    if ((r.smash ?? 0) >= 70 || (r.pace ?? 0) >= 70) tactics.push({ kind: "avoid", title: `Don't lift to ${n}`, why: `${n} is one of the biggest smash threats here. Keep it flat, and if you must lift, lift to their partner.` })
    if ((r.attack ?? 0) >= 75) tactics.push({ kind: "avoid", title: `Don't give ${n} a flat exchange`, why: `${n} keeps the shuttle down well (${pct(p.attack ?? 0)}). Change pace with a high clear to reset.` })
  }
  const pair = opp.map((n) => profiles[n]).filter(Boolean)
  const close = pair.reduce((a, p) => a + (p.close ?? 0), 0) / Math.max(1, pair.length)
  const wide = pair.reduce((a, p) => a + (p.wide ?? 0), 0) / Math.max(1, pair.length)
  if (close > 0.1) tactics.push({ kind: "attack", title: "Aim at the sidelines", why: `This pair stands close together (${pct(close)} of the time under 1.3 m), so the sides are open.` })
  if (wide > 0.15) tactics.push({ kind: "attack", title: "Hit down the middle", why: `This pair drifts apart (${pct(wide)} of the time over 5.5 m). A shot between them causes hesitation.` })
  return { target, tactics: tactics.slice(0, 5) }
}

/** Same advice under different titles (coach tips vs weakness steps) shares a concept. */
export function conceptOf(title: string): string | null {
  if (/partner space|gap between you|mine.*yours/i.test(title)) return "spacing"
  if (/moving earlier|first to the shuttle|shuttle earlier/i.test(title)) return "movement"
  if (/net when you can|own the net/i.test(title)) return "net"
  if (/lift less|flatter shot/i.test(title)) return "attack"
  if (/smash from the back|attack more from the back/i.test(title)) return "smash"
  if (/pace to your smash/i.test(title)) return "pace"
  return null
}

export interface Step { concept: string; title: string; why: string; drill: string; target: string | null }

/** A practice step for one of a player's weak areas (used when the clips didn't flag it). */
export function weaknessStep(key: SkillKey, p: Profile, avg: Profile): Step | null {
  const r = (x: number | null | undefined) => (x == null ? "?" : `${Math.round(x * 100)}%`)
  switch (key) {
    case "movement":
      return { concept: "movement", title: "Get to the shuttle earlier", why: "You move less than most of the group during rallies, so you meet the shuttle late and low.", drill: "Split-step as the opponent hits, then 6-corner shadow footwork: 3 × 1 minute, 30 s rest.", target: p.move != null && avg.move != null ? `Moving in rallies: ${p.move.toFixed(2)} m/s now → aim for ${avg.move.toFixed(2)} m/s` : null }
    case "net":
      return { concept: "net", title: "Take the net when you can", why: "In doubles the pair that controls the net gets the lifts. You spend less time at the front than the others.", drill: "Net play with a partner: tumbling net shots and pushes for 2 minutes, then 'serve and follow in' 10 times.", target: p.net != null ? `Time near the net: ${r(p.net)} now → aim for ${r(Math.max(avg.net ?? 0.15, p.net + 0.05))}` : null }
    case "attack":
      return { concept: "attack", title: "Lift less, keep the shuttle down", why: "More of your shots go up than the group's, which hands the opponents the attack.", drill: "Half-court push and drive rallies: 2 minutes, no lifting allowed.", target: p.lift != null ? `Clears and lifts: ${r(p.lift)} of your shots now → aim for under 30%` : null }
    case "smash":
      return { concept: "smash", title: "Use your smash from the back", why: "You smash less than the others, so the opponents get time to set up.", drill: "Feeder lifts to the back: alternate smash and drop from the same body shape, 3 × 10 shuttles.", target: p.smashBack != null ? `Smashes from the back: ${r(p.smashBack)} now → aim for 40%` : null }
    case "pace":
      return { concept: "pace", title: "Add pace to your smash", why: "Your smashes take longer to reach the other side than most of the group's, which gives the defence time.", drill: "Smash technique: turn side-on, full shoulder rotation, hit at the highest point in front; 3 × 10 feeds aimed at the opponent's hip.", target: p.smashPace != null && avg.smashPace != null ? `Smash reaches the other side in ${p.smashPace.toFixed(2)} s now → aim for ${avg.smashPace.toFixed(2)} s` : null }
    case "spacing":
      return { concept: "spacing", title: "Keep the right distance from your partner", why: "You end up too close to (or too far from) your partner more than others do, which leaves part of the court open.", drill: "Rotation drill: attack → front-back, the moment you lift → side-by-side. Call 'mine/yours' on every middle shuttle.", target: p.close != null ? `Under 1.3 m from your partner: ${r(p.close)} now → aim for under 6%` : null }
  }
}

/** "now → aim for" for a coach tip, and whether the player already meets it. */
export function stepTarget(title: string, p: Profile, avg: Profile): { text: string; met: boolean } | null {
  const r = (x: number | null) => (x == null ? "?" : `${Math.round(x * 100)}%`)
  const t = (text: string, met: boolean) => ({ text, met })
  switch (conceptOf(title)) {
    case "spacing":
      if (/gap between you/i.test(title) && p.wide != null) return t(`Over 5.5 m from your partner: ${r(p.wide)} now → aim for under 10%`, p.wide < 0.1)
      return p.close != null ? t(`Under 1.3 m from your partner: ${r(p.close)} of the time now → aim for under 6%`, p.close < 0.06) : null
    case "movement":
      return p.move != null && avg.move != null ? t(`Moving in rallies: ${p.move.toFixed(2)} m/s now → aim for ${avg.move.toFixed(2)} m/s (the group's average)`, p.move >= avg.move) : null
    case "net": {
      if (p.net == null) return null
      const goal = Math.max(avg.net ?? 0.15, p.net + 0.05)
      return t(`Time near the net: ${r(p.net)} now → aim for ${r(goal)}`, p.net >= (avg.net ?? 0.15))
    }
    case "attack":
      return p.lift != null ? t(`Clears and lifts: ${r(p.lift)} of your shots now → aim for under 30%`, p.lift < 0.3) : null
    case "smash":
      return p.smashBack != null ? t(`Smashes from the back: ${r(p.smashBack)} now → aim for 40%`, p.smashBack >= 0.4) : null
    case "pace":
      return p.smashPace != null && avg.smashPace != null ? t(`Smash reaches the other side in ${p.smashPace.toFixed(2)} s now → aim for ${avg.smashPace.toFixed(2)} s`, p.smashPace <= avg.smashPace) : null
  }
  return null
}

export interface PlanStep {
  title: string
  why: string
  evidence: string
  drill?: string
  target: string | null
  moments: { t: number; label: string }[]
  /** Came from the coach's reading of the clip (has moments), or from the player's weak areas. */
  from: "clip" | "profile"
}

/**
 * Up to 3 practice steps: the coach's "work on" tips (minus any whose target the
 * player already meets, one per concept), then the weakest areas not yet covered.
 */
export function practicePlan(
  improve: { title: string; why: string; evidence: string; drill?: string; moments: { t: number; label: string }[] }[],
  name: string,
  profiles: Record<string, Profile>,
  rated: ReturnType<typeof ratings>
): PlanStep[] {
  const p = profiles[name], avg = average(Object.values(profiles))
  const steps: (PlanStep & { concept: string | null })[] = []
  for (const tip of improve) {
    const goal = stepTarget(tip.title, p, avg)
    if (goal?.met) continue
    const concept = conceptOf(tip.title)
    if (concept && steps.some((s) => s.concept === concept)) continue
    steps.push({ ...tip, target: goal?.text ?? null, from: "clip", concept })
  }
  for (const w of traits(name, profiles, rated).weaknesses) {
    if (steps.length >= 3) break
    const s = weaknessStep(w.key, p, avg)
    if (!s || steps.some((x) => x.concept === s.concept)) continue
    steps.push({ title: s.title, why: s.why, evidence: `${w.detail}.`, drill: s.drill, target: s.target, moments: [], from: "profile", concept: s.concept })
  }
  return steps.slice(0, 3).map((x) => ({ title: x.title, why: x.why, evidence: x.evidence, drill: x.drill, target: x.target, moments: x.moments, from: x.from }))
}

/** Everything the coach needs for one analysed clip: profiles and ranks of the players in it. */
export function scoutClip(session: Session, result: AnalysisResult) {
  const slots = session.settings.format === "doubles" ? 2 : 1
  const keys: { side: Side; slot: number; name: string }[] = []
  for (const side of ["near", "far"] as Side[]) for (let s = 0; s < slots; s++) keys.push({ side, slot: s, name: session.settings.players[side][s]?.name || `${side} ${s + 1}` })
  // Names can repeat ("Near 1" left unnamed twice is impossible, but guard anyway).
  const id = (k: { side: Side; slot: number }) => keys.find((x) => x.side === k.side && x.slot === k.slot)!.name
  const profiles: Record<string, Profile> = {}
  for (const k of keys) profiles[k.name] = profile(playerCounts(session, result, k.side, k.slot))
  return { keys, id, profiles, rated: ratings(profiles) }
}
