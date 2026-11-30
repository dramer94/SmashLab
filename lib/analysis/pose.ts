// Optional on-device "body lines" scan with RTMPose-s (Apache-2.0, OpenMMLab MMPose).
// The lab twin is scripts/rally-lab/pose-run.py.
//
// No person detector: each player's crop comes from the foot track
// (Session.track) through the court homography, so it costs one model run per
// player per sampled frame. Only rally windows (±0.5 s) are looked at, 7.5
// frames a second. 13 joints are kept per player-frame and packed into
// PoseTrack (10-bit x + 10-bit y each). The video never leaves the device.

import type * as OrtType from "onnxruntime-web"
import { positionAt } from "./engine"
import { applyHomography, computeHomography, markPoints } from "./geometry"
import { makeCanvas } from "./faces"
import { onCameraWindows } from "./tracknet"
import type { AnalysisResult, PoseTrack, Pt, Session, Side } from "./types"

export const POSE_URL = "/models/rtmpose-s.onnx"
/** Download size in bytes (shown before the first download). */
export const POSE_BYTES = 10_960_621
const MODEL_CACHE = "smashlab-rtmpose-v1"
export const POSE_W = 192
export const POSE_H = 256
/** Frames per second looked at (and stored). */
export const POSE_FPS = 7.5
/** COCO keypoints kept: nose, shoulders, elbows, wrists, hips, knees, ankles. */
export const KEEP = [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const
export const JOINTS = KEEP.length
/** The 12 bones, as pairs of indexes into the 13 kept joints. */
export const BONES: [number, number][] = [
  [1, 2], [1, 3], [3, 5], [2, 4], [4, 6], // shoulders, arms
  [1, 7], [2, 8], [7, 8], // body
  [7, 9], [9, 11], [8, 10], [10, 12], // legs
]
/** Joints the model is less sure of than this count as not seen. */
export const POSE_CONF = 0.3
/** A player-frame needs at least this many seen joints to be kept. */
const MIN_JOINTS = 5
const MEAN = [123.675, 116.28, 103.53]
const STD = [58.395, 57.12, 57.375]
const MISSING = 1023
const SCALE = 1022

export type Backend = "webgpu" | "wasm"
/** One player in one frame: 13 joints in normalised image coords, null = not seen. */
export interface PoseFrame { t: number; side: Side; slot: number; kp: (Pt | null)[] }

// ---------------------------------------------------------------------------
// Packing (pure).

function toB64(bytes: Uint8Array): string {
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function fromB64(d: string): Uint8Array {
  const s = atob(d)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** 10-bit values, most significant bit first, padded to whole bytes. */
function packBits(vals: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(Math.ceil((vals.length * 10) / 8))
  let acc = 0, bits = 0, o = 0
  for (let i = 0; i < vals.length; i++) {
    acc = (acc << 10) | (vals[i] & 1023)
    bits += 10
    while (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255 }
    acc &= (1 << bits) - 1
  }
  if (bits > 0) out[o] = (acc << (8 - bits)) & 255
  return out
}

function unpackBits(bytes: Uint8Array, count: number): Uint16Array {
  const out = new Uint16Array(count)
  let acc = 0, bits = 0, i = 0
  for (let k = 0; k < count; k++) {
    while (bits < 10) { acc = ((acc << 8) | (bytes[i++] ?? 0)) & 0xfffff; bits += 8 }
    bits -= 10
    out[k] = (acc >> bits) & 1023
  }
  return out
}

const q = (v: number) => Math.max(0, Math.min(SCALE, Math.round(v * SCALE)))

/**
 * Packs player-frames into a PoseTrack. A run is one player's frames in a row;
 * it breaks at a gap of more than 1.5 frames. Frame i of a run is at t + i/fps.
 */
export function packPose(frames: PoseFrame[], fps = POSE_FPS): PoseTrack {
  const groups = new Map<string, PoseFrame[]>()
  for (const f of frames) {
    const k = `${f.side}${f.slot}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(f)
  }
  const runs: PoseTrack["runs"] = []
  const flush = (list: PoseFrame[]) => {
    if (!list.length) return
    const vals: number[] = []
    for (const f of list) for (let j = 0; j < JOINTS; j++) {
      const p = f.kp[j]
      if (p) vals.push(q(p.x), q(p.y))
      else vals.push(MISSING, MISSING)
    }
    runs.push({ t: Math.round(list[0].t * 1000) / 1000, side: list[0].side, slot: list[0].slot, n: list.length, d: toB64(packBits(vals)) })
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.t - b.t)
    let cur: PoseFrame[] = []
    for (const f of list) {
      if (cur.length && f.t - cur[cur.length - 1].t > 1.5 / fps) { flush(cur); cur = [] }
      cur.push(f)
    }
    flush(cur)
  }
  runs.sort((a, b) => a.t - b.t)
  return { v: 1, fps, runs }
}

export interface PoseRun { t: number; side: Side; slot: number; n: number; xy: Uint16Array }

const unpacked = new WeakMap<PoseTrack, PoseRun[]>()

/** The runs with their joints as 10-bit values (x,y per joint, 1023 = not seen). Memoised. */
export function unpackPose(pose: PoseTrack): PoseRun[] {
  let r = unpacked.get(pose)
  if (!r) {
    r = pose.runs.map((run) => ({ t: run.t, side: run.side, slot: run.slot, n: run.n, xy: unpackBits(fromB64(run.d), run.n * JOINTS * 2) }))
    unpacked.set(pose, r)
  }
  return r
}

/** Back to player-frames (for thinning and checks). */
export function poseFrames(pose: PoseTrack): PoseFrame[] {
  const out: PoseFrame[] = []
  for (const r of unpackPose(pose)) {
    for (let i = 0; i < r.n; i++) {
      const kp: (Pt | null)[] = []
      for (let j = 0; j < JOINTS; j++) {
        const x = r.xy[(i * JOINTS + j) * 2], y = r.xy[(i * JOINTS + j) * 2 + 1]
        kp.push(x === MISSING || y === MISSING ? null : { x: x / SCALE, y: y / SCALE })
      }
      out.push({ t: r.t + i / pose.fps, side: r.side, slot: r.slot, kp })
    }
  }
  return out
}

/** Every `factor`-th frame of each run, at fps / factor. */
export function thinPose(pose: PoseTrack, factor = 2): PoseTrack {
  const runs = pose.runs.map((run) => {
    const all = poseFrames({ ...pose, runs: [run] })
    return packPose(all.filter((_, i) => i % factor === 0), pose.fps / factor).runs[0]
  }).filter(Boolean)
  return { v: 1, fps: pose.fps / factor, runs }
}

/**
 * One player's 13 joints at time t (normalised image coords), interpolated
 * between stored frames; null when no frame is within `maxGapS`.
 */
export function poseAt(pose: PoseTrack, side: Side, slot: number, t: number, maxGapS = 0.3): (Pt | null)[] | null {
  const fps = pose.fps
  for (const r of unpackPose(pose)) {
    if (r.side !== side || r.slot !== slot) continue
    const end = r.t + (r.n - 1) / fps
    if (t < r.t - maxGapS || t > end + maxGapS) continue
    const f = Math.max(0, Math.min(r.n - 1, (t - r.t) * fps))
    const i = Math.floor(f), k = Math.min(r.n - 1, i + 1), w = f - i
    const out: (Pt | null)[] = []
    for (let j = 0; j < JOINTS; j++) {
      const ax = r.xy[(i * JOINTS + j) * 2], ay = r.xy[(i * JOINTS + j) * 2 + 1]
      const bx = r.xy[(k * JOINTS + j) * 2], by = r.xy[(k * JOINTS + j) * 2 + 1]
      const a = ax !== MISSING && ay !== MISSING, b = bx !== MISSING && by !== MISSING
      if (a && b) out.push({ x: (ax + (bx - ax) * w) / SCALE, y: (ay + (by - ay) * w) / SCALE })
      else if (a && w < 0.5) out.push({ x: ax / SCALE, y: ay / SCALE })
      else if (b && w >= 0.5) out.push({ x: bx / SCALE, y: by / SCALE })
      else out.push(null)
    }
    return out
  }
  return null
}

/** Rally windows (±pad s), merged, minus off-camera stretches. */
export function poseWindows(session: Pick<Session, "range" | "offCamera">, result: Pick<AnalysisResult, "rallies">, pad = 0.5) {
  const ws = result.rallies
    .map((r) => ({ start: Math.max(session.range.start, r.start - pad), end: Math.min(session.range.end, r.end + pad) }))
    .filter((w) => w.end > w.start)
    .sort((a, b) => a.start - b.start)
  const merged: { start: number; end: number }[] = []
  for (const w of ws) {
    const last = merged[merged.length - 1]
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end)
    else merged.push({ ...w })
  }
  const cam = onCameraWindows(session.range, session.offCamera)
  const out: { start: number; end: number }[] = []
  for (const w of merged) for (const c of cam) {
    const s = Math.max(w.start, c.start), e = Math.min(w.end, c.end)
    if (e - s > 0.2) out.push({ start: s, end: e })
  }
  return out
}

/** Players with a track (doubles: 2 a side). */
export function posePlayers(session: Pick<Session, "track" | "settings">): { side: Side; slot: number }[] {
  return (["near", "far"] as Side[]).flatMap((side) => {
    const n = Math.max(session.settings.players[side]?.length ?? 0, session.track[0]?.[side]?.length ?? 0)
    return Array.from({ length: n }, (_, slot) => ({ side, slot }))
  })
}

/**
 * The crop around a player whose feet are at court point p, in video pixels:
 * 1.75 m tall at the floor scale under the feet, padded 25 %, 3:4 like the model.
 */
export function cropBox(courtToImage: number[], p: Pt, w: number, h: number) {
  const foot = applyHomography(courtToImage, p)
  const scale = (dx: number, dy: number) => {
    const a = applyHomography(courtToImage, { x: p.x - dx, y: p.y - dy })
    const b = applyHomography(courtToImage, { x: p.x + dx, y: p.y + dy })
    return Math.hypot((b.x - a.x) * w, (b.y - a.y) * h)
  }
  const ppm = Math.max(scale(0.5, 0), scale(0, 0.5))
  const bh = 1.75 * ppm * 1.25
  const bw = (bh * POSE_W) / POSE_H
  const cx = foot.x * w, cy = foot.y * h - 0.95 * ppm
  return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh }
}

// ---------------------------------------------------------------------------
// Model loading (like tracknet.ts).

async function fetchModel(onBytes: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  let cache: Cache | null = null
  try { cache = await caches.open(MODEL_CACHE) } catch { /* no Cache API (insecure context): plain fetch */ }
  const hit = await cache?.match(POSE_URL).catch(() => undefined)
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer())
    onBytes(buf.length, buf.length)
    return buf
  }
  const res = await fetch(POSE_URL, { signal })
  if (!res.ok || !res.body) throw new Error(`Could not download the body model (HTTP ${res.status})`)
  const total = Number(res.headers.get("content-length")) || POSE_BYTES
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    loaded += value.length
    onBytes(loaded, total)
  }
  const buf = new Uint8Array(loaded)
  let o = 0
  for (const p of parts) { buf.set(p, o); o += p.length }
  try { await cache?.put(POSE_URL, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } })) } catch { /* quota: fine, just not cached */ }
  return buf
}

/** True when the model is already on this device (no download needed). */
export async function poseModelCached(): Promise<boolean> {
  try { return !!(await (await caches.open(MODEL_CACHE)).match(POSE_URL)) } catch { return false }
}

export interface PoseModel {
  ort: typeof OrtType
  session: OrtType.InferenceSession
  backend: Backend
}

/** Loads onnxruntime and the body model: WebGPU first, WebAssembly if that fails. */
export async function loadPoseModel(onProgress: (frac: number) => void = () => {}, signal?: AbortSignal, prefer?: Backend): Promise<PoseModel> {
  const ort = await import("onnxruntime-web/webgpu")
  ort.env.wasm.numThreads = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
  ort.env.logLevel = "error"
  const bytes = await fetchModel((l, t) => onProgress(l / (t || 1)), signal)
  const order: Backend[] = prefer ? [prefer] : "gpu" in navigator ? ["webgpu", "wasm"] : ["wasm"]
  if (order[0] === "wasm") ort.env.wasm.proxy = true
  let last: unknown = null
  for (const backend of order) {
    try {
      const session = await ort.InferenceSession.create(bytes, { executionProviders: [backend], graphOptimizationLevel: "all", logSeverityLevel: 3 })
      return { ort, session, backend }
    } catch (e) {
      last = e
      console.warn(`[pose] ${backend} failed`, e)
    }
  }
  throw last instanceof Error ? last : new Error("The body model could not start on this device.")
}

// ---------------------------------------------------------------------------
// The scan.

export interface PoseProgress {
  stage: "model" | "scan"
  frac: number
  /** Video frames per second, once measured. */
  fps?: number
  secondsLeft?: number
  backend?: Backend
}

export interface PoseScanResult {
  pose: PoseTrack
  backend: Backend
  /** Video frames looked at. */
  frames: number
  /** Player-frames kept. */
  playerFrames: number
  /** Video frames per second over the scan. */
  fps: number
  seconds: number
}

const abortError = () => new DOMException("Cancelled", "AbortError")

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video")
    v.muted = true
    v.playsInline = true
    v.preload = "auto"
    v.style.cssText = "position:fixed;left:0;top:0;width:4px;height:4px;opacity:0.01;pointer-events:none;z-index:-1"
    document.body.appendChild(v)
    v.onloadeddata = () => resolve(v)
    v.onerror = () => { v.remove(); reject(new Error("This browser could not read the video.")) }
    v.src = url
  })
}

function seek(video: HTMLVideoElement, t: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); video.removeEventListener("seeked", onSeeked); resolve(ok) }
    const onSeeked = () => done(true)
    const timer = setTimeout(() => done(false), 8000)
    video.addEventListener("seeked", onSeeked)
    video.currentTime = t
  })
}

/** SimCC decode for crop k: argmax / 2 = pixel in the crop; confidence = the smaller peak. */
function decode(sx: Float32Array, sy: Float32Array, k: number, nx: number, ny: number, box: { x: number; y: number; w: number; h: number }, W: number, H: number): (Pt | null)[] {
  const out: (Pt | null)[] = []
  for (const j of KEEP) {
    const ox = (k * 17 + j) * nx, oy = (k * 17 + j) * ny
    let bx = 0, vx = -Infinity, by = 0, vy = -Infinity
    for (let i = 0; i < nx; i++) if (sx[ox + i] > vx) { vx = sx[ox + i]; bx = i }
    for (let i = 0; i < ny; i++) if (sy[oy + i] > vy) { vy = sy[oy + i]; by = i }
    if (Math.min(vx, vy) < POSE_CONF) { out.push(null); continue }
    const x = (box.x + ((bx / 2) * box.w) / POSE_W) / W
    const y = (box.y + ((by / 2) * box.h) / POSE_H) / H
    out.push(x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null)
  }
  return out
}

/**
 * Finds each tracked player's joints in the rally windows, 7.5 frames a second.
 * Cancel with the signal. The video never leaves the device.
 */
export async function scanPose(
  model: PoseModel,
  videoUrl: string,
  session: Session,
  result: Pick<AnalysisResult, "rallies">,
  onProgress: (p: PoseProgress) => void,
  signal?: AbortSignal,
): Promise<PoseScanResult> {
  const { ort, session: net, backend } = model
  const toImage = computeHomography(markPoints(session.marks), session.corners)
  if (!toImage) throw new Error("The court marks are needed first.")
  if (!session.track.length) throw new Error("Players need to be tracked first.")
  const players = posePlayers(session)
  const windows = poseWindows(session, result)
  const total = windows.reduce((a, w) => a + w.end - w.start, 0)
  if (!total || !players.length) throw new Error("No rallies to look at.")
  const video = await loadVideo(videoUrl)
  const W = video.videoWidth, H = video.videoHeight
  const canvas = makeCanvas(POSE_W, POSE_H)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.imageSmoothingQuality = "high"
  const plane = POSE_W * POSE_H
  const input = new Float32Array(players.length * 3 * plane)
  const nameX = net.outputNames.includes("simcc_x") ? "simcc_x" : net.outputNames[0]
  const nameY = net.outputNames.includes("simcc_y") ? "simcc_y" : net.outputNames[1]
  const kept: PoseFrame[] = []
  const began = performance.now()
  let frames = 0, doneS = 0
  let bitmaps = typeof createImageBitmap === "function"
  try {
    for (const win of windows) {
      for (let t = win.start; t <= win.end + 1e-6; t += 1 / POSE_FPS) {
        if (signal?.aborted) throw abortError()
        doneS += 1 / POSE_FPS
        if (!(await seek(video, t))) continue
        const at = video.currentTime
        const items: { side: Side; slot: number; box: { x: number; y: number; w: number; h: number } }[] = []
        for (const pl of players) {
          const p = positionAt(session.track, pl.side, pl.slot, at)
          if (p) items.push({ ...pl, box: cropBox(toImage, p, W, H) })
        }
        if (!items.length) continue
        // One full-frame bitmap per frame, then the crops from it (fast, GPU-backed).
        let src: CanvasImageSource = video
        let bm: ImageBitmap | null = null
        if (bitmaps) {
          try { bm = await createImageBitmap(video); src = bm } catch { bitmaps = false }
        }
        items.forEach((it, k) => {
          const { x, y, w, h } = it.box
          ctx.fillStyle = "#000"
          ctx.fillRect(0, 0, POSE_W, POSE_H)
          // Clip the source rectangle to the frame; the rest stays black (as MMPose pads).
          const sx0 = Math.max(0, x), sy0 = Math.max(0, y), sx1 = Math.min(W, x + w), sy1 = Math.min(H, y + h)
          if (sx1 > sx0 && sy1 > sy0) {
            const fx = POSE_W / w, fy = POSE_H / h
            ctx.drawImage(src, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - x) * fx, (sy0 - y) * fy, (sx1 - sx0) * fx, (sy1 - sy0) * fy)
          }
          const px = ctx.getImageData(0, 0, POSE_W, POSE_H).data
          const base = k * 3 * plane
          for (let p = 0, o = 0; p < plane; p++, o += 4) {
            input[base + p] = (px[o] - MEAN[0]) / STD[0]
            input[base + plane + p] = (px[o + 1] - MEAN[1]) / STD[1]
            input[base + 2 * plane + p] = (px[o + 2] - MEAN[2]) / STD[2]
          }
        })
        bm?.close()
        const n = items.length
        const out = await net.run({ [net.inputNames[0]]: new ort.Tensor("float32", input.subarray(0, n * 3 * plane), [n, 3, POSE_H, POSE_W]) })
        const sx = (await out[nameX].getData()) as Float32Array
        const sy = (await out[nameY].getData()) as Float32Array
        const nx = sx.length / (n * 17), ny = sy.length / (n * 17)
        items.forEach((it, k) => {
          const kp = decode(sx, sy, k, nx, ny, it.box, W, H)
          // The grid time, not the seek-snapped one: runs stay regular (< half a video frame off).
          if (kp.filter(Boolean).length >= MIN_JOINTS) kept.push({ t, side: it.side, slot: it.slot, kp })
        })
        for (const v of Object.values(out)) v.dispose?.()
        frames++
        const wall = (performance.now() - began) / 1000
        if (frames % 4 === 0) {
          const perS = doneS / Math.max(1e-3, wall)
          onProgress({ stage: "scan", frac: Math.min(1, doneS / total), fps: Math.round((frames / wall) * 10) / 10, secondsLeft: frames >= 12 ? (total - doneS) / perS : undefined, backend })
        }
      }
    }
    const seconds = (performance.now() - began) / 1000
    return { pose: packPose(kept), backend, frames, playerFrames: kept.length, fps: Math.round((frames / Math.max(1e-3, seconds)) * 10) / 10, seconds: Math.round(seconds) }
  } finally {
    video.pause()
    video.removeAttribute("src")
    video.load()
    video.remove()
  }
}
