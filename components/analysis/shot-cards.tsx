"use client"
// "Shots" strip: a sideways-scrolling row of shot cards with a rally picker and shot-type
// chips. Each card shows a picture of the moment (cropped from the local video via
// useShotThumbs) or, with no local video, a drawn mini court: hitter dot and an arrow to
// where the reply was hit. Tapping a card jumps the video to that shot (onShot).
import { useMemo, useState } from "react"
import { Clapperboard } from "lucide-react"
import { SHOT_LABELS } from "@/lib/analysis/engine"
import { COURT_L, COURT_W, courtLines } from "@/lib/analysis/geometry"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import { fmtKmh, roundKmh } from "@/lib/analysis/speed"
import { useShotThumbs } from "@/lib/analysis/thumbs"
import type { AnalysisResult, Pt, Session, Shot, ShotType } from "@/lib/analysis/types"
import { softCard } from "./score-card"

const fmtTime = (session: Session, t: number) => {
  const s = Math.max(0, t - session.range.start)
  return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`
}

/** Where the shot went: the next hitter's spot, or for a rally's last shot its landing. */
function targetOf(result: AnalysisResult, shot: Shot): Pt | null {
  const rally = result.rallies[shot.rallyIndex]
  const next = rally?.shots[shot.indexInRally + 1]
  if (next) return next.pos
  return rally?.landing ? { x: rally.landing.x, y: rally.landing.y } : null
}

/** Court drawn sideways (far baseline left, near baseline right) to fit a 16:9 card. */
function MiniCourt({ shot, target }: { shot: Shot; target: Pt | null }) {
  const m = 0.9
  const W = COURT_L + m * 2
  const H = (W * 9) / 16
  const oy = (H - COURT_W) / 2
  const map = (p: Pt) => ({ x: p.y + m, y: p.x + oy })
  const col = SIDE_COLORS[shot.side]
  const from = shot.pos ? map(shot.pos) : null
  const to = target ? map(target) : null
  const id = `ah-${shot.id}`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full" aria-hidden>
      <rect width={W} height={H} fill="#0b1324" />
      <rect x={m} y={oy} width={COURT_L} height={COURT_W} fill="#0f3d2e" />
      {courtLines().map((l, i) => {
        const a = map(l.a), b = map(l.b)
        return (
          <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
            stroke={l.kind === "net" ? "#e5e7eb" : "rgba(255,255,255,0.55)"} strokeWidth={l.kind === "net" ? 0.1 : 0.05} />
        )
      })}
      <defs>
        <marker id={id} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={4} markerHeight={4} orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill={col} />
        </marker>
      </defs>
      {from && to && (
        <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={col} strokeWidth={0.14} strokeDasharray="0.35 0.2" markerEnd={`url(#${id})`} />
      )}
      {from && <circle cx={from.x} cy={from.y} r={0.42} fill={col} stroke="#fff" strokeWidth={0.1} />}
    </svg>
  )
}

export function ShotCards({
  session,
  result,
  videoUrl,
  selectedId,
  onShot,
}: {
  session: Session
  result: AnalysisResult
  /** Local video file (owner, or a viewer who picked their copy). null = drawn cards. */
  videoUrl: string | null
  selectedId?: string | null
  onShot: (id: string) => void
}) {
  const [rally, setRally] = useState<number | "all">("all")
  const [type, setType] = useState<ShotType | "all">("all")

  const inRally = useMemo(
    () => (rally === "all" ? result.shots : result.shots.filter((s) => s.rallyIndex === rally)),
    [result.shots, rally]
  )
  const types = useMemo(() => {
    const n = new Map<ShotType, number>()
    for (const s of inRally) n.set(s.type, (n.get(s.type) ?? 0) + 1)
    return [...n.entries()].sort((a, b) => b[1] - a[1])
  }, [inRally])
  const shown = useMemo(() => (type === "all" ? inRally : inRally.filter((s) => s.type === type)), [inRally, type])
  const { thumbs, observe } = useShotThumbs(videoUrl, session, shown)

  if (!result.shots.length) return null

  return (
    <div className={softCard}>
      <div className="flex flex-wrap items-center gap-2">
        <Clapperboard className="h-4 w-4 text-blue-300" />
        <h3 className="mr-auto font-semibold text-white">Shots</h3>
        <label className="sr-only" htmlFor="shot-rally">Rally</label>
        <select
          id="shot-rally"
          value={rally === "all" ? "all" : String(rally)}
          onChange={(e) => { setRally(e.target.value === "all" ? "all" : Number(e.target.value)); setType("all") }}
          className="min-h-9 rounded-full border border-white/10 bg-[var(--card)] px-3 py-1 text-sm text-gray-200"
        >
          <option value="all">All rallies</option>
          {result.rallies.map((r) => (
            <option key={r.id} value={r.index}>Rally {r.index + 1} · {fmtTime(session, r.start)} · {r.shots.length} shots</option>
          ))}
        </select>
      </div>

      {types.length > 1 && (
        <div className="-mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1">
          {([["all", inRally.length], ...types] as [ShotType | "all", number][]).map(([k, n]) => (
            <button
              key={k}
              type="button"
              onClick={() => setType(k)}
              aria-pressed={type === k}
              className={`inline-flex min-h-9 shrink-0 items-center rounded-full border px-3 py-1 text-sm transition-colors ${
                type === k ? "border-blue-500 bg-blue-600 text-white" : "border-white/10 text-gray-300 hover:bg-white/5"
              }`}
            >
              {k === "all" ? "All" : SHOT_LABELS[k]} <span className={`ml-1.5 tabular-nums ${type === k ? "text-blue-100" : "text-gray-500"}`}>{n}</span>
            </button>
          ))}
        </div>
      )}

      <div className="-mx-4 mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6">
        {shown.map((s) => {
          const kmh = roundKmh(s.speedKmh)
          const on = s.id === selectedId
          return (
            <button
              key={s.id}
              ref={observe(s.id)}
              type="button"
              onClick={() => onShot(s.id)}
              className={`w-44 shrink-0 snap-start overflow-hidden rounded-xl border text-left transition-colors ${
                on ? "border-blue-500 bg-blue-500/10" : "border-white/10 bg-white/[0.02] hover:bg-white/5"
              }`}
            >
              <div className="relative aspect-video w-full overflow-hidden bg-[#0b1324]">
                {thumbs[s.id] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumbs[s.id]} alt="" className="h-full w-full object-cover" />
                ) : (
                  <MiniCourt shot={s} target={targetOf(result, s)} />
                )}
                <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] tabular-nums text-gray-200">
                  {fmtTime(session, s.t)}
                </span>
              </div>
              <div className="px-3 py-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-sm font-medium text-white">{SHOT_LABELS[s.type]}</span>
                  {kmh != null && <span className="ml-auto text-xs tabular-nums text-gray-400">{fmtKmh(s.speedKmh)}</span>}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-gray-500">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: SIDE_COLORS[s.side] }} />
                  <span className="truncate">{session.settings.players[s.side]?.[s.playerIndex]?.name ?? s.side}</span>
                  <span className="shrink-0">· rally {s.rallyIndex + 1}</span>
                </div>
              </div>
            </button>
          )
        })}
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Tap a shot to watch it. Shot types and speeds are the app&apos;s best guess{videoUrl ? "" : "; the court shows who hit it and where the reply came from"}.
      </p>
    </div>
  )
}
