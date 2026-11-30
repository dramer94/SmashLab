"use client"

import { useEffect, useRef, type RefObject } from "react"
import { drawOverlay, type OverlayModel, type OverlayOptions } from "@/lib/analysis/overlay"
import { hudForBox } from "@/lib/analysis/telemetry"
import type { Effects } from "@/lib/analysis/effects"

const OPTS: OverlayOptions = { courtLines: false, miniMap: true, labels: true, shuttle: true, flightGraph: true, zones: true, pose: true }

/**
 * The analysis overlay drawn live over a video we do not own the pixels of
 * (the YouTube iframe). It fills its parent (the visible 16:9 box) and redraws
 * every animation frame from `clock()` (analysis time, seconds), so it follows
 * play, pause, seeks and rally jumps with no events to wire up.
 *
 * Alignment: the session's corners map court → the VIDEO frame (0–1). The
 * picture inside the iframe is the video fitted ("contain") into the iframe,
 * which is taller than the box (`mount`, see BLEED in youtube-player) and
 * centred on it. So the frame rect in box pixels is: width = min(box width,
 * iframe height × aspect), centred. For a 16:9 video that is exactly the box.
 */
export function StatsCanvas({
  clock,
  model,
  effects,
  videoAspect,
  mount,
}: {
  clock: () => number | null
  model: OverlayModel
  effects: Effects
  videoAspect: number
  mount: RefObject<HTMLDivElement | null>
}) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let raf = 0
    let last = ""
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const c = ref.current
      const box = c?.parentElement
      if (!c || !box) return
      const t = clock()
      if (t == null) return
      const cssW = box.clientWidth
      const cssH = box.clientHeight
      const ih = mount.current?.clientHeight || cssH
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const key = `${t.toFixed(3)}|${cssW}|${cssH}|${ih}|${dpr}`
      if (key === last) return // paused and nothing moved: keep the last frame
      last = key
      const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr)
      if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph }
      const ctx = c.getContext("2d")
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, cssW, cssH)
      const a = videoAspect || 16 / 9
      const fw = Math.min(cssW, ih * a)
      const fh = fw / a
      const frame = { x: (cssW - fw) / 2, y: (cssH - fh) / 2, w: fw, h: fh }
      drawOverlay(ctx, cssW, cssH, t, model, OPTS, { effects, hud: { ...hudForBox(cssW, effects.size), frame } })
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [clock, model, effects, videoAspect, mount])

  return <canvas ref={ref} data-stats-canvas aria-hidden className="pointer-events-none absolute inset-0 z-[5] h-full w-full" />
}
