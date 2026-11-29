"use client"

import { useMemo, useState } from "react"
import { Check, Play } from "lucide-react"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import type { AnalysisResult, EndingHow, Rally, RallyEnding, Session, Side } from "@/lib/analysis/types"

const card = "rounded-xl border border-white/10 bg-[var(--card)] p-4 sm:p-5"
const SIDES: Side[] = ["near", "far"]

const HOW: [EndingHow, string][] = [
  ["net", "Into the net"],
  ["out", "Out"],
  ["missed", "Not reached"],
  ["winner", "Clean winner"],
  ["serve", "Service fault"],
]

type Last = RallyEnding["lastBy"]

/** What the app thinks happened, used to pre-fill the questions. */
function appGuess(r: Rally): RallyEnding {
  const last = r.shots[r.shots.length - 1]
  const l = r.landing
  const how: EndingHow | null = l ? (l.in ? "winner" : l.nearNet ? "net" : "out") : null
  return { winner: r.winner, how, lastBy: last ? { side: last.side, playerIndex: last.playerIndex } : null }
}

const sameLast = (a: Last, b: Last) => (a == null || b == null ? a == b : a.side === b.side && a.playerIndex === b.playerIndex)

function Chip({ on, onClick, children, color }: { on: boolean; onClick: () => void; children: React.ReactNode; color?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
        on ? "border-blue-500 bg-blue-600 text-white" : "border-white/10 text-gray-200 hover:bg-white/5"
      }`}
    >
      {color && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />}
      {children}
    </button>
  )
}

function GuessPill({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-200">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" /> App&apos;s guess
    </span>
  )
}

function Question({ title, guess, help, children }: { title: string; guess: boolean; help?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-white">{title}</h4>
        <GuessPill show={guess} />
      </div>
      {help && <p className="text-xs text-gray-500">{help}</p>}
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  )
}

/**
 * Rally-end tap sheet: one rally at a time, the user confirms whether it really
 * ended, who won, how, and who hit last. Answers go to session.endings and
 * session.rallyFixes, saved with the rest of the session.
 */
export function RallySheet({
  session,
  result,
  update,
  onReplay,
}: {
  session: Session
  result: AnalysisResult
  update: (fn: (s: Session) => Session) => void
  onReplay: (t: number) => void
}) {
  const rallies = result.rallies
  const endings = useMemo(() => session.endings ?? {}, [session.endings])
  const answered = (r: Rally) => !!endings[r.id]
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [lastIndex, setLastIndex] = useState(0)

  // The rally on screen: the chosen one, or (if it was joined / dropped) the one now at its place.
  const rally = useMemo(() => {
    if (!rallies.length) return null
    const byId = currentId ? rallies.find((r) => r.id === currentId) : undefined
    if (byId) return byId
    if (currentId) return rallies[Math.min(lastIndex, rallies.length - 1)]
    return rallies.find((r) => !endings[r.id]) ?? rallies[0]
  }, [rallies, currentId, lastIndex, endings])

  const fixes = session.rallyFixes ?? {}
  const fixCount = (fixes.join?.length ?? 0) + (fixes.notRally?.length ?? 0)
  const done = rallies.filter(answered).length

  if (!rally) return null

  const go = (r: Rally | undefined) => {
    if (!r) return
    setCurrentId(r.id)
    setLastIndex(r.index)
  }
  /** Next unanswered rally after this one (wrapping), ignoring `except`. */
  const nextOpen = (from: Rally, except?: string) => {
    const n = rallies.length
    for (let k = 1; k <= n; k++) {
      const r = rallies[(from.index + k) % n]
      if (r.id !== except && !endings[r.id] && r.id !== from.id) return r
    }
    return rallies[Math.min(from.index + 1, n - 1)]
  }

  const next = rallies[rally.index + 1]
  const fmt = (t: number) => {
    const s = Math.max(0, t - session.range.start)
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`
  }

  const joinNext = () => {
    if (!next) return
    update((s) => ({ ...s, rallyFixes: { ...s.rallyFixes, join: [...(s.rallyFixes?.join ?? []), next.id] } }))
    go(rally)
  }
  const notRally = () => {
    const after = nextOpen(rally, rally.id)
    update((s) => {
      const rest = { ...(s.endings ?? {}) }
      delete rest[rally.id]
      return { ...s, endings: rest, rallyFixes: { ...s.rallyFixes, notRally: [...(s.rallyFixes?.notRally ?? []), rally.id] } }
    })
    // Index of the next rally shifts down by one once this one is dropped.
    if (after && after.id !== rally.id) { setCurrentId(after.id); setLastIndex(Math.max(0, after.index - 1)) }
  }

  return (
    <section className={card} aria-label="Check rally endings">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-white">Check rally endings</h3>
          <p className="text-xs text-gray-500">{done} of {rallies.length} checked · tap only what the app got wrong</p>
        </div>
        {fixCount > 0 && (
          <button
            type="button"
            onClick={() => { if (confirm("Undo all joined rallies and \"not a rally\" marks?")) update((s) => ({ ...s, rallyFixes: undefined })) }}
            className="text-xs text-gray-400 underline-offset-2 hover:text-gray-200 hover:underline"
          >
            Undo {fixCount} rally fix{fixCount === 1 ? "" : "es"}
          </button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap gap-1" role="list" aria-label="Rallies">
        {rallies.map((r) => (
          <button
            key={r.id}
            type="button"
            role="listitem"
            onClick={() => go(r)}
            title={`Rally ${r.index + 1}${answered(r) ? " (checked)" : ""}`}
            className={`h-7 min-w-7 rounded-md border px-1 text-xs tabular-nums ${
              answered(r) ? "border-green-500/50 bg-green-500/20 text-green-200" : "border-white/10 text-gray-400 hover:bg-white/5"
            } ${r.id === rally.id ? "ring-2 ring-blue-500 ring-offset-1 ring-offset-transparent" : ""}`}
          >
            {r.index + 1}
          </button>
        ))}
      </div>

      <RallyForm
        key={rally.id + (endings[rally.id] ? ":saved" : "")}
        session={session}
        rally={rally}
        total={rallies.length}
        time={fmt(rally.end)}
        hasNext={!!next}
        onReplay={() => onReplay(Math.max(session.range.start, rally.end - 3))}
        onJoin={joinNext}
        onNotRally={notRally}
        onSkip={() => go(nextOpen(rally))}
        onSave={(e) => {
          const after = nextOpen(rally)
          update((s) => ({ ...s, endings: { ...(s.endings ?? {}), [rally.id]: e } }))
          go(after)
        }}
      />
    </section>
  )
}

function RallyForm({
  session,
  rally,
  total,
  time,
  hasNext,
  onReplay,
  onJoin,
  onNotRally,
  onSkip,
  onSave,
}: {
  session: Session
  rally: Rally
  total: number
  time: string
  hasNext: boolean
  onReplay: () => void
  onJoin: () => void
  onNotRally: () => void
  onSkip: () => void
  onSave: (e: RallyEnding) => void
}) {
  const saved = session.endings?.[rally.id]
  const guess = useMemo(() => appGuess(rally), [rally])
  const start = saved ?? guess
  const [winner, setWinner] = useState<Side | null>(start.winner)
  const [how, setHow] = useState<EndingHow | null>(start.how)
  const [lastBy, setLastBy] = useState<Last>(start.lastBy ?? null)
  const [ended, setEnded] = useState(true)
  const players = session.settings.players
  const sideName = (side: Side) => players[side].map((p) => p.name).join(" / ")
  const showGuess = !saved

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3 py-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold text-white">Rally {rally.index + 1} of {total}</span>
          <span className="tabular-nums text-gray-400">· {time}</span>
          {saved && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-300">
              <span className="h-1.5 w-1.5 rounded-full bg-green-400" /> Checked
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onReplay}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/10 px-4 text-sm font-medium text-gray-100 hover:bg-white/5"
        >
          <Play className="h-4 w-4" /> Replay the end
        </button>
      </div>

      <Question title="Did the rally end here?" guess={false}>
        <Chip on={ended} onClick={() => setEnded(true)}>Yes, here or just before</Chip>
        {hasNext && <Chip on={false} onClick={onJoin}>Play went on</Chip>}
        <Chip on={false} onClick={onNotRally}>Not a rally</Chip>
        <Chip on={false} onClick={onSkip}>Skip</Chip>
      </Question>

      {ended && (
        <>
          <Question title="Who won the point?" guess={showGuess && winner === guess.winner}>
            {SIDES.map((s) => (
              <Chip key={s} on={winner === s} onClick={() => setWinner(s)} color={SIDE_COLORS[s]}>{sideName(s)}</Chip>
            ))}
          </Question>

          <Question title="How did it end?" guess={showGuess && how != null && how === guess.how}>
            {HOW.map(([k, label]) => (
              <Chip key={k} on={how === k} onClick={() => setHow(how === k ? null : k)}>{label}</Chip>
            ))}
          </Question>

          <Question
            title="Who hit the last shot?"
            help="The last racket to touch the shuttle; a swing that misses doesn't count."
            guess={showGuess && lastBy != null && sameLast(lastBy, guess.lastBy ?? null)}
          >
            {SIDES.flatMap((s) =>
              players[s].map((p, i) => (
                <Chip
                  key={`${s}${i}`}
                  on={sameLast(lastBy, { side: s, playerIndex: i })}
                  onClick={() => setLastBy({ side: s, playerIndex: i })}
                  color={SIDE_COLORS[s]}
                >
                  {p.name}
                </Chip>
              ))
            )}
            <Chip on={lastBy == null} onClick={() => setLastBy(null)}>Not sure</Chip>
          </Question>

          <button
            type="button"
            disabled={!winner}
            onClick={() => onSave({ winner, how, lastBy })}
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-500 disabled:bg-blue-600/40 disabled:text-white/60 sm:w-auto"
          >
            <Check className="h-4 w-4" /> Save &amp; next
          </button>
        </>
      )}
    </div>
  )
}

/**
 * Read-only list of the endings the owner checked in the tap sheet (shared
 * results page). Tapping a row replays the end of that rally.
 */
export function RallyEndingsList({ session, result, onReplay }: { session: Session; result: AnalysisResult; onReplay?: (t: number) => void }) {
  const endings = session.endings ?? {}
  const rows = result.rallies.filter((r) => endings[r.id])
  if (!rows.length) return null
  const players = session.settings.players
  const sideName = (side: Side) => players[side].map((p) => p.name).join(" / ")
  const howLabel = new Map(HOW)
  const fmt = (t: number) => {
    const s = Math.max(0, t - session.range.start)
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`
  }
  return (
    <section className={card} aria-label="Rally endings">
      <h3 className="font-semibold text-white">Rally endings</h3>
      <p className="text-xs text-gray-500">{rows.length} of {result.rallies.length} rallies checked by the player. Tap one to replay its end.</p>
      <ul className="mt-3 divide-y divide-white/5">
        {rows.map((r) => {
          const e = endings[r.id]
          const last = e.lastBy ? players[e.lastBy.side][e.lastBy.playerIndex]?.name : null
          return (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onReplay?.(Math.max(session.range.start, r.end - 3))}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-left text-sm hover:bg-white/[0.03]"
              >
                <span className="w-16 shrink-0 tabular-nums text-gray-500">#{r.index + 1} · {fmt(r.end)}</span>
                <span className="inline-flex items-center gap-1.5 text-white">
                  {e.winner && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: SIDE_COLORS[e.winner] }} />}
                  {e.winner ? `${sideName(e.winner)} won` : "Winner not set"}
                </span>
                {e.how && <span className="text-gray-400">{howLabel.get(e.how)}</span>}
                {last && <span className="text-gray-500">last hit: {last}</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
