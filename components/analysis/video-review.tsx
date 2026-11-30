"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, Download, Film, Pause, Play, Plus, Smartphone, Trash2, Tv } from "lucide-react"
import { buildOverlayModel, drawOverlay, REPLAY_AFTER, REPLAY_BEFORE, REPLAY_RATE, SIDE_COLORS, type OverlayOptions } from "@/lib/analysis/overlay"
import { SHOT_LABELS } from "@/lib/analysis/engine"
import { fmtKmh, roundKmh } from "@/lib/analysis/speed"
import { verticalFrame, type HudFrame, type Rect } from "@/lib/analysis/telemetry"
import { SHOT_TYPES, type AnalysisResult, type Rally, type Session, type Shot, type ShotEdit, type Side } from "@/lib/analysis/types"
import { drawEndCard, END_CARD_S, focusView, playCrowd, playHit, replayIds, type Brand, type Effects } from "@/lib/analysis/effects"

/** One shared audio context for sound effects (created on first use, after a click). */
let audioCtx: AudioContext | null = null
function getAudio(): AudioContext | null {
  if (typeof window === "undefined") return null
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AC) return null
  if (!audioCtx) audioCtx = new AC()
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {})
  return audioCtx
}

/** "Download for social": a short clip in a phone-ready shape, always with the telemetry HUD. */
type SocialFormat = "16x9" | "9x16"
interface SocialJob { from: number; to: number; format: SocialFormat; name: string; /** 9:16 only: crop in on the players instead of the full frame. */ zoom?: boolean }
/** Longest social clip, seconds. */
const SOCIAL_MAX_S = 60
/** Output sizes: 1080p landscape, or 1080×1920 for Reels / TikTok / Shorts. */
const SOCIAL_SIZE: Record<SocialFormat, [number, number]> = { "16x9": [1920, 1080], "9x16": [1080, 1920] }

/** Recorder formats, best first: H.264 MP4 (Safari / iOS, Chrome 126+; the High-profile level-4 string first so 1080p is allowed), else WebM. */
const RECORD_TYPES = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
]

function ymd(ms: number) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

function fmt(t: number) {
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return `${m}:${s.toFixed(1).padStart(4, "0")}`
}

export function VideoReview({
  session,
  result,
  videoUrl,
  selectedId,
  onSelect,
  onEditShot,
  onAddShot,
  seekRequest,
  effects,
  brand,
  readOnly = false,
}: {
  session: Session
  result: AnalysisResult
  effects: Effects
  brand: Brand
  videoUrl: string | null
  selectedId: string | null
  onSelect: (id: string | null) => void
  onEditShot: (id: string, edit: ShotEdit) => void
  onAddShot: (t: number) => void
  seekRequest: { t: number; n: number; play?: boolean } | null
  /** Shared results page: watch only, no shot editing or export. */
  readOnly?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [t, setT] = useState(session.range.start)
  const tRef = useRef(t)
  tRef.current = t
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const [opts, setOpts] = useState<OverlayOptions>({ courtLines: false, miniMap: true, labels: true, shuttle: true, flightGraph: true, zones: true, pose: true })
  const [exporting, setExporting] = useState<number | null>(null)
  const [exportUrl, setExportUrl] = useState<{ url: string; ext: string; name: string } | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const exportStop = useRef<(() => void) | null>(null)
  /** Shot being previewed in slow motion in the player, if any. */
  const previewRef = useRef<Shot | null>(null)
  const [previewing, setPreviewing] = useState(false)

  const model = useMemo(() => buildOverlayModel(session, result), [session, result])
  const replays = useMemo(() => replayIds(result, session, effects), [result, session, effects])
  const [logo, setLogo] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    if (!brand.logo) { setLogo(null); return }
    const img = new Image()
    img.onload = () => setLogo(img)
    img.src = brand.logo
  }, [brand.logo])
  const brandDraw = useMemo(() => ({ text: brand.text, logo }), [brand.text, logo])
  /** End-card preview start time (performance.now), if showing. */
  const endPreviewRef = useRef<number | null>(null)
  const [endPreview, setEndPreview] = useState(false)
  const lastSoundT = useRef<number | null>(null)
  const { start, end } = session.range
  const span = Math.max(0.001, end - start)
  const vw = session.video.width || 1280
  const vh = session.video.height || 720
  const cw = Math.min(1280, vw)
  const ch = Math.round((cw * vh) / vw)

  const draw = useCallback(() => {
    const c = canvasRef.current
    const v = videoRef.current
    if (!c) return
    const ctx = c.getContext("2d")!
    ctx.clearRect(0, 0, c.width, c.height)
    const time = v ? v.currentTime : tRef.current
    // Focus mode: zoom the <video> itself with CSS; the overlay follows the same window.
    const view = focusView(session, effects, model.courtToImage, time, c.width, c.height)
    if (v) {
      if (view) {
        const z = c.width / view.sw
        v.style.transformOrigin = "0 0"
        v.style.transform = `scale(${z}) translate(${(-view.sx / c.width) * 100}%, ${(-view.sy / c.height) * 100}%)`
      } else v.style.transform = ""
    }
    drawOverlay(ctx, c.width, c.height, time, model, opts, { replay: previewRef.current, effects, brand: brandDraw, view })
    if (endPreviewRef.current != null) {
      const k = (performance.now() - endPreviewRef.current) / 1000 / END_CARD_S
      if (k >= 1) {
        endPreviewRef.current = null
        setEndPreview(false)
      } else drawEndCard(ctx, c.width, c.height, k, result, session, effects, brandDraw)
    }
  }, [model, opts, session, effects, brandDraw, result])

  // Redraw loop while playing; single redraw otherwise.
  useEffect(() => {
    let raf = 0
    const loop = () => {
      const v = videoRef.current
      if (v) {
        const pv = previewRef.current
        if (pv && v.currentTime >= Math.min(end, pv.t + REPLAY_AFTER)) {
          v.pause()
          v.playbackRate = rate
          previewRef.current = null
          setPreviewing(false)
        }
        if (v.currentTime >= end && !v.paused) { v.pause(); v.currentTime = end }
        // Sound effects while watching (the recording mixes its own).
        if (playing && exportStop.current == null && (effects.hitSound || effects.crowdSound)) {
          const prev = lastSoundT.current
          const now = v.currentTime
          if (prev != null && now > prev && now - prev < 0.5) {
            const ac = getAudio()
            if (ac) {
              if (effects.hitSound) for (const s of result.shots) if (s.t > prev && s.t <= now) playHit(ac, ac.destination, s.type === "smash" ? 1.4 : 1)
              if (effects.crowdSound) for (const r of result.rallies) if (r.end + 0.3 > prev && r.end + 0.3 <= now) playCrowd(ac, ac.destination, Math.min(1.4, 0.6 + r.shots.length / 12))
            }
          }
          lastSoundT.current = now
        } else lastSoundT.current = v.currentTime
        tRef.current = v.currentTime
        setT(v.currentTime)
      }
      draw()
      if (playing || endPreview) raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [playing, draw, end, rate, endPreview, effects, result])

  const seek = useCallback((time: number) => {
    const clamped = Math.max(start, Math.min(end, time))
    const v = videoRef.current
    if (v) v.currentTime = clamped
    setT(clamped)
  }, [start, end])

  useEffect(() => {
    if (!seekRequest) return
    seek(seekRequest.t)
    if (seekRequest.play) videoRef.current?.play().catch(() => {})
  }, [seekRequest, seek])

  const previewReplay = useCallback((shot: Shot) => {
    const v = videoRef.current
    if (!v) return
    v.pause()
    previewRef.current = shot
    setPreviewing(true)
    const from = Math.max(start, shot.t - REPLAY_BEFORE)
    v.addEventListener("seeked", () => {
      v.playbackRate = REPLAY_RATE
      v.play().catch(() => {})
    }, { once: true })
    v.currentTime = from
    setT(from)
  }, [start])

  const toggle = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (previewRef.current) {
      previewRef.current = null
      setPreviewing(false)
      v.playbackRate = rate
    }
    if (v.paused) {
      if (v.currentTime >= end - 0.05) v.currentTime = start
      v.play().catch(() => {})
    } else v.pause()
  }, [start, end, rate])

  const shots = result.shots
  const selIdx = shots.findIndex((s) => s.id === selectedId)
  const selected = selIdx >= 0 ? shots[selIdx] : null

  const jump = useCallback((dir: 1 | -1) => {
    let idx: number
    if (selIdx >= 0) idx = selIdx + dir
    else idx = dir > 0 ? shots.findIndex((s) => s.t > t + 0.01) : (() => { let k = -1; shots.forEach((s, i) => { if (s.t < t - 0.01) k = i }); return k })()
    const s = shots[idx]
    if (!s) return
    onSelect(s.id)
    videoRef.current?.pause()
    seek(s.t - 0.6)
  }, [selIdx, shots, t, onSelect, seek])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) return
      if (e.key === " ") { e.preventDefault(); toggle() }
      else if (e.key === "ArrowRight" && e.shiftKey) { e.preventDefault(); jump(1) }
      else if (e.key === "ArrowLeft" && e.shiftKey) { e.preventDefault(); jump(-1) }
      else if (readOnly) return
      else if (e.key === "a" || e.key === "A") onAddShot(Math.round((videoRef.current?.currentTime ?? t) * 1000) / 1000)
      else if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); onEditShot(selected.id, { deleted: true }); onSelect(null) }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [toggle, jump, onAddShot, onEditShot, onSelect, selected, t, readOnly])

  /** Records the overlay video: the whole clip (job = null) or a short social clip. */
  const startExport = async (job: SocialJob | null = null) => {
    const v = videoRef.current
    if (!v || typeof MediaRecorder === "undefined") {
      setExportError("This browser cannot record video. Try Chrome or Edge on a computer.")
      return
    }
    setExportError(null)
    if (exportUrl) URL.revokeObjectURL(exportUrl.url)
    setExportUrl(null)
    const [OW, OH] = job ? SOCIAL_SIZE[job.format] : [cw, ch]
    const fxRec: Effects = job ? { ...effects, theme: "telemetry", focus: null } : effects
    const canvas = document.createElement("canvas")
    canvas.width = OW
    canvas.height = OH
    const ctx = canvas.getContext("2d")!
    const stream = canvas.captureStream(30)
    // Audio: the clip's own sound plus synthesised effects, mixed in Web Audio.
    const ac = getAudio()
    let mixOut: AudioNode | null = null
    if (ac) {
      const dest = ac.createMediaStreamDestination()
      try {
        const vStream = v as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream }
        const src = vStream.captureStream?.() ?? vStream.mozCaptureStream?.()
        const tracks = src?.getAudioTracks() ?? []
        if (tracks.length) ac.createMediaStreamSource(new MediaStream(tracks)).connect(dest)
      } catch { /* no clip audio: effects only */ }
      // Effects go to the recording and to the speakers.
      const fxBus = ac.createGain()
      fxBus.connect(dest)
      fxBus.connect(ac.destination)
      mixOut = fxBus
      dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr))
    }
    const mime = RECORD_TYPES.find((m) => MediaRecorder.isTypeSupported(m)) ?? ""
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: job ? 8_000_000 : 6_000_000 } : undefined)
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)

    // The recording plan: the clip in order, with slow-motion replays of the
    // chosen shots inserted just after each rally ends.
    type Seg = { from: number; to: number; rate: number; replay: Shot | null }
    const plan: Seg[] = job ? [{ from: job.from, to: job.to, rate: 1, replay: null }] : []
    let cursor = job ? end : start
    for (const r of job ? [] : result.rallies) {
      const reps = r.shots.filter((x) => replays.ids.has(x.id))
      const at = Math.min(end, r.end + 0.8)
      if (!reps.length || at <= cursor) continue
      plan.push({ from: cursor, to: at, rate: 1, replay: null })
      for (const x of reps) {
        plan.push({ from: Math.max(start, x.t - REPLAY_BEFORE), to: Math.min(end, x.t + REPLAY_AFTER), rate: REPLAY_RATE, replay: x })
      }
      cursor = at
    }
    if (cursor < end) plan.push({ from: cursor, to: end, rate: 1, replay: null })
    const endS = effects.endCard && !job ? END_CARD_S : 0
    const totalS = plan.reduce((a, g) => a + (g.to - g.from) / g.rate, 0) + endS
    let doneS = 0

    let raf = 0
    let stopped = false
    let wake: (() => void) | null = null
    const finish = () => {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(raf)
      v.pause()
      wake?.()
    }
    rec.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop())
      const type = rec.mimeType || "video/webm"
      const blob = new Blob(chunks, { type })
      const ext = type.includes("mp4") ? "mp4" : "webm"
      setExportUrl({ url: URL.createObjectURL(blob), ext, name: `${job ? job.name : `${session.video.name.replace(/\.[^.]+$/, "")}-smashlab`}.${ext}` })
      setExporting(null)
      exportStop.current = null
    }
    exportStop.current = finish
    const seekTo = (time: number) =>
      new Promise<void>((r) => {
        v.addEventListener("seeked", () => r(), { once: true })
        v.currentTime = time
      })
    const kx = vw / cw
    const ky = vh / ch
    // Social clips: the picture is fitted (16:9) or a moving crop on the players (9:16, over a
    // blurred, darkened copy of the same frame); the HUD uses the matching telemetry layout.
    const tiny = document.createElement("canvas")
    tiny.width = 48
    tiny.height = 27
    const aspect = vw / vh
    const paintSocial = (fmtS: SocialFormat) => {
      const time = v.currentTime
      let frame: Rect
      let hud: HudFrame
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, OW, OH)
      if (fmtS === "16x9") {
        const fw = Math.min(OW, OH * aspect), fh = fw / aspect
        frame = { x: (OW - fw) / 2, y: (OH - fh) / 2, w: fw, h: fh }
        hud = { layout: "full", frame, unit: (OW / 960) * effects.size }
      } else {
        frame = verticalFrame(model, time, OW, OH, aspect, !!job?.zoom)
        const cx = (OW / 2 - frame.x) / frame.w
        const bw = OH * aspect
        tiny.getContext("2d")!.drawImage(v, 0, 0, tiny.width, tiny.height)
        ctx.imageSmoothingEnabled = true
        ctx.drawImage(tiny, Math.max(OW - bw, Math.min(0, OW / 2 - cx * bw)), 0, bw, OH)
        ctx.fillStyle = "rgba(4,6,13,0.6)"
        ctx.fillRect(0, 0, OW, OH)
        // Tags and rings follow the picture's size (a bit larger than 1:1 so they read on a phone).
        hud = { layout: "vertical", frame, unit: (OW / 480) * effects.size, worldUnit: (frame.w / 960) * (job?.zoom ? 1 : 1.5) * effects.size }
      }
      ctx.drawImage(v, frame.x, frame.y, frame.w, frame.h)
      drawOverlay(ctx, OW, OH, time, model, opts, { effects: fxRec, brand: brandDraw, hud })
    }
    const paint = (replay: Shot | null) => {
      if (job) return paintSocial(job.format)
      const view = focusView(session, effects, model.courtToImage, v.currentTime, cw, ch)
      if (view) ctx.drawImage(v, view.sx * kx, view.sy * ky, view.sw * kx, view.sh * ky, 0, 0, cw, ch)
      else ctx.drawImage(v, 0, 0, cw, ch)
      drawOverlay(ctx, cw, ch, v.currentTime, model, opts, { replay, effects, brand: brandDraw, view })
    }
    const sounds = (from: number, to: number, slow: boolean) => {
      if (!ac || !mixOut || to <= from) return
      if (effects.hitSound) for (const s of result.shots) if (s.t > from && s.t <= to) playHit(ac, mixOut, s.type === "smash" ? 1.4 : 1)
      if (effects.crowdSound && !slow) for (const r of result.rallies) if (r.end + 0.3 > from && r.end + 0.3 <= to) playCrowd(ac, mixOut, Math.min(1.4, 0.6 + r.shots.length / 12))
    }
    const playSeg = (g: Seg) =>
      new Promise<void>((resolve) => {
        wake = resolve
        v.playbackRate = g.rate
        let prevT = v.currentTime
        const frame = () => {
          if (stopped) return resolve()
          paint(g.replay)
          sounds(prevT, v.currentTime, g.rate < 1)
          prevT = v.currentTime
          setExporting(Math.min(1, (doneS + Math.max(0, v.currentTime - g.from) / g.rate) / (totalS || 1)))
          if (v.currentTime >= g.to || v.ended) {
            v.pause()
            return resolve()
          }
          raf = requestAnimationFrame(frame)
        }
        v.play().then(() => { raf = requestAnimationFrame(frame) }).catch(() => { finish(); resolve() })
      })

    v.pause()
    await seekTo(plan[0]?.from ?? start)
    paint(null)
    setExporting(0)
    rec.start(1000)
    for (const g of plan) {
      if (stopped) break
      if (Math.abs(v.currentTime - g.from) > 0.05) {
        // Pause the recorder while jumping so the jump itself is not filmed.
        if (rec.state === "recording") rec.pause()
        await seekTo(g.from)
        paint(g.replay)
        if (rec.state === "paused") rec.resume()
      }
      await playSeg(g)
      doneS += (g.to - g.from) / g.rate
    }
    // Closing card over the last frame.
    if (!stopped && endS) {
      const lastFrame = document.createElement("canvas")
      lastFrame.width = cw
      lastFrame.height = ch
      lastFrame.getContext("2d")!.drawImage(canvas, 0, 0)
      if (ac && mixOut && effects.crowdSound) playCrowd(ac, mixOut, 1.2)
      await new Promise<void>((resolve) => {
        wake = resolve
        const t0 = performance.now()
        const frame = () => {
          if (stopped) return resolve()
          const k = (performance.now() - t0) / 1000 / endS
          ctx.drawImage(lastFrame, 0, 0)
          drawEndCard(ctx, cw, ch, Math.min(1, k), result, session, effects, brandDraw)
          setExporting(Math.min(1, (doneS + k * endS) / (totalS || 1)))
          if (k >= 1) return resolve()
          raf = requestAnimationFrame(frame)
        }
        raf = requestAnimationFrame(frame)
      })
    }
    stopped = true
    v.playbackRate = rate
    if (rec.state !== "inactive") rec.stop()
  }

  // ---- Download for social: which part, default the selected (or current) rally ±1 s ----
  const [socialPick, setSocialPick] = useState<string | null>(null)
  const [custom, setCustom] = useState({ from: "", to: "" })
  const [socialZoom, setSocialZoom] = useState(false)
  const autoRally: Rally | null = selected
    ? result.rallies[selected.rallyIndex] ?? null
    : result.rallies.find((r) => t <= r.end + 1) ?? result.rallies[result.rallies.length - 1] ?? null
  const pick = socialPick ?? (autoRally ? String(autoRally.index) : "custom")
  const pickRally = pick === "custom" ? null : result.rallies[Number(pick)] ?? null
  const parseT = (x: string) => {
    const m = x.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/)
    return m ? start + Number(m[1] ?? 0) * 60 + Number(m[2]) : NaN
  }
  const social = (() => {
    const a = pickRally ? pickRally.start - 1 : parseT(custom.from)
    const b = pickRally ? pickRally.end + 1 : parseT(custom.to)
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null
    const from = Math.max(start, a)
    const to = Math.min(end, b, from + SOCIAL_MAX_S)
    return to - from >= 1 ? { from, to } : null
  })()
  const exportSocial = (format: SocialFormat) => {
    if (!social) return
    const day = ymd(session.video.lastModified || session.createdAt || Date.now())
    const part = pickRally ? `rally${pickRally.index + 1}` : `${Math.floor(social.from - start)}s`
    const zoom = format === "9x16" && socialZoom
    void startExport({ ...social, format, zoom, name: `smashlab-${day}-${part}-${format}${zoom ? "-zoom" : ""}` })
  }

  const replayCount = replays.ids.size
  const previewEndCard = () => {
    videoRef.current?.pause()
    endPreviewRef.current = performance.now()
    setEndPreview(true)
  }

  const editBtn = "rounded-md border border-white/10 px-2.5 py-1.5 text-sm text-gray-200 hover:bg-white/5"

  return (
    <div className="space-y-3">
      <div className="relative w-full overflow-hidden rounded-xl border border-white/10 bg-black" style={{ aspectRatio: `${vw} / ${vh}` }}>
        {videoUrl ? (
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            preload="auto"
            className="absolute inset-0 h-full w-full"
            onPlay={() => setPlaying(true)}
            onPause={() => { setPlaying(false); setT(videoRef.current?.currentTime ?? t) }}
            onSeeked={() => { setT(videoRef.current?.currentTime ?? t); draw() }}
            onLoadedMetadata={(e) => { e.currentTarget.currentTime = t; e.currentTarget.playbackRate = rate }}
            onClick={toggle}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-gray-400">
            {readOnly ? "Pick the video file to watch it with the overlay." : "Select the original video again (top of the page) to watch it with the overlay. The stats below work without it."}
          </div>
        )}
        <canvas ref={canvasRef} width={cw} height={ch} className="pointer-events-none absolute inset-0 h-full w-full" />
        {exporting != null && (
          <div className="absolute inset-x-0 bottom-0 bg-black/70 px-4 py-2 text-sm text-white">
            Recording overlay video… {Math.round(exporting * 100)}%
            <button type="button" className="ml-3 underline" onClick={() => exportStop.current?.()}>Stop</button>
          </div>
        )}
      </div>

      {/* Transport */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={toggle} disabled={!videoUrl} className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40" aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <button type="button" onClick={() => jump(-1)} className={editBtn} aria-label="Previous shot" title="Previous shot (Shift+←)"><ChevronLeft className="h-4 w-4" /></button>
        <button type="button" onClick={() => jump(1)} className={editBtn} aria-label="Next shot" title="Next shot (Shift+→)"><ChevronRight className="h-4 w-4" /></button>
        <span className="tabular-nums text-sm text-gray-300">{fmt(t - start)} / {fmt(span)}</span>
        <select
          value={rate}
          onChange={(e) => { const r = Number(e.target.value); setRate(r); if (videoRef.current) videoRef.current.playbackRate = r }}
          className="rounded-md border border-white/10 bg-[var(--card)] px-2 py-1.5 text-sm text-gray-200"
          aria-label="Playback speed"
        >
          {[0.25, 0.5, 1, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
        {!readOnly && (
          <button type="button" onClick={() => onAddShot(Math.round(t * 1000) / 1000)} className={`${editBtn} inline-flex items-center gap-1`} title="Add a shot at the playhead (A)">
            <Plus className="h-4 w-4" /> Add shot here
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3 text-sm text-gray-400">
          {([
            ["shuttle", "Shuttle trail"],
            ["courtLines", "Court lines"],
            ["labels", "Names"],
            ["miniMap", "Mini map"],
            // Telemetry-look extras, offered only when there is something to draw.
            ...(effects.theme === "telemetry" && model.shuttleDense ? [["flightGraph", "Flight graph"] as const] : []),
            ...(effects.theme === "telemetry" && model.zones.length ? [["zones", "Zones"] as const] : []),
            ...(effects.theme === "telemetry" && session.pose ? [["pose", "Body lines"] as const] : []),
          ] as const).map(([k, label]) => (
            <label key={k} className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={opts[k] !== false} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} className="accent-blue-500" />
              {label}
            </label>
          ))}
        </div>
      </div>

      {/* Timeline */}
      <div
        className="relative h-14 cursor-pointer rounded-lg border border-white/10 bg-[var(--card)]"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          seek(start + ((e.clientX - r.left) / r.width) * span)
          onSelect(null)
        }}
        role="slider"
        aria-label="Timeline"
        aria-valuemin={0}
        aria-valuemax={span}
        aria-valuenow={t - start}
      >
        {result.rallies.map((r) => (
          <div
            key={r.id}
            className="absolute top-1 bottom-1 rounded bg-white/[0.06]"
            style={{ left: `${((r.start - start) / span) * 100}%`, width: `max(4px, ${((r.end - r.start) / span) * 100}%)` }}
            title={`Rally ${r.index + 1}`}
          />
        ))}
        {(session.offCamera ?? []).map((c) => (
          <div
            key={c.start}
            className="absolute top-0 bottom-0"
            style={{
              left: `${((c.start - start) / span) * 100}%`,
              width: `${((c.end - c.start) / span) * 100}%`,
              background: "repeating-linear-gradient(135deg, rgba(255,255,255,0.08) 0 3px, transparent 3px 7px)",
            }}
            title="Other camera angle (skipped)"
          />
        ))}
        {shots.map((s) => (
          <button
            key={s.id}
            type="button"
            title={`${fmt(s.t - start)} · ${SHOT_LABELS[s.type]} · ${s.side}`}
            aria-label={`Shot at ${fmt(s.t - start)}, ${SHOT_LABELS[s.type]}`}
            onPointerDown={(e) => { e.stopPropagation(); onSelect(s.id); videoRef.current?.pause(); seek(s.t - 0.6) }}
            className="absolute -translate-x-1/2 rounded-full"
            style={{
              left: `${((s.t - start) / span) * 100}%`,
              top: s.side === "far" ? 8 : 30,
              width: s.id === selectedId ? 16 : 11,
              height: s.id === selectedId ? 16 : 11,
              marginTop: s.id === selectedId ? -2 : 0,
              background: s.manual ? "transparent" : SIDE_COLORS[s.side],
              border: `2px ${replays.ids.has(s.id) && !s.replay ? "dashed" : "solid"} ${s.id === selectedId ? "#fff" : replays.ids.has(s.id) ? "#ef4444" : s.manual ? SIDE_COLORS[s.side] : "#111827"}`,
            }}
          />
        ))}
        <div className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white" style={{ left: `${((t - start) / span) * 100}%` }} />
        <span className="pointer-events-none absolute left-1.5 top-0.5 text-[10px] uppercase tracking-wide text-gray-500">far</span>
        <span className="pointer-events-none absolute left-1.5 bottom-0.5 text-[10px] uppercase tracking-wide text-gray-500">near</span>
      </div>

      {/* Selected shot editor */}
      {selected && readOnly ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-[var(--card)] p-3 text-sm">
          <span className="font-semibold text-white">Rally {selected.rallyIndex + 1}, shot {selected.indexInRally + 1}</span>
          <span className="text-gray-400">at {fmt(selected.t - start)} · {SHOT_LABELS[selected.type]} by {session.settings.players[selected.side].map((p) => p.name).join(" / ")}</span>
          {selected.speedKmh != null && <span className="text-gray-400">· {fmtKmh(selected.speedKmh)}{roundKmh(selected.speedKmh) != null ? " (estimate)" : " (not measurable)"}</span>}
        </div>
      ) : selected ? (
        <div className="rounded-lg border border-white/10 bg-[var(--card)] p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-white">Rally {selected.rallyIndex + 1}, shot {selected.indexInRally + 1}</span>
            <span className="text-gray-400">at {fmt(selected.t - start)}</span>
            {selected.speedKmh != null && <span className="text-gray-400">· {fmtKmh(selected.speedKmh)}{roundKmh(selected.speedKmh) != null ? " (estimate)" : " (not measurable)"}</span>}
            {selected.manual && <span className="rounded bg-white/10 px-1.5 text-xs text-gray-300">added by you</span>}
            <button
              type="button"
              onClick={() => onEditShot(selected.id, { replay: !replays.ids.has(selected.id) })}
              className={`${editBtn} inline-flex items-center gap-1 ${replays.ids.has(selected.id) ? "border-red-500/60 bg-red-500/15 text-white" : ""}`}
              title="Show this shot again in slow motion in the recorded video"
            >
              <Film className="h-4 w-4" /> Slow-mo replay {replays.ids.has(selected.id) ? (session.edits[selected.id]?.replay === undefined ? "on (auto)" : "on") : "off"}
            </button>
            {videoUrl && (
              <button type="button" onClick={() => previewReplay(selected)} disabled={previewing} className={`${editBtn} disabled:opacity-50`}>
                {previewing ? "Playing…" : "Preview"}
              </button>
            )}
            <button type="button" className={`${editBtn} ml-auto inline-flex items-center gap-1 text-red-300`} onClick={() => { onEditShot(selected.id, { deleted: true }); onSelect(null) }}>
              <Trash2 className="h-4 w-4" /> Not a shot
            </button>
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-gray-500">Hit by</span>
            {(["near", "far"] as Side[]).map((side) => (
              <button
                key={side}
                type="button"
                onClick={() => onEditShot(selected.id, { side })}
                className={`rounded-md border px-2.5 py-1 text-sm ${selected.side === side ? "text-white" : "border-white/10 text-gray-400"}`}
                style={selected.side === side ? { borderColor: SIDE_COLORS[side], background: SIDE_COLORS[side] + "26" } : undefined}
              >
                {session.settings.players[side].map((p) => p.name).join(" / ")} ({side})
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-gray-500">Shot type</span>
            {SHOT_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => onEditShot(selected.id, { type })}
                className={`rounded-md border px-2.5 py-1 text-sm ${selected.type === type ? "border-blue-500 bg-blue-500/15 text-white" : "border-white/10 text-gray-400 hover:text-gray-200"}`}
              >
                {SHOT_LABELS[type]}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-gray-500">
            Changing who hit a shot re-pins the order: the following shots in the rally alternate from it. Shortcuts: Space play, Shift+←/→ previous/next shot, A add shot, Delete remove.
          </p>
        </div>
      ) : (
        <p className="text-xs text-gray-500">
          Tap a dot on the timeline to check a shot. Dots on top are far-side hits, dots below are near-side hits; hollow dots are shots you added.
          {session.offCamera?.length ? " Striped parts were filmed by another camera and are skipped." : ""}
        </p>
      )}

      {videoUrl && !readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          {effects.endCard && (
            <button type="button" onClick={previewEndCard} disabled={exporting != null || endPreview} className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:opacity-50">
              <Film className="h-4 w-4" /> Preview end card
            </button>
          )}
          <button type="button" onClick={() => startExport()} disabled={exporting != null} className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:opacity-50">
            <Download className="h-4 w-4" /> Record video with overlay
          </button>
          {exportUrl && (
            <a href={exportUrl.url} download={exportUrl.name} className="text-sm font-medium text-blue-400 hover:text-blue-300">
              Download {exportUrl.name}
            </a>
          )}
          {exportError && <span className="text-sm text-amber-300">{exportError}</span>}
          <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-[var(--card)] p-3" data-social>
            <span className="text-sm font-semibold text-white">Download for social</span>
            <select
              value={pick}
              onChange={(e) => setSocialPick(e.target.value)}
              disabled={exporting != null}
              className="rounded-md border border-white/10 bg-[var(--card)] px-2 py-1.5 text-sm text-gray-200"
              aria-label="Part to download"
            >
              {result.rallies.map((r) => (
                <option key={r.id} value={String(r.index)}>Rally {r.index + 1} ({fmt(r.start - start)}, {Math.round(r.end - r.start)} s)</option>
              ))}
              <option value="custom">Custom range</option>
            </select>
            {pick === "custom" && (
              <>
                <input value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} placeholder="from 1:05" aria-label="From (m:ss)" className="w-24 rounded-md border border-white/10 bg-transparent px-2 py-1.5 text-sm text-gray-200" />
                <input value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} placeholder="to 1:30" aria-label="To (m:ss)" className="w-24 rounded-md border border-white/10 bg-transparent px-2 py-1.5 text-sm text-gray-200" />
              </>
            )}
            <button type="button" onClick={() => exportSocial("16x9")} disabled={!social || exporting != null} className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:text-gray-500">
              <Tv className="h-4 w-4" /> Landscape 16:9
            </button>
            <button type="button" onClick={() => exportSocial("9x16")} disabled={!social || exporting != null} className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:text-gray-500">
              <Smartphone className="h-4 w-4" /> Vertical 9:16
            </button>
            <label className="inline-flex items-center gap-1.5 text-sm text-gray-400" title="Vertical only: crop in on the players (bigger picture, but wide doubles positions can fall outside)">
              <input type="checkbox" checked={socialZoom} onChange={(e) => setSocialZoom(e.target.checked)} className="accent-blue-500" />
              Zoom in (vertical)
            </label>
            <span className="text-xs text-gray-500">
              {social ? `${Math.round(social.to - social.from)} s clip with the stats on it (max ${SOCIAL_MAX_S} s). Plays once in real time; made on this device.` : "Type a start and end time (m:ss)."}
            </span>
          </div>
          <span className="text-xs text-gray-500">
            Plays the clip once in real time and records it with the overlay and effects as shown above
            {replayCount ? `, with ${replayCount} slow-motion replay${replayCount > 1 ? "s" : ""} after the rallies they belong to` : ""}
            {effects.endCard ? " and a 5-second end card" : ""}. Shots outlined in red on the timeline get a replay (dashed = picked automatically).
          </span>
        </div>
      )}
    </div>
  )
}
