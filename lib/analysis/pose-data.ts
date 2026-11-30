// Pure half of the body-lines data (no DOM, no model): packing, unpacking and
// reading a player's joints at a time. pose.ts (the scan) re-exports all of it;
// engine.ts / hitter.ts import from here so they stay free of the model code.
import type { PoseTrack, Pt, Side } from "./types"

/** Frames per second looked at (and stored). */
export const POSE_FPS = 7.5

/** COCO keypoints kept: nose, shoulders, elbows, wrists, hips, knees, ankles. */
export const KEEP = [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const
export const JOINTS = KEEP.length
/** Joint indexes (into KEEP) of the left and right wrist. */
export const WRISTS = [5, 6] as const
export const MISSING = 1023
export const SCALE = 1022

/** One player in one frame: 13 joints in normalised image coords, null = not seen. */
export interface PoseFrame { t: number; side: Side; slot: number; kp: (Pt | null)[] }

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
