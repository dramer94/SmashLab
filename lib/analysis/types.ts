// Shared types for the Rally Analysis feature.
// Court coordinates are in metres: x runs across the court (0 = left doubles
// sideline as seen from the camera, 6.1 = right), y runs along it (0 = far
// baseline, 13.4 = near baseline). The net sits at y = 6.7.

import type { CourtMarks } from "./geometry"
import type { Effects } from "./effects"
import type { YouTubeLink } from "./youtube"

export interface Pt {
  x: number
  y: number
}

export type Side = "near" | "far"
export type MatchFormat = "singles" | "doubles"

export const SHOT_TYPES = [
  "serve",
  "clear",
  "smash",
  "drop",
  "net",
  "lift",
  "drive",
  "push",
  "other",
] as const
export type ShotType = (typeof SHOT_TYPES)[number]

/** A shot-sound candidate found in the audio track. */
export interface Onset {
  /** Seconds, absolute video time. */
  t: number
  /** Sharpness of the sound's attack in dB (used by the sensitivity filter). */
  rise: number
  /** Loudness of the hit in dB (relative). Near-side hits are louder. */
  level: number
  /** How far the hit stands out from the surrounding second of sound (dB). */
  contrast?: number
}

/** Player positions on court at one sampled frame. null = not seen. */
export interface TrackFrame {
  t: number
  near: (Pt | null)[]
  far: (Pt | null)[]
}

export interface PlayerInfo {
  name: string
  weightKg: number
}

/** Per-shot manual corrections, keyed by shot id. */
export interface ShotEdit {
  type?: ShotType
  /** Pins this shot's hitting side; later shots in the rally alternate from it. */
  side?: Side
  deleted?: boolean
  /** Show a slow-motion replay of this shot in the recorded video. */
  replay?: boolean
}

/** How a rally ended, as told by the user on the rally-end tap sheet. */
export type EndingHow = "net" | "out" | "missed" | "winner" | "serve"

export interface RallyEnding {
  winner: Side | null
  how: EndingHow | null
  /** Who hit the last shot (last racket to touch the shuttle); null = not sure. */
  lastBy?: { side: Side; playerIndex: number } | null
}

export interface AnalysisSettings {
  format: MatchFormat
  /** Minimum detection score (dB, see onsetScore) for a sound to count as a shot. */
  sensitivityDb: number
  /** Silence (s) that ends a rally. */
  rallyGapS: number
  firstServer: Side
  players: Record<Side, PlayerInfo[]>
}

export interface VideoMeta {
  name: string
  size: number
  lastModified: number
  duration: number
  width: number
  height: number
}

export interface Session {
  version: 1
  id: string
  createdAt: number
  updatedAt: number
  video: VideoMeta
  range: { start: number; end: number }
  /** Marked image points, normalised 0..1: top-left, top-right, bottom-right, bottom-left. */
  corners: Pt[]
  /** Which court lines the points sit on; missing = the four outer corners. */
  marks?: CourtMarks
  settings: AnalysisSettings
  onsets: Onset[]
  track: TrackFrame[]
  /** Fraction of sampled frames in which each side was detected. */
  detection: Record<Side, number>
  warnings: string[]
  manualShots: { id: string; t: number }[]
  edits: Record<string, ShotEdit>
  /** Rally winner overrides keyed by the rally's first shot id. */
  winners: Record<string, Side>
  /** How each rally really ended (tap sheet), keyed by the rally's first shot id. */
  endings?: Record<string, RallyEnding>
  /** Rally grouping fixes, by first shot id: `join` = play went on, merge into
   *  the rally before; `notRally` = not a rally, drop its heard shots. */
  rallyFixes?: { join?: string[]; notRally?: string[] }
  hasAudio: boolean
  /** Video time of the frame the court was marked on (the reference camera view). */
  markTime?: number
  /** Stretches filmed by another camera (close-ups, replays): skipped. */
  offCamera?: { start: number; end: number }[]
  /** Look of the recorded video. */
  effects?: Partial<Effects>
  /** Shirt colour (hex) of each tracked player, to help name them. */
  playerColors?: Record<Side, (string | null)[]>
  /** Which player the user said they are (for saving to their profile). */
  me?: { side: Side; slot: number }
  /** When the stats were last saved to the profile. */
  savedAt?: number
  /** Public results page id, once shared. */
  shareId?: string
  /** Unlisted YouTube copy of the video, so viewers of the shared page can watch. */
  youtube?: YouTubeLink
  /** Moving-shuttle counts per 0.5 s from the optional shuttle scan (flight.ts). */
  flight?: { start: number; bins: number[] }
  /** Shuttle positions found in the video (normalised image coords). */
  shuttle?: { t: number; x: number; y: number }[]
  /** Dense shuttle path kept from the TrackNet scan (shuttle-path.ts). Not read by findLanding. */
  shuttlePath?: ShuttlePath
  /** Body joints from the optional pose scan (pose.ts). In memory and shared JSON; never in localStorage. */
  pose?: PoseTrack
}

/** Shuttle positions from the TrackNet scan, moving points only. xy = x0,y0,x1,y1… in 1/1000 of the frame. */
export interface ShuttlePath { v: 1; fps: number; runs: { t: number; xy: number[] }[] }

/** 13 joints per player-frame: nose, shoulders, elbows, wrists, hips, knees, ankles.
 *  d = base64 of 10-bit x + 10-bit y per joint (1/1022 of the frame, 1023 = not seen). */
export interface PoseTrack { v: 1; fps: number; runs: { t: number; side: Side; slot: number; n: number; d: string }[] }

export interface Shot {
  id: string
  t: number
  side: Side
  type: ShotType
  manual: boolean
  typeEdited: boolean
  rallyIndex: number
  indexInRally: number
  /** Hitter position on court (metres), if tracked. */
  pos: Pt | null
  /** Index of the hitting player within the side (doubles), if known. */
  playerIndex: number
  /** Estimated initial shuttle speed, km/h. */
  speedKmh: number | null
  flightS: number | null
  level: number | null
  replay: boolean
}

export interface Rally {
  index: number
  id: string
  start: number
  end: number
  shots: Shot[]
  server: Side
  winner: Side
  winnerSource: "ending" | "manual" | "landing" | "next-serve" | "last-hitter"
  /** The user's answer from the rally-end tap sheet, if any. */
  ending?: RallyEnding
  /** Where the shuttle came down after the last shot, if it was seen. */
  landing: Landing | null
  serverSource: "manual" | "sound" | "score"
  durationS: number
  scoreAfter: Record<Side, number>
}

export interface Landing {
  /** Court position (metres). */
  x: number
  y: number
  /** Inside the lines for this format (singles / doubles). */
  in: boolean
  /** Within 15 cm of a line: worth a look. */
  close: boolean
  nearNet: boolean
  /** Video time the shuttle came down. */
  t: number
}

export interface PlayerStats {
  side: Side
  playerIndex: number
  name: string
  distanceM: number
  calories: number
  avgSpeedMs: number
  topSpeedMs: number
  shots: number
  /** Points on court (metres) for the heatmap / path. */
  path: Pt[]
}

export interface SideStats {
  side: Side
  shots: number
  byType: Record<ShotType, number>
  ralliesWon: number
  fastestKmh: number | null
  avgSmashKmh: number | null
}

export interface AnalysisResult {
  shots: Shot[]
  rallies: Rally[]
  sides: Record<Side, SideStats>
  players: PlayerStats[]
  totals: {
    shots: number
    rallies: number
    longestRallyShots: number
    longestRallyS: number
    avgShotsPerRally: number
    tempoShotsPerMin: number
    fastest: Shot | null
    playTimeS: number
  }
}
