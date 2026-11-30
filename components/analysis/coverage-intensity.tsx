"use client"
// "Court covered" + "Effort per rally" card (lib/analysis/coverage.ts). Left: the player's
// own half in 0.61 m squares, filled where they stood ≥ 0.4 s during rallies, with the %
// for the player and the pair. Right: metres per second moved in each rally as a line,
// dots green (won) / red (lost) when the winner is known; tap a dot to watch that rally.
// Hidden entirely without player tracking.
import { useMemo, useState } from "react"
import { Footprints } from "lucide-react"
import { COURT_W, courtLines, NET_Y } from "@/lib/analysis/geometry"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import { cellRect, coverage, rallyIntensity } from "@/lib/analysis/coverage"
import type { AnalysisResult, Session } from "@/lib/analysis/types"
import { defaultPlayer, PlayerChips, playerName, softCard, type PlayerKey } from "./score-card"

const known = (src: string) => src === "ending" || src === "manual" || src === "landing"

function HalfCourt({ side, covered, color }: { side: PlayerKey["side"]; covered: boolean[]; color: string }) {
  const m = 0.3
  const y0 = side === "near" ? NET_Y : 0
  return (
    <svg viewBox={`${-m} ${y0 - m} ${COURT_W + m * 2} ${NET_Y + m * 2}`} className="h-auto w-full max-w-[220px]" role="img" aria-label="Squares of the half court this player covered">
      <rect x={0} y={y0} width={COURT_W} height={NET_Y} fill="#0f3d2e" />
      {covered.map((on, i) => {
        if (!on) return null
        const r = cellRect(side, i)
        return <rect key={i} x={r.x + 0.03} y={r.y + 0.03} width={r.w - 0.06} height={r.h - 0.06} rx={0.08} fill={color} fillOpacity={0.55} />
      })}
      {courtLines().map((l, i) => (
        <line key={i} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y}
          stroke={l.kind === "net" ? "#e5e7eb" : "rgba(255,255,255,0.6)"} strokeWidth={l.kind === "net" ? 0.08 : 0.04}
          strokeDasharray={l.kind === "net" ? "0.15 0.1" : undefined} />
      ))}
    </svg>
  )
}

export function CoverageIntensity({ session, result, onSeek }: { session: Session; result: AnalysisResult; onSeek?: (t: number) => void }) {
  const [who, setWho] = useState<PlayerKey>(() => defaultPlayer(session))
  const cov = useMemo(() => coverage(session, result), [session, result])
  const inten = useMemo(() => rallyIntensity(session, result), [session, result])
  const doubles = session.settings.format === "doubles"

  const mine = cov?.players.find((p) => p.side === who.side && p.slot === who.slot)?.cov
  const pair = cov?.pairs[who.side]
  const points = inten
    .map((r) => ({ r, ms: r.players.find((p) => p.side === who.side && p.slot === who.slot)?.ms ?? null }))
    .filter((x): x is { r: (typeof inten)[number]; ms: number } => x.ms != null && x.ms > 0)

  const showCov = !!mine && mine.pct > 0
  const showLine = points.length >= 3
  if (!cov && !inten.some((r) => r.players.some((p) => p.ms))) return null

  // Line chart in a fixed 300×120 box.
  const W = 300, H = 120, px = 8, top = 10, bottom = 18
  const max = Math.max(1, ...points.map((p) => p.ms)) * 1.1
  const xOf = (i: number) => px + (points.length > 1 ? (i / (points.length - 1)) * (W - px * 2) : (W - px * 2) / 2)
  const yOf = (v: number) => top + (1 - v / max) * (H - top - bottom)
  const avg = points.length ? points.reduce((a, p) => a + p.ms, 0) / points.length : 0
  const rallyById = new Map(result.rallies.map((r) => [r.id, r]))

  return (
    <div className={softCard}>
      <div className="flex items-center gap-2">
        <Footprints className="h-4 w-4 text-blue-300" />
        <h3 className="font-semibold text-white">Footwork</h3>
      </div>
      <div className="mt-3">
        <PlayerChips session={session} value={who} onChange={setWho} />
      </div>

      {!showCov && !showLine && (
        <p className="mt-4 text-sm text-gray-500">{playerName(session, who)} wasn&apos;t tracked well enough in rallies to show footwork.</p>
      )}

      <div className="mt-4 grid gap-6 sm:grid-cols-[minmax(0,220px)_1fr]">
        {showCov && (
          <div>
            <div className="text-sm font-medium text-white">Court covered</div>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="text-3xl font-bold tabular-nums text-white">{mine!.pct}%</span>
              {doubles && pair && pair.pct > 0 && <span className="text-sm text-gray-400">pair {pair.pct}%</span>}
            </div>
            <div className="mt-3">
              <HalfCourt side={who.side} covered={mine!.covered} color={SIDE_COLORS[who.side]} />
            </div>
            <p className="mt-2 text-xs text-gray-500">Squares of their half they stood in for a moment or more during rallies.</p>
          </div>
        )}

        {showLine && (
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Effort per rally</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums text-white">{avg.toFixed(1)}</span>
              <span className="text-sm text-gray-400">m moved per second, on average</span>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 h-auto w-full" role="img" aria-label="Metres moved per second in each rally">
              <line x1={px} x2={W - px} y1={yOf(avg)} y2={yOf(avg)} stroke="rgba(255,255,255,0.15)" strokeDasharray="4 4" />
              <polyline
                points={points.map((p, i) => `${xOf(i)},${yOf(p.ms)}`).join(" ")}
                fill="none"
                stroke="#3b82f6"
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {points.map((p, i) => {
                const rally = rallyById.get(p.r.id)
                const sure = rally && known(rally.winnerSource)
                const fill = !sure ? "#6b7280" : p.r.winner === who.side ? "#4ade80" : "#f87171"
                return (
                  <g key={p.r.id} onClick={() => onSeek?.(p.r.start - 0.8)} className={onSeek ? "cursor-pointer" : undefined}>
                    <circle cx={xOf(i)} cy={yOf(p.ms)} r={12} fill="transparent" />
                    <circle cx={xOf(i)} cy={yOf(p.ms)} r={4.5} fill={fill} stroke="#111827" strokeWidth={1.5}>
                      <title>{`Rally ${p.r.rallyIndex + 1}: ${p.ms.toFixed(1)} m/s`}</title>
                    </circle>
                  </g>
                )
              })}
              <text x={px} y={H - 3} className="fill-gray-500 text-[10px]">Rally {points[0].r.rallyIndex + 1}</text>
              <text x={W - px} y={H - 3} textAnchor="end" className="fill-gray-500 text-[10px]">Rally {points[points.length - 1].r.rallyIndex + 1}</text>
            </svg>
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-gray-500">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-green-400" /> Won</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-400" /> Lost</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-gray-500" /> Not checked</span>
            </div>
            <p className="mt-2 text-xs text-gray-500">{onSeek ? "Tap a dot to watch that rally. " : ""}Higher = more running in that rally.</p>
          </div>
        )}
      </div>
    </div>
  )
}
