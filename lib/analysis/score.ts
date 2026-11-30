// Player score out of 100 from this one video (pure, no React).
// Rings: Attack (how fast opponents had to reply), Movement (m/s in rallies + court
// covered), Steadiness (rallies ending on your shot won vs lost, known endings only),
// Stamina (movement in the last third of rallies vs the first). Shot types are NOT used:
// they are the app's weakest guess. Every ring maps a raw number to 0..100 through one
// ANCHORS table, calibrated on real club players with scripts/rally-lab/score-check.ts.
import { coverage, rallyIntensity } from "./coverage"
import type { AnalysisResult, Session, Side } from "./types"

/** [raw value that scores 0, raw value that scores 100]. Linear in between, clamped. */
export const ANCHORS = {
  /** Median time (s) the opponent had to reply to your shots: shorter = more pressure. */
  attackMedianS: [1.6, 0.55],
  /** Share of your shots the opponent had to answer in under 0.8 s. */
  attackQuickShare: [0.1, 0.75],
  /** Mean metres per second moved during rallies. */
  moveMs: [0.2, 1.2],
  /** % of your own half's 0.61 m squares you stood in (singles: whole half; doubles: your share). */
  coverPctSingles: [10, 60],
  coverPctDoubles: [5, 40],
  /** Share of rallies ending on your shot that you won (smoothed). */
  steadyShare: [0.2, 0.8],
  /** Movement in the last third of rallies ÷ the first third (holding steady, 1.0, scores 67).
   *  Wide on purpose: three-rally averages are noisy. */
  staminaRatio: [0.5, 1.25],
} as const

export const LEVELS = [
  { min: 85, name: "Elite" },
  { min: 70, name: "League" },
  { min: 55, name: "Club" },
  { min: 40, name: "Social" },
  { min: 0, name: "Starter" },
] as const
export type Level = (typeof LEVELS)[number]["name"]

export type RingKey = "attack" | "movement" | "steadiness" | "stamina"

export interface Ring {
  key: RingKey
  label: string
  /** 0..100, or null when this video can't tell (see note). */
  value: number | null
  /** One plain line: what the number is made of, or why it is missing. */
  note: string
}

export interface PlayerScore {
  score: number
  level: Level
  rings: Ring[]
}

/** Minimums before any score is shown. */
export const MIN_RALLIES = 5
export const MIN_SHOTS = 30
const MIN_ATTACK_SHOTS = 6
const MIN_ENDINGS = 3
const MIN_STAMINA_RALLIES = 9

const scale = (v: number, [lo, hi]: readonly [number, number]) =>
  Math.round(Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 100)

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export const levelOf = (score: number): Level => LEVELS.find((l) => score >= l.min)!.name

/** Raw inputs for one player, shared by playerScore and score-check.ts. */
export function scoreInputs(session: Session, result: AnalysisResult, side: Side, slot: number) {
  const doubles = session.settings.format === "doubles"
  const mine = (s: { side: Side; playerIndex: number }) => s.side === side && (!doubles || s.playerIndex === slot)

  // Attack: replies the opponent had to make to this player's shots.
  const replies = result.shots.filter((s) => mine(s) && s.indexInRally > 0 && s.flightS != null).map((s) => s.flightS!)
  const attack = replies.length >= MIN_ATTACK_SHOTS
    ? { n: replies.length, medianS: median(replies), quickShare: replies.filter((f) => f < 0.8).length / replies.length }
    : null

  // Movement: metres per second in rallies, plus squares covered.
  const per = rallyIntensity(session, result).map((r) => r.players.find((p) => p.side === side && p.slot === slot)?.ms ?? null)
  const seen = per.filter((v): v is number => v != null)
  const cov = coverage(session, result)
  const coverPct = cov?.players.find((p) => p.side === side && p.slot === slot)?.cov.pct ?? null
  const moveMs = seen.length >= 3 ? seen.reduce((a, b) => a + b, 0) / seen.length : null

  // Steadiness: like coach.ts, only rallies whose winner is really known.
  const known = result.rallies.filter((r) => r.winnerSource === "ending" || r.winnerSource === "manual" || r.winnerSource === "landing")
  const ends = known.filter((r) => r.shots.length >= 2 && mine(r.shots[r.shots.length - 1]))
  const won = ends.filter((r) => r.winner === side).length

  // Stamina: last third of the (tracked) rallies vs the first third.
  let stamina: number | null = null
  if (seen.length >= MIN_STAMINA_RALLIES) {
    const k = Math.floor(seen.length / 3)
    // Medians: one long scramble or one static serve rally should not swing it.
    const first = median(seen.slice(0, k))
    const last = median(seen.slice(-k))
    if (first > 0 && last > 0) stamina = last / first
  }

  return { doubles, attack, moveMs, coverPct, trackedRallies: seen.length, ends: ends.length, won, stamina }
}

/** Score for one player, or null when there is not enough play to judge. */
export function playerScore(session: Session, result: AnalysisResult, side: Side, slot: number): PlayerScore | null {
  if (result.rallies.length < MIN_RALLIES || result.shots.length < MIN_SHOTS) return null
  const x = scoreInputs(session, result, side, slot)
  const rings: Ring[] = []

  if (x.attack) {
    const v = Math.round((scale(x.attack.medianS, ANCHORS.attackMedianS) + scale(x.attack.quickShare, ANCHORS.attackQuickShare)) / 2)
    rings.push({
      key: "attack",
      label: "Attack",
      value: v,
      note: `Opponents had ${x.attack.medianS.toFixed(1)} s to reply on average; ${Math.round(x.attack.quickShare * 100)}% of your shots came back in under 0.8 s.`,
    })
  } else {
    rings.push({ key: "attack", label: "Attack", value: null, note: "Too few of your shots were answered in this clip." })
  }

  if (x.moveMs != null) {
    const coverRange = x.doubles ? ANCHORS.coverPctDoubles : ANCHORS.coverPctSingles
    const parts = [scale(x.moveMs, ANCHORS.moveMs)]
    if (x.coverPct != null) parts.push(scale(x.coverPct, coverRange))
    rings.push({
      key: "movement",
      label: "Movement",
      value: Math.round(parts.reduce((a, b) => a + b, 0) / parts.length),
      note: `${x.moveMs.toFixed(1)} m every second in rallies${x.coverPct != null && x.coverPct > 0 ? `, ${x.coverPct}% of your half covered` : ""}.`,
    })
  }
  // No track → the movement ring is left out entirely (hidden, not shown as missing).

  if (x.ends >= MIN_ENDINGS) {
    // Smoothed so 3 of 3 is not a perfect 100.
    const share = (x.won + 1) / (x.ends + 2)
    rings.push({
      key: "steadiness",
      label: "Steadiness",
      value: scale(share, ANCHORS.steadyShare),
      note: `Of ${x.ends} rallies that ended on your shot, you won ${x.won}.`,
    })
  } else {
    rings.push({ key: "steadiness", label: "Steadiness", value: null, note: "Check who won each rally in the rally sheet to score this." })
  }

  if (x.stamina != null) {
    rings.push({
      key: "stamina",
      label: "Stamina",
      value: scale(x.stamina, ANCHORS.staminaRatio),
      note: x.stamina >= 1
        ? "You moved as much at the end of the clip as at the start."
        : `You moved ${Math.round((1 - x.stamina) * 100)}% less in the last third of rallies than in the first.`,
    })
  }

  const have = rings.filter((r) => r.value != null)
  // Stamina alone can't carry a score: need two of attack / movement / steadiness.
  if (have.filter((r) => r.key !== "stamina").length < 2) return null
  // Stamina is the noisiest ring (thirds of a short clip), so it counts half.
  const w = (r: Ring) => (r.key === "stamina" ? 0.5 : 1)
  const score = Math.round(have.reduce((a, r) => a + r.value! * w(r), 0) / have.reduce((a, r) => a + w(r), 0))
  return { score, level: levelOf(score), rings }
}
