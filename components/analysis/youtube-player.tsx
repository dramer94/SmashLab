"use client"

import { useEffect, useRef, useState } from "react"
import type { YouTubeLink } from "@/lib/analysis/youtube"

/** The bits of the YouTube IFrame Player API we use. */
interface YTPlayer {
  seekTo(seconds: number, allowSeekAhead: boolean): void
  playVideo(): void
  getCurrentTime(): number
  destroy(): void
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: { events?: { onReady?: () => void } }) => YTPlayer
}
declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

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

/**
 * Embedded YouTube copy of the session video. `seekRequest` (analysis time)
 * jumps to t + offsetS and plays.
 */
export function YouTubePlayer({ link, seekRequest }: { link: YouTubeLink; seekRequest: { t: number; n: number } | null }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const player = useRef<YTPlayer | null>(null)
  const pending = useRef<number | null>(null)
  const [failed, setFailed] = useState(false)
  const offset = link.offsetS ?? 0

  useEffect(() => {
    let dead = false
    loadApi()
      .then((YT) => {
        if (dead || !frame.current) return
        const p = new YT.Player(frame.current, {
          events: {
            onReady: () => {
              if (dead) return
              player.current = p
              if (process.env.NODE_ENV !== "production") (window as unknown as { __smashlabYt?: YTPlayer }).__smashlabYt = p
              if (pending.current != null) {
                p.seekTo(pending.current, true)
                p.playVideo()
                pending.current = null
              }
            },
          },
        })
      })
      .catch(() => !dead && setFailed(true))
    return () => {
      dead = true
      player.current = null
    }
  }, [link.id])

  useEffect(() => {
    if (!seekRequest) return
    const to = Math.max(0, seekRequest.t + offset)
    const p = player.current
    if (!p) { pending.current = to; return }
    p.seekTo(to, true)
    p.playVideo()
  }, [seekRequest, offset])

  return (
    <div className="space-y-1.5">
      <div className="relative w-full overflow-hidden rounded-xl border border-white/10 bg-black" style={{ aspectRatio: "16 / 9" }}>
        <iframe
          ref={frame}
          src={`https://www.youtube-nocookie.com/embed/${link.id}?enablejsapi=1&playsinline=1&rel=0`}
          title="Session video on YouTube"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          className="absolute inset-0 h-full w-full"
        />
      </div>
      {failed && <p className="text-xs text-amber-300">The video plays, but jumping to rallies needs YouTube&apos;s player script, which didn&apos;t load.</p>}
    </div>
  )
}
