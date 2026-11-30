"use client"
// "Your score" card: one number out of 100, a level (Starter → Elite) and a ring per
// part (Attack, Movement, Steadiness, Stamina), from lib/analysis/score.ts. Player chips
// pick whose score to show (defaults to session.me). Says plainly when there is not
// enough play to score, and that it comes from this video only.
import { useMemo, useState } from "react"
import { Gauge } from "lucide-react"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import { MIN_RALLIES, MIN_SHOTS, playerScore, type Ring } from "@/lib/analysis/score"
import type { AnalysisResult, Session, Side } from "@/lib/analysis/types"

export const softCard = "rounded-2xl border border-white/10 bg-[var(--card)] p-4 sm:p-6"

export interface PlayerKey { side: Side; slot: number }

export function playerKeys(session: Session): PlayerKey[] {
  const slots = session.settings.format === "doubles" ? 2 : 1
  const out: PlayerKey[] = []
  for (const side of ["near", "far"] as Side[]) for (let slot = 0; slot < slots; slot++) out.push({ side, slot })
  return out
}

export const playerName = (session: Session, k: PlayerKey) =>
  session.settings.players[k.side]?.[k.slot]?.name || `${k.side === "near" ? "Near" : "Far"} ${k.slot + 1}`

/** Row of player chips (side colour dot), used by the score and coverage cards. */
export function PlayerChips({ session, value, onChange }: { session: Session; value: PlayerKey; onChange: (k: PlayerKey) => void }) {
  return (
    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      {playerKeys(session).map((k) => {
        const on = k.side === value.side && k.slot === value.slot
        const me = session.me && session.me.side === k.side && session.me.slot === k.slot
        return (
          <button
            key={`${k.side}${k.slot}`}
            type="button"
            onClick={() => onChange(k)}
            aria-pressed={on}
            className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors ${
              on ? "border-blue-500 bg-blue-600 text-white" : "border-white/10 text-gray-300 hover:bg-white/5"
            }`}
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: SIDE_COLORS[k.side] }} />
            {playerName(session, k)}
            {me && <span className={on ? "text-blue-100" : "text-gray-500"}>(you)</span>}
          </button>
        )
      })}
    </div>
  )
}

export function defaultPlayer(session: Session): PlayerKey {
  return session.me ? { side: session.me.side, slot: session.me.slot } : { side: "near", slot: 0 }
}

const LEVEL_STYLE: Record<string, string> = {
  Starter: "bg-white/5 text-gray-300",
  Social: "bg-sky-500/15 text-sky-200",
  Club: "bg-blue-500/15 text-blue-200",
  League: "bg-violet-500/15 text-violet-200",
  Elite: "bg-amber-500/15 text-amber-200",
}

function RingDial({ ring }: { ring: Ring }) {
  const r = 22
  const c = 2 * Math.PI * r
  const v = ring.value
  return (
    <div className="flex items-start gap-3">
      <svg viewBox="0 0 56 56" className="h-14 w-14 shrink-0" aria-hidden>
        <circle cx={28} cy={28} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={6} strokeDasharray={v == null ? "3 4" : undefined} />
        {v != null && (
          <circle
            cx={28}
            cy={28}
            r={r}
            fill="none"
            stroke="#3b82f6"
            strokeWidth={6}
            strokeLinecap="round"
            strokeDasharray={`${(c * Math.max(v, 1)) / 100} ${c}`}
            transform="rotate(-90 28 28)"
          />
        )}
        {v != null && (
          <text x={28} y={32.5} textAnchor="middle" className="fill-white text-[13px] font-semibold tabular-nums">{v}</text>
        )}
      </svg>
      <div className="min-w-0 pt-1">
        <div className={`text-sm font-medium ${v == null ? "text-gray-400" : "text-white"}`}>{ring.label}</div>
        <div className="mt-0.5 text-xs leading-snug text-gray-500">{ring.note}</div>
      </div>
    </div>
  )
}

export function ScoreCard({ session, result }: { session: Session; result: AnalysisResult }) {
  const [who, setWho] = useState<PlayerKey>(() => defaultPlayer(session))
  const sc = useMemo(() => playerScore(session, result, who.side, who.slot), [session, result, who])
  const short = result.rallies.length < MIN_RALLIES || result.shots.length < MIN_SHOTS

  return (
    <div className={softCard}>
      <div className="flex items-center gap-2">
        <Gauge className="h-4 w-4 text-blue-300" />
        <h3 className="font-semibold text-white">Score</h3>
      </div>
      <div className="mt-3">
        <PlayerChips session={session} value={who} onChange={setWho} />
      </div>

      {sc ? (
        <>
          <div className="mt-4 flex items-end gap-3">
            <div className="text-5xl font-bold leading-none tabular-nums text-white">{sc.score}</div>
            <div className="pb-1 text-sm text-gray-500">/ 100</div>
            <span className={`mb-1 ml-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${LEVEL_STYLE[sc.level]}`}>
              {sc.level} level
            </span>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {sc.rings.map((g) => <RingDial key={g.key} ring={g} />)}
          </div>
        </>
      ) : (
        <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          <div className="text-sm font-medium text-white">Not enough play to score yet</div>
          <div className="mt-0.5 text-sm text-gray-500">
            {short
              ? `A score needs at least ${MIN_RALLIES} rallies and ${MIN_SHOTS} shots in the clip.`
              : `Too few of ${playerName(session, who)}'s shots or movements were picked up to judge. Tracking players or checking rallies in the rally sheet helps.`}
          </div>
        </div>
      )}
      <p className="mt-4 text-xs text-gray-500">
        From this video only, compared with club players. Based on hit timing, footwork and how rallies ended; shot types are not used. Levels: Starter, Social 40+, Club 55+, League 70+, Elite 85+.
      </p>
    </div>
  )
}
