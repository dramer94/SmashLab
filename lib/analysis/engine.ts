import { onsetScore, rhythmRescue } from "./audio"
import { applyFlight } from "./flight"
import { hitterScene, pickPlayer, shuttleAtHit } from "./hitter"
import { avgKmh, maxKmh, measurableKmh } from "./speed"
import { applyHomography, computeHomography, COURT_L, COURT_W, depthFromNet, dist, markPoints, NET_Y } from "./geometry"
import {
  SHOT_TYPES,
  type AnalysisResult,
  type Landing,
  type PlayerStats,
  type Pt,
  type Rally,
  type Session,
  type Onset,
  type Shot,
  type ShotType,
  type Side,
  type SideStats,
  type TrackFrame,
} from "./types"

/** Shuttle drag length (m): terminal velocity² / g, with v_t ≈ 6.7 m/s. */
const DRAG_L = (6.7 * 6.7) / 9.81
const SOUND_PARITY_DB = 3

export const other = (s: Side): Side => (s === "near" ? "far" : "near")

export const SHOT_LABELS: Record<ShotType, string> = {
  serve: "Serve",
  clear: "Clear",
  smash: "Smash",
  drop: "Drop",
  net: "Net shot",
  lift: "Lift",
  drive: "Drive",
  push: "Push / block",
  other: "Other",
}

/** Linear interpolation of one tracked player's position at time t. */
export function positionAt(track: TrackFrame[], side: Side, slot: number, t: number): Pt | null {
  if (!track.length) return null
  let lo = 0, hi = track.length - 1
  if (t <= track[0].t) return track[0][side][slot] ?? null
  if (t >= track[hi].t) return track[hi][side][slot] ?? null
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (track[mid].t <= t) lo = mid
    else hi = mid
  }
  const a = track[lo][side][slot]
  const b = track[hi][side][slot]
  if (!a || !b) return a ?? b ?? null
  const f = (t - track[lo].t) / (track[hi].t - track[lo].t || 1)
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
}

/**
 * Initial speed of a shuttle that covers `d` metres in `t` seconds under
 * quadratic drag: d = L·ln(1 + v0·t/L)  =>  v0 = L·(e^(d/L) − 1)/t.
 */
export function initialSpeedKmh(d: number, t: number): number | null {
  if (t < 0.15 || d <= 0) return null
  const v0 = (DRAG_L * (Math.exp(Math.min(d / DRAG_L, 4)) - 1)) / t
  return Math.round(Math.min(420, v0 * 3.6))
}

interface Ctx {
  hitter: Pt | null
  receiver: Pt | null
  flight: number | null
  speed: number | null
  first: boolean
}

/** Rule-based shot type from where it was hit, where it went and how fast. */
export function classifyShot({ hitter, receiver, flight, speed, first }: Ctx): ShotType {
  if (first) return "serve"
  if (!hitter) return "other"
  const dn = depthFromNet(hitter)
  const dr = receiver ? depthFromNet(receiver) : null
  if (flight == null) {
    // Last shot of a rally: nothing came back, judge by where it was hit from.
    if (dn < 2.2) return "net"
    if (dn > 4.3) return "smash"
    return "drive"
  }
  if (dn < 2.2) {
    if (flight > 1.05) return "lift"
    if (dr != null && dr < 3) return "net"
    return "push"
  }
  if (dn > 4.3) {
    if (flight < 0.85 && (speed ?? 0) > 110) return "smash"
    if (dr != null && dr < 3.2) return "drop"
    if (flight >= 1.05) return "clear"
    return (speed ?? 0) > 110 ? "smash" : "drive"
  }
  if (flight < 0.8) return (speed ?? 0) > 170 ? "smash" : "drive"
  if (flight >= 1.2) return "clear"
  return dr != null && dr < 3 ? "push" : "drive"
}

function movedOver(track: TrackFrame[], side: Side, slot: number, t0: number, t1: number) {
  const a = positionAt(track, side, slot, t0)
  const b = positionAt(track, side, slot, t1)
  return a && b ? dist(a, b) : -1
}

/** Path length with a 0.25 m hysteresis so tracking jitter is not counted as running. */
function pathStats(track: TrackFrame[], side: Side, slot: number) {
  let distance = 0
  let anchor: Pt | null = null
  let anchorT = 0
  let top = 0
  const path: Pt[] = []
  for (const f of track) {
    const p = f[side][slot]
    if (!p) continue
    path.push(p)
    if (!anchor) { anchor = p; anchorT = f.t; continue }
    const d = dist(anchor, p)
    const dt = f.t - anchorT
    if (dt > 1.5) { anchor = p; anchorT = f.t; continue } // lost in between
    if (d >= 0.25) {
      const v = d / Math.max(dt, 0.05)
      if (v <= 8.5) {
        distance += d
        if (dt >= 0.2) top = Math.max(top, v)
      }
      anchor = p
      anchorT = f.t
    }
  }
  return { distance, top, path }
}

/**
 * Where the shuttle came down after a rally's last shot: the last point of a
 * seen flight that ends within 2.5 s of the hit. The image point is taken as
 * being on the floor, which it is at the moment of landing.
 */
export function findLanding(session: Session, lastShotT: number, nextShotT: number | null): Landing | null {
  const pts = session.shuttle
  if (!pts?.length) return null
  const H = computeHomography(session.corners, markPoints(session.marks))
  if (!H) return null
  const until = Math.min(lastShotT + 2.5, nextShotT ?? Infinity)
  const after = pts.filter((p) => p.t > lastShotT + 0.12 && p.t <= until)
  if (after.length < 5) return null
  const end = after[after.length - 1]
  // The flight must end coming down (image y growing) and must not be cut off by the window.
  const prev = after[Math.max(0, after.length - 4)]
  if (end.y <= prev.y) return null
  const c = applyHomography(H, { x: end.x, y: end.y })
  if (!Number.isFinite(c.x) || c.x < -2 || c.x > COURT_W + 2 || c.y < -2 || c.y > COURT_L + 2) return null
  const singles = session.settings.format === "singles"
  const x0 = singles ? 0.46 : 0
  const x1 = singles ? COURT_W - 0.46 : COURT_W
  const inside = c.x >= x0 && c.x <= x1 && c.y >= 0 && c.y <= COURT_L
  const edge = Math.min(Math.abs(c.x - x0), Math.abs(c.x - x1), Math.abs(c.y), Math.abs(c.y - COURT_L))
  return {
    x: Math.round(c.x * 100) / 100,
    y: Math.round(c.y * 100) / 100,
    in: inside,
    close: edge < 0.15,
    nearNet: Math.abs(c.y - NET_Y) < 1.5,
    t: end.t,
  }
}

/** Fastest any tracked player moved around time t (m/s), or null with no tracking there. */
export function activityAt(track: TrackFrame[], t: number, before = 0.6, after = 0.8): number | null {
  if (!track.length) return null
  let lo = 0, hi = track.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (track[mid].t < t - before) lo = mid + 1
    else hi = mid
  }
  let best: number | null = null
  for (let i = lo + 1; i < track.length && track[i].t <= t + after; i++) {
    const a = track[i - 1], b = track[i]
    const dt = b.t - a.t
    if (dt <= 0 || dt > 0.35) continue
    for (const side of ["near", "far"] as Side[]) {
      for (let k = 0; k < b[side].length; k++) {
        const p = a[side][k], q = b[side][k]
        if (!p || !q) continue
        const v = dist(p, q) / dt
        if (best == null || v > best) best = v
      }
    }
  }
  return best
}

/**
 * Turns heard sounds into hits:
 * - two hits are never closer than `minGap` (a hit's echo, a landing stomp or
 *   a shoe squeak right after it are not new hits): the clearer sound wins.
 *   Pro doubles drives can be 0.3 s apart; singles exchanges rarely under 0.5 s;
 * - when players are tracked, a sound while everyone stands or walks (below
 *   1 m/s, up to 0.8 s after: a serve is hit standing still, but the receiver
 *   moves straight away) is not a hit: between points it is commentary, talk or clapping.
 */
export function keepPlausibleHits(list: Onset[], track: TrackFrame[], minGap = 0.4): Onset[] {
  const sorted = [...list].sort((a, b) => a.t - b.t)
  const spaced: Onset[] = []
  for (const o of sorted) {
    const last = spaced[spaced.length - 1]
    if (last && o.t - last.t < minGap) {
      if ((o.contrast ?? o.rise) > (last.contrast ?? last.rise)) spaced[spaced.length - 1] = o
    } else spaced.push(o)
  }
  return spaced.filter((o) => {
    const v = activityAt(track, o.t)
    return v == null || v >= 1
  })
}

export interface BuildOptions {
  /** Who hit each shot (hitter.ts):
   *  - "moved" (default): sides alternate, the partner who moved more, never a
   *    tracked spectator standing > 1 m outside the court;
   *  - "shuttle": side and partner from the shuttle at the hit when the scan saw
   *    it, else as "moved". Off by default: not clearly better yet (hitter-check.ts);
   *  - "legacy": the old rule exactly (for the checks' baseline). */
  hitter?: "moved" | "shuttle" | "legacy"
}

export function buildResult(session: Session, opts: BuildOptions = {}): AnalysisResult {
  const { settings, range, track, edits } = session
  const slots = settings.format === "doubles" ? 2 : 1
  const scene = opts.hitter === "shuttle" ? hitterScene(session) : null

  type Raw = { id: string; t: number; manual: boolean; level: number | null }
  const usable = session.onsets.filter(
    (o) => o.t >= range.start && o.t <= range.end && !session.offCamera?.some((c) => o.t >= c.start && o.t <= c.end)
  )
  const strong = usable.filter((o) => onsetScore(o) >= settings.sensitivityDb)
  const heard = keepPlausibleHits(
    [...strong, ...rhythmRescue(usable, strong, settings.rallyGapS)],
    track,
    settings.format === "doubles" ? 0.3 : 0.5
  )
  const raws: Raw[] = [
    ...heard.map((o) => ({ id: `a${Math.round(o.t * 1000)}`, t: o.t, manual: false, level: o.level })),
    ...session.manualShots.map((m) => ({ id: m.id, t: m.t, manual: true, level: null })),
  ]
    .filter((r) => !edits[r.id]?.deleted)
    .sort((a, b) => a.t - b.t)

  // Split into rallies wherever the shuttle goes quiet for long enough.
  const groups: Raw[][] = []
  const cutBetween = (a: number, b: number) => !!session.offCamera?.some((c) => c.start > a && c.start < b)
  for (const r of raws) {
    const g = groups[groups.length - 1]
    const prev = g?.[g.length - 1]
    // A cut to another camera (close-up, replay) always ends the rally.
    if (prev && r.t - prev.t <= settings.rallyGapS && !cutBetween(prev.t, r.t)) g.push(r)
    else groups.push([r])
  }
  // Optional shuttle scan (flight.ts): join/drop/trim groups by shuttle flight.
  // Before the tap-sheet fixes, and never touching a rally the user answered.
  if (session.flight) {
    const keep = new Set([...Object.keys(session.endings ?? {}), ...(session.rallyFixes?.join ?? []), ...(session.rallyFixes?.notRally ?? [])])
    groups.splice(0, groups.length, ...applyFlight(groups, session.flight, { keep, cutBetween }))
  }
  // User fixes from the rally-end tap sheet: "play went on" joins a group into
  // the one before it; "not a rally" drops that group's heard (auto) shots.
  if (session.rallyFixes) {
    const join = new Set(session.rallyFixes.join ?? [])
    const notRally = new Set(session.rallyFixes.notRally ?? [])
    const fixed: Raw[][] = []
    let prevDropped = false
    for (const g of groups) {
      const joined = join.has(g[0].id)
      // Joined onto a group marked "not a rally": the whole merged rally goes.
      const drop: boolean = notRally.has(g[0].id) || (joined && prevDropped)
      const kept = drop ? g.filter((r) => r.manual) : g
      prevDropped = drop
      if (!kept.length) continue
      if (joined && !drop && fixed.length) fixed[fixed.length - 1].push(...kept)
      else fixed.push(kept)
    }
    groups.splice(0, groups.length, ...fixed)
  }

  // Which side hit first, from manual pins or from loudness (near hits are louder).
  const evidence = groups.map((g) => {
    const pinned = edits[g[0].id]?.side
    if (pinned) return { side: pinned, source: "manual" as const }
    const lv = g.map((r) => r.level)
    // TV footage (it has camera cuts) is mixed from microphones around the
    // court, so near hits are not reliably louder. Tested: wrong on broadcast.
    const tv = !!session.offCamera?.length
    if (!tv && g.length >= 3 && lv.every((l) => l != null)) {
      let even = 0, odd = 0, ne = 0, no = 0
      lv.forEach((l, i) => (i % 2 === 0 ? ((even += l!), ne++) : ((odd += l!), no++)))
      const diff = even / ne - odd / no
      if (Math.abs(diff) >= SOUND_PARITY_DB) return { side: (diff > 0 ? "near" : "far") as Side, source: "sound" as const }
    }
    return null
  })

  const shots: Shot[] = []
  const rallies: Rally[] = []
  const score: Record<Side, number> = { near: 0, far: 0 }
  let prevWinner: Side | null = null
  groups.forEach((g, ri) => {
    const ev = evidence[ri]
    const server: Side = ev?.side ?? prevWinner ?? settings.firstServer
    const serverSource: Rally["serverSource"] = ev ? ev.source : "score"
    const rallyShots: Shot[] = []
    let side = server
    g.forEach((r, i) => {
      // Side: the user's pin, else the shuttle's side of the net at the hit
      // (hitter.ts), else alternate (the first shot: the server).
      const seen = scene
        ? shuttleAtHit(scene, r.t, slots === 2 ? {
            near: [0, 1].map((k) => positionAt(track, "near", k, r.t)),
            far: [0, 1].map((k) => positionAt(track, "far", k, r.t)),
          } : undefined)
        : null
      side = edits[r.id]?.side ?? seen?.side ?? (i > 0 ? other(side) : side)
      // Doubles: the partner nearest the shuttle at the hit, else the one who
      // was moving more just before contact; spectators off court never count.
      let playerIndex = 0
      if (slots === 2) {
        const feet = [0, 1].map((k) => positionAt(track, side, k, r.t))
        const moved = [0, 1].map((k) => movedOver(track, side, k, r.t - 0.4, r.t))
        const at = seen && seen.side === side ? seen.at : null
        playerIndex = opts.hitter === "legacy"
          ? (moved[1] > moved[0] ? 1 : 0)
          : pickPlayer(scene, side, r.t, feet, moved, at).playerIndex
      }
      rallyShots.push({
        id: r.id,
        t: r.t,
        side,
        type: "other",
        manual: r.manual,
        typeEdited: false,
        rallyIndex: ri,
        indexInRally: i,
        pos: positionAt(track, side, playerIndex, r.t),
        playerIndex,
        speedKmh: null,
        flightS: null,
        level: r.level,
        replay: !!edits[r.id]?.replay,
      })
    })
    rallyShots.forEach((s, i) => {
      const next = rallyShots[i + 1]
      if (next) {
        s.flightS = Math.round((next.t - s.t) * 100) / 100
        if (s.pos && next.pos) {
          const d = Math.hypot(dist(s.pos, next.pos), 1.0)
          s.speedKmh = initialSpeedKmh(d, next.t - s.t)
        }
      }
      const edited = edits[s.id]?.type
      s.type = edited ?? classifyShot({
        hitter: s.pos,
        receiver: next?.pos ?? null,
        flight: s.flightS,
        speed: s.speedKmh,
        first: i === 0,
      })
      s.typeEdited = !!edited
    })

    const id = g[0].id
    const last = rallyShots[rallyShots.length - 1]
    const nextEv = evidence[ri + 1]
    let winner: Side
    let winnerSource: Rally["winnerSource"]
    const nextRaw = groups[ri + 1]?.[0]
    const landing = findLanding(session, last.t, nextRaw ? nextRaw.t : null)
    // Landed in on the receiver's side: the hitter wins; out: the receiver wins.
    const landingWinner: Side | null = landing ? (landing.in ? last.side : other(last.side)) : null
    const ending = session.endings?.[id]
    if (ending?.lastBy) {
      last.side = ending.lastBy.side
      last.playerIndex = ending.lastBy.playerIndex
      last.pos = positionAt(track, last.side, last.playerIndex, last.t)
    }
    if (ending?.winner) { winner = ending.winner; winnerSource = "ending" }
    else if (session.winners[id]) { winner = session.winners[id]; winnerSource = "manual" }
    else if (landingWinner && !landing!.close) { winner = landingWinner; winnerSource = "landing" }
    else if (nextEv) { winner = nextEv.side; winnerSource = "next-serve" }
    else { winner = last.side; winnerSource = "last-hitter" }
    score[winner]++
    prevWinner = winner
    rallies.push({
      index: ri,
      id,
      start: g[0].t,
      end: last.t,
      durationS: Math.round((last.t - g[0].t) * 10) / 10,
      shots: rallyShots,
      server,
      serverSource,
      winner,
      winnerSource,
      ending,
      landing,
      scoreAfter: { ...score },
    })
    shots.push(...rallyShots)
  })

  const emptyTypes = () => Object.fromEntries(SHOT_TYPES.map((t) => [t, 0])) as Record<ShotType, number>
  const sides = {} as Record<Side, SideStats>
  for (const side of ["near", "far"] as Side[]) {
    const mine = shots.filter((s) => s.side === side)
    const byType = emptyTypes()
    mine.forEach((s) => byType[s.type]++)
    // Only believable readings count towards fastest / average (see speed.ts).
    const speeds = mine.map((s) => s.speedKmh)
    const smashes = mine.filter((s) => s.type === "smash").map((s) => s.speedKmh)
    sides[side] = {
      side,
      shots: mine.length,
      byType,
      ralliesWon: rallies.filter((r) => r.winner === side).length,
      fastestKmh: maxKmh(speeds),
      avgSmashKmh: avgKmh(smashes),
    }
  }

  const clipS = Math.max(0, range.end - range.start)
  const players: PlayerStats[] = []
  for (const side of ["near", "far"] as Side[]) {
    for (let slot = 0; slot < slots; slot++) {
      const info = settings.players[side][slot] ?? { name: `${side} ${slot + 1}`, weightKg: 65 }
      const { distance, top, path } = pathStats(track, side, slot)
      const kg = info.weightKg || 65
      players.push({
        side,
        playerIndex: slot,
        name: info.name,
        distanceM: Math.round(distance * 10) / 10,
        // Estimate: on-court activity (~4 kcal/kg/h) plus footwork (~0.9 kcal/kg/km).
        calories: Math.round(kg * ((clipS / 3600) * 4 + (distance / 1000) * 0.9) * 10) / 10,
        avgSpeedMs: clipS ? Math.round((distance / clipS) * 100) / 100 : 0,
        topSpeedMs: Math.round(top * 10) / 10,
        shots: shots.filter((s) => s.side === side && s.playerIndex === slot).length,
        path,
      })
    }
  }

  const fastest = shots.reduce<Shot | null>(
    (best, s) => (measurableKmh(s.speedKmh) != null && (!best || s.speedKmh! > best.speedKmh!) ? s : best),
    null
  )
  const playTimeS = rallies.reduce((a, r) => a + r.durationS, 0)
  return {
    shots,
    rallies,
    sides,
    players,
    totals: {
      shots: shots.length,
      rallies: rallies.length,
      longestRallyShots: rallies.reduce((m, r) => Math.max(m, r.shots.length), 0),
      longestRallyS: rallies.reduce((m, r) => Math.max(m, r.durationS), 0),
      avgShotsPerRally: rallies.length ? Math.round((shots.length / rallies.length) * 10) / 10 : 0,
      tempoShotsPerMin: playTimeS > 0 ? Math.round(((shots.length - rallies.length) / playTimeS) * 600) / 10 : 0,
      fastest,
      playTimeS: Math.round(playTimeS * 10) / 10,
    },
  }
}
