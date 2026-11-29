"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { BarChart3, Maximize, Minimize, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react"
import type { YouTubeLink } from "@/lib/analysis/youtube"
import type { OverlayModel } from "@/lib/analysis/overlay"
import type { Effects } from "@/lib/analysis/effects"
import { StatsCanvas } from "./stats-canvas"

/** Live stats drawn over the video (see StatsCanvas). */
export interface VideoStats {
  model: OverlayModel
  effects: Effects
  /** Video width / height (the frame the session's corners were marked on). */
  aspect: number
}

/** The bits of the YouTube IFrame Player API we use. */
interface YTPlayer {
  seekTo(seconds: number, allowSeekAhead: boolean): void
  playVideo(): void
  pauseVideo(): void
  mute(): void
  unMute(): void
  isMuted(): boolean
  setPlaybackRate(rate: number): void
  getCurrentTime(): number
  getDuration(): number
  getIframe(): HTMLIFrameElement
  unloadModule?(name: string): void
  destroy(): void
}
interface YTPlayerOptions {
  videoId: string
  host?: string
  width?: string
  height?: string
  playerVars?: Record<string, string | number>
  events?: {
    onReady?: () => void
    onStateChange?: (e: { data: number }) => void
    onError?: () => void
  }
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: YTPlayerOptions) => YTPlayer
}
declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

/** YT.PlayerState values. */
const ENDED = 0
const PLAYING = 1
const BUFFERING = 3

const SPEEDS = [0.5, 1, 1.5] as const
const HIDE_AFTER_MS = 2500

/**
 * How far the iframe extends above and below the visible 16:9 box, as a CSS length.
 * A 16:9 video in a taller iframe is letterboxed (centred, same width, not zoomed),
 * so the extra height is pure black bar — and YouTube draws its title / channel
 * bar (52–55 px, measured in Chrome at 390 px and 1280 px wide) and its
 * bottom "More videos" / logo strip inside those bars. Clipping them hides that
 * chrome without cropping or scaling a single pixel of the video.
 */
const BLEED = "max(64px, 10%)"

let apiPromise: Promise<YTNamespace> | null = null

/** Load https://www.youtube.com/iframe_api once per page. */
function loadApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady
      window.onYouTubeIframeAPIReady = () => {
        prev?.()
        if (window.YT) resolve(window.YT)
      }
      const s = document.createElement("script")
      s.src = "https://www.youtube.com/iframe_api"
      s.async = true
      s.onerror = () => { apiPromise = null; reject(new Error("YouTube player failed to load")) }
      document.head.appendChild(s)
    })
  }
  return apiPromise
}

function fmt(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, "0")}`
}

/**
 * The session video, streamed from YouTube but dressed as SmashLab's own player:
 * YouTube's controls, title bar, related videos and hover UI are off or clipped,
 * and our overlay handles play, seek, mute, speed and fullscreen.
 * `seekRequest` (analysis time) jumps to t + offsetS and plays.
 */
export function YouTubePlayer({
  link,
  seekRequest,
  stats = null,
}: {
  link: YouTubeLink
  seekRequest: { t: number; n: number } | null
  stats?: VideoStats | null
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const mount = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const player = useRef<YTPlayer | null>(null)
  const pending = useRef<number | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragging = useRef(false)

  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const [state, setState] = useState(-1)
  const [started, setStarted] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [muted, setMuted] = useState(false)
  const [speed, setSpeed] = useState<number>(1)
  const [full, setFull] = useState(false)
  const [pseudoFull, setPseudoFull] = useState(false)
  const [showUi, setShowUi] = useState(true)
  const [poster, setPoster] = useState(`https://i.ytimg.com/vi/${link.id}/maxresdefault.jpg`)
  const [statsOn, setStatsOn] = useState(true)
  const offset = link.offsetS ?? 0
  const playing = state === PLAYING || state === BUFFERING

  // Analysis-time clock for the stats canvas. The API only refreshes
  // getCurrentTime() a few times a second, so between refreshes we run the
  // clock forward from the last reading (capped at 0.5 s); a pause, seek or
  // buffering stall shows the reported time as is.
  const live = useRef({ advancing: false, rate: 1, offset: 0 })
  live.current = { advancing: state === PLAYING, rate: speed, offset }
  const lastRead = useRef({ raw: NaN, perf: 0 })
  const clock = useCallback((): number | null => {
    const p = player.current
    if (!p) return null
    const raw = p.getCurrentTime() || 0
    const now = performance.now()
    const k = lastRead.current
    if (raw !== k.raw) { k.raw = raw; k.perf = now }
    const { advancing, rate, offset: off } = live.current
    const t = advancing ? raw + Math.min(0.5, (now - k.perf) / 1000) * rate : raw
    return t - off
  }, [])

  // Create the player in a node React does not manage (the API replaces it with an iframe).
  useEffect(() => {
    let dead = false
    setReady(false)
    setStarted(false)
    setState(-1)
    setPoster(`https://i.ytimg.com/vi/${link.id}/maxresdefault.jpg`)
    const host = document.createElement("div")
    mount.current?.appendChild(host)
    let p: YTPlayer | null = null
    loadApi()
      .then((YT) => {
        if (dead) return
        p = new YT.Player(host, {
          videoId: link.id,
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          playerVars: {
            enablejsapi: 1,
            controls: 0,
            rel: 0,
            iv_load_policy: 3,
            playsinline: 1,
            disablekb: 1,
            fs: 0,
            modestbranding: 1,
            cc_load_policy: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (dead || !p) return
              player.current = p
              const f = p.getIframe()
              f.style.pointerEvents = "none"
              f.setAttribute("tabindex", "-1")
              f.title = "Session video"
              setReady(true)
              setDuration(p.getDuration() || 0)
              setMuted(p.isMuted())
              if (process.env.NODE_ENV !== "production") (window as unknown as { __smashlabYt?: YTPlayer }).__smashlabYt = p
              if (pending.current != null) {
                p.seekTo(pending.current, true)
                p.playVideo()
                pending.current = null
              }
            },
            onStateChange: (e) => {
              if (dead) return
              setState(e.data)
              if (e.data === PLAYING) {
                setStarted(true)
                // Auto-captions ignore cc_load_policy=0 for some viewers; switch them off.
                try { p?.unloadModule?.("captions") } catch { /* not loaded */ }
              }
              if (p) setDuration(p.getDuration() || 0)
            },
          },
        })
      })
      .catch(() => !dead && setFailed(true))
    const m = mount.current
    return () => {
      dead = true
      player.current = null
      try { p?.destroy() } catch { /* already gone */ }
      if (m) m.innerHTML = ""
    }
  }, [link.id])

  // Jump requests from rally rows, the coach and the timeline.
  useEffect(() => {
    if (!seekRequest) return
    const to = Math.max(0, seekRequest.t + offset)
    const p = player.current
    if (!p) { pending.current = to; return }
    p.seekTo(to, true)
    p.playVideo()
  }, [seekRequest, offset])

  // Clock: poll while playing (the API has no timeupdate event).
  useEffect(() => {
    if (!ready) return
    const tick = () => {
      const p = player.current
      if (p && !dragging.current) setTime(p.getCurrentTime() || 0)
    }
    tick()
    if (!playing) return
    const id = setInterval(tick, 250)
    return () => clearInterval(id)
  }, [ready, playing])

  // Controls fade after HIDE_AFTER_MS of playback; any tap or mouse move brings them back.
  const poke = useCallback(() => {
    setShowUi(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => { if (!dragging.current) setShowUi(false) }, HIDE_AFTER_MS)
  }, [])
  useEffect(() => {
    if (playing) poke()
    else {
      if (hideTimer.current) clearTimeout(hideTimer.current)
      setShowUi(true)
    }
  }, [playing, poke])
  useEffect(() => () => { if (hideTimer.current) clearTimeout(hideTimer.current) }, [])

  // Fullscreen of our own wrapper (so our controls come along).
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === wrap.current)
    document.addEventListener("fullscreenchange", on)
    document.addEventListener("webkitfullscreenchange", on)
    return () => {
      document.removeEventListener("fullscreenchange", on)
      document.removeEventListener("webkitfullscreenchange", on)
    }
  }, [])
  useEffect(() => {
    if (!pseudoFull) return
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPseudoFull(false) }
    window.addEventListener("keydown", esc)
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", esc) }
  }, [pseudoFull])

  const togglePlay = () => {
    const p = player.current
    if (!p) return
    if (playing) p.pauseVideo()
    else {
      if (state === ENDED) p.seekTo(0, true)
      p.playVideo()
    }
    poke()
  }
  const toggleMute = () => {
    const p = player.current
    if (!p) return
    if (muted) { p.unMute(); setMuted(false) } else { p.mute(); setMuted(true) }
    poke()
  }
  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed as (typeof SPEEDS)[number]) + 1) % SPEEDS.length]
    player.current?.setPlaybackRate(next)
    setSpeed(next)
    poke()
  }
  const toggleFull = () => {
    const el = wrap.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null
    if (!el) return
    const d = document as Document & { webkitExitFullscreen?: () => void; webkitFullscreenElement?: Element | null }
    if (full || d.fullscreenElement || d.webkitFullscreenElement) {
      if (d.exitFullscreen) void d.exitFullscreen().catch(() => {})
      else d.webkitExitFullscreen?.()
      return
    }
    if (pseudoFull) { setPseudoFull(false); return }
    if (el.requestFullscreen) el.requestFullscreen().catch(() => setPseudoFull(true))
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen()
    else setPseudoFull(true) // iPhone Safari: no element fullscreen, fill the viewport instead
    poke()
  }

  // Seek bar: tap or drag.
  const seekFromPointer = (clientX: number, commit: boolean) => {
    const el = track.current
    if (!el || !duration) return
    const r = el.getBoundingClientRect()
    const to = Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * duration
    setTime(to)
    if (commit || !dragging.current) player.current?.seekTo(to, commit)
  }

  // Tap on the picture: first tap while hidden just shows the controls.
  const onSurface = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" && !showUi && playing) { poke(); return }
    togglePlay()
  }

  const isFull = full || pseudoFull
  const coverUp = !started || state === ENDED
  const pct = duration ? Math.min(100, (time / duration) * 100) : 0
  const uiVisible = showUi || !playing

  return (
    <div className="space-y-1.5">
      <div
        ref={wrap}
        className={
          isFull
            ? `${pseudoFull ? "fixed inset-0 z-[100]" : "h-full w-full"} flex items-center justify-center bg-black`
            : ""
        }
      >
        <div
          data-player="video"
          className={`relative w-full overflow-hidden bg-black select-none ${isFull ? "" : "rounded-xl border border-white/10"}`}
          style={{
            aspectRatio: "16 / 9",
            ...(isFull ? { width: "min(100vw, calc(100dvh * 16 / 9))" } : {}),
            cursor: playing && !uiVisible ? "none" : undefined,
          }}
          onPointerMove={(e) => { if (e.pointerType === "mouse") poke() }}
        >
          {/* YouTube iframe, taller than the box and clipped top and bottom (see BLEED). */}
          <div
            ref={mount}
            data-yt-mount
            aria-hidden
            className="pointer-events-none absolute inset-x-0 [&>iframe]:h-full [&>iframe]:w-full [&>iframe]:border-0"
            style={{ top: `calc(-1 * ${BLEED})`, height: `calc(100% + 2 * ${BLEED})` }}
          />

          {/* Live stats, under our controls and poster. */}
          {stats && statsOn && ready && (
            <StatsCanvas clock={clock} model={stats.model} effects={stats.effects} videoAspect={stats.aspect} mount={mount} />
          )}

          {/* Input surface over the video. */}
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            onPointerUp={onSurface}
            onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); togglePlay() } }}
            className="absolute inset-0 z-10 cursor-[inherit] focus:outline-none"
          />

          {/* Our poster before the first play and at the end, hiding YouTube's own start / end screens. */}
          {coverUp && (
            // eslint-disable-next-line @next/next/no-img-element -- plain img so a missing maxres thumbnail can fall back
            <img
              src={poster}
              alt=""
              className="pointer-events-none absolute inset-0 z-10 h-full w-full object-cover"
              onLoad={(e) => {
                // YouTube answers a missing maxres thumbnail with a 120x90 grey placeholder.
                if (e.currentTarget.naturalWidth <= 120 && poster.includes("maxres")) setPoster(`https://i.ytimg.com/vi/${link.id}/hqdefault.jpg`)
              }}
              onError={() => { if (poster.includes("maxres")) setPoster(`https://i.ytimg.com/vi/${link.id}/hqdefault.jpg`) }}
            />
          )}
          {coverUp && <div className="pointer-events-none absolute inset-0 z-10 bg-black/25" />}

          {/* Big centre play / pause. */}
          <div
            className={`pointer-events-none absolute inset-0 z-20 flex items-center justify-center transition-opacity duration-300 ${
              !playing || (uiVisible && !coverUp) ? "opacity-100" : "opacity-0"
            }`}
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-600/90 text-white shadow-lg ring-1 ring-white/20 backdrop-blur sm:h-20 sm:w-20">
              {state === ENDED ? (
                <RotateCcw className="h-7 w-7 sm:h-8 sm:w-8" />
              ) : playing ? (
                <Pause className="h-7 w-7 fill-current sm:h-8 sm:w-8" />
              ) : (
                <Play className="ml-1 h-7 w-7 fill-current sm:h-8 sm:w-8" />
              )}
            </span>
          </div>

          {/* Bottom bar. */}
          <div
            className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-3 pb-2 pt-8 transition-opacity duration-300 ${
              uiVisible ? "opacity-100" : "pointer-events-none opacity-0"
            }`}
          >
            <div
              ref={track}
              role="slider"
              aria-label="Seek"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              tabIndex={0}
              className="group relative flex h-5 cursor-pointer touch-none items-center"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                dragging.current = true
                seekFromPointer(e.clientX, false)
                poke()
              }}
              onPointerMove={(e) => { if (dragging.current) { seekFromPointer(e.clientX, false); poke() } }}
              onPointerUp={(e) => { dragging.current = false; seekFromPointer(e.clientX, true); poke() }}
              onPointerCancel={() => { dragging.current = false }}
              onKeyDown={(e) => {
                const p = player.current
                if (!p) return
                const d = e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0
                if (!d) return
                e.preventDefault()
                const to = Math.min(duration, Math.max(0, time + d))
                p.seekTo(to, true)
                setTime(to)
                poke()
              }}
            >
              <div className="h-1 w-full rounded-full bg-white/25 transition-[height] group-hover:h-1.5">
                <div className="h-full rounded-full bg-blue-500" style={{ width: `${pct}%` }} />
              </div>
              <div
                className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow"
                style={{ left: `${pct}%` }}
              />
            </div>
            <div className="mt-1 flex items-center gap-1 text-white">
              <button type="button" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"} className="rounded-md p-1.5 hover:bg-white/10">
                {playing ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
              </button>
              <button type="button" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"} className="rounded-md p-1.5 hover:bg-white/10">
                {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </button>
              <span className="ml-1 text-xs tabular-nums text-gray-200">
                {fmt(time)} <span className="text-gray-400">/ {fmt(duration)}</span>
              </span>
              <span className="flex-1" />
              {stats && (
                <button
                  type="button"
                  onClick={() => { setStatsOn((v) => !v); poke() }}
                  aria-pressed={statsOn}
                  aria-label={statsOn ? "Hide stats on the video" : "Show stats on the video"}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold hover:bg-white/10 ${statsOn ? "text-cyan-300" : "text-gray-300"}`}
                >
                  <BarChart3 className="h-4 w-4" /> Stats
                </button>
              )}
              <button
                type="button"
                onClick={cycleSpeed}
                aria-label={`Playback speed ${speed}x`}
                className="min-w-[3rem] rounded-md px-2 py-1 text-xs font-semibold tabular-nums hover:bg-white/10"
              >
                {speed}×
              </button>
              <button type="button" onClick={toggleFull} aria-label={isFull ? "Exit full screen" : "Full screen"} className="rounded-md p-1.5 hover:bg-white/10">
                {isFull ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
              </button>
            </div>
          </div>
        </div>
      </div>
      {failed && <p className="text-xs text-amber-300">The video couldn&apos;t load from YouTube. Check your connection and reload the page.</p>}
    </div>
  )
}
