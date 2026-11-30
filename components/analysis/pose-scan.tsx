"use client"
// Optional slow "body lines" scan card (owner view). Filled in by the pose job.
import type { AnalysisResult, Session } from "@/lib/analysis/types"

export function PoseScan(_p: {
  session: Session
  result: AnalysisResult
  videoUrl: string | null
  update: (fn: (s: Session) => Session) => void
}) {
  return null
}
