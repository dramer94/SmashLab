"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Loader2, Undo2, Wind } from "lucide-react"
import { buildResult } from "@/lib/analysis/engine"
import { buildFlight } from "@/lib/analysis/flight"
import { packShuttle } from "@/lib/analysis/shuttle-path"
import { loadTrackNet, modelCached, onCameraWindows, scanShuttle, TRACKNET_BYTES, type Backend, type ScanProgress, type TrackNetModel } from "@/lib/analysis/tracknet"
import type { AnalysisResult, Session } from "@/lib/analysis/types"

type State =
  | { kind: "idle" }
  | { kind: "running"; p: ScanProgress }
  | { kind: "error"; message: string }

const card = "space-y-4 rounded-xl border border-white/10 bg-[var(--card)] p-4 sm:p-5"
const btn = "inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:text-gray-500"
/** Last measured scan speed on this device (video seconds per second), for the estimate. */
const SPEED_KEY = "smashlab.tracknet.speed"
const MB = Math.round(TRACKNET_BYTES / 1e6)

let modelPromise: Promise<TrackNetModel> | null = null

function readSpeed(): number | null {
  try { const v = Number(localStorage.getItem(SPEED_KEY)); return v > 0 ? v : null } catch { return null }
}

function duration(s: number) {
  if (s < 90) return `${Math.max(1, Math.round(s))} s`
  const m = Math.round(s / 60)
  return m < 90 ? `${m} min` : `${(s / 3600).toFixed(1)} h`
}

function Pill({ tone, children }: { tone: "green" | "amber" | "gray"; children: React.ReactNode }) {
  const c = tone === "green" ? "bg-green-500/15 text-green-200" : tone === "amber" ? "bg-amber-500/15 text-amber-200" : "bg-white/10 text-gray-300"
  const d = tone === "green" ? "bg-green-400" : tone === "amber" ? "bg-amber-400" : "bg-gray-400"
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${c}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${d}`} /> {children}
    </span>
  )
}

/**
 * Optional, slow shuttle scan (TrackNetV3 on this device). Its flight bins
 * re-group the sound-based rallies; Undo removes them again.
 */
export function ShuttleScan({ session, result, videoUrl, update }: { session: Session; result: AnalysisResult; videoUrl: string | null; update: (fn: (s: Session) => Session) => void }) {
  const [state, setState] = useState<State>({ kind: "idle" })
  const [last, setLast] = useState<{ backend: Backend; fps: number; seconds: number; points: number } | null>(null)
  const [cached, setCached] = useState(false)
  const [speed, setSpeed] = useState<number | null>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    setSpeed(readSpeed())
    modelCached().then(setCached)
  }, [])
  useEffect(() => () => abort.current?.abort(), [])

  const scanS = useMemo(() => onCameraWindows(session.range, session.offCamera).reduce((a, w) => a + w.end - w.start, 0), [session.range, session.offCamera])
  // Rallies without the scan, for the before -> after count.
  const before = useMemo(() => (session.flight ? buildResult({ ...session, flight: undefined }).rallies.length : null), [session])

  const run = async () => {
    if (!videoUrl) return
    const ac = new AbortController()
    abort.current = ac
    setLast(null)
    try {
      setState({ kind: "running", p: { stage: "model", frac: 0 } })
      // "smashlab.tracknet.backend" = "wasm" | "webgpu" forces one (testing).
      let prefer: Backend | undefined
      try { prefer = (localStorage.getItem("smashlab.tracknet.backend") as Backend | null) ?? undefined } catch { /* private mode */ }
      modelPromise ??= loadTrackNet((f) => setState((s) => (s.kind === "running" && s.p.stage === "model" ? { ...s, p: { ...s.p, frac: f } } : s)), undefined, prefer)
      let model: TrackNetModel
      try {
        model = await modelPromise
      } catch (e) {
        modelPromise = null
        throw e
      }
      setCached(true)
      if (ac.signal.aborted) return setState({ kind: "idle" })
      const r = await scanShuttle(model, videoUrl, session.range, session.offCamera, (p) => setState({ kind: "running", p }), ac.signal)
      const flight = buildFlight(r.points, r.scanned)
      console.info("[tracknet]", JSON.stringify({ backend: r.backend, fps: r.fps, modelFps: r.modelFps, seconds: r.seconds, frames: r.frames, missed: r.missed, points: r.points.length }))
      try { if (localStorage.getItem("smashlab.tracknet.debug")) console.info("[tracknet-points]", JSON.stringify(r.points)) } catch { /* private mode */ }
      try { localStorage.setItem(SPEED_KEY, String(scanS / Math.max(1, r.seconds))) } catch { /* private mode */ }
      setSpeed(scanS / Math.max(1, r.seconds))
      // Keep the moving shuttle path too (flight line + graph on the video, ~10 KB per 5 min).
      const shuttlePath = packShuttle(r.points)
      update((s) => ({ ...s, flight, shuttlePath }))
      setLast({ backend: r.backend, fps: r.fps, seconds: r.seconds, points: r.points.length })
      setState({ kind: "idle" })
    } catch (e) {
      if ((e as Error).name === "AbortError") return setState({ kind: "idle" })
      console.warn("[tracknet]", e)
      setState({ kind: "error", message: `The shuttle scan stopped: ${(e as Error).message}` })
    }
  }

  const running = state.kind === "running" ? state.p : null
  const pct = running ? Math.round((running.stage === "scan" ? running.frac : 0) * 100) : 0

  return (
    <section className={card} aria-label="Find rallies better">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold text-white">
          <Wind className="h-4 w-4 text-blue-400" /> Find rallies better (slow)
        </h3>
        {session.flight ? <Pill tone="green">Shuttle scan on</Pill> : running ? <Pill tone="amber">Scanning</Pill> : <Pill tone="gray">Optional</Pill>}
      </div>

      {session.flight && !running && (
        <div className="space-y-3">
          <div className="flex items-baseline gap-3">
            <span className="text-2xl font-semibold tabular-nums text-white">{before ?? "?"} → {result.rallies.length}</span>
            <span className="text-sm text-gray-400">rallies</span>
          </div>
          <p className="text-sm text-gray-400">
            Rallies now follow the shuttle: sounds with no shuttle flying are dropped, and hits after the shuttle stopped are trimmed. A rally split in two may still need &quot;Play went on&quot; in the sheet. Rallies you already checked are left as you set them.
          </p>
          {last && (
            <p className="flex items-center gap-1 text-xs text-gray-500">
              <Check className="h-3.5 w-3.5 text-green-400" /> Took {duration(last.seconds)} on the {last.backend === "webgpu" ? "graphics chip" : "processor"} ({last.fps} frames a second), shuttle seen in {last.points.toLocaleString()} frames.
            </p>
          )}
          <button type="button" className={btn} onClick={() => update((s) => ({ ...s, flight: undefined, shuttlePath: undefined }))}>
            <Undo2 className="h-4 w-4" /> Undo: back to sound only
          </button>
        </div>
      )}

      {!session.flight && (state.kind === "idle" || state.kind === "error") && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">
            Rallies are found from the sound of each hit, so a shout or a clap can start a fake rally. This also follows the shuttle in every frame with a shuttle-tracking model, then drops what isn&apos;t play and joins rallies that were split.
          </p>
          <ul className="space-y-1 text-sm text-gray-400">
            <li>· {cached ? "The model is already on this device." : `One-time download of about ${MB} MB.`}</li>
            <li>· {speed ? `About ${duration(scanS / speed)} for this video on this device.` : `Slow: it looks at all ${Math.round(scanS * 30).toLocaleString()} frames. The time left shows after a few seconds.`}</li>
            <li>· Runs on this device only: the video is never uploaded. You can cancel at any time.</li>
          </ul>
          <button
            type="button"
            onClick={run}
            disabled={!videoUrl}
            title={videoUrl ? "" : "Select the video first"}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:bg-blue-600/40 disabled:text-white/50"
          >
            <Wind className="h-4 w-4" /> Scan the shuttle
          </button>
          {!videoUrl && <p className="text-xs text-gray-500">Select the video first.</p>}
          {state.kind === "error" && <p className="text-sm text-amber-300">{state.message}</p>}
        </div>
      )}

      {running && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-400" />
            {running.stage === "model"
              ? cached ? "Starting the shuttle model…" : `Downloading the shuttle model (${Math.round(running.frac * MB)} of ${MB} MB)…`
              : running.stage === "background"
                ? "Learning what the empty court looks like…"
                : "Following the shuttle frame by frame…"}
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full rounded-full bg-blue-500 transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex flex-wrap justify-between gap-2 text-xs text-gray-500 tabular-nums">
            <span>{pct}%{running.fps ? ` · ${running.fps} frames a second` : ""}{running.backend ? ` · ${running.backend === "webgpu" ? "graphics chip" : "processor (slower)"}` : ""}</span>
            <span>{running.secondsLeft != null ? `about ${duration(running.secondsLeft)} left` : "measuring speed…"}</span>
          </div>
          <p className="text-xs text-gray-500">Keep this tab open and the screen on.</p>
          <button type="button" className={btn} onClick={() => abort.current?.abort()}>Cancel</button>
        </div>
      )}
    </section>
  )
}
