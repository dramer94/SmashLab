"use client"
// Results-page panels from the shuttle job: court zones (where each side sent
// the shuttle; needs only player tracking) and, when the shuttle scan ran, the
// shuttle's flight through one rally. Nothing is shown without data.
import { useMemo, useState } from "react"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import { pointsBetween, shuttlePoints, MIN_PROFILE_POINTS } from "@/lib/analysis/shuttle-path"
import { sentZones } from "@/lib/analysis/zones"
import type { AnalysisResult, Session, Side } from "@/lib/analysis/types"
import { CourtSvg } from "./court-svg"

const card = "rounded-2xl border border-white/10 bg-[var(--card)] p-5"

function teamName(session: Session, side: Side) {
  return session.settings.players[side].map((p) => p.name).filter(Boolean).join(" / ") || (side === "near" ? "Near side" : "Far side")
}

function ZonesCard({ session, result }: { session: Session; result: AnalysisResult }) {
  const sets = useMemo(() => sentZones(result, session), [result, session])
  if (!sets.length) return null
  return (
    <section className={card} aria-label="Where the shuttle was sent">
      <h3 className="font-semibold text-white">Where each side sent it</h3>
      <p className="mt-1 text-sm text-gray-400">Share of shots into each quarter of the other half.</p>
      <div className="mt-4 flex items-start gap-5">
        <CourtSvg className="h-64 w-auto shrink-0" margin={0.4} label="Court with the share of shots sent into each zone">
          {sets.map((z) =>
            z.zones.map((q, i) =>
              q.count ? (
                <g key={`${z.by}${i}`}>
                  <rect x={q.x + 0.06} y={q.y + 0.06} width={q.w - 0.12} height={q.h - 0.12} rx={0.15} fill={SIDE_COLORS[z.by]} fillOpacity={0.12 + (q.pct / 100) * 0.7} />
                  <text x={q.x + q.w / 2} y={q.y + q.h / 2} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize={0.62} fontWeight={700}>
                    {q.pct}%
                  </text>
                </g>
              ) : null
            )
          )}
        </CourtSvg>
        <ul className="min-w-0 space-y-3 text-sm">
          {sets.map((z) => (
            <li key={z.by} className="flex items-start gap-2">
              <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SIDE_COLORS[z.by] }} />
              <span className="min-w-0">
                <span className="block text-white">{teamName(session, z.by)}</span>
                <span className="block text-xs text-gray-500">
                  {z.n} shots into the {z.half} half
                </span>
              </span>
            </li>
          ))}
          <li className="text-xs text-gray-500">From where the reply was hit, or where the shuttle landed. Left and right as the camera sees them.</li>
        </ul>
      </div>
    </section>
  )
}

function FlightCard({ session, result, onSeek }: { session: Session; result: AnalysisResult; onSeek?: (t: number) => void }) {
  const { points, dense } = useMemo(() => shuttlePoints(session), [session])
  // Only rallies the scan saw enough of.
  const rallies = useMemo(
    () => (dense ? result.rallies.filter((r) => pointsBetween(points, r.start - 0.5, r.end + 1).length >= MIN_PROFILE_POINTS * 2) : []),
    [dense, points, result.rallies]
  )
  const [pick, setPick] = useState<number | null>(null)
  if (!rallies.length) return null
  const rally = rallies.find((r) => r.index === pick) ?? rallies.reduce((a, b) => (b.shots.length > a.shots.length ? b : a))
  const a = rally.start - 0.5, b = rally.end + 1
  const seg = pointsBetween(points, a, b)
  const Wd = 600, Ht = 160, padY = 10
  const lo = Math.min(...seg.map((p) => 1 - p.y)), hi = Math.max(...seg.map((p) => 1 - p.y))
  const span = Math.max(0.2, hi - lo)
  const x = (t: number) => ((t - a) / (b - a)) * Wd
  const y = (h: number) => padY + (1 - (h - lo) / span) * (Ht - 2 * padY)
  let d = ""
  seg.forEach((p, i) => {
    d += `${i === 0 || p.t - seg[i - 1].t > 0.25 ? "M" : "L"}${x(p.t).toFixed(1)},${y(1 - p.y).toFixed(1)}`
  })
  const seek = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!onSeek) return
    const r = e.currentTarget.getBoundingClientRect()
    onSeek(a + ((e.clientX - r.left) / r.width) * (b - a))
  }
  return (
    <section className={card} aria-label="Shuttle flight">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-white">Shuttle flight</h3>
        <select
          value={rally.index}
          onChange={(e) => setPick(Number(e.target.value))}
          className="rounded-md border border-white/10 bg-[var(--card)] px-2 py-1 text-sm text-gray-200"
          aria-label="Rally"
        >
          {rallies.map((r) => (
            <option key={r.id} value={r.index}>
              Rally {r.index + 1} · {r.shots.length} shots
            </option>
          ))}
        </select>
      </div>
      <p className="mt-1 text-sm text-gray-400">How high the shuttle was in the picture through the rally. Lines mark each hit{onSeek ? "; tap to watch from there" : ""}.</p>
      <svg viewBox={`0 0 ${Wd} ${Ht}`} className={`mt-4 h-40 w-full ${onSeek ? "cursor-pointer" : ""}`} preserveAspectRatio="none" onClick={seek} role="img" aria-label={`Shuttle height in the picture during rally ${rally.index + 1}`}>
        <line x1={0} x2={Wd} y1={Ht - padY} y2={Ht - padY} stroke="rgba(255,255,255,0.12)" vectorEffect="non-scaling-stroke" />
        {rally.shots.map((s) => (
          <line key={s.id} x1={x(s.t)} x2={x(s.t)} y1={padY} y2={Ht - padY} stroke={SIDE_COLORS[s.side]} strokeOpacity={0.7} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ))}
        <path d={d} fill="none" stroke="#38e8ff" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-gray-500">
        {(["far", "near"] as Side[]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: SIDE_COLORS[s] }} /> {teamName(session, s)} hit
          </span>
        ))}
      </div>
    </section>
  )
}

/** Zones always (when there are placed shots); the flight graph only after a shuttle scan. */
export function FlightPanels({ session, result, onSeek }: { session: Session; result: AnalysisResult; onSeek?: (t: number) => void }) {
  const any = useMemo(() => sentZones(result, session).length > 0 || shuttlePoints(session).dense, [result, session])
  if (!any) return null
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ZonesCard session={session} result={result} />
      <FlightCard session={session} result={result} onSeek={onSeek} />
    </div>
  )
}
