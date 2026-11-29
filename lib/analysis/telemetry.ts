import { applyHomography, COURT_L, COURT_W, courtLines, dist } from "./geometry"
import { positionAt, SHOT_LABELS } from "./engine"
import { fmtKmh, roundKmh } from "./speed"
import type { Effects } from "./effects"
import type { OverlayModel, OverlayOptions } from "./overlay"
import type { Pt, Rally, Shot, ShotType, Side } from "./types"

/**
 * "Telemetry" HUD: a sports-analysis look (player cards with distance, speed
 * and attack/defence bars, a pressure meter, name tags over heads, a shot
 * call-out and a minimap with movement trails). Everything shown comes from
 * the analysis; speeds and shot types are estimates and say so.
 *
 * Three layouts share the same pieces:
 * - "full": landscape, everything (owner view, shared page ≥ 600 px wide, 16:9 export).
 * - "compact": narrow landscape boxes (a phone): scorebug, pressure bar, shot
 *   call-out, minimap and name tags; no player cards.
 * - "vertical": a 9:16 canvas (Reels / TikTok export) with the video in a band:
 *   score and pressure at the top, minimap top right, call-out at the bottom.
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

function lowerBound(arr: { t: number }[], t: number) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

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
  const pad = (compact ? 8 : 14) * u
  const sbW = (compact ? 128 : vertical ? 230 : 250) * u
  const rowH = (compact ? 18 : vertical ? 28 : 26) * u
  const boxW = (compact ? 24 : 34) * u
  const liveY = pad + 2 * (rowH + 3 * u) + 10 * u
  /** Bottom of the HUD strip along the top; name tags never go above it. */
  const hudBottom = compact ? pad + 2 * (rowH + 3 * u) : vertical ? liveY + 80 * u : liveY + 12 * u + 52 * u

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
    // Keep each tag on screen and below the top HUD strip (the stem stays on the player),
    // THEN separate tags that overlap: clamping after separating could stack two tags
    // on the same spot, which read as one tag with a garbled clipped line under it.
    const floor = hudBottom + 4 * wu
    for (const g of tags) {
      g.x = Math.max(2 * wu, Math.min(W - g.w - 2 * wu, g.x))
      g.y = Math.max(g.y, floor)
    }
    tags.sort((a, b) => b.y - a.y)
    for (let i = 0; i < tags.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = tags[i], b = tags[j]
        if (a.x < b.x + b.w + 4 * wu && b.x < a.x + a.w + 4 * wu && Math.abs(a.y - b.y) < tagH + 4 * wu) {
          const up = b.y - tagH - 6 * wu
          a.y = up >= floor ? up : b.y + tagH + 6 * wu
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

  // ---- Shuttle trail ---------------------------------------------------------
  if (opts.shuttle !== false && session.shuttle?.length && !offCam) {
    const pts = session.shuttle
    const seg = pts.slice(lowerBound(pts, t - 0.5), lowerBound(pts, t + 0.001)).filter((p, k, a) => k === 0 || p.t - a[k - 1].t < 0.15)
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
    // (A phone-width box has no room for it: the far players' name tags live there.)
    ctx.font = `600 ${11 * u}px ${MONO}`
    ctx.fillStyle = "#3dffa2"
    ctx.fillText(inRally && rally ? `● LIVE · RALLY ${rally.index + 1} · SHOT ${lastShot!.indexInRally + 1}` : "● BETWEEN RALLIES", pad, liveY)
  }

  // ---- Minimap geometry (drawn last); vertical puts it top right ------------------
  const mmH = (compact ? Math.min(96, (H / u) * 0.42) : vertical ? 150 : 190) * u
  const mmW = (mmH * COURT_W) / COURT_L
  const mmX = W - mmW - pad - 10 * u
  const mmY = vertical ? pad + 22 * u : H - mmH - pad - 10 * u

  // ---- Player cards: one row across the top (full layout only) --------------------
  if (layout === "full") {
    const n = 2 * slots, gap = 8 * u
    const cw = Math.min(230 * u, (W - 2 * pad - (n - 1) * gap) / n), ch = 52 * u
    const top = pad + 2 * (rowH + 3 * u) + 22 * u
    let i = 0
    for (const side of ["far", "near"] as Side[]) {
      for (let s = 0; s < slots; s++, i++) {
        const cx = pad + i * (cw + gap)
        const focused = fx.focus?.side === side && fx.focus.slot === s
        const sh = sharesOf(side, s)
        const barsW = sh ? 36 * u : 0
        card(ctx, cx, top, cw, ch, NEON[side], u, focused)
        ctx.font = `700 ${12 * u}px ${MONO}`
        ctx.fillStyle = NEON[side]
        ctx.fillText(fit(ctx, `${side === "far" ? "F" : "N"}${s + 1} – ${name(side, s).toUpperCase()}`, cw - 20 * u - barsW), cx + 10 * u, top + 13 * u)
        // Only real values: no "0 m" before they move, no speed while standing.
        const d = ti >= 0 ? model.cumulative[`${side}${s}`]?.[ti] ?? 0 : 0
        const v = speedKmh(side, s)
        const rows: [string, string][] = []
        if (d >= 1) rows.push(["DIST", `${d.toFixed(0)} m`])
        if (v != null) rows.push(["SPEED", `≈ ${v.toFixed(0)} km/h`])
        rows.forEach(([k, val], r) => {
          const y = top + (30 + 13 * r) * u
          ctx.font = `500 ${9 * u}px ${MONO}`
          ctx.fillStyle = "#8b96b8"
          ctx.fillText(k, cx + 10 * u, y)
          ctx.font = `700 ${12 * u}px ${MONO}`
          ctx.fillStyle = "#f2f6ff"
          ctx.fillText(val, cx + 52 * u, y)
        })
        // Attack / defence bars: share of this player's shots so far (only once they have hit).
        if (sh) {
          const bars: [string, number, string][] = [["A", sh.a, "#ffb020"], ["D", sh.d, "#3dffa2"]]
          bars.forEach(([lab, f, col], k) => {
            const bx = cx + cw - 30 * u + k * 12 * u, by = top + 18 * u, bh = 28 * u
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

  // ---- Pressure meter: who is attacking in this rally (hidden between rallies) ----
  const f = inRally ? pressureAt(rally, t) : null
  if (f != null) {
    const mh = (compact ? 8 : 16) * u
    const pctW = (compact ? 28 : 60) * u
    let mx: number, mw: number, my: number
    if (compact) {
      const left = pad + sbW + boxW + 10 * u + pctW
      const right = W - pad - pctW
      mx = left
      mw = Math.max(60 * u, right - left)
      my = pad + 6 * u
    } else if (vertical) {
      const left = pad + pctW + 10 * u
      const right = mmX - 20 * u - pctW
      mx = left
      mw = Math.max(80 * u, right - left)
      my = liveY + 30 * u
    } else {
      const left = pad + sbW + 34 * u + 90 * u
      const right = W - pad - 80 * u
      mw = Math.max(120 * u, Math.min(460 * u, right - left))
      mx = left + (right - left - mw) / 2
      my = pad + 14 * u
    }
    const padX = pctW + (compact ? 6 : 10) * u
    card(ctx, mx - padX, my - (compact ? 6 : 12) * u, mw + 2 * padX, mh + (compact ? 22 : 34) * u, "rgba(140,160,255,0.45)", compact ? u * 0.6 : u)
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

  // ---- Shot call-out: bottom left (bottom centre when vertical) -------------------
  if (lastShot && inRally && t - lastShot.t < 1.8) {
    const k = compact ? 0.62 : vertical ? 1.2 : 1
    const bw = (vertical ? 330 : 250 * k) * u, bh = 62 * k * u
    const bx = vertical ? W / 2 - bw / 2 : pad
    const by = vertical ? Math.min(H - pad - bh - 26 * u, fr.y + fr.h + 28 * u) : H - pad - bh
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

  // ---- Minimap with 3-second trails ------------------------------------------------
  if (opts.miniMap) {
    const mh = mmH, mw = mmW, mx = mmX, my = mmY
    const lab = compact ? 12 : 22
    card(ctx, mx - (compact ? 6 : 10) * u, my - lab * u, mw + (compact ? 12 : 20) * u, mh + (lab + (compact ? 6 : 10)) * u, "rgba(61,255,162,0.6)", compact ? u * 0.5 : u)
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
  ctx.fillText(tag, W / 2 - ctx.measureText(tag).width / 2, H - pad)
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
