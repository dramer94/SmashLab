"use client"

import { useMemo, useState } from "react"
import { MessageSquareText } from "lucide-react"
import { isTapChecked, rallyCommentary, type RallyNote } from "@/lib/analysis/commentary"
import { COMMENTARY_TEXT } from "@/lib/analysis/commentary-text"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import type { AnalysisResult, Session, Side } from "@/lib/analysis/types"

const card = "rounded-xl border border-white/10 bg-[var(--card)] p-4 sm:p-5"
type Filter = "all" | "lost" | "positioning"

const PILL = {
  won: { text: "Won", cls: "bg-green-500/15 text-green-300", dot: "bg-green-400" },
  lost: { text: "Lost", cls: "bg-red-500/15 text-red-300", dot: "bg-red-400" },
  neutral: { text: "Not checked", cls: "bg-white/5 text-gray-400", dot: "bg-gray-500" },
} as const

function Chip({ on, onClick, children, color }: { on: boolean; onClick: () => void; children: React.ReactNode; color?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors ${
        on ? "border-blue-500 bg-blue-600 text-white" : "border-white/10 text-gray-300 hover:bg-white/5"
      }`}
    >
      {color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />}
      {children}
    </button>
  )
}

/**
 * "Rallies" view: one line of commentary per rally, a tip in grey, a won/lost
 * pill, and a formation chip when the pair's positioning was flagged. Tapping a
 * row jumps the video to that moment.
 */
export function RallyTimeline({ session, result, onSeek }: { session: Session; result: AnalysisResult; onSeek?: (t: number) => void }) {
  const [me, setMe] = useState<Side>(session.me?.side ?? "near")
  const [filter, setFilter] = useState<Filter>("all")
  const T = COMMENTARY_TEXT.en

  const notes = useMemo(() => rallyCommentary(session, result, { side: me }), [session, result, me])
  const rows = useMemo(() => {
    const byRally = new Map<string, { main?: RallyNote; pos?: RallyNote }>()
    for (const n of notes) {
      const e = byRally.get(n.rallyId) ?? {}
      if (n.kind === "positioning") e.pos = n
      else e.main = n
      byRally.set(n.rallyId, e)
    }
    return result.rallies
      .map((r) => ({ r, ...byRally.get(r.id) }))
      .filter((x) => x.main)
      .filter((x) => (filter === "lost" ? x.main!.tone === "lost" : filter === "positioning" ? !!x.pos : true))
  }, [notes, result.rallies, filter])

  const tapped = result.rallies.filter(isTapChecked).length
  const total = result.rallies.length
  const flags = notes.filter((n) => n.kind === "positioning").length
  const lost = notes.filter((n) => n.kind !== "positioning" && n.tone === "lost").length
  const doubles = session.settings.format === "doubles"
  const pairName = (s: Side) => session.settings.players[s].map((p) => p.name).join(" & ")
  const fmt = (t: number) => {
    const s = Math.max(0, t - session.range.start)
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`
  }

  return (
    <div className={card}>
      <div className="flex flex-wrap items-center gap-2">
        <MessageSquareText className="h-4 w-4 text-blue-300" />
        <h3 className="font-semibold text-white">Rallies</h3>
      </div>
      <p className="mt-1 text-sm text-gray-400">
        Tap-checked: <span className="font-medium text-white">{tapped} of {total}</span> rallies
        {tapped < total ? <> &mdash; check more in the rally sheet for better commentary.</> : "."}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500">Your {doubles ? "pair" : "side"}:</span>
        {(["near", "far"] as Side[]).map((s) => (
          <Chip key={s} on={me === s} onClick={() => setMe(s)} color={SIDE_COLORS[s]}>{pairName(s)}</Chip>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Chip on={filter === "all"} onClick={() => setFilter("all")}>All ({total})</Chip>
        <Chip on={filter === "lost"} onClick={() => setFilter("lost")}>Lost points ({lost})</Chip>
        {doubles && <Chip on={filter === "positioning"} onClick={() => setFilter("positioning")}>Positioning ({flags})</Chip>}
      </div>

      {rows.length === 0 && (
        <p className="mt-4 text-sm text-gray-500">
          {filter === "lost" ? "No lost points yet. Lost points show once you tap who won in the rally sheet." : filter === "positioning" ? "No positioning flags in this clip." : "No rallies found yet."}
        </p>
      )}

      <ul className="mt-3 divide-y divide-white/5">
        {rows.map(({ r, main, pos }) => {
          const pill = PILL[main!.tone]
          return (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onSeek?.(main!.seekT)}
                className="flex w-full items-start gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-white/[0.03]"
              >
                <span className="w-10 shrink-0 pt-0.5 text-sm tabular-nums text-gray-500">{fmt(r.start)}</span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm ${main!.confidence === "low" ? "text-gray-300" : "text-white"}`}>{main!.line}</span>
                  {main!.tip && <span className="mt-0.5 block text-sm text-gray-500">{main!.tip}</span>}
                </span>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${pill.cls}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${pill.dot}`} /> {pill.text}
                </span>
              </button>
              {pos && (
                <button
                  type="button"
                  onClick={() => onSeek?.(pos.seekT)}
                  className="mb-2 ml-12 flex w-[calc(100%-3rem)] flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-left hover:bg-white/5"
                >
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-200">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" /> {T.formation[pos.formation ?? "unknown"]}
                  </span>
                  <span className="min-w-0 flex-1 text-sm text-gray-200">
                    {pos.line}
                    {pos.confidence === "low" && <span className="ml-1 text-xs text-gray-500">(rough guess)</span>}
                    {pos.tip && <span className="block text-gray-500">{pos.tip}</span>}
                  </span>
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="mt-3 text-xs text-gray-500">
        Tap a line to jump to that moment. Without your tap the app can&apos;t tell who won, so those rallies only show length and time.
      </p>
    </div>
  )
}
