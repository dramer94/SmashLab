import { COMMENTARY_TEXT, type CommentaryLang } from "./commentary-text"
import { formationAt, formationRuns, SAME_HALF_MIN_S, type Formation } from "./formation"
import type { AnalysisResult, Rally, Session, Side } from "./types"

/**
 * One line of commentary per rally, plus at most one positioning flag.
 *
 * Measured on the user's own videos, the app alone gets rally endings right
 * about 1 in 3 times, the winner guess is near a coin flip, and shot types and
 * who-hit-it in doubles are weak. So this leans on:
 *   1. the tap-sheet answer (Rally.ending) when the user gave one,
 *   2. pair formation from positions (needs no identity),
 *   3. rally length and tempo,
 * and never blames a named player unless the user tapped who hit last.
 */

export type NoteTone = "won" | "lost" | "neutral"
export type NoteKind = "ending" | "positioning" | "pattern"

export interface RallyNote {
  rallyId: string
  /** Rally start (video time, s). */
  t: number
  line: string
  tip: string | null
  tone: NoteTone
  kind: NoteKind
  confidence: "high" | "low"
  /** Where tapping the note jumps the video to. */
  seekT: number
  /** Positioning notes: the formation that was flagged. */
  formation?: Formation
  /** Which rule produced the note (for testing and counts). */
  rule: string
}

export interface CommentaryOptions {
  /** "Your pair": the side of the player picked in the coach picker. Default session.me, else near. */
  side?: Side
  lang?: CommentaryLang
}

const other = (s: Side): Side => (s === "near" ? "far" : "near")

/** The rally's winner, only when a person said so (tap sheet or manual fix). */
export function knownWinner(r: Rally): Side | null {
  return r.winnerSource === "ending" || r.winnerSource === "manual" ? r.winner : null
}

/** A rally counts as tap-checked once the tap sheet has a winner for it. */
export const isTapChecked = (r: Rally) => !!r.ending?.winner

function nameOf(session: Session, r: Rally): string | null {
  const by = r.ending?.lastBy
  if (!by) return null
  return session.settings.players[by.side]?.[by.playerIndex]?.name ?? null
}

/** Main line for one rally: tapped ending, then patterns, then a neutral summary. */
function mainNote(session: Session, r: Rally, me: Side, lang: CommentaryLang): RallyNote {
  const T = COMMENTARY_TEXT[lang]
  const winner = knownWinner(r)
  const how = r.ending?.how ?? null
  const n = r.shots.length
  const lastT = r.shots[n - 1]?.t ?? r.end
  const base = { rallyId: r.id, t: r.start, confidence: "high" as const }
  const endSeek = Math.max(r.start - 0.5, lastT - 2.5)
  const startSeek = Math.max(0, r.start - 0.8)

  if (winner) {
    const won = winner === me
    const tone: NoteTone = won ? "won" : "lost"
    const lastBy = r.ending?.lastBy ?? null
    // Only name the hitter when the user tapped one on the losing side's own error, or the winning shot.
    const who = (side: Side) => (lastBy && lastBy.side === side ? nameOf(session, r) : null)

    if (how === "serve") {
      return { ...base, tone, kind: "ending", rule: won ? "serve-won" : "serve-lost", line: won ? T.serveWon : T.serveLost, tip: won ? null : T.serveLostTip, seekT: startSeek }
    }
    // Patterns that read the whole rally, not just its last shot.
    const receiver = other(r.server)
    if (n <= 2 && winner !== receiver) {
      return receiver === me
        ? { ...base, tone, kind: "pattern", rule: "return-missed", line: T.returnMissed, tip: T.returnMissedTip, seekT: startSeek }
        : { ...base, tone, kind: "pattern", rule: "their-return-missed", line: T.theirReturnMissed, tip: T.theirReturnMissedTip, seekT: startSeek }
    }
    if (r.server === me && !won && n >= 3 && n <= 4) {
      return { ...base, tone, kind: "pattern", rule: "serve-wasted", line: T.serveWasted, tip: T.serveWastedTip, seekT: startSeek }
    }
    if (!won) {
      if (how === "net") return { ...base, tone, kind: "ending", rule: "net-lost", line: T.netLost(who(me)), tip: T.netLostTip, seekT: endSeek }
      if (how === "out") return { ...base, tone, kind: "ending", rule: "out-lost", line: T.outLost(who(me)), tip: T.outLostTip, seekT: endSeek }
      if (how === "missed") return { ...base, tone, kind: "ending", rule: "missed-lost", line: T.missedLost, tip: T.missedLostTip, seekT: endSeek }
      if (how === "winner") return { ...base, tone, kind: "ending", rule: "winner-lost", line: T.winnerLost, tip: T.winnerLostTip, seekT: endSeek }
      return { ...base, tone, kind: "ending", rule: "point-lost", line: T.pointLost, tip: null, seekT: endSeek }
    }
    if (how === "winner") return { ...base, tone, kind: "ending", rule: "winner-won", line: T.winnerWon(who(me)), tip: null, seekT: endSeek }
    if (how === "net") return { ...base, tone, kind: "ending", rule: "net-won", line: T.netWon, tip: T.netWonTip, seekT: endSeek }
    if (how === "out") return { ...base, tone, kind: "ending", rule: "out-won", line: T.outWon, tip: T.outWonTip, seekT: endSeek }
    if (how === "missed") return { ...base, tone, kind: "ending", rule: "missed-won", line: T.missedWon, tip: T.missedWonTip, seekT: endSeek }
    return { ...base, tone, kind: "ending", rule: "point-won", line: T.pointWon, tip: null, seekT: endSeek }
  }

  return { ...base, confidence: "low", tone: "neutral", kind: "pattern", rule: "plain", line: T.plain(n, Math.max(0, r.end - r.start)), tip: null, seekT: startSeek }
}

/** At most one positioning flag per rally, for the user's pair (doubles only). */
function positioningNote(session: Session, r: Rally, me: Side, lang: CommentaryLang): RallyNote | null {
  if (session.settings.format !== "doubles" || !session.track.length) return null
  const T = COMMENTARY_TEXT[lang]
  const winner = knownWinner(r)
  const tone: NoteTone = winner ? (winner === me ? "won" : "lost") : "neutral"
  const base = { rallyId: r.id, t: r.start, kind: "positioning" as const, tone }
  const end = r.shots[r.shots.length - 1]?.t ?? r.end

  // 1. Both in one half for ≥1 s in the last 3 s of the rally.
  const runs = formationRuns(session.track, me, Math.max(r.start, end - 3), end)
  const longest = runs.filter((x) => x.formation === "same-half").sort((a, b) => b.end - b.start - (a.end - a.start))[0]
  if (longest && longest.end - longest.start >= SAME_HALF_MIN_S) {
    return { ...base, rule: "same-half", confidence: "high", formation: "same-half", line: T.sameHalf(longest.end - longest.start), tip: T.sameHalfTip, seekT: Math.max(r.start - 0.5, longest.start - 1) }
  }

  // 2. Front-back while the other side smashed (shot types are a weak guess: low confidence).
  const theirs = r.shots.filter((s) => s.side !== me).slice(-2)
  const smashed = theirs.find((s) => s.type === "smash" && formationAt(session.track, me, s.t + 0.3) === "front-back")
  if (smashed) {
    return { ...base, rule: "front-back-defence", confidence: "low", formation: "front-back", line: T.frontBackDefence, tip: T.frontBackDefenceTip, seekT: Math.max(r.start - 0.5, smashed.t - 2) }
  }

  // 3. Still side-by-side just after your own smash (partner did not move in).
  const mySmash = r.shots.find((s, i) => {
    if (s.side !== me || s.type !== "smash") return false
    // Only when the rally went on (a smash that ended it needs no follow-up).
    const next = r.shots[i + 1]
    if (!next || next.t + 0.3 - s.t < 0.8) return false
    return formationAt(session.track, me, s.t + 0.8) === "side-by-side"
  })
  if (mySmash) {
    return { ...base, rule: "no-move-in", confidence: "low", formation: "side-by-side", line: T.noMoveInAfterSmash, tip: T.noMoveInAfterSmashTip, seekT: Math.max(r.start - 0.5, mySmash.t - 2) }
  }
  return null
}

/** Commentary for every rally: one main note each, plus at most one positioning flag. */
export function rallyCommentary(session: Session, result: AnalysisResult, opts: CommentaryOptions = {}): RallyNote[] {
  const me = opts.side ?? session.me?.side ?? "near"
  const lang = opts.lang ?? "en"
  const out: RallyNote[] = []
  for (const r of result.rallies) {
    if (!r.shots.length) continue
    out.push(mainNote(session, r, me, lang))
    const p = positioningNote(session, r, me, lang)
    if (p) out.push(p)
  }
  return out
}
