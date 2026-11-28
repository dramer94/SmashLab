"use client"

import { useMemo, useRef, useState } from "react"
import { AlertTriangle, Check, Loader2, ScanFace, Search, UserRound, Users, X } from "lucide-react"
import { FaceEngine } from "@/lib/analysis/faces"
import { fetchVacaRoster, fingerprintRoster, scanVideo, suggest, type SlotResult, type VacaEntry } from "@/lib/analysis/recognise"
import { SIDE_COLORS } from "@/lib/analysis/overlay"
import type { Session, Side } from "@/lib/analysis/types"

type Choice = { mode: "accept" } | { mode: "pick"; player: VacaEntry | null } | { mode: "keep" }

type State =
  | { kind: "idle" }
  | { kind: "running"; stage: string; frac: number }
  | { kind: "review"; slots: SlotResult[]; roster: VacaEntry[]; notice: string | null }
  | { kind: "error"; message: string }

const btn = "inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:text-gray-500"

let enginePromise: Promise<FaceEngine> | null = null

function slotLabel(side: Side, slot: number, doubles: boolean) {
  return `${side === "far" ? "Far" : "Near"}${doubles ? ` ${slot + 1}` : ""}`
}

/**
 * Suggests a VACA name for each tracked player from their face (matched on this
 * device against VACA profile photos). Nothing is saved until the user confirms.
 */
export function RecognisePlayers({ session, videoUrl, update }: { session: Session; videoUrl: string | null; update: (fn: (s: Session) => Session) => void }) {
  const [state, setState] = useState<State>({ kind: "idle" })
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [saved, setSaved] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const doubles = session.settings.format === "doubles"

  const emptySlots = (): SlotResult[] =>
    (["far", "near"] as Side[]).flatMap((side) =>
      session.settings.players[side].map((_, slot) => ({ side, slot, faces: 0, crop: null, confidence: null, suggestions: [] }))
    )

  const toReview = (slots: SlotResult[], roster: VacaEntry[], notice: string | null) => {
    const c: Record<string, Choice> = {}
    for (const s of slots) {
      const key = `${s.side}${s.slot}`
      c[key] = s.suggestions.length && (s.confidence === "high" || s.confidence === "medium") ? { mode: "accept" } : s.suggestions.length ? { mode: "keep" } : { mode: "pick", player: null }
    }
    setChoices(c)
    setState({ kind: "review", slots, roster, notice })
  }

  const run = async (facesToo: boolean) => {
    setSaved(false)
    const ac = new AbortController()
    abort.current = ac
    let roster: VacaEntry[]
    try {
      setState({ kind: "running", stage: "Loading the VACA player list…", frac: 0 })
      roster = await fetchVacaRoster(ac.signal)
    } catch (e) {
      if ((e as Error).name === "AbortError") return setState({ kind: "idle" })
      return setState({ kind: "error", message: "Could not load the VACA player list. Check the connection and try again." })
    }
    if (!facesToo) return toReview(emptySlots(), roster, null)
    if (!videoUrl) return toReview(emptySlots(), roster, "Select the video first to match faces. You can still pick names from the VACA list.")

    let engine: FaceEngine
    try {
      setState({ kind: "running", stage: "Loading the face model (39 MB the first time)…", frac: 0 })
      enginePromise ??= FaceEngine.load((f) => setState((s) => (s.kind === "running" ? { ...s, frac: f } : s)), undefined)
      engine = await enginePromise
      if (ac.signal.aborted) return setState({ kind: "idle" })
    } catch (e) {
      enginePromise = null
      console.warn("face model", e)
      return toReview(emptySlots(), roster, "The face model could not be loaded on this device, so there are no suggestions. Pick each player from the VACA list instead.")
    }
    try {
      setState({ kind: "running", stage: "Reading VACA profile photos…", frac: 0 })
      const people = await fingerprintRoster(engine, roster, (f) => setState((s) => (s.kind === "running" ? { ...s, frac: f } : s)), ac.signal)
      setState({ kind: "running", stage: "Looking for faces in the video (one frame a second)…", frac: 0 })
      const scan = await scanVideo(engine, session, videoUrl, (f) => setState((s) => (s.kind === "running" ? { ...s, frac: f } : s)), ac.signal)
      const slots = suggest(session, scan, people)
      if (process.env.NODE_ENV !== "production") {
        console.info("[faces]", JSON.stringify({ frames: scan.frames, photos: people.length, slots: slots.map((s) => ({ slot: `${s.side}${s.slot}`, faces: s.faces, confidence: s.confidence, top: s.suggestions.map((x) => `${x.player.name} ${x.score.toFixed(3)} ${Math.round(x.votes * 100)}%`) })) }))
      }
      const missing = slots.filter((s) => !s.suggestions.length).length
      const notice =
        people.length < 2
          ? "Too few VACA photos could be read to compare faces. Pick each player from the VACA list instead."
          : missing === slots.length
            ? "Too few clear faces were found in this video to suggest names. Pick each player from the VACA list instead."
            : missing
              ? `Too few clear faces for ${missing === 1 ? "one player" : `${missing} players`}: pick ${missing === 1 ? "them" : "those"} from the VACA list.`
              : null
      toReview(slots, roster, notice)
    } catch (e) {
      if ((e as Error).name === "AbortError") return setState({ kind: "idle" })
      console.warn("face scan", e)
      toReview(emptySlots(), roster, `Face matching stopped (${(e as Error).message}). Pick each player from the VACA list instead.`)
    }
  }

  const nameFor = (s: SlotResult, c: Choice | undefined): string | null =>
    !c || c.mode === "keep" ? null : c.mode === "accept" ? s.suggestions[0]?.player.name ?? null : c.player?.name ?? null

  const review = state.kind === "review" ? state : null
  const chosen = review ? review.slots.map((s) => nameFor(s, choices[`${s.side}${s.slot}`])) : []
  const dupes = new Set(chosen.filter((n, i) => n && chosen.indexOf(n) !== i))

  const confirm = () => {
    if (!review) return
    update((x) => {
      const players = { far: [...x.settings.players.far], near: [...x.settings.players.near] }
      review.slots.forEach((s, i) => {
        const n = chosen[i]
        if (n && players[s.side][s.slot]) players[s.side][s.slot] = { ...players[s.side][s.slot], name: n }
      })
      return { ...x, settings: { ...x.settings, players } }
    })
    setSaved(true)
    setState({ kind: "idle" })
  }

  return (
    <div className="space-y-4 rounded-xl border border-white/10 bg-[var(--card)] p-5">
      <h3 className="flex items-center gap-2 font-semibold text-white">
        <ScanFace className="h-4 w-4 text-blue-400" /> Name the players
      </h3>

      {(state.kind === "idle" || state.kind === "error") && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">
            Match each player&apos;s face with VACA profile photos. It runs on this device: the video is never uploaded. The first time downloads a 39 MB face model.
          </p>
          <button
            type="button"
            onClick={() => run(true)}
            disabled={!videoUrl}
            title={videoUrl ? "" : "Select the video first"}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:bg-blue-600/40 disabled:text-white/50"
          >
            <ScanFace className="h-4 w-4" /> Recognise players from VACA
          </button>
          <button type="button" onClick={() => run(false)} className={`${btn} w-full justify-center`}>
            <Users className="h-4 w-4" /> Pick from the VACA list instead
          </button>
          {!videoUrl && <p className="text-xs text-gray-500">Select the video first to match faces.</p>}
          {state.kind === "error" && <p className="text-sm text-amber-300">{state.message}</p>}
          {saved && <p className="flex items-center gap-1 text-sm text-green-300"><Check className="h-4 w-4" /> Names saved.</p>}
        </div>
      )}

      {state.kind === "running" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-400" /> {state.stage}
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(state.frac * 100)}>
            <div className="h-full rounded-full bg-blue-500 transition-[width]" style={{ width: `${Math.round(state.frac * 100)}%` }} />
          </div>
          <p className="text-xs text-gray-500">Keep this tab open. A 5-minute clip takes a few minutes.</p>
          <button type="button" className={btn} onClick={() => abort.current?.abort()}>Cancel</button>
        </div>
      )}

      {review && (
        <div className="space-y-4">
          {review.notice && (
            <div className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {review.notice}
            </div>
          )}
          {review.slots.map((s) => {
            const key = `${s.side}${s.slot}`
            return (
              <SlotCard
                key={key}
                slot={s}
                label={slotLabel(s.side, s.slot, doubles)}
                current={session.settings.players[s.side][s.slot]?.name ?? ""}
                color={session.playerColors?.[s.side]?.[s.slot] ?? null}
                roster={review.roster}
                choice={choices[key]}
                onChoice={(c) => setChoices((x) => ({ ...x, [key]: c }))}
              />
            )
          })}
          {dupes.size > 0 && (
            <p className="flex gap-2 text-sm text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {[...dupes].join(", ")} is chosen for more than one player.
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={confirm} className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500">
              <Check className="h-4 w-4" /> Save names
            </button>
            <button type="button" className={btn} onClick={() => setState({ kind: "idle" })}>Cancel</button>
          </div>
          <p className="text-xs text-gray-500">Nothing changes until you press Save names. Suggestions can be wrong: check each one against the picture.</p>
        </div>
      )}
    </div>
  )
}

const CONF_STYLE: Record<string, string> = {
  high: "border-green-500/40 bg-green-500/15 text-green-300",
  medium: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  low: "border-white/15 bg-white/5 text-gray-400",
}

function Avatar({ player, size = 40 }: { player: VacaEntry | null; size?: number }) {
  return player?.photo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={player.photo} alt="" width={size} height={size} loading="lazy" className="shrink-0 rounded-full border border-white/10 object-cover" style={{ width: size, height: size }} />
  ) : (
    <span className="flex shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-gray-500" style={{ width: size, height: size }}>
      <UserRound className="h-1/2 w-1/2" />
    </span>
  )
}

function SlotCard({
  slot,
  label,
  current,
  color,
  roster,
  choice,
  onChoice,
}: {
  slot: SlotResult
  label: string
  current: string
  color: string | null
  roster: VacaEntry[]
  choice: Choice | undefined
  onChoice: (c: Choice) => void
}) {
  const top = slot.suggestions[0]
  const mode = choice?.mode
  const option = (on: boolean) => `rounded-md border px-2.5 py-1 text-sm ${on ? "border-blue-500 bg-blue-500/15 text-white" : "border-white/10 text-gray-400 hover:text-gray-200"}`
  return (
    <div className="rounded-lg border border-white/10 bg-[var(--background)]/40 p-3">
      <div className="flex gap-3">
        {slot.crop ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={slot.crop} alt={`${label} player in the video`} className="h-24 w-auto max-w-[72px] shrink-0 rounded-md border border-white/10 object-cover" />
        ) : (
          <span className="flex h-24 w-14 shrink-0 items-center justify-center rounded-md border border-white/10 text-gray-600"><UserRound className="h-6 w-6" /></span>
        )}
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <span className="h-2 w-2 rounded-full" style={{ background: SIDE_COLORS[slot.side] }} />
            {label}
            {color && <span className="h-3.5 w-3.5 rounded border border-white/20" style={{ background: color }} title="Shirt colour" />}
            <span className="truncate text-gray-500">· now &ldquo;{current}&rdquo;</span>
          </div>
          {top ? (
            <>
              <div className="flex items-center gap-2">
                <Avatar player={top.player} />
                <div className="min-w-0">
                  <div className="truncate font-medium text-white">{top.player.name}</div>
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${CONF_STYLE[slot.confidence ?? "low"]}`}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current" /> {slot.confidence} confidence
                  </span>
                </div>
              </div>
              <div className="text-xs text-gray-500">
                {slot.suggestions.slice(1).length > 0 && <>Next: {slot.suggestions.slice(1).map((x) => x.player.name).join(", ")} · </>}
                {slot.faces} faces seen
              </div>
            </>
          ) : (
            <div className="text-sm text-gray-500">{slot.faces ? `Only ${slot.faces} clear faces: no suggestion.` : "No suggestion."}</div>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {top && (
          <button type="button" className={option(mode === "accept")} onClick={() => onChoice({ mode: "accept" })}>
            Use {top.player.name}
          </button>
        )}
        <button type="button" className={option(mode === "pick")} onClick={() => onChoice({ mode: "pick", player: choice?.mode === "pick" ? choice.player : null })}>
          {choice?.mode === "pick" && choice.player ? `Picked ${choice.player.name}` : "Pick another"}
        </button>
        <button type="button" className={option(mode === "keep")} onClick={() => onChoice({ mode: "keep" })}>
          Keep &ldquo;{current}&rdquo;
        </button>
      </div>
      {choice?.mode === "pick" && (
        <RosterPicker roster={roster} selected={choice.player} onPick={(p) => onChoice({ mode: "pick", player: p })} />
      )}
    </div>
  )
}

function RosterPicker({ roster, selected, onPick }: { roster: VacaEntry[]; selected: VacaEntry | null; onPick: (p: VacaEntry) => void }) {
  const [q, setQ] = useState("")
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? roster.filter((p) => p.name.toLowerCase().includes(s)) : roster
  }, [q, roster])
  return (
    <div className="mt-2 space-y-2">
      <label className="relative block">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search VACA players"
          aria-label="Search VACA players"
          className="w-full rounded-md border border-white/10 bg-[var(--background)] py-1.5 pl-8 pr-8 text-sm text-white focus:border-blue-500 focus:outline-none"
        />
        {q && (
          <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300">
            <X className="h-4 w-4" />
          </button>
        )}
      </label>
      <div className="grid max-h-60 grid-cols-2 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-3 lg:grid-cols-2">
        {list.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onPick(p)}
            className={`flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm ${selected?.id === p.id ? "border-blue-500 bg-blue-500/15 text-white" : "border-white/10 text-gray-300 hover:bg-white/5"}`}
          >
            <Avatar player={p} size={28} />
            <span className="min-w-0 break-words">{p.name}</span>
          </button>
        ))}
        {!list.length && <p className="col-span-full text-sm text-gray-500">No VACA player matches &ldquo;{q}&rdquo;.</p>}
      </div>
    </div>
  )
}
