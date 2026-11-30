"use client"
// Optional slow "body lines" scan card (owner view): RTMPose on this device, rally
// windows only. The joints are kept in IndexedDB (pose-store.ts) and put back into
// the session on mount, since localStorage never holds them.

import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Loader2, PersonStanding, Undo2 } from "lucide-react"
import { loadPoseModel, POSE_BYTES, POSE_FPS, poseModelCached, posePlayers, poseWindows, scanPose, type Backend, type PoseModel, type PoseProgress } from "@/lib/analysis/pose"
import { deletePose, loadPose, savePose } from "@/lib/analysis/pose-store"
import type { AnalysisResult, Session } from "@/lib/analysis/types"

type State =
  | { kind: "idle" }
  | { kind: "running"; p: PoseProgress }
  | { kind: "error"; message: string }

const card = "space-y-4 rounded-xl border border-white/10 bg-[var(--card)] p-4 sm:p-5"
const btn = "inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:text-gray-500"
/** Last measured speed on this device (video seconds per second), for the estimate. */
const SPEED_KEY = "smashlab.pose.speed"
const MB = Math.round(POSE_BYTES / 1e6)

let modelPromise: Promise<PoseModel> | null = null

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

export function PoseScan({ session, result, videoUrl, update }: {
  session: Session
  result: AnalysisResult
  videoUrl: string | null
  update: (fn: (s: Session) => Session) => void
}) {
  const [state, setState] = useState<State>({ kind: "idle" })
  const [last, setLast] = useState<{ backend: Backend; fps: number; seconds: number; playerFrames: number; kept: boolean } | null>(null)
  const [cached, setCached] = useState(false)
  const [speed, setSpeed] = useState<number | null>(null)
  const [hasGpu, setHasGpu] = useState(true)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    setSpeed(readSpeed())
    setHasGpu(typeof navigator !== "undefined" && "gpu" in navigator)
    poseModelCached().then(setCached)
  }, [])
  useEffect(() => () => abort.current?.abort(), [])

  // Put a scan kept on this device back into the session (localStorage never has it).
  const id = session.id
  useEffect(() => {
    let live = true
    loadPose(id).then((pose) => { if (live && pose) update((s) => (s.id === id && !s.pose ? { ...s, pose } : s)) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const scanS = useMemo(() => poseWindows(session, result).reduce((a, w) => a + w.end - w.start, 0), [session, result])
  const players = useMemo(() => posePlayers(session).length, [session])
  const ready = session.track.length > 0 && players > 0 && scanS > 0

  const run = async () => {
    if (!videoUrl || !ready) return
    const ac = new AbortController()
    abort.current = ac
    setLast(null)
    try {
      setState({ kind: "running", p: { stage: "model", frac: 0 } })
      // "smashlab.pose.backend" = "wasm" | "webgpu" forces one (testing).
      let prefer: Backend | undefined
      try { prefer = (localStorage.getItem("smashlab.pose.backend") as Backend | null) ?? undefined } catch { /* private mode */ }
      modelPromise ??= loadPoseModel((f) => setState((s) => (s.kind === "running" && s.p.stage === "model" ? { ...s, p: { ...s.p, frac: f } } : s)), undefined, prefer)
      let model: PoseModel
      try {
        model = await modelPromise
      } catch (e) {
        modelPromise = null
        throw e
      }
      setCached(true)
      if (ac.signal.aborted) return setState({ kind: "idle" })
      const r = await scanPose(model, videoUrl, session, result, (p) => setState({ kind: "running", p }), ac.signal)
      console.info("[pose]", JSON.stringify({ backend: r.backend, fps: r.fps, seconds: r.seconds, frames: r.frames, playerFrames: r.playerFrames, bytes: JSON.stringify(r.pose).length }))
      try { localStorage.setItem(SPEED_KEY, String(scanS / Math.max(1, r.seconds))) } catch { /* private mode */ }
      setSpeed(scanS / Math.max(1, r.seconds))
      const kept = await savePose(session.id, r.pose)
      update((s) => ({ ...s, pose: r.pose }))
      setLast({ backend: r.backend, fps: r.fps, seconds: r.seconds, playerFrames: r.playerFrames, kept })
      setState({ kind: "idle" })
    } catch (e) {
      if ((e as Error).name === "AbortError") return setState({ kind: "idle" })
      console.warn("[pose]", e)
      setState({ kind: "error", message: `The body scan stopped: ${(e as Error).message}` })
    }
  }

  const undo = () => {
    void deletePose(session.id)
    setLast(null)
    update((s) => ({ ...s, pose: undefined }))
  }

  const running = state.kind === "running" ? state.p : null
  const pct = running ? Math.round((running.stage === "scan" ? running.frac : 0) * 100) : 0
  const frames = Math.round(scanS * POSE_FPS)

  return (
    <section className={card} aria-label="Body lines">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold text-white">
          <PersonStanding className="h-4 w-4 text-blue-400" /> Body lines (slow)
        </h3>
        {session.pose ? <Pill tone="green">Body lines on</Pill> : running ? <Pill tone="amber">Scanning</Pill> : <Pill tone="gray">Optional</Pill>}
      </div>

      {session.pose && !running && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">
            Each player&apos;s arms, body and legs are drawn on the video during rallies. Turn them off with &quot;Body lines&quot; under the video.
          </p>
          {last && (
            <p className="flex items-center gap-1 text-xs text-gray-500">
              <Check className="h-3.5 w-3.5 text-green-400" /> Took {duration(last.seconds)} on the {last.backend === "webgpu" ? "graphics chip" : "processor"} ({last.fps} frames a second), {last.playerFrames.toLocaleString()} player poses found.
              {!last.kept && " Not kept on this device (storage blocked): they go when you close the page."}
            </p>
          )}
          <button type="button" className={btn} onClick={undo}>
            <Undo2 className="h-4 w-4" /> Remove body lines
          </button>
        </div>
      )}

      {!session.pose && (state.kind === "idle" || state.kind === "error") && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">
            Draws each player&apos;s body (arms, body, legs) on the video during rallies, like on TV. It looks at every player {POSE_FPS} times a second with a body-tracking model.
          </p>
          <ul className="space-y-1 text-sm text-gray-400">
            <li>· {cached ? "The model is already on this device." : `One-time download of about ${MB} MB.`}</li>
            <li>· {speed ? `About ${duration(scanS / speed)} for this video on this device.` : `Slow: ${frames.toLocaleString()} frames × ${players} players. The time left shows after a few seconds.`}</li>
            {!hasGpu && <li className="text-amber-300">· No graphics chip access in this browser: it runs on the processor and is much slower.</li>}
            <li>· Runs on this device only: the video is never uploaded. You can cancel at any time.</li>
          </ul>
          <button
            type="button"
            onClick={run}
            disabled={!videoUrl || !ready}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:bg-blue-600/40 disabled:text-white/50"
          >
            <PersonStanding className="h-4 w-4" /> Scan body lines
          </button>
          {!videoUrl ? (
            <p className="text-xs text-gray-500">Select the video first.</p>
          ) : !ready ? (
            <p className="text-xs text-gray-500">Needs tracked players and at least one rally first.</p>
          ) : null}
          {state.kind === "error" && <p className="text-sm text-amber-300">{state.message}</p>}
        </div>
      )}

      {running && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-400" />
            {running.stage === "model"
              ? cached ? "Starting the body model…" : `Downloading the body model (${Math.round(running.frac * MB)} of ${MB} MB)…`
              : "Finding each player's body, frame by frame…"}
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
