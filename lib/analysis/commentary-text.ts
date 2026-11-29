/**
 * Every rally-commentary string in one place, so Malay can be added as a
 * second map later. Wording rules: plain, short, options not verdicts
 * ("try…"), and no player named unless the user tapped who hit last.
 */

export type CommentaryLang = "en"

/** `who` is a tapped player's name, or null for "your pair" / "they". */
export interface CommentaryStrings {
  // Endings, your side lost
  netLost: (who: string | null) => string
  netLostTip: string
  outLost: (who: string | null) => string
  outLostTip: string
  missedLost: string
  missedLostTip: string
  winnerLost: string
  winnerLostTip: string
  serveLost: string
  serveLostTip: string
  pointLost: string
  // Endings, your side won
  winnerWon: (who: string | null) => string
  netWon: string
  netWonTip: string
  outWon: string
  outWonTip: string
  missedWon: string
  missedWonTip: string
  serveWon: string
  pointWon: string
  // Patterns
  returnMissed: string
  returnMissedTip: string
  theirReturnMissed: string
  theirReturnMissedTip: string
  serveWasted: string
  serveWastedTip: string
  plain: (shots: number, seconds: number) => string
  // Positioning
  sameHalf: (seconds: number) => string
  sameHalfTip: string
  frontBackDefence: string
  frontBackDefenceTip: string
  noMoveInAfterSmash: string
  noMoveInAfterSmashTip: string
  // UI
  formation: Record<"side-by-side" | "front-back" | "same-half" | "unknown", string>
}

const en: CommentaryStrings = {
  netLost: (who) => (who ? `${who}'s shot into the net ended it.` : "Your shot into the net ended it."),
  netLostTip: "Under pressure, try aiming higher over the net and to mid-court.",
  outLost: (who) => (who ? `${who}'s shot went out.` : "Your shot went out."),
  outLostTip: "When unsure, try a safer target: a little inside the lines.",
  missedLost: "They found the open space.",
  missedLostTip: "Try getting back to the middle after each shot so the court stays covered.",
  winnerLost: "Their winner.",
  winnerLostTip: "Try a higher, deeper lift to buy time, or block to the net to stop the attack.",
  serveLost: "Service fault.",
  serveLostTip: "Take a breath before serving. A steady low serve beats a risky one.",
  pointLost: "Point to them.",
  winnerWon: (who) => (who ? `Clean winner from ${who}. Keep doing this.` : "Clean winner. Keep doing this."),
  netWon: "Their shot went into the net.",
  netWonTip: "Your pressure helped. Keep making them hit up.",
  outWon: "Their shot went out.",
  outWonTip: "Good pressure, or a good leave. Keep it up.",
  missedWon: "They couldn't reach it.",
  missedWonTip: "Good placement. Keep finding the open space.",
  serveWon: "Their service fault. Free point.",
  pointWon: "Point to you.",
  returnMissed: "Return missed.",
  returnMissedTip: "Try standing half a step back, racket up, and push the return to mid-court.",
  theirReturnMissed: "Their return missed. Your serve did the job.",
  theirReturnMissedTip: "Keep the same serve while it works.",
  serveWasted: "Good start, lost it on the third shot.",
  serveWastedTip: "After a low serve, try this: server stays forward to take the net reply, partner covers the back.",
  plain: (shots, seconds) => (shots <= 1 ? "Only one shot heard." : `${shots} shots, ${seconds.toFixed(1)} s.`),
  sameHalf: (seconds) => `Both on one side near the end (${seconds.toFixed(1)} s).`,
  sameHalfTip: "Try this: the player not hitting covers the middle.",
  frontBackDefence: "Front-back while they attacked.",
  frontBackDefenceTip: "After you lift, try splitting side-by-side.",
  noMoveInAfterSmash: "Partner didn't move in after the smash.",
  noMoveInAfterSmashTip: "After a smash, try this: the partner moves up to the net, smasher stays back.",
  formation: { "side-by-side": "Side-by-side", "front-back": "Front-back", "same-half": "Same half", unknown: "Not seen" },
}

export const COMMENTARY_TEXT: Record<CommentaryLang, CommentaryStrings> = { en }
