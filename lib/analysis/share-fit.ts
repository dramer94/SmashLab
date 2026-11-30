// Fits a shared Session under the share cap (app/api/share/route.ts: 400,000 bytes,
// with room for the title and wrapper). Only body lines give way: first at half
// the frame rate, then left out. Everything else is sent as is.

import { thinPose } from "./pose"
import type { PoseTrack } from "./types"

export type FitAction = "none" | "thinned" | "dropped"

export interface Fitted<T> {
  data: T
  /** What happened to the body lines. */
  pose: FitAction
  /** JSON size of `data` in bytes. */
  bytes: number
  /** Still over `maxBytes` with no body lines (the server will refuse it). */
  over: boolean
}

export const SHARE_MAX = 380_000

export function jsonBytes(x: unknown): number {
  return new TextEncoder().encode(JSON.stringify(x)).length
}

export function fitForShare<T extends { pose?: PoseTrack }>(session: T, maxBytes = SHARE_MAX): Fitted<T> {
  const bytes = jsonBytes(session)
  if (bytes <= maxBytes || !session.pose) return { data: session, pose: "none", bytes, over: bytes > maxBytes }
  const thinned = { ...session, pose: thinPose(session.pose, 2) }
  const b2 = jsonBytes(thinned)
  if (b2 <= maxBytes) return { data: thinned, pose: "thinned", bytes: b2, over: false }
  const { pose: _gone, ...rest } = session
  void _gone
  const b3 = jsonBytes(rest)
  return { data: rest as T, pose: "dropped", bytes: b3, over: b3 > maxBytes }
}
