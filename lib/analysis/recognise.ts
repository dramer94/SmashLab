// "Recognise players from VACA": fingerprints the faces of each tracked player
// in the analysed range of the (local) video and matches them against VACA
// profile photos. Browser twin of scripts/rally-lab/head-boxes.ts + faces.py.
// The video and its frames never leave the device.

import { applyHomography, computeHomography, markPoints } from "./geometry"
import { positionAt } from "./engine"
import { cachedFingerprint, FaceEngine, makeCanvas, matchFaces, storeFingerprint, type Confidence, type Face } from "./faces"
import type { Session, Side } from "./types"

export interface VacaEntry {
  id: string
  name: string
  /** Proxied photo URL (same origin), or null. */
  photo: string | null
}

export interface Suggestion {
  player: VacaEntry
  score: number
  votes: number
}

export interface SlotResult {
  side: Side
  slot: number
  /** Faces of this player found in the video. */
  faces: number
  /** Small picture of the player from the video (data URL, stays in the page). */
  crop: string | null
  confidence: Confidence | null
  /** Best three VACA matches, best first (empty when too few faces). */
  suggestions: Suggestion[]
}

export interface Progress {
  stage: string
  frac: number
}

export async function fetchVacaRoster(signal?: AbortSignal): Promise<VacaEntry[]> {
  const res = await fetch("/api/vaca/players", { signal })
  if (!res.ok) throw new Error("Could not load the VACA player list.")
  return res.json()
}

/** Fingerprints of the roster photos (IndexedDB cache by id + photo URL). */
export async function fingerprintRoster(
  engine: FaceEngine,
  roster: VacaEntry[],
  onProgress: (frac: number) => void,
  signal?: AbortSignal,
): Promise<{ player: VacaEntry; feat: Float32Array }[]> {
  const withPhoto = roster.filter((p) => p.photo)
  const out: { player: VacaEntry; feat: Float32Array }[] = []
  let done = 0
  for (const p of withPhoto) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError")
    const key = `sface1|${p.id}|${p.photo}`
    let feat = await cachedFingerprint(key)
    if (feat === undefined) {
      try {
        const blob = await (await fetch(p.photo!, { signal })).blob()
        const bmp = await createImageBitmap(blob)
        const f = await engine.fingerprintPhoto(bmp)
        bmp.close()
        feat = f ? Array.from(f) : null
        await storeFingerprint(key, feat)
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e
        feat = null // photo failed to load: skip this player, try again next time
      }
    }
    if (feat) out.push({ player: p, feat: Float32Array.from(feat) })
    onProgress(++done / withPhoto.length)
  }
  return out
}

interface HeadBox {
  key: string
  side: Side
  slot: number
  /** Head box (video pixels), as in head-boxes.ts. */
  x0: number
  y0: number
  size: number
  /** Body height in pixels (for the thumbnail). */
  h: number
  cx: number
}

/** Head boxes of the tracked players at time t (players closer than 1.2 m to another are skipped). */
function headBoxes(session: Session, H: number[], W: number, Hh: number, t: number): HeadBox[] {
  const sides: Side[] = ["far", "near"]
  const slots = (side: Side) => session.settings.players[side].map((_, i) => i)
  const all = sides.flatMap((side) => slots(side).map((slot) => ({ side, slot, p: positionAt(session.track, side, slot, t) })))
  const boxes: HeadBox[] = []
  for (const { side, slot, p } of all) {
    if (!p) continue
    if (all.some((o) => o.p && !(o.side === side && o.slot === slot) && Math.hypot(o.p.x - p.x, o.p.y - p.y) < 1.2)) continue
    const a = applyHomography(H, p), b = applyHomography(H, { x: p.x + 0.5, y: p.y }), c = applyHomography(H, { x: p.x, y: p.y + 0.5 })
    const pxPerM = Math.max(Math.hypot((b.x - a.x) * W, (b.y - a.y) * Hh), Math.hypot((c.x - a.x) * W, (c.y - a.y) * Hh)) * 2
    const h = pxPerM * 1.75
    const size = Math.max(40, h * 0.42)
    boxes.push({ key: `${side}${slot}`, side, slot, x0: a.x * W - size / 2, y0: a.y * Hh - h * 1.02, size, h, cx: a.x * W })
  }
  return boxes
}

function seek(video: HTMLVideoElement, t: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); video.removeEventListener("seeked", onSeeked); resolve(ok) }
    const onSeeked = () => done(true)
    // A stuck decoder must not hang the scan: give up on this frame after 8 s.
    const timer = setTimeout(() => done(false), 8000)
    video.addEventListener("seeked", onSeeked)
    video.currentTime = t
  })
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video")
    v.muted = true
    v.playsInline = true
    v.preload = "auto"
    v.onloadeddata = () => resolve(v)
    v.onerror = () => reject(new Error("This browser could not read the video."))
    v.src = url
  })
}

/**
 * Scans the analysed range at one frame per second, finds faces in each tracked
 * player's head area (full video resolution) and fingerprints them.
 */
export async function scanVideo(
  engine: FaceEngine,
  session: Session,
  videoUrl: string,
  onProgress: (frac: number) => void,
  signal?: AbortSignal,
): Promise<{ feats: Record<string, Float32Array[]>; crops: Record<string, string>; frames: number }> {
  const H = computeHomography(markPoints(session.marks), session.corners)
  if (!H) throw new Error("The court marks are not usable.")
  const video = await loadVideo(videoUrl)
  const W = video.videoWidth, Hh = video.videoHeight
  const frame = makeCanvas(W, Hh)
  const fctx = frame.getContext("2d", { willReadFrequently: true })!
  const feats: Record<string, Float32Array[]> = {}
  const crops: Record<string, string> = {}
  const cropScore: Record<string, number> = {}
  const times: number[] = []
  for (let t = session.range.start + 0.5; t < session.range.end; t += 1) {
    if (!session.offCamera?.some((c) => t >= c.start && t <= c.end)) times.push(t)
  }
  let frames = 0
  try {
    for (let i = 0; i < times.length; i++) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError")
      onProgress(i / times.length)
      const boxes = headBoxes(session, H, W, Hh, times[i])
      if (!boxes.length) continue
      if (!(await seek(video, times[i]))) continue
      fctx.drawImage(video, 0, 0, W, Hh)
      frames++
      // Search a little beyond the box: faces.py accepts a face centre up to 0.6 box sizes out.
      const regions = boxes.map((b) => {
        const size = b.size * 2.6
        return { x: b.x0 + b.size / 2 - size / 2, y: b.y0 + b.size / 2 - size / 2, size }
      })
      const found = await engine.detectRegions(frame, regions)
      for (let j = 0; j < boxes.length; j++) {
        const b = boxes[j]
        const m = b.size * 0.6
        const inside = (f: Face) => {
          const cx = f.x + f.w / 2, cy = f.y + f.h / 2
          return cx >= b.x0 - m && cx <= b.x0 + b.size + m && cy >= b.y0 - m && cy <= b.y0 + b.size + m
        }
        let best = -1
        for (const f of found[j].filter(inside)) {
          ;(feats[b.key] ??= []).push(await engine.embed(frame, f))
          best = Math.max(best, f.score)
        }
        // Keep the clearest picture of the player: the frame with the best face (else the first seen).
        if (best > (cropScore[b.key] ?? -2)) {
          cropScore[b.key] = best
          crops[b.key] = thumbnail(frame, b)
        }
      }
    }
  } finally {
    video.removeAttribute("src")
    video.load()
  }
  onProgress(1)
  return { feats, crops, frames }
}

function thumbnail(frame: HTMLCanvasElement, b: HeadBox): string {
  const h = b.h * 1.15
  const w = h * 0.55
  const sx = b.cx - w / 2, sy = b.y0 - b.h * 0.05
  const outH = 160
  const c = makeCanvas(Math.round((outH * w) / h), outH)
  c.getContext("2d")!.drawImage(frame, sx, sy, w, h, 0, 0, c.width, c.height)
  return c.toDataURL("image/jpeg", 0.8)
}

/** Suggestions per tracked slot from the scanned faces and the roster fingerprints. */
export function suggest(
  session: Session,
  scan: { feats: Record<string, Float32Array[]>; crops: Record<string, string> },
  people: { player: VacaEntry; feat: Float32Array }[],
): SlotResult[] {
  const out: SlotResult[] = []
  for (const side of ["far", "near"] as Side[]) {
    session.settings.players[side].forEach((_, slot) => {
      const key = `${side}${slot}`
      const faces = scan.feats[key] ?? []
      const m = matchFaces(faces, people.map((p) => p.feat))
      out.push({
        side,
        slot,
        faces: faces.length,
        crop: scan.crops[key] ?? null,
        confidence: m?.confidence ?? null,
        suggestions: m ? m.candidates.slice(0, 3).map((c) => ({ player: people[c.index].player, score: c.score, votes: c.votes })) : [],
      })
    })
  }
  return out
}
