import { applyHomography, COURT_L, COURT_W, courtLines, dist } from "./geometry"
import { positionAt, SHOT_LABELS } from "./engine"
import { fmtKmh, roundKmh } from "./speed"
import type { Effects } from "./effects"
import type { OverlayModel, OverlayOptions } from "./overlay"
import type { Pt, Rally, Shot, ShotType, Side } from "./types"
import { drawPose } from "./pose-draw"
import { flightProfile, isJump, pointsBetween } from "./shuttle-path"
import { zonesFromEvents } from "./zones"

/**
 * "Telemetry" HUD: a sports-analysis look (player cards with distance, speed
 * and attack/defence bars, a pressure meter, name tags over heads, a shot
 * call-out and a minimap with movement trails). Everything shown comes from
 * the analysis; speeds and shot types are estimates and say so.
 *
 * Three layouts share the same pieces, each in a fixed corner (`hudSlots`), TV style:
 * - "full": landscape, everything (owner view, shared page ≥ 600 px wide, 16:9 export).
 * - "compact": narrow landscape boxes (a phone): no player cards, smaller boxes.
 * - "vertical": a 9:16 canvas (Reels / TikTok export) with the video in a band:
 *   score, pressure and minimap above it, shot call-out and flight graph below.
 * On the picture: rings and name tags (kept out of the HUD boxes), body lines
 * (pose-draw.ts), the shuttle's flight since the last hit, and zone % marks
 * (where each side sent the shuttle) between rallies.
 *
 * Nothing empty is drawn: no "0 m", no "0.0 km/h", no "—", and the pressure
 * bar is hidden until a rally gives it something to measure.
 */

export type HudLayout = "full" | "compact" | "vertical"
export interface Rect { x: number; y: number; w: number; h: number }
export interface HudFrame {
  layout?: HudLayout
  /** Where the whole video frame (normalised 0–1) lands on the canvas; may extend past it. */
  frame?: Rect
  /** HUD scale unit in canvas pixels (1 = sized for a 960 px wide picture). */
  unit?: number
  /** Scale of what is drawn ON the picture (rings, name tags, trail); default `unit`.
   *  Lets a small video inside a big canvas (9:16) keep tags in proportion to the players. */
  worldUnit?: number
}

const ATTACK: ShotType[] = ["smash", "drop", "net", "drive", "push"]
const DEFENCE: ShotType[] = ["clear", "lift"]
const NEON: Record<Side, string> = { far: "#ff3d9a", near: "#22e1ff" }
const PANEL = "rgba(6,10,22,0.78)"
const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"

/** Panel with a cut corner and a neon edge, like a broadcast graphics card. */
function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, edge: string, u: number, lit = false) {
  const c = 10 * u
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + w - c, y)
  ctx.lineTo(x + w, y + c)
  ctx.lineTo(x + w, y + h)
  ctx.lineTo(x + c, y + h)
  ctx.lineTo(x, y + h - c)
  ctx.closePath()
  ctx.fillStyle = PANEL
  ctx.fill()
  ctx.save()
  ctx.strokeStyle = edge
  ctx.lineWidth = (lit ? 2.5 : 1.3) * u
  if (lit) {
    ctx.shadowColor = edge
    ctx.shadowBlur = 12 * u
  }
  ctx.stroke()
  ctx.restore()
}

function fit(ctx: CanvasRenderingContext2D, s: string, maxW: number) {
  while (ctx.measureText(s).width > maxW && s.length > 3) s = s.slice(0, -2) + "…"
  return s
}

/**
 * Share of the attacking play for the far side in this rally, 0.1–0.9, or null
 * before the first rally shot. Time-weighted and continuous: each shot fades in
 * over ~0.5 s and decays over ~5 s, with a neutral prior, so the bar glides
 * instead of jumping to 0 % / 100 % on the first smash, and it is the same
 * value whenever you seek to the same moment.
 */
export function pressureAt(rally: Rally | null, t: number): number | null {
  if (!rally) return null
  let far = 0, near = 0, n = 0
  for (const x of rally.shots) {
    if (x.type === "serve" || x.t > t + 0.02) continue
    const age = Math.max(0, t - x.t)
    const w = Math.min(1, 0.15 + age / 0.5) * Math.exp(-age / 5)
    n++
    if (!ATTACK.includes(x.type)) continue
    if (x.side === "far") far += w
    else near += w
  }
  if (!n) return null
  const prior = 0.6
  const f = (far + prior) / (far + near + 2 * prior)
  return Math.max(0.1, Math.min(0.9, f))
}

/** Seconds of flight shown in the flight graph. */
const GRAPH_S = 3

export interface HudSlots {
  pad: number
  /** Scorebug team-name width, row height, score-box width; baseline of the LIVE line. */
  sbW: number
  rowH: number
  boxW: number
  liveY: number
  /** Scorebug + LIVE line, top left. */
  score: Rect
  /** Pressure meter card (outer) and its bar, top centre. */
  pressure: Rect
  pressureBar: Rect
  /** Player cards stacked down the left (full layout only). */
  cards: Rect[]
  /** Minimap card (outer) and the court drawn inside it, top right. */
  map: Rect
  mapInner: Rect
  /** Flight graph: bottom left (under the video band when vertical). */
  graph: Rect
  /** Shot call-out: bottom right (under the video band when vertical). */
  callout: Rect
  /** Baseline of the honesty tag, bottom centre. */
  tagY: number
}

/**
 * Fixed corners for every HUD piece, TV style: each piece always sits in the
 * same place, and name tags on the picture keep out of these boxes.
 *
 *   full      scorebug top-left, pressure top-centre, minimap top-right,
 *             player cards stacked down the left, flight graph bottom-left,
 *             shot call-out bottom-right, honesty tag bottom-centre.
 *   compact   the same without player cards, smaller boxes and graph.
 *   vertical  score / pressure / minimap above the video band; call-out and
 *             flight graph under it (`frame` = where the band sits).
 */
export function hudSlots(layout: HudLayout, W: number, H: number, u: number, o: { frame?: Rect; players?: number } = {}): HudSlots {
  const compact = layout === "compact"
  const vertical = layout === "vertical"
  const pad = (compact ? 8 : 14) * u
  const sbW = (compact ? 128 : vertical ? 230 : 250) * u
  const rowH = (compact ? 18 : vertical ? 28 : 26) * u
  const boxW = (compact ? 24 : 34) * u
  const liveY = pad + 2 * (rowH + 3 * u) + 10 * u
  const score: Rect = { x: pad, y: pad, w: sbW + boxW, h: compact ? 2 * rowH + 3 * u : liveY + 8 * u - pad }

  // Minimap, top right.
  const mmH = (vertical ? 150 : Math.min(compact ? 96 : 190, (H / u) * 0.42)) * u
  const mmW = (mmH * COURT_W) / COURT_L
  const lab = (compact ? 12 : 22) * u, side = (compact ? 6 : 10) * u
  const mapInner: Rect = { x: W - mmW - pad - 10 * u, y: pad + lab, w: mmW, h: mmH }
  const map: Rect = { x: mapInner.x - side, y: pad, w: mmW + 2 * side, h: mmH + lab + side }

  // Pressure meter between the scorebug and the minimap.
  const pctW = (compact ? 28 : 60) * u
  const padX = pctW + (compact ? 6 : 10) * u
  const mh = (compact ? 8 : 16) * u
  let mx: number, mw: number, my: number
  if (compact) {
    const left = score.x + score.w + 10 * u, right = map.x - 8 * u
    mx = left + padX
    mw = Math.max(60 * u, right - left - 2 * padX)
    my = pad + 6 * u
  } else if (vertical) {
    const left = pad, right = map.x - 10 * u
    mx = left + padX
    mw = Math.max(80 * u, right - left - 2 * padX)
    my = liveY + 30 * u
  } else {
    const left = score.x + score.w + 20 * u, right = map.x - 20 * u
    mw = Math.max(120 * u, Math.min(460 * u, right - left - 2 * padX))
    mx = (left + right) / 2 - mw / 2
    my = pad + 14 * u
  }
  const pressureBar: Rect = { x: mx, y: my, w: mw, h: mh }
  const pressure: Rect = { x: mx - padX, y: my - (compact ? 6 : 12) * u, w: mw + 2 * padX, h: mh + (compact ? 22 : 34) * u }

  // Bottom row (or under the video band when vertical).
  let graph: Rect, callout: Rect
  const tagY = H - pad
  if (vertical) {
    const bw = 330 * u, bh = 62 * 1.2 * u, gh = 90 * u, gap = 12 * u
    const band = o.frame ? Math.min(H, o.frame.y + o.frame.h) : H * 0.62
    const y = Math.min(band + 16 * u, tagY - 14 * u - gh - gap - bh)
    callout = { x: W / 2 - bw / 2, y, w: bw, h: bh }
    graph = { x: W / 2 - bw / 2, y: y + bh + gap, w: bw, h: gh }
  } else {
    const k = compact ? 0.62 : 1
    const bw = 250 * k * u, bh = 62 * k * u
    callout = { x: W - pad - bw, y: H - pad - bh, w: bw, h: bh }
    const gw = (compact ? 120 : 220) * u, gh = (compact ? 46 : 78) * u
    graph = { x: pad, y: H - pad - gh, w: gw, h: gh }
  }

  // Player cards down the left, between the scorebug and the flight graph.
  const cards: Rect[] = []
  const n = layout === "full" ? o.players ?? 0 : 0
  if (n) {
    const gap = 6 * u, top = score.y + score.h + 10 * u
    const room = graph.y - 10 * u - top
    const ch = Math.max(40 * u, Math.min(52 * u, (room - gap * (n - 1)) / n))
    const cw = Math.min(210 * u, W * 0.24)
    for (let i = 0; i < n; i++) cards.push({ x: pad, y: top + i * (ch + gap), w: cw, h: ch })
  }
  return { pad, sbW, rowH, boxW, liveY, score, pressure, pressureBar, cards, map, mapInner, graph, callout, tagY }
}

export function drawTelemetry(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  t: number,
  model: OverlayModel,
  opts: OverlayOptions,
  fx: Effects,
  hud: HudFrame = {}
) {
  const { session, result, courtToImage } = model
  const layout: HudLayout = hud.layout ?? "full"
  const fr: Rect = hud.frame ?? { x: 0, y: 0, w: W, h: H }
  const u = hud.unit ?? Math.max(1, W / 960) * fx.size
  const wu = hud.worldUnit ?? u
  const slots = session.settings.format === "doubles" ? 2 : 1
  const offCam = !!session.offCamera?.some((c) => t >= c.start && t <= c.end)
  const name = (side: Side, s: number) => session.settings.players[side][s]?.name || (side === "near" ? `Near ${s + 1}` : `Far ${s + 1}`)
  const team = (side: Side) => session.settings.players[side].map((p) => p.name).join(" / ") || side
  const vx = (x: number) => fr.x + x * fr.w
  const vy = (y: number) => fr.y + y * fr.h
  const toImg = (p: Pt) => {
    const q = applyHomography(courtToImage!, p)
    return { x: vx(q.x), y: vy(q.y) }
  }
  /** Image pixels per metre at a court point (largest direction). */
  const pxPerM = (p: Pt) => {
    const a = toImg({ x: p.x - 0.5, y: p.y }), b = toImg({ x: p.x + 0.5, y: p.y })
    const c = toImg({ x: p.x, y: p.y - 0.5 }), d = toImg({ x: p.x, y: p.y + 0.5 })
    return Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(d.x - c.x, d.y - c.y))
  }
  /** Running speed over the last second, km/h; null when unknown or standing still. */
  const speedKmh = (side: Side, s: number) => {
    const a = positionAt(session.track, side, s, t - 1)
    const b = positionAt(session.track, side, s, t)
    if (!a || !b) return null
    const v = dist(a, b) * 3.6
    return v > 30 || v < 1.5 ? null : v
  }
  const ti = (() => {
    let lo = 0, hi = session.track.length - 1
    if (hi < 0) return -1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (session.track[mid].t <= t) lo = mid
      else hi = mid - 1
    }
    return lo
  })()

  // Shots so far: current rally context and running attack/defence shares.
  let last = -1
  for (let i = 0; i < result.shots.length; i++) {
    if (result.shots[i].t <= t + 0.02) last = i
    else break
  }
  const lastShot: Shot | null = last >= 0 ? result.shots[last] : null
  const rally = lastShot ? result.rallies[lastShot.rallyIndex] : null
  const inRally = !!rally && t <= rally.end + 1.5
  const past = result.shots.slice(0, last + 1).filter((s) => s.type !== "serve")
  const sharesOf = (side: Side, s: number) => {
    const mine = past.filter((x) => x.side === side && (slots === 1 || x.playerIndex === s))
    if (!mine.length) return null
    return {
      a: mine.filter((x) => ATTACK.includes(x.type)).length / mine.length,
      d: mine.filter((x) => DEFENCE.includes(x.type)).length / mine.length,
    }
  }

  const compact = layout === "compact"
  const vertical = layout === "vertical"
  const S = hudSlots(layout, W, H, u, { frame: fr, players: layout === "full" ? 2 * slots : 0 })
  const { pad, sbW, rowH, boxW, liveY } = S
  // Flight graph only during a rally: it fades out over 1 s after the rally's last hit,
  // so no stale stub of the last rally shows between rallies.
  const rallyLastT = rally ? Math.max(rally.end, ...rally.shots.map((s) => s.t)) : 0
  const graphAlpha = rally ? Math.max(0, Math.min(1, 1 - (t - rallyLastT))) : 0
  const graphOn = opts.flightGraph !== false && model.shuttleDense && !offCam && graphAlpha > 0
  // The HUD's fixed boxes: name tags and zone marks on the picture keep out of them.
  const blocks: Rect[] = [S.score, S.pressure, S.callout, ...S.cards]
  if (opts.miniMap) blocks.push(S.map)
  if (graphOn) blocks.push(S.graph)

  ctx.save()
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.textBaseline = "middle"

  // ---- Players on court: ring at the feet, name tag above the head ---------
  const onCourt: { side: Side; s: number; p: Pt }[] = []
  const tagFont = (layout === "compact" ? 10 : layout === "vertical" ? 13 : 12) * wu
  const tagH = tagFont * 1.67
  const tags: { x: number; y: number; w: number; footX: number; label: string; color: string }[] = []
  if (courtToImage && !offCam) {
    for (const side of ["far", "near"] as Side[]) {
      for (let s = 0; s < slots; s++) {
        const p = positionAt(session.track, side, s, t)
        if (!p) continue
        onCourt.push({ side, s, p })
        const c = toImg(p)
        const ppm = pxPerM(p)
        const focused = fx.focus?.side === side && fx.focus.slot === s
        const color = NEON[side]
        const rx = Math.max(12 * wu, ppm * 0.45)
        ctx.save()
        ctx.shadowColor = color
        ctx.shadowBlur = (focused ? 18 : 8) * wu
        ctx.strokeStyle = color
        ctx.lineWidth = (focused ? 3.5 : 2.2) * wu
        ctx.fillStyle = color + (focused ? "40" : "22")
        ctx.beginPath()
        ctx.ellipse(c.x, c.y, rx, rx * 0.35, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        ctx.restore()
        if (opts.labels && c.x >= 0 && c.x <= W) {
          const headY = c.y - Math.max(40 * wu, ppm * 1.85)
          const label = `${side === "far" ? "F" : "N"}${s + 1} · ${name(side, s).toUpperCase()}`
          ctx.font = `700 ${tagFont}px ${MONO}`
          const w = ctx.measureText(label).width + 16 * wu
          tags.push({ x: c.x - w / 2, y: headY - tagH - 4 * wu, w, footX: c.x, label, color })
        }
      }
    }
    // Tags stay on screen and out of the HUD's fixed boxes (the stem stays on the player).
    // Clamp and move out of boxes FIRST, then separate overlapping tags: clamping after
    // separating could stack two tags on one spot (read as one tag with a garbled line).
    const m = 4 * wu
    const hit = (x: number, y: number, w: number) =>
      blocks.find((b) => x < b.x + b.w + m && b.x < x + w + m && y < b.y + b.h + m && b.y < y + tagH + m)
    const onScreen = (x: number, y: number, w: number) => x >= 0 && x + w <= W && y >= 0 && y + tagH <= H
    for (const g of tags) {
      g.x = Math.max(2 * wu, Math.min(W - g.w - 2 * wu, g.x))
      g.y = Math.max(2 * wu, g.y)
      for (let k = 0; k < 3; k++) {
        const b = hit(g.x, g.y, g.w)
        if (!b) break
        // Smallest move that clears the box: below it, or to its left / right.
        const moves = [
          { x: g.x, y: b.y + b.h + m + 1 },
          { x: b.x - g.w - m - 1, y: g.y },
          { x: b.x + b.w + m + 1, y: g.y },
        ].filter((q) => onScreen(q.x, q.y, g.w))
        if (!moves.length) break
        moves.sort((p, q) => Math.hypot(p.x - g.x, p.y - g.y) - Math.hypot(q.x - g.x, q.y - g.y))
        g.x = moves[0].x
        g.y = moves[0].y
      }
    }
    tags.sort((a, b) => b.y - a.y)
    for (let i = 0; i < tags.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = tags[i], b = tags[j]
        if (a.x < b.x + b.w + 4 * wu && b.x < a.x + a.w + 4 * wu && Math.abs(a.y - b.y) < tagH + 4 * wu) {
          const up = b.y - tagH - 6 * wu
          a.y = up >= 2 * wu && !hit(a.x, up, a.w) ? up : b.y + tagH + 6 * wu
        }
      }
    }
    for (const g of tags) {
      ctx.font = `700 ${tagFont}px ${MONO}`
      ctx.fillStyle = g.color
      ctx.fillRect(g.x, g.y, g.w, tagH)
      ctx.fillStyle = "#04060d"
      ctx.fillText(g.label, g.x + 8 * wu, g.y + tagH / 2)
      ctx.strokeStyle = g.color
      ctx.lineWidth = 1.2 * wu
      ctx.beginPath()
      ctx.moveTo(g.footX, g.y + tagH)
      ctx.lineTo(g.footX, g.y + tagH + 14 * wu)
      ctx.stroke()
    }
  }
  if (opts.pose !== false && !offCam) drawPose(ctx, session, t, { vx, vy, wu, colors: NEON })

  // ---- Zone % marks on court, between rallies (where each side sent the shuttle) ----
  // Drawn after the players so a foot ring never covers a number; name tags count as obstacles.
  if (opts.zones !== false && courtToImage && !offCam && rally && !inRally) {
    const fade = Math.min(1, (t - rally.end - 1.5) / 0.5)
    ctx.save()
    ctx.globalAlpha = Math.max(0, fade)
    // Each mark stays wholly inside the visible video frame and out of the HUD boxes
    // (and off marks already drawn): smallest nudge that clears, else the mark is hidden.
    const vis: Rect = { x: Math.max(0, fr.x), y: Math.max(0, fr.y), w: Math.min(W, fr.x + fr.w) - Math.max(0, fr.x), h: Math.min(H, fr.y + fr.h) - Math.max(0, fr.y) }
    const placed: Rect[] = tags.map((g) => ({ x: g.x, y: g.y, w: g.w, h: tagH }))
    const zm = 3 * wu
    const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + zm && b.x < a.x + a.w + zm && a.y < b.y + b.h + zm && b.y < a.y + a.h + zm
    const inside = (r: Rect) => r.x >= vis.x && r.y >= vis.y && r.x + r.w <= vis.x + vis.w && r.y + r.h <= vis.y + vis.h
    const free = (r: Rect) => inside(r) && !blocks.some((b) => overlaps(r, b)) && !placed.some((b) => overlaps(r, b))
    const placeMark = (cx: number, cy: number, rx: number, ry: number): { x: number; y: number } | null => {
      const box = (x: number, y: number): Rect => ({ x: x - rx, y: y - ry, w: 2 * rx, h: 2 * ry })
      // Pull into the frame first, then try the smallest moves out of whatever it overlaps.
      const x0 = Math.max(vis.x + rx, Math.min(vis.x + vis.w - rx, cx))
      const y0 = Math.max(vis.y + ry, Math.min(vis.y + vis.h - ry, cy))
      if (free(box(x0, y0))) return { x: x0, y: y0 }
      const cands: { x: number; y: number }[] = []
      for (const b of [...blocks, ...placed]) {
        if (!overlaps(box(x0, y0), b)) continue
        cands.push({ x: b.x + b.w + zm + rx + 1, y: y0 }, { x: b.x - zm - rx - 1, y: y0 }, { x: x0, y: b.y + b.h + zm + ry + 1 }, { x: x0, y: b.y - zm - ry - 1 })
      }
      cands.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))
      const best = cands.find((q) => free(box(q.x, q.y)))
      // Never drift far from the zone it labels (more than ~2 mark widths): hide instead.
      return best && Math.hypot(best.x - cx, best.y - cy) <= 4 * rx ? best : null
    }
    for (const z of zonesFromEvents(model.zones, t)) {
      const color = NEON[z.by]
      for (const q of z.zones) {
        if (!q.count) continue // never a "0 %" mark
        const p = { x: q.x + q.w / 2, y: q.y + q.h / 2 }
        const raw = toImg(p)
        const rx = Math.max(16 * wu, Math.min(pxPerM(p) * 0.75, 48 * wu))
        const at = placeMark(raw.x, raw.y, rx, rx * 0.38)
        if (!at) continue
        placed.push({ x: at.x - rx, y: at.y - rx * 0.38, w: 2 * rx, h: 0.76 * rx })
        const c = at
        ctx.fillStyle = color + "38"
        ctx.strokeStyle = color
        ctx.lineWidth = 1.5 * wu
        ctx.beginPath()
        ctx.ellipse(c.x, c.y, rx, rx * 0.38, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        ctx.font = `800 ${12 * wu}px ${MONO}`
        const s = `${q.pct}%`
        ctx.shadowColor = "rgba(0,0,0,0.85)"
        ctx.shadowBlur = 4 * wu
        ctx.fillStyle = "#ffffff"
        ctx.fillText(s, c.x - ctx.measureText(s).width / 2, c.y)
        ctx.shadowBlur = 0
      }
    }
    ctx.restore()
  }

  // ---- Shuttle trail ---------------------------------------------------------
  // With the scan's path: the whole flight since the last hit, in the hitter's colour.
  // Without it: the old sparse tracker's last half second.
  if (opts.shuttle !== false && model.shuttle.length && !offCam) {
    const pts = model.shuttle
    if (model.shuttleDense) {
      const fromHit = lastShot && inRally && t - lastShot.t < 3 ? lastShot.t - 0.05 : t - 0.6
      const seg = pointsBetween(pts, Math.max(fromHit, t - 3), t + 0.001)
      const end = seg[seg.length - 1]
      if (seg.length >= 2 && t - end.t < 0.3) {
        const color = lastShot && inRally ? NEON[lastShot.side] : "#38e8ff"
        const t0 = seg[0].t, span = Math.max(0.2, end.t - t0)
        ctx.save()
        ctx.shadowColor = color
        ctx.shadowBlur = 8 * wu
        ctx.strokeStyle = color
        for (let k = 1; k < seg.length; k++) {
          if (seg[k].t - seg[k - 1].t > 0.25 || isJump(seg[k - 1], seg[k])) continue // lost or a false jump: no straight line
          const f = (seg[k].t - t0) / span
          ctx.globalAlpha = 0.25 + 0.75 * f
          ctx.lineWidth = (1.5 + 2.5 * f) * wu
          ctx.beginPath()
          ctx.moveTo(vx(seg[k - 1].x), vy(seg[k - 1].y))
          ctx.lineTo(vx(seg[k].x), vy(seg[k].y))
          ctx.stroke()
        }
        ctx.globalAlpha = 1
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.arc(vx(end.x), vy(end.y), 3.5 * wu, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    } else {
      const seg = pointsBetween(pts, t - 0.5, t + 0.001).filter((p, k, a) => k === 0 || p.t - a[k - 1].t < 0.15)
      if (seg.length && t - seg[seg.length - 1].t < 0.12) {
        for (let k = 1; k < seg.length; k++) {
          const f = k / seg.length
          ctx.strokeStyle = `rgba(56,232,255,${0.15 + 0.8 * f})`
          ctx.lineWidth = (1 + 3 * f) * wu
          ctx.beginPath()
          ctx.moveTo(vx(seg[k - 1].x), vy(seg[k - 1].y))
          ctx.lineTo(vx(seg[k].x), vy(seg[k].y))
          ctx.stroke()
        }
        for (const q of seg.filter((_, k) => k % 2 === 0)) {
          ctx.fillStyle = "rgba(160,245,255,0.9)"
          ctx.beginPath()
          ctx.arc(vx(q.x), vy(q.y), 2.5 * wu, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
  }

  // ---- Hit flash ---------------------------------------------------------------
  if (lastShot?.pos && courtToImage && !offCam) {
    const age = t - lastShot.t
    if (age >= 0 && age < 0.5) {
      const c = toImg(lastShot.pos)
      const k = age / 0.5
      const ppm = pxPerM(lastShot.pos)
      ctx.strokeStyle = `rgba(255,255,255,${0.9 * (1 - k)})`
      ctx.lineWidth = 3 * wu * (1 - k) + 1
      ctx.beginPath()
      ctx.arc(c.x, c.y - ppm * 1.1, (20 + 46 * k) * wu, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  // ---- Landing marker -------------------------------------------------------------
  if (courtToImage && !offCam) {
    for (const r of result.rallies) {
      const l = r.landing
      if (!l || t < l.t || t > l.t + 2.5) continue
      const c = toImg({ x: l.x, y: l.y })
      ctx.strokeStyle = l.in ? "#3dffa2" : "#ff4d5e"
      ctx.lineWidth = 2.5 * wu
      for (const k of [1, 0.6]) {
        ctx.beginPath()
        ctx.ellipse(c.x, c.y, 18 * wu * k, 7 * wu * k, 0, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.font = `800 ${13 * wu}px ${MONO}`
      ctx.fillStyle = l.in ? "#3dffa2" : "#ff4d5e"
      const tag = l.in ? "IN" : "OUT"
      ctx.fillText(tag, c.x - ctx.measureText(tag).width / 2, c.y - 18 * wu)
    }
  }

  // ---- Scorebug, top left ---------------------------------------------------------
  const score = rally && t >= rally.end ? rally.scoreAfter : rally ? result.rallies[rally.index - 1]?.scoreAfter ?? { near: 0, far: 0 } : { near: 0, far: 0 }
  const sbFont = (compact ? 10 : vertical ? 14 : 13) * u
  ;(["far", "near"] as Side[]).forEach((side, i) => {
    const y = pad + i * (rowH + 3 * u)
    ctx.fillStyle = "rgba(240,244,255,0.92)"
    ctx.fillRect(pad, y, sbW, rowH)
    ctx.fillStyle = NEON[side]
    ctx.fillRect(pad, y, (compact ? 4 : 6) * u, rowH)
    ctx.fillStyle = "#10162a"
    ctx.fillRect(pad + sbW, y, boxW, rowH)
    ctx.font = `700 ${sbFont}px ${MONO}`
    const n = fit(ctx, team(side).toUpperCase(), sbW - (compact ? 14 : 24) * u)
    ctx.fillStyle = "#0b1020"
    ctx.fillText(n, pad + (compact ? 9 : 14) * u, y + rowH / 2)
    ctx.font = `800 ${sbFont * 1.25}px ${MONO}`
    const sc = String(score[side])
    ctx.fillStyle = "#ffffff"
    ctx.fillText(sc, pad + sbW + boxW / 2 - ctx.measureText(sc).width / 2, y + rowH / 2)
  })
  if (!compact) {
    // (A phone-width box has no room for it.)
    ctx.font = `600 ${11 * u}px ${MONO}`
    ctx.fillStyle = "#3dffa2"
    ctx.fillText(inRally && rally ? `● LIVE · RALLY ${rally.index + 1} · SHOT ${lastShot!.indexInRally + 1}` : "● BETWEEN RALLIES", pad, liveY)
  }

  // ---- Player cards: stacked down the left (full layout only) ---------------------
  if (S.cards.length) {
    let i = 0
    for (const side of ["far", "near"] as Side[]) {
      for (let s = 0; s < slots; s++, i++) {
        const { x: cx, y: top, w: cw, h: ch } = S.cards[i]
        const k = ch / (52 * u) // cards shrink a little on short canvases
        const focused = fx.focus?.side === side && fx.focus.slot === s
        const sh = sharesOf(side, s)
        const barsW = sh ? 36 * u : 0
        card(ctx, cx, top, cw, ch, NEON[side], u, focused)
        ctx.font = `700 ${12 * u}px ${MONO}`
        ctx.fillStyle = NEON[side]
        ctx.fillText(fit(ctx, `${side === "far" ? "F" : "N"}${s + 1} – ${name(side, s).toUpperCase()}`, cw - 20 * u - barsW), cx + 10 * u, top + 13 * u * k)
        // Only real values: no "0 m" before they move, no speed while standing.
        const d = ti >= 0 ? model.cumulative[`${side}${s}`]?.[ti] ?? 0 : 0
        const v = speedKmh(side, s)
        const rows: [string, string][] = []
        if (d >= 1) rows.push(["DIST", `${d.toFixed(0)} m`])
        if (v != null) rows.push(["SPEED", `≈ ${v.toFixed(0)} km/h`])
        // Nothing measured yet: say so plainly instead of leaving a blank card.
        if (!rows.length && !sh) {
          ctx.font = `500 ${9 * u}px ${MONO}`
          ctx.fillStyle = "#8b96b8"
          ctx.fillText("ON COURT · NO DATA YET", cx + 10 * u, top + 30 * u * k)
        }
        rows.forEach(([key, val], r) => {
          const y = top + (30 + 13 * r) * u * k
          ctx.font = `500 ${9 * u}px ${MONO}`
          ctx.fillStyle = "#8b96b8"
          ctx.fillText(key, cx + 10 * u, y)
          ctx.font = `700 ${12 * u}px ${MONO}`
          ctx.fillStyle = "#f2f6ff"
          ctx.fillText(val, cx + 52 * u, y)
        })
        // Attack / defence bars: share of this player's shots so far (only once they have hit).
        if (sh) {
          const bars: [string, number, string][] = [["A", sh.a, "#ffb020"], ["D", sh.d, "#3dffa2"]]
          bars.forEach(([lab, f, col], b) => {
            const bx = cx + cw - 30 * u + b * 12 * u, by = top + 18 * u * k, bh = 28 * u * k
            ctx.fillStyle = "rgba(255,255,255,0.12)"
            ctx.fillRect(bx, by, 7 * u, bh)
            ctx.fillStyle = col
            ctx.fillRect(bx, by + bh * (1 - f), 7 * u, bh * f)
            ctx.font = `600 ${7 * u}px ${MONO}`
            ctx.fillStyle = "#8b96b8"
            ctx.fillText(lab, bx + 1 * u, by - 6 * u)
          })
        }
      }
    }
  }

  // ---- Pressure meter, top centre: who is attacking in this rally (hidden between rallies) ----
  const f = inRally ? pressureAt(rally, t) : null
  if (f != null) {
    const { x: mx, y: my, w: mw, h: mh } = S.pressureBar
    const pctW = (compact ? 28 : 60) * u
    const P = S.pressure
    card(ctx, P.x, P.y, P.w, P.h, "rgba(140,160,255,0.45)", compact ? u * 0.6 : u)
    const grad = ctx.createLinearGradient(mx, 0, mx + mw, 0)
    grad.addColorStop(0, NEON.far)
    grad.addColorStop(1, NEON.near)
    ctx.fillStyle = "rgba(255,255,255,0.1)"
    ctx.fillRect(mx, my, mw, mh)
    ctx.fillStyle = grad
    ctx.globalAlpha = 0.85
    ctx.fillRect(mx, my, mw, mh)
    ctx.globalAlpha = 1
    const split = mx + mw * f
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(split - 2 * u, my - 4 * u, 4 * u, mh + 8 * u)
    ctx.font = `700 ${(compact ? 8 : 11) * u}px ${MONO}`
    ctx.fillStyle = NEON.far
    const lp = `${Math.round(f * 100)}%`
    ctx.fillText(lp, mx - pctW + 2 * u, my + mh / 2)
    ctx.fillStyle = NEON.near
    const rp = `${Math.round((1 - f) * 100)}%`
    ctx.fillText(rp, mx + mw + pctW - 2 * u - ctx.measureText(rp).width, my + mh / 2)
    ctx.font = `600 ${(compact ? 7.5 : 10) * u}px ${MONO}`
    const verdict = fit(ctx, Math.abs(f - 0.5) < 0.12 ? "NEUTRAL" : `${(f > 0.5 ? team("far") : team("near")).toUpperCase()} ATTACKING`, mw + pctW)
    ctx.fillStyle = "#c9d3f2"
    ctx.fillText(verdict, mx + mw / 2 - ctx.measureText(verdict).width / 2, my + mh + (compact ? 8 : 12) * u)
  }

  // ---- Flight graph, bottom left (under the video when vertical) --------------------
  // The shuttle's height IN THE PICTURE over the last 3 s: no units, never a speed.
  if (graphOn) {
    const prof = flightProfile(model.shuttle, t, GRAPH_S)
    if (prof) {
      const G = S.graph
      const k = compact ? 0.6 : 1
      ctx.save()
      ctx.globalAlpha *= graphAlpha
      card(ctx, G.x, G.y, G.w, G.h, "rgba(56,232,255,0.55)", u * k)
      ctx.font = `600 ${9 * k * u}px ${MONO}`
      ctx.fillStyle = "#38e8ff"
      ctx.fillText("FLIGHT", G.x + 10 * k * u, G.y + 10 * k * u)
      const px = G.x + 10 * k * u, pw = G.w - 20 * k * u
      const py = G.y + 20 * k * u, ph = G.h - 28 * k * u
      let lo = Math.min(...prof.map((p) => p.h)), hi = Math.max(...prof.map((p) => p.h))
      if (hi - lo < 0.25) { const c = (hi + lo) / 2; lo = c - 0.125; hi = c + 0.125 }
      const gx = (pt: number) => px + ((pt - (t - GRAPH_S)) / GRAPH_S) * pw
      const gy = (h: number) => py + ph - ((h - lo) / (hi - lo)) * ph
      ctx.strokeStyle = "rgba(255,255,255,0.12)"
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(px, py + ph)
      ctx.lineTo(px + pw, py + ph)
      ctx.stroke()
      // Hits in the window: a thin tick in the hitter's colour.
      for (let i = last; i >= 0 && result.shots[i].t >= t - GRAPH_S; i--) {
        const x = gx(result.shots[i].t)
        ctx.strokeStyle = NEON[result.shots[i].side] + "aa"
        ctx.lineWidth = 1.2 * u * k
        ctx.beginPath()
        ctx.moveTo(x, py)
        ctx.lineTo(x, py + ph)
        ctx.stroke()
      }
      ctx.save()
      ctx.strokeStyle = "#38e8ff"
      ctx.shadowColor = "#38e8ff"
      ctx.shadowBlur = 6 * u * k
      ctx.lineWidth = 2 * u * k
      ctx.beginPath()
      prof.forEach((p, i) => {
        if (i === 0 || p.t - prof[i - 1].t > 0.25) ctx.moveTo(gx(p.t), gy(p.h))
        else ctx.lineTo(gx(p.t), gy(p.h))
      })
      ctx.stroke()
      ctx.restore()
      const e = prof[prof.length - 1]
      if (t - e.t < 0.3) {
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.arc(gx(e.t), gy(e.h), 3 * u * k, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }
  }

  // ---- Shot call-out, bottom right (under the video when vertical) -------------------
  if (lastShot && inRally && t - lastShot.t < 1.8) {
    const k = compact ? 0.62 : vertical ? 1.2 : 1
    const { x: bx, y: by, w: bw, h: bh } = S.callout
    card(ctx, bx, by, bw, bh, NEON[lastShot.side], u * (compact ? 0.6 : 1), t - lastShot.t < 0.4)
    ctx.font = `600 ${9 * k * u}px ${MONO}`
    ctx.fillStyle = "#8b96b8"
    ctx.fillText("SHOT DETECTED", bx + 12 * k * u, by + 13 * k * u)
    ctx.font = `800 ${22 * k * u}px ${MONO}`
    ctx.fillStyle = "#ffffff"
    ctx.fillText(SHOT_LABELS[lastShot.type].toUpperCase(), bx + 12 * k * u, by + 34 * k * u)
    ctx.font = `600 ${Math.max(11 * k, compact ? 8 : 0) * u}px ${MONO}`
    ctx.fillStyle = NEON[lastShot.side]
    // Speed only when believable (speed.ts): "≈ 180 KM/H", never "—".
    const who = `${name(lastShot.side, lastShot.playerIndex).toUpperCase()}${roundKmh(lastShot.speedKmh) != null ? ` · ${fmtKmh(lastShot.speedKmh).toUpperCase()}` : ""}`
    ctx.fillText(fit(ctx, who, bw - 24 * k * u), bx + 12 * k * u, by + 52 * k * u)
  }

  // ---- Minimap with 3-second trails, top right --------------------------------------
  if (opts.miniMap) {
    const { x: mx, y: my, w: mw, h: mh } = S.mapInner
    const M = S.map
    card(ctx, M.x, M.y, M.w, M.h, "rgba(61,255,162,0.6)", compact ? u * 0.5 : u)
    ctx.font = `600 ${(compact ? 7 : 9) * u}px ${MONO}`
    ctx.fillStyle = "#3dffa2"
    ctx.fillText(compact ? "MAP" : "COURT MAP", mx, my - (compact ? 6 : 12) * u)
    const m = (p: Pt) => ({ x: mx + (Math.max(-0.5, Math.min(COURT_W + 0.5, p.x)) / COURT_W) * mw, y: my + (Math.max(-0.5, Math.min(COURT_L + 0.5, p.y)) / COURT_L) * mh })
    ctx.strokeStyle = "rgba(61,255,162,0.45)"
    ctx.lineWidth = 1
    for (const line of courtLines()) {
      const a = m(line.a), b = m(line.b)
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
    const dot = compact ? 0.7 : 1
    for (const side of ["far", "near"] as Side[]) {
      for (let s = 0; s < slots; s++) {
        for (let k = 30; k >= 1; k--) {
          const p = positionAt(session.track, side, s, t - k * 0.1)
          if (!p) continue
          const c = m(p)
          ctx.fillStyle = NEON[side] + Math.round((1 - k / 30) * 120).toString(16).padStart(2, "0")
          ctx.beginPath()
          ctx.arc(c.x, c.y, 2.5 * u * dot, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
    for (const pl of onCourt) {
      const c = m(pl.p)
      ctx.fillStyle = NEON[pl.side]
      ctx.beginPath()
      ctx.arc(c.x, c.y, 5 * u * dot, 0, Math.PI * 2)
      ctx.fill()
      if (!compact) {
        ctx.font = `700 ${8 * u}px ${MONO}`
        ctx.fillStyle = "#ffffff"
        ctx.fillText(`${pl.side === "far" ? "F" : "N"}${pl.s + 1}`, c.x + 7 * u, c.y)
      }
    }
  }

  // ---- Honesty tag, bottom centre -------------------------------------------------
  ctx.font = `600 ${(compact ? 7 : 10) * u}px ${MONO}`
  const tag = "SMASHLAB · AI ESTIMATES"
  ctx.fillStyle = "rgba(220,230,255,0.7)"
  ctx.fillText(tag, W / 2 - ctx.measureText(tag).width / 2, S.tagY)
  ctx.restore()
}

/** Layout and HUD unit for a landscape box `cssW` CSS pixels wide (live overlay). */
export const COMPACT_BELOW_PX = 600
export function hudForBox(cssW: number, size = 1): HudFrame {
  return cssW < COMPACT_BELOW_PX
    ? { layout: "compact", unit: Math.max(0.8, cssW / 480) * size }
    : { layout: "full", unit: Math.max(0.7, cssW / 960) * size }
}

/**
 * Where the video goes on a 9:16 canvas. Default "full": the whole frame across the
 * width (1080×608 for 16:9), a little above centre, so every player of a side-on
 * doubles camera is in shot. "zoom": a band showing ~70 % of the frame's width,
 * centred on the players (their average position over ±1.5 s, so the crop
 * pans smoothly instead of chasing every step), clamped to the picture.
 */
export function verticalFrame(model: OverlayModel, t: number, W: number, H: number, videoAspect: number, zoom = false): Rect {
  const { session, courtToImage } = model
  if (!zoom) {
    const fh = W / (videoAspect || 16 / 9)
    return { x: 0, y: H * 0.46 - fh / 2, w: W, h: fh }
  }
  const fw = W * 1.4
  const fh = fw / (videoAspect || 16 / 9)
  let cx = 0.5
  if (courtToImage) {
    const slots = session.settings.format === "doubles" ? 2 : 1
    let sx = 0, n = 0
    for (let k = -15; k <= 15; k++) {
      const w = 1 - Math.abs(k) / 16
      for (const side of ["far", "near"] as Side[]) {
        for (let s = 0; s < slots; s++) {
          const p = positionAt(session.track, side, s, t + k * 0.1)
          if (!p) continue
          sx += applyHomography(courtToImage, p).x * w
          n += w
        }
      }
    }
    if (n) cx = sx / n
  }
  const x = Math.max(W - fw, Math.min(0, W / 2 - cx * fw))
  return { x, y: (H - fh) / 2 + H * 0.02, w: fw, h: fh }
}
