// Who hit each shot: which side, and which of the two doubles partners.
//
// Side: the camera stands beside the court at the net post, so the net's plane
// passes (almost) through the camera and shows in the picture as one line, the
// line through the net's floor points. Whichever side of that line the shuttle
// is on is the half it is over, whatever its height. At a hit the shuttle is at
// the hitter's racket, so its side of the line at the hit is the hitter's side.
// No shuttle point close to the hit, or one sitting on the line: no answer here
// (buildResult then alternates sides as before).
//
// Player: the partner whose body (feet to a racket's reach above the head,
// sized from the floor scale under the feet) or, with a pose scan, whose wrist
// is nearest the shuttle at the hit. Tracked "players" more than 1 m outside
// the court (spectators, people walking past) are never picked. Without a
// shuttle point the old rule stays: the partner who moved more just before.
//
// Pure and cheap (a few dozen arithmetic operations per shot): runs in
// buildResult on every change. Scored by scripts/rally-lab/hitter-check.ts.
import { applyHomography, computeHomography, COURT_L, COURT_W, markPoints, NET_Y, type Homography } from "./geometry"
import { poseAt, WRISTS } from "./pose-data"
import { pointsBetween, shuttlePoints, type ShuttlePoint } from "./shuttle-path"
import type { Pt, Session, Side } from "./types"

export const HITTER_RULES = {
  /** Shuttle points this close in time to the heard hit count (s). */
  nearS: 0.2,
  /** Closer to the net line than this (in picture heights) is "on the line": no side. */
  lineMargin: 0.03,
  /** Partners whose distances to the shuttle differ by less than this (m) are a tie. */
  tieM: 0.25,
  /** A shuttle point further than this (m) from every player on its side is not a hit. */
  contactM: 1.5,
  /** Tracked people further outside the court lines than this (m) are not players. */
  offCourtM: 1,
  /** Body reach above the floor counted as "the body" (m): racket over the head. */
  reachM: 2.7,
}

export interface HitterScene {
  /** Court metres → normalised image. */
  toImage: Homography
  /** Picture width / height, so distances are measured in real pixels. */
  aspect: number
  /** Two image points on the net line and the sign of the far half. */
  netA: Pt
  netB: Pt
  farSign: number
  shuttle: ShuttlePoint[]
  pose: Session["pose"]
}

/** What the scene needs from the session; null without a court mark. */
export function hitterScene(session: Pick<Session, "corners" | "marks" | "video" | "shuttlePath" | "shuttle" | "pose">): HitterScene | null {
  if (session.corners?.length !== 4) return null
  const H = computeHomography(markPoints(session.marks), session.corners)
  if (!H) return null
  const aspect = session.video?.width && session.video?.height ? session.video.width / session.video.height : 16 / 9
  const netA = applyHomography(H, { x: 0, y: NET_Y })
  const netB = applyHomography(H, { x: COURT_W, y: NET_Y })
  const s = cross(netA, netB, applyHomography(H, { x: COURT_W / 2, y: NET_Y / 2 }), aspect)
  if (!Number.isFinite(s) || s === 0) return null
  // Only the dense scan path: the old sparse points are too few to trust per shot.
  const { points, dense } = shuttlePoints(session as Session)
  return { toImage: H, aspect, netA, netB, farSign: Math.sign(s), shuttle: dense ? points : [], pose: session.pose }
}

/** Signed distance of p from the line a→b, in picture heights. */
function cross(a: Pt, b: Pt, p: Pt, aspect: number) {
  const ax = a.x * aspect, bx = b.x * aspect, px = p.x * aspect
  const len = Math.hypot(bx - ax, b.y - a.y) || 1
  return ((bx - ax) * (p.y - a.y) - (b.y - a.y) * (px - ax)) / len
}

/** Which half an image point is over, and how far from the net line (picture heights). */
export function netSide(scene: HitterScene, p: Pt): { side: Side; margin: number } {
  const d = cross(scene.netA, scene.netB, p, scene.aspect) * scene.farSign
  return { side: d > 0 ? "far" : "near", margin: Math.abs(d) }
}

/**
 * The shuttle at a heard hit: the seen point closest in time (within nearS)
 * that is clearly off the net line and, when the players' feet are given,
 * within reach of a player on that side (a point far from everyone is a false
 * detection or the shuttle in flight). Null = no answer.
 */
export function shuttleAtHit(
  scene: HitterScene,
  t: number,
  feet?: Record<Side, (Pt | null)[]>,
  rules: Partial<typeof HITTER_RULES> = {}
): { side: Side; at: ShuttlePoint } | null {
  const r = { ...HITTER_RULES, ...rules }
  const near = pointsBetween(scene.shuttle, t - r.nearS, t + r.nearS + 0.001)
  if (!near.length) return null
  near.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))
  for (const p of near) {
    const s = netSide(scene, p)
    if (s.margin < r.lineMargin) continue
    if (feet) {
      const reach = feet[s.side].filter((f): f is Pt => onCourt(f, s.side, r.offCourtM)).map((f) => bodyDistance(scene, f, p, r.reachM))
      if (!reach.length || Math.min(...reach) > r.contactM) continue
    }
    return { side: s.side, at: p }
  }
  return null
}

/** True when a tracked foot point is a believable player on this side. */
export function onCourt(p: Pt | null, side: Side, m = HITTER_RULES.offCourtM): p is Pt {
  if (!p) return false
  if (p.x < -m || p.x > COURT_W + m || p.y < -m || p.y > COURT_L + m) return false
  // On the wrong half by more than the margin: a tracking slip, not this side's player.
  return side === "near" ? p.y >= NET_Y - m : p.y <= NET_Y + m
}

/** How far (m) the shuttle point is from a player's body standing at court point foot. */
export function bodyDistance(scene: HitterScene, foot: Pt, at: Pt, reachM = HITTER_RULES.reachM): number {
  const f = applyHomography(scene.toImage, foot)
  const a = scene.aspect
  const sc = (dx: number, dy: number) => {
    const p = applyHomography(scene.toImage, { x: foot.x - dx, y: foot.y - dy })
    const q = applyHomography(scene.toImage, { x: foot.x + dx, y: foot.y + dy })
    return Math.hypot((q.x - p.x) * a, q.y - p.y)
  }
  // Picture heights per metre at the feet (the larger floor scale, like pose.ts cropBox).
  const ppm = Math.max(sc(0.5, 0), sc(0, 0.5))
  if (!(ppm > 0)) return Infinity
  // Vertical segment from the feet up to the reach, in picture heights.
  const fx = f.x * a, fy = f.y, px = at.x * a, py = at.y
  const top = fy - reachM * ppm
  const cy = Math.max(top, Math.min(fy, py))
  return Math.hypot(px - fx, py - cy) / ppm
}

/** Nearest seen wrist to the shuttle point (m at that player's scale), or null without pose. */
function wristDistance(scene: HitterScene, side: Side, slot: number, t: number, foot: Pt, at: Pt): number | null {
  if (!scene.pose) return null
  const kp = poseAt(scene.pose, side, slot, t, 0.2)
  if (!kp) return null
  const wr = WRISTS.map((j) => kp[j]).filter((p): p is Pt => !!p)
  if (!wr.length) return null
  const a = scene.aspect
  const p = applyHomography(scene.toImage, { x: foot.x, y: foot.y - 0.5 })
  const q = applyHomography(scene.toImage, { x: foot.x, y: foot.y + 0.5 })
  const r = applyHomography(scene.toImage, { x: foot.x - 0.5, y: foot.y })
  const s = applyHomography(scene.toImage, { x: foot.x + 0.5, y: foot.y })
  const ppm = Math.max(Math.hypot((q.x - p.x) * a, q.y - p.y), Math.hypot((s.x - r.x) * a, s.y - r.y))
  if (!(ppm > 0)) return null
  return Math.min(...wr.map((w) => Math.hypot((w.x - at.x) * a, w.y - at.y))) / ppm
}

export type PlayerFrom = "shuttle" | "pose" | "moved" | "only"

/**
 * Which partner on `side` hit at time t. feet[k] = where slot k stood (court
 * metres), moved[k] = how far they moved in the 0.4 s before (−1 = unknown).
 * `at` = the shuttle at the hit (shuttleAtHit), when seen and on this side.
 */
export function pickPlayer(
  scene: HitterScene | null,
  side: Side,
  t: number,
  feet: (Pt | null)[],
  moved: number[],
  at: Pt | null,
  rules: Partial<typeof HITTER_RULES> = {}
): { playerIndex: number; from: PlayerFrom } {
  const r = { ...HITTER_RULES, ...rules }
  const ok = feet.map((p) => onCourt(p, side, r.offCourtM))
  const live = ok.map((v, k) => (v ? k : -1)).filter((k) => k >= 0)
  if (live.length === 1 && feet.length > 1) return { playerIndex: live[0], from: "only" }
  if (scene && at && live.length === 2) {
    const wd = live.map((k) => wristDistance(scene, side, k, t, feet[k]!, at))
    if (wd.every((d) => d != null)) {
      if (Math.abs(wd[0]! - wd[1]!) >= r.tieM) return { playerIndex: wd[0]! < wd[1]! ? live[0] : live[1], from: "pose" }
    } else {
      const bd = live.map((k) => bodyDistance(scene, feet[k]!, at, r.reachM))
      if (Math.abs(bd[0] - bd[1]) >= r.tieM) return { playerIndex: bd[0] < bd[1] ? live[0] : live[1], from: "shuttle" }
    }
  }
  // Old rule: the partner who was moving more just before contact.
  return { playerIndex: (moved[1] ?? -1) > (moved[0] ?? -1) ? 1 : 0, from: "moved" }
}
