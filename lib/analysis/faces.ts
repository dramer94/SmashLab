// On-device face detection and fingerprints, the browser twin of
// scripts/rally-lab/faces.py (OpenCV's FaceDetectorYN + FaceRecognizerSF).
//
//   YuNet (face_detection_yunet_2023mar.onnx, 0.2 MB): finds faces + 5 landmarks.
//   SFace (face_recognition_sface_2021dec.onnx, 38 MB): 128-number fingerprint of
//          a 112x112 face crop aligned on those landmarks.
// Both from OpenCV Zoo (Apache-2.0), served from /public/models and kept in the
// Cache API after the first download. They run in WebAssembly (onnxruntime-web);
// no image ever leaves the device.

import type * as OrtType from "onnxruntime-web"

export const MODEL_URLS = {
  detector: "/models/face_detection_yunet_2023mar.onnx",
  recogniser: "/models/face_recognition_sface_2021dec.onnx",
}
const MODEL_CACHE = "smashlab-face-models-v1"
/** The YuNet export has a fixed 640x640 input. */
export const DET_SIZE = 640
const SCORE_THRESHOLD = 0.7 // same as faces.py
const NMS_THRESHOLD = 0.3

export interface Face {
  /** Box (pixels of the image it was found in). */
  x: number
  y: number
  w: number
  h: number
  /** Landmarks: right eye, left eye, nose tip, right and left mouth corner (x, y pairs). */
  lm: number[]
  score: number
}

// ---------------------------------------------------------------------------
// Pure maths (no DOM), mirroring OpenCV.

/**
 * YuNet post-processing as in OpenCV's FaceDetectorYN (face_detect.cpp):
 * per stride, score = sqrt(clamp(cls) * clamp(obj)); box centre/size and
 * landmarks are offsets from the grid cell; then non-maximum suppression.
 */
export function decodeYunet(out: Record<string, Float32Array>, size = DET_SIZE, scoreThreshold = SCORE_THRESHOLD, nmsThreshold = NMS_THRESHOLD): Face[] {
  const faces: Face[] = []
  for (const stride of [8, 16, 32]) {
    const cols = Math.floor(size / stride)
    const rows = Math.floor(size / stride)
    const cls = out[`cls_${stride}`], obj = out[`obj_${stride}`], bbox = out[`bbox_${stride}`], kps = out[`kps_${stride}`]
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])))
        if (score < scoreThreshold) continue
        const cx = (c + bbox[i * 4]) * stride
        const cy = (r + bbox[i * 4 + 1]) * stride
        const w = Math.exp(bbox[i * 4 + 2]) * stride
        const h = Math.exp(bbox[i * 4 + 3]) * stride
        const lm: number[] = []
        for (let n = 0; n < 5; n++) lm.push((kps[i * 10 + 2 * n] + c) * stride, (kps[i * 10 + 2 * n + 1] + r) * stride)
        faces.push({ x: cx - w / 2, y: cy - h / 2, w, h, lm, score })
      }
    }
  }
  faces.sort((a, b) => b.score - a.score)
  const keep: Face[] = []
  for (const f of faces) if (keep.every((k) => iou(k, f) <= nmsThreshold)) keep.push(f)
  return keep
}

function iou(a: Face, b: Face) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  return inter / (a.w * a.h + b.w * b.h - inter || 1)
}

/** Where OpenCV's FaceRecognizerSF.alignCrop puts the 5 landmarks in the 112x112 crop. */
const SFACE_TEMPLATE = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041]

/**
 * Least-squares similarity transform (rotation + uniform scale + shift) taking
 * the landmarks onto the SFace template; the 2-D Umeyama solution OpenCV uses.
 * Returns [a, b, tx, ty]: u = a·x − b·y + tx, v = b·x + a·y + ty.
 */
export function similarityToTemplate(lm: number[], dst: number[] = SFACE_TEMPLATE): [number, number, number, number] {
  let sx = 0, sy = 0, dx = 0, dy = 0
  for (let n = 0; n < 5; n++) { sx += lm[2 * n]; sy += lm[2 * n + 1]; dx += dst[2 * n]; dy += dst[2 * n + 1] }
  sx /= 5; sy /= 5; dx /= 5; dy /= 5
  let num1 = 0, num2 = 0, den = 0
  for (let n = 0; n < 5; n++) {
    const x = lm[2 * n] - sx, y = lm[2 * n + 1] - sy
    const u = dst[2 * n] - dx, v = dst[2 * n + 1] - dy
    num1 += x * u + y * v
    num2 += x * v - y * u
    den += x * x + y * y
  }
  const a = num1 / (den || 1), b = num2 / (den || 1)
  return [a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)]
}

export function normalise(v: Float32Array): Float32Array {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n) || 1
  return v.map((x) => x / n)
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export type Confidence = "high" | "medium" | "low"

export interface Candidate {
  /** Index into the people list passed to matchFaces. */
  index: number
  /** Mean similarity of this person's best 20% of matches with the player's faces. */
  score: number
  /** Share of the player's faces whose closest person is this one. */
  votes: number
}

/**
 * Names one tracked player from all their face fingerprints, exactly like
 * cmd_match in faces.py: each person's best-20% mean score, vote share, and the
 * margin to the runner-up give the confidence. Null when under 5 faces.
 */
export function matchFaces(faces: Float32Array[], people: Float32Array[], minFaces = 5): { confidence: Confidence; candidates: Candidate[] } | null {
  if (faces.length < minFaces || people.length < 2) return null
  const n = faces.length
  const k = Math.max(5, Math.floor(n / 5))
  const votes = new Array(people.length).fill(0)
  const cols: number[][] = people.map(() => [])
  for (const f of faces) {
    let best = -Infinity, bi = 0
    people.forEach((p, j) => {
      const s = dot(f, p)
      cols[j].push(s)
      if (s > best) { best = s; bi = j }
    })
    votes[bi]++
  }
  const candidates = cols.map((c, j) => {
    const top = c.sort((a, b) => b - a).slice(0, k)
    return { index: j, score: top.reduce((s, x) => s + x, 0) / top.length, votes: votes[j] / n }
  }).sort((a, b) => b.score - a.score)
  const [first, second] = candidates
  const margin = first.score - second.score
  const confidence: Confidence = first.votes >= 0.4 && margin >= 0.08 ? "high" : first.votes >= 0.25 && margin >= 0.05 ? "medium" : "low"
  return { confidence, candidates }
}

// ---------------------------------------------------------------------------
// Model loading (browser).

async function fetchModel(url: string, onBytes: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  let cache: Cache | null = null
  try { cache = await caches.open(MODEL_CACHE) } catch { /* no Cache API (insecure context): plain fetch */ }
  const hit = await cache?.match(url).catch(() => undefined)
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer())
    onBytes(buf.length, buf.length)
    return buf
  }
  const res = await fetch(url, { signal })
  if (!res.ok || !res.body) throw new Error(`Could not download ${url.split("/").pop()} (HTTP ${res.status})`)
  const total = Number(res.headers.get("content-length")) || 0
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    loaded += value.length
    onBytes(loaded, total || loaded)
  }
  const buf = new Uint8Array(loaded)
  let o = 0
  for (const p of parts) { buf.set(p, o); o += p.length }
  try { await cache?.put(url, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } })) } catch { /* quota: fine, just not cached */ }
  return buf
}

/** YuNet + SFace sessions plus the canvases they work on. */
export class FaceEngine {
  private constructor(
    private ort: typeof OrtType,
    private det: OrtType.InferenceSession,
    private rec: OrtType.InferenceSession,
  ) {}

  private detCanvas = makeCanvas(DET_SIZE, DET_SIZE)
  private alignCanvas = makeCanvas(112, 112)

  /** Loads onnxruntime (WebAssembly) and both models. onProgress gets 0..1. */
  static async load(onProgress: (frac: number) => void = () => {}, signal?: AbortSignal): Promise<FaceEngine> {
    const ort = await import("onnxruntime-web/wasm")
    // The WebAssembly runtime (15 MB, ~4 MB compressed) is emitted by the bundler
    // next to this chunk (/_next/static/media), so it is self-hosted and always
    // matches the installed version: no wasmPaths needed.
    ort.env.wasm.numThreads = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
    ort.env.logLevel = "error"
    const sizes = { detector: 232_589, recogniser: 38_696_353 }
    const got = { detector: 0, recogniser: 0 }
    const report = () => onProgress((got.detector + got.recogniser) / (sizes.detector + sizes.recogniser))
    const [detBytes, recBytes] = await Promise.all(
      (["detector", "recogniser"] as const).map((k) =>
        fetchModel(MODEL_URLS[k], (l, t) => { sizes[k] = t; got[k] = l; report() }, signal)
      )
    )
    const opts: OrtType.InferenceSession.SessionOptions = { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 }
    const det = await ort.InferenceSession.create(detBytes, opts)
    const rec = await ort.InferenceSession.create(recBytes, opts)
    return new FaceEngine(ort, det, rec)
  }

  /** Faces in the 640x640 detector canvas as it is now. */
  private async detectCanvas(): Promise<Face[]> {
    const ctx = this.detCanvas.getContext("2d", { willReadFrequently: true })!
    const px = ctx.getImageData(0, 0, DET_SIZE, DET_SIZE).data
    const plane = DET_SIZE * DET_SIZE
    const input = new Float32Array(3 * plane)
    // OpenCV feeds YuNet BGR, 0..255, no mean/scale.
    for (let i = 0; i < plane; i++) {
      input[i] = px[i * 4 + 2]
      input[plane + i] = px[i * 4 + 1]
      input[2 * plane + i] = px[i * 4]
    }
    const res = await this.det.run({ [this.det.inputNames[0]]: new this.ort.Tensor("float32", input, [1, 3, DET_SIZE, DET_SIZE]) })
    const out: Record<string, Float32Array> = {}
    for (const name of this.det.outputNames) out[name] = res[name].data as Float32Array
    return decodeYunet(out)
  }

  /** Faces in a whole image (scaled to fit 640x640). Coordinates are image pixels. */
  async detectImage(src: CanvasImageSource, w: number, h: number): Promise<Face[]> {
    const s = DET_SIZE / Math.max(w, h)
    const ctx = this.detCanvas.getContext("2d", { willReadFrequently: true })!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, DET_SIZE, DET_SIZE)
    ctx.drawImage(src, 0, 0, w * s, h * s)
    return (await this.detectCanvas()).map((f) => scaleFace(f, 1 / s, 0, 0))
  }

  /**
   * Faces inside up to four square regions of an image (e.g. the head areas of
   * the four players), each drawn into one 320x320 quarter of the detector input
   * (scaled up to 2x for small, far-away heads). Coordinates are image pixels;
   * result[i] holds the faces whose centre falls in region i's quarter.
   */
  async detectRegions(src: CanvasImageSource, regions: { x: number; y: number; size: number }[]): Promise<Face[][]> {
    const half = DET_SIZE / 2
    const ctx = this.detCanvas.getContext("2d", { willReadFrequently: true })!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, DET_SIZE, DET_SIZE)
    const tiles = regions.slice(0, 4).map((r, i) => {
      const s = Math.min(2, half / r.size)
      const ox = (i % 2) * half, oy = Math.floor(i / 2) * half
      ctx.save()
      ctx.beginPath()
      ctx.rect(ox, oy, half, half)
      ctx.clip()
      ctx.drawImage(src, r.x, r.y, r.size, r.size, ox, oy, r.size * s, r.size * s)
      ctx.restore()
      return { r, s, ox, oy }
    })
    const found = await this.detectCanvas()
    return tiles.map(({ r, s, ox, oy }) =>
      found
        .filter((f) => {
          const cx = f.x + f.w / 2, cy = f.y + f.h / 2
          return cx >= ox && cx < ox + half && cy >= oy && cy < oy + half
        })
        .map((f) => scaleFace({ ...f, x: f.x - ox, y: f.y - oy, lm: f.lm.map((v, i) => v - (i % 2 ? oy : ox)) }, 1 / s, r.x, r.y))
    )
  }

  /** SFace fingerprint (unit length) of a face found in `src` (same pixel coordinates). */
  async embed(src: CanvasImageSource, face: Face): Promise<Float32Array> {
    const [a, b, tx, ty] = similarityToTemplate(face.lm)
    const ctx = this.alignCanvas.getContext("2d", { willReadFrequently: true })!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, 112, 112)
    ctx.setTransform(a, b, -b, a, tx, ty)
    ctx.drawImage(src, 0, 0)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const px = ctx.getImageData(0, 0, 112, 112).data
    const plane = 112 * 112
    const input = new Float32Array(3 * plane)
    // OpenCV: blobFromImage(aligned, 1, 112x112, 0, swapRB=true) => RGB, 0..255.
    for (let i = 0; i < plane; i++) {
      input[i] = px[i * 4]
      input[plane + i] = px[i * 4 + 1]
      input[2 * plane + i] = px[i * 4 + 2]
    }
    const res = await this.rec.run({ [this.rec.inputNames[0]]: new this.ort.Tensor("float32", input, [1, 3, 112, 112]) })
    return normalise(Float32Array.from(res[this.rec.outputNames[0]].data as Float32Array))
  }

  /**
   * Fingerprint of the biggest face in a photo (VACA profile picture), or null.
   * Like faces.py, the photo is first scaled down to at most 800 px.
   */
  async fingerprintPhoto(img: ImageBitmap | HTMLImageElement): Promise<Float32Array | null> {
    const w0 = img.width, h0 = img.height
    const s = Math.min(1, 800 / Math.max(w0, h0))
    const c = makeCanvas(Math.round(w0 * s), Math.round(h0 * s))
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height)
    const faces = await this.detectImage(c, c.width, c.height)
    if (!faces.length) return null
    const f = faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a))
    return this.embed(c, f)
  }

  dispose() {
    void this.det.release()
    void this.rec.release()
  }
}

function scaleFace(f: Face, k: number, ox: number, oy: number): Face {
  return { x: f.x * k + ox, y: f.y * k + oy, w: f.w * k, h: f.h * k, lm: f.lm.map((v, i) => v * k + (i % 2 ? oy : ox)), score: f.score }
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas")
  c.width = w
  c.height = h
  return c
}

// ---------------------------------------------------------------------------
// Fingerprint cache (IndexedDB), keyed by player id + photo URL.

const DB_NAME = "smashlab-faces"
const STORE = "fingerprints"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** Cached fingerprint: an array, null = "photo has no usable face", undefined = not cached. */
export async function cachedFingerprint(key: string): Promise<number[] | null | undefined> {
  try {
    const db = await openDb()
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(key)
      req.onsuccess = () => resolve(req.result === undefined ? undefined : (req.result as { feat: number[] | null }).feat)
      req.onerror = () => resolve(undefined)
    })
  } catch {
    return undefined
  }
}

export async function storeFingerprint(key: string, feat: number[] | null): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite")
      tx.objectStore(STORE).put({ feat }, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch { /* private mode etc.: recompute next time */ }
}
