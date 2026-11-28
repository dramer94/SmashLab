"use client"

import { useMemo, useState } from "react"
import { CheckCircle2, ChevronDown, Crosshair, GraduationCap, Handshake, PlayCircle, ShieldAlert, Swords, Target } from "lucide-react"
import { coachReport, type CoachTip } from "@/lib/analysis/coach"
import { gamePlan, partnerPlan, practicePlan, scoutClip, traits, type PlanStep, type Tactic } from "@/lib/analysis/scout"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import type { AnalysisResult, Session, Side } from "@/lib/analysis/types"

const card = "rounded-xl border border-white/10 bg-[var(--card)] p-4 sm:p-5"
type Tab = "plan" | "game" | "partner" | "opponents"

function Moments({ moments, onSeek }: { moments: { t: number; label: string }[]; onSeek?: (t: number) => void }) {
  if (!onSeek || !moments.length) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {moments.map((m) => (
        <button key={m.t} type="button" onClick={() => onSeek(m.t)} className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-0.5 text-xs text-gray-200 hover:bg-white/5">
          <PlayCircle className="h-3.5 w-3.5" /> {m.label}
        </button>
      ))}
    </div>
  )
}

function Strength({ tip, onSeek }: { tip: CoachTip; onSeek?: (t: number) => void }) {
  return (
    <li className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
      <div className="flex items-start gap-2">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-400" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-white">{tip.title}</div>
          <p className="mt-0.5 text-sm text-gray-300">{tip.evidence}</p>
          <p className="mt-1 text-sm text-gray-400">{tip.why}</p>
          <Moments moments={tip.moments} onSeek={onSeek} />
        </div>
      </div>
    </li>
  )
}

function Step({ step, n, onSeek }: { step: PlanStep; n: number; onSeek?: (t: number) => void }) {
  return (
    <li className="flex gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3 sm:p-4">
      <span className="font-mono text-xl font-bold leading-none text-amber-300">{String(n).padStart(2, "0")}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-white">{step.title}</span>
          <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-gray-400">{step.from === "clip" ? "Seen in this clip" : "Your weakest area here"}</span>
        </div>
        <p className="text-sm text-gray-300">{step.why}</p>
        {step.target && (
          <p className="flex items-start gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 font-mono text-xs text-amber-100">
            <Target className="mt-px h-3.5 w-3.5 shrink-0" /> {step.target}
          </p>
        )}
        {step.drill && (
          <p className="rounded-md bg-white/5 px-3 py-2 text-sm text-gray-200">
            <span className="mr-1 font-mono text-[11px] font-bold tracking-wider text-green-300">DRILL</span> {step.drill}
          </p>
        )}
        <p className="text-xs text-gray-500">{step.evidence}</p>
        <Moments moments={step.moments} onSeek={onSeek} />
      </div>
    </li>
  )
}

const ICON = { role: Handshake, attack: Swords, avoid: ShieldAlert, target: Crosshair } as const
const TONE = { role: "text-blue-300", attack: "text-green-300", avoid: "text-amber-300", target: "text-pink-300" } as const

function Tactics({ list }: { list: Tactic[] }) {
  return (
    <ul className="space-y-3">
      {list.map((t) => {
        const I = ICON[t.kind]
        return (
          <li key={t.title} className="flex gap-2.5">
            <I className={`mt-0.5 h-4 w-4 shrink-0 ${TONE[t.kind]}`} />
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">{t.title}</div>
              <p className="text-sm text-gray-400">{t.why}</p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** Pick any player: a practice plan, how they compare, how to play with their partner and against the other side. */
export function CoachPanel({ session, result, onSeek }: { session: Session; result: AnalysisResult; onSeek?: (t: number) => void }) {
  const doubles = session.settings.format === "doubles"
  const players = (["near", "far"] as Side[]).flatMap((side) => session.settings.players[side].map((p, slot) => ({ side, slot, name: p.name })))
  const [pick, setPick] = useState<{ side: Side; slot: number }>(session.me ?? { side: players[0].side, slot: players[0].slot })
  const [tab, setTab] = useState<Tab>("plan")
  const [showNumbers, setShowNumbers] = useState(false)

  const scout = useMemo(() => scoutClip(session, result), [session, result])
  const report = useMemo(() => coachReport(session, result, pick.side, pick.slot), [session, result, pick])
  const me = scout.id(pick)
  const other: Side = pick.side === "near" ? "far" : "near"
  const mate = doubles ? scout.id({ side: pick.side, slot: 1 - pick.slot }) : null
  const opp = scout.keys.filter((k) => k.side === other).map((k) => k.name)
  const plan = useMemo(() => practicePlan(report.improve, me, scout.profiles, scout.rated), [report, me, scout])
  const tr = useMemo(() => traits(me, scout.profiles, scout.rated), [me, scout])
  const mates = useMemo(() => (mate ? partnerPlan(me, mate, scout.profiles, scout.rated) : []), [me, mate, scout])
  const vs = useMemo(() => (opp.length === 2 ? gamePlan(opp as [string, string], scout.profiles, scout.rated) : gamePlan([opp[0], opp[0]] as [string, string], scout.profiles, scout.rated)), [opp.join("|"), scout]) // eslint-disable-line react-hooks/exhaustive-deps
  const vsTactics = opp.length === 2 ? vs.tactics : vs.tactics.filter((t, i, a) => a.findIndex((x) => x.title === t.title) === i)
  const ranked = scout.keys.length >= 3

  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "plan", label: "Plan", show: true },
    { key: "game", label: "Your game", show: ranked },
    { key: "partner", label: "Partner", show: doubles },
    { key: "opponents", label: doubles ? "Opponents" : "Opponent", show: true },
  ]

  return (
    <div className={card}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <GraduationCap className="h-5 w-5 text-blue-400" />
        <h3 className="mr-auto font-semibold text-white">Coach</h3>
        <span className="text-xs text-gray-500">Advice for</span>
        {players.map((p) => {
          const on = pick.side === p.side && pick.slot === p.slot
          return (
            <button
              key={`${p.side}${p.slot}`}
              type="button"
              onClick={() => setPick({ side: p.side, slot: p.slot })}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm ${on ? "border-blue-500 bg-blue-500/15 text-white" : "border-white/10 text-gray-400 hover:text-gray-200"}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: SIDE_COLORS[p.side] }} />
              {p.name}
            </button>
          )
        })}
      </div>

      <p className="text-base text-white">{report.summary}</p>
      {(tr.strengths.length > 0 || tr.weaknesses.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {tr.strengths.map((t) => <span key={t.key} className="rounded-full bg-green-500/10 px-2.5 py-0.5 text-xs text-green-300">● {t.label}</span>)}
          {tr.weaknesses.map((t) => <span key={t.key} className="rounded-full bg-amber-400/10 px-2.5 py-0.5 text-xs text-amber-200">● {t.label}</span>)}
        </div>
      )}

      <div role="tablist" aria-label="Coach sections" className="mt-4 flex gap-1 overflow-x-auto border-b border-white/10">
        {tabs.filter((t) => t.show).map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-blue-500 text-white" : "border-transparent text-gray-400 hover:text-gray-200"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="mt-4" role="tabpanel">
        {tab === "plan" && (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div>
              <h4 className="mb-2 text-sm font-semibold uppercase tracking-wide text-amber-300">Your practice plan</h4>
              {plan.length ? (
                <ol className="space-y-2">{plan.map((s, i) => <Step key={s.title} step={s} n={i + 1} onSeek={onSeek} />)}</ol>
              ) : (
                <p className="text-sm text-gray-500">Nothing clear to fix in this clip. Keep doing what&apos;s on the right.</p>
              )}
            </div>
            <div>
              <h4 className="mb-2 text-sm font-semibold uppercase tracking-wide text-green-400">Keep doing</h4>
              {report.strengths.length ? (
                <ul className="space-y-2">{report.strengths.map((t) => <Strength key={t.title} tip={t} onSeek={onSeek} />)}</ul>
              ) : (
                <p className="text-sm text-gray-500">No clear strength showed up in this clip yet.</p>
              )}
            </div>
          </div>
        )}

        {tab === "game" && (
          <div className="space-y-3">
            <p className="text-xs text-gray-500">Rank among the {scout.keys.length} players in this video (100 = best). The line marks the middle.</p>
            {tr.all.map((s) => (
              <div key={s.key} className="grid grid-cols-[7.5rem_minmax(0,1fr)_2.5rem] items-center gap-x-3 gap-y-0.5">
                <span className="text-sm text-gray-200">{s.label}</span>
                <span className="relative h-2.5 bg-white/5">
                  <span className={`absolute inset-y-0 left-0 ${s.score >= 60 ? "bg-green-400" : s.score <= 40 ? "bg-amber-400" : "bg-blue-400"}`} style={{ width: `${s.score}%` }} />
                  <span className="absolute -inset-y-1 left-1/2 w-px bg-gray-400" />
                </span>
                <span className="text-right font-mono text-sm tabular-nums text-white">{s.score}</span>
                <span className="col-span-3 text-xs text-gray-500">{s.detail}</span>
              </div>
            ))}
            {!tr.all.length && <p className="text-sm text-gray-500">Not enough of this player&apos;s play was tracked to compare.</p>}
          </div>
        )}

        {tab === "partner" && mate && (
          <div>
            <h4 className="mb-3 text-sm font-semibold text-white">{me} + {mate}</h4>
            {mates.length ? <Tactics list={mates} /> : <p className="text-sm text-gray-500">No clear split showed up in this clip.</p>}
          </div>
        )}

        {tab === "opponents" && (
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-white">Against {opp.join(" & ")}</h4>
            {vs.target && opp.length === 2 && (
              <div className="rounded-lg border border-pink-400/40 bg-pink-500/10 p-3">
                <Tactics list={[vs.target]} />
              </div>
            )}
            {vsTactics.length ? <Tactics list={vsTactics} /> : <p className="text-sm text-gray-500">No clear weak spot showed up in this clip: play your own game.</p>}
          </div>
        )}
      </div>

      <div className="mt-5 border-t border-white/5 pt-3">
        <button type="button" onClick={() => setShowNumbers(!showNumbers)} className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-gray-500 hover:text-gray-300" aria-expanded={showNumbers}>
          The numbers behind it <ChevronDown className={`h-4 w-4 transition-transform ${showNumbers ? "rotate-180" : ""}`} />
        </button>
        {showNumbers && (
          <>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {report.numbers.map((n) => (
                <div key={n.label} className="flex justify-between gap-3 border-b border-white/5 py-1">
                  <dt className="text-gray-400">{n.label}</dt>
                  <dd className="text-right tabular-nums text-gray-200">{n.value}</dd>
                </div>
              ))}
            </dl>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-gray-500">
              {report.caveats.map((c) => <li key={c}>{c}</li>)}
              <li>Partner and opponent advice compares only the players in this video; analyse more games for a firmer picture.</li>
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
