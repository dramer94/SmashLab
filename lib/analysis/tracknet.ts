// Optional on-device shuttle scan with TrackNetV3 (MIT, qaz812345/TrackNetV3),
// the browser twin of scripts/rally-lab/tracknet-run.py.
//
// The model (public/models/tracknet-v3.onnx, exported by tracknet-export.py)
// sees a median "empty court" frame plus 8 frames in a row at 512x288 and
// returns 8 heatmaps; the shuttle is the biggest blob above 0.5. It runs on the
// GPU (WebGPU) when the browser has one, else on the CPU (WebAssembly, slow).
// Every frame (30 a second) is needed: at 10 fps the rally rules lose most of
// their gain. Nothing is uploaded; the model is cached after the first download.

import type * as OrtType from "onnxruntime-web"
import { makeCanvas } from "./faces"

export const TRACKNET_URL = "/models/tracknet-v3.onnx"
/** Download size in bytes (shown before the first download). */
export const TRACKNET_BYTES = 22_687_929
const MODEL_CACHE = "smashlab-tracknet-v1"
export const NET_W = 512
export const NET_H = 288
export const SEQ = 8
export const THRESHOLD = 0.5
/** Frames per second fed to the model (the lab ran at 30). */
export const SCAN_FPS = 30
/** Background frames: one every 2 s like the lab, at most this many. */
const MAX_BG_FRAMES = 120

export type Backend = "webgpu" | "wasm"

// ---------------------------------------------------------------------------
// Pure helpers.

/**
 * The shuttle in one heatmap, as tracknet-run.py finds it: skip when the peak
 * is under the threshold, else the centre of the bounding box of the biggest
 * (by box area) 8-connected blob above it. Only pixels above the threshold are
 * visited, usually a few dozen, so this costs one pass over the map.
 */
export function decodeHeatmap(hm: Float32Array, offset: number, w = NET_W, h = NET_H, threshold = THRESHOLD): { x: number; y: number; p: number } | null {
  const n = w * h
  let peak = 0
  const hot: number[] = []
  for (let i = 0; i < n; i++) {
    const v = hm[offset + i]
    if (v > peak) peak = v
    if (v > threshold) hot.push(i)
  }
  if (peak < threshold || !hot.length) return null
  const seen = new Set<number>()
  let best = -1, bx = 0, by = 0
  for (const s of hot) {
    if (seen.has(s)) continue
    let x0 = w, y0 = h, x1 = -1, y1 = -1
    const stack = [s]
    seen.add(s)
    while (stack.length) {
      const i = stack.pop()!
      const x = i % w, y = (i - x) / w
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const j = ny * w + nx
          if (!seen.has(j) && hm[offset + j] > threshold) { seen.add(j); stack.push(j) }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1
    if (bw * bh > best) { best = bw * bh; bx = x0 + bw / 2; by = y0 + bh / 2 }
  }
  return { x: Math.round((bx / w) * 10000) / 10000, y: Math.round((by / h) * 10000) / 10000, p: Math.round(peak * 100) / 100 }
}

/** The analysed range minus the off-camera stretches (close-ups, replays). */
export function onCameraWindows(range: { start: number; end: number }, offCamera: { start: number; end: number }[] = []) {
  const out: { start: number; end: number }[] = []
  let t = range.start
  for (const c of [...offCamera].sort((a, b) => a.start - b.start)) {
    if (c.start > t) out.push({ start: t, end: Math.min(c.start, range.end) })
    t = Math.max(t, c.end)
  }
  if (t < range.end) out.push({ start: t, end: range.end })
  return out.filter((w) => w.end - w.start > 0.2)
}

// ---------------------------------------------------------------------------
// Model loading.

async function fetchModel(onBytes: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  let cache: Cache | null = null
  try { cache = await caches.open(MODEL_CACHE) } catch { /* no Cache API (insecure context): plain fetch */ }
  const hit = await cache?.match(TRACKNET_URL).catch(() => undefined)
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer())
    onBytes(buf.length, buf.length)
    return buf
  }
  const res = await fetch(TRACKNET_URL, { signal })
  if (!res.ok || !res.body) throw new Error(`Could not download the shuttle model (HTTP ${res.status})`)
  const total = Number(res.headers.get("content-length")) || TRACKNET_BYTES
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
  try { await cache?.put(TRACKNET_URL, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } })) } catch { /* quota: fine, just not cached */ }
  return buf
}

/** True when the model is already on this device (no download needed). */
export async function modelCached(): Promise<boolean> {
  try { return !!(await (await caches.open(MODEL_CACHE)).match(TRACKNET_URL)) } catch { return false }
}

export interface TrackNetModel {
  ort: typeof OrtType
  session: OrtType.InferenceSession
  backend: Backend
}

/** Loads onnxruntime and the model: WebGPU first, WebAssembly if that fails. */
export async function loadTrackNet(onProgress: (frac: number) => void = () => {}, signal?: AbortSignal, prefer?: Backend): Promise<TrackNetModel> {
  const ort = await import("onnxruntime-web/webgpu")
  ort.env.wasm.numThreads = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
  ort.env.logLevel = "error"
  const bytes = await fetchModel((l, t) => onProgress(l / (t || 1)), signal)
  const order: Backend[] = prefer ? [prefer] : "gpu" in navigator ? ["webgpu", "wasm"] : ["wasm"]
  // CPU only: run the model in a worker so the page stays responsive (~1 s a frame).
  if (order[0] === "wasm") ort.env.wasm.proxy = true
  let last: unknown = null
  for (const backend of order) {
    try {
      const session = await ort.InferenceSession.create(bytes, { executionProviders: [backend], graphOptimizationLevel: "all", logSeverityLevel: 3 })
      return { ort, session, backend }
    } catch (e) {
      last = e
      console.warn(`[tracknet] ${backend} failed`, e)
    }
  }
  throw last instanceof Error ? last : new Error("The shuttle model could not start on this device.")
}

// ---------------------------------------------------------------------------
// The scan.

export interface ScanProgress {
  stage: "model" | "background" | "scan"
  /** 0..1 within the stage. */
  frac: number
  /** Model frames per second, once measured. */
  fps?: number
  /** Estimated seconds left for the whole scan, once measured. */
  secondsLeft?: number
  backend?: Backend
}

export interface ScanResult {
  points: { t: number; x: number; y: number; p: number }[]
  /** Stretches that were looked at. */
  scanned: { start: number; end: number }[]
  backend: Backend
  frames: number
  /** Frames the browser skipped (gaps between frames handed to the model). */
  missed: number
  /** Frames per second over the whole scan. */
  fps: number
  /** Frames per second while the model works (its own speed). */
  modelFps: number
  /** Wall-clock seconds of the whole scan (without the model download). */
  seconds: number
}

const abortError = () => new DOMException("Cancelled", "AbortError")

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video")
    v.muted = true
    v.playsInline = true
    v.preload = "auto"
    // Kept in the page (invisible) so the browser keeps decoding and presenting frames.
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

type Frame = { t: number; px: Promise<Uint8ClampedArray> }

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number
  cancelVideoFrameCallback?: (id: number) => void
}

/**
 * Finds the shuttle in every frame (30 a second) of the session's range, skipping
 * off-camera stretches. Cancel with the signal. The video never leaves the device.
 */
export async function scanShuttle(
  model: TrackNetModel,
  videoUrl: string,
  range: { start: number; end: number },
  offCamera: { start: number; end: number }[] | undefined,
  onProgress: (p: ScanProgress) => void,
  signal?: AbortSignal
): Promise<ScanResult> {
  const { ort, session, backend } = model
  const windows = onCameraWindows(range, offCamera)
  const total = windows.reduce((a, w) => a + w.end - w.start, 0)
  if (!total) throw new Error("Nothing to scan: the whole range is off camera.")
  const video = (await loadVideo(videoUrl)) as FrameVideo
  const began = performance.now()
  const canvas = makeCanvas(NET_W, NET_H)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.imageSmoothingQuality = "high"
  const grab = () => {
    ctx.drawImage(video, 0, 0, NET_W, NET_H)
    return ctx.getImageData(0, 0, NET_W, NET_H).data
  }
  // Scaling the full-size (often 10-bit HDR) frame on the page's thread takes
  // ~30 ms, more than a frame lasts. createImageBitmap does it off the page's
  // thread (~11 ms, not blocking), so no frame is missed while playing.
  let bitmaps = typeof createImageBitmap === "function"
  const snap = (): Promise<Uint8ClampedArray> => {
    if (!bitmaps) return Promise.resolve(grab())
    return createImageBitmap(video, { resizeWidth: NET_W, resizeHeight: NET_H, resizeQuality: "high" }).then((bm) => {
      ctx.drawImage(bm, 0, 0)
      bm.close()
      return ctx.getImageData(0, 0, NET_W, NET_H).data
    })
  }
  const plane = NET_W * NET_H
  try {
    // 1. Median background ("empty court") from one frame every 2 s.
    const count = Math.max(5, Math.min(MAX_BG_FRAMES, Math.round(total / 2)))
    const samples: Uint8ClampedArray[] = []
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) throw abortError()
      let at = ((i + 0.5) / count) * total
      let t = windows[0].start
      for (const w of windows) {
        if (at <= w.end - w.start) { t = w.start + at; break }
        at -= w.end - w.start
      }
      onProgress({ stage: "background", frac: i / count, backend })
      if (await seek(video, t)) {
        if (bitmaps && !samples.length) {
          try { await snap() } catch { bitmaps = false }
        }
        samples.push(await snap())
      }
    }
    if (samples.length < 3) throw new Error("Could not read frames from the video.")
    const input = new Float32Array((SEQ + 1) * 3 * plane)
    const tmp = new Uint8Array(samples.length)
    const mid = samples.length >> 1
    for (let p = 0; p < plane; p++) {
      if ((p & 16383) === 0) {
        if (signal?.aborted) throw abortError()
        onProgress({ stage: "background", frac: 0.95 + (0.05 * p) / plane, backend })
        await new Promise((r) => setTimeout(r, 0))
      }
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < samples.length; k++) tmp[k] = samples[k][p * 4 + c]
        tmp.sort()
        input[c * plane + p] = tmp[mid] / 255
      }
    }
    samples.length = 0

    // 2. Play through each window, 8 frames at a time into the model.
    const points: ScanResult["points"] = []
    let frames = 0, busyMs = 0, doneS = 0, missed = 0
    const scanStart = performance.now()
    const runBatch = async (batch: Frame[], keep: number) => {
      const t0 = performance.now()
      for (let k = 0; k < SEQ; k++) {
        const px = await batch[Math.min(k, batch.length - 1)].px
        const base = (k + 1) * 3 * plane
        for (let p = 0, q = 0; p < plane; p++, q += 4) {
          input[base + p] = px[q] / 255
          input[base + plane + p] = px[q + 1] / 255
          input[base + 2 * plane + p] = px[q + 2] / 255
        }
      }
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", input, [1, (SEQ + 1) * 3, NET_H, NET_W]) })
      const hm = (await out[session.outputNames[0]].getData()) as Float32Array
      for (let k = 0; k < keep; k++) {
        const d = decodeHeatmap(hm, k * plane)
        if (d) points.push({ t: Math.round(batch[k].t * 1000) / 1000, ...d })
      }
      frames += keep
      for (const v of Object.values(out)) v.dispose?.()
      busyMs += performance.now() - t0
    }

    const step = 1 / SCAN_FPS
    const report = (t: number, win: { start: number; end: number }) => {
      doneS = windows.slice(0, windows.indexOf(win)).reduce((a, w) => a + w.end - w.start, 0) + (t - win.start)
      const wall = (performance.now() - scanStart) / 1000
      const perS = doneS / Math.max(1e-3, wall)
      onProgress({ stage: "scan", frac: Math.min(1, doneS / total), fps: Math.round((frames / Math.max(1e-3, wall)) * 10) / 10, secondsLeft: frames >= SEQ * 3 ? (total - doneS) / Math.max(1e-3, perS) : undefined, backend })
    }
    let rate = 0.5, clean = 0, missedSeen = 0
    for (const win of windows) {
      if (signal?.aborted) throw abortError()
      // On the CPU the model is far slower than playback: step by seeking instead.
      if (backend === "wasm" || !video.requestVideoFrameCallback) {
        let cur: Frame[] = []
        for (let t = win.start; t <= win.end; t += step) {
          if (signal?.aborted) throw abortError()
          if (!(await seek(video, t))) continue
          cur.push({ t: video.currentTime, px: snap() })
          if (cur.length === SEQ) { await runBatch(cur, SEQ); report(t, win); cur = [] }
        }
        if (cur.length) await runBatch(cur, cur.length)
        continue
      }
      await seek(video, win.start)
      const queue: Frame[][] = []
      let cur: Frame[] = []
      let next = win.start
      let prevT = -1
      let ended = false
      let lastFrameAt = performance.now()
      let waiting = false
      const failed: { e: unknown } = { e: null }
      let pending = true, stalls = 0
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        pending = false
        stalls = 0
        lastFrameAt = performance.now()
        const t = meta.mediaTime
        if (t >= next - step * 0.25 && t <= win.end) {
          cur.push({ t, px: snap() })
          if (prevT >= 0 && t - prevT > 1.5 / SCAN_FPS) missed += Math.round((t - prevT) * SCAN_FPS) - 1
          prevT = t
          next = Math.max(next + step, t + step * 0.75)
          if (cur.length === SEQ) { queue.push(cur); cur = [] }
        }
        if (t >= win.end || video.ended) { ended = true; video.pause(); return }
        // Back-pressure: the model is behind, let it catch up.
        if (queue.length >= 3) { video.pause(); waiting = true }
        pending = true
        video.requestVideoFrameCallback!(onFrame)
      }
      video.requestVideoFrameCallback(onFrame)
      video.playbackRate = rate
      await video.play().catch((e) => { failed.e = e })
      while (!failed.e) {
        if (signal?.aborted) { video.pause(); throw abortError() }
        const batch = queue.shift()
        if (batch) {
          await runBatch(batch, SEQ)
          // Playback speed: as fast as the model keeps up with, but a busy GPU
          // makes the browser drop frames, so back off when one is missed and
          // creep up again after a clean stretch.
          const cap = Math.min(1, (0.9 * frames) / (busyMs / 1000) / SCAN_FPS)
          if (missed > missedSeen) { rate = Math.max(0.15, Math.min(cap, rate * 0.8)); clean = 0; video.playbackRate = rate }
          else if (++clean >= 8 && rate + 0.05 <= cap) { rate += 0.05; clean = 0; video.playbackRate = rate }
          missedSeen = missed
          report(batch[SEQ - 1].t, win)
          if (waiting && queue.length <= 1 && !ended) { waiting = false; lastFrameAt = performance.now(); video.play().catch((e) => { failed.e = e }) }
          continue
        }
        if (ended || video.ended) break
        if (waiting) { waiting = false; lastFrameAt = performance.now(); video.play().catch((e) => { failed.e = e }) }
        if (performance.now() - lastFrameAt > 4000) {
          // A decoder stall (seen now and then on a busy GPU): restart from the
          // last frame handed over; give up after a few tries in a row.
          console.warn("[tracknet] stalled", JSON.stringify({ paused: video.paused, ready: video.readyState, at: video.currentTime, rate, queue: queue.length }))
          if (++stalls > 3) throw new Error("The video stopped playing during the scan.")
          video.pause()
          if (prevT >= 0) await seek(video, prevT + step / 2)
          lastFrameAt = performance.now()
          if (!pending) { pending = true; video.requestVideoFrameCallback!(onFrame) }
          video.play().catch((e) => { failed.e = e })
          continue
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      if (failed.e) throw failed.e
      if (cur.length) await runBatch(cur, cur.length)
    }
    const seconds = (performance.now() - began) / 1000
    const scanS = (performance.now() - scanStart) / 1000
    return { points, scanned: windows, backend, frames, missed, modelFps: Math.round((frames / (busyMs / 1000)) * 10) / 10, fps: Math.round((frames / scanS) * 10) / 10, seconds: Math.round(seconds) }
  } finally {
    video.pause()
    video.removeAttribute("src")
    video.load()
    video.remove()
  }
}
