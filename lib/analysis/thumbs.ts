"use client"
// Shot thumbnails made in memory from the local video file: a hidden <video> seeks to
// each shot, crops ~3 m of court around the hitter (court→image homography from the
// shot's tracked position; whole frame when unknown) and keeps a 192×108 JPEG object
// URL. Lazy: only cards that scroll into view are made, one at a time. Nothing is
// saved or uploaded, and every URL is revoked on unmount / video change.
import { useCallback, useEffect, useRef, useState } from "react"
import { applyHomography, computeHomography, markPoints } from "./geometry"
import type { Session, Shot } from "./types"

const TW = 192
const TH = 108
/** Crop height in court metres (a standing player is ~1.75 m), width follows 16:9. */
const CROP_M = 2.6

function cropFor(session: Session, shot: Shot, vw: number, vh: number) {
  const whole = { sx: 0, sy: 0, sw: vw, sh: vh }
  if (!shot.pos) return whole
  const H = computeHomography(markPoints(session.marks), session.corners)
  if (!H) return whole
  const px = (p: { x: number; y: number }) => {
    const q = applyHomography(H, p)
    return { x: q.x * vw, y: q.y * vh }
  }
  const foot = px(shot.pos)
  const a = px({ x: shot.pos.x - 0.5, y: shot.pos.y })
  const b = px({ x: shot.pos.x + 0.5, y: shot.pos.y })
  const perM = Math.hypot(b.x - a.x, b.y - a.y)
  if (!Number.isFinite(foot.x) || !Number.isFinite(perM) || perM <= 0) return whole
  const sh = Math.min(vh, Math.max(vh * 0.18, CROP_M * perM))
  const sw = Math.min(vw, (sh * 16) / 9)
  // Feet sit low in the picture so the racket arm is in shot.
  const sx = Math.max(0, Math.min(vw - sw, foot.x - sw / 2))
  const sy = Math.max(0, Math.min(vh - sh, foot.y - sh * 0.85))
  return { sx, sy, sw, sh }
}

function seek(v: HTMLVideoElement, t: number, signal: { dead: boolean }) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { v.removeEventListener("seeked", done); v.removeEventListener("error", fail); resolve() }
    const fail = () => { v.removeEventListener("seeked", done); v.removeEventListener("error", fail); reject(new Error("seek failed")) }
    v.addEventListener("seeked", done)
    v.addEventListener("error", fail)
    v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.05))
    // Give up on a stuck seek so the queue keeps moving.
    setTimeout(() => { if (!signal.dead) fail() }, 4000)
  })
}

/**
 * Thumbnails for `shots` from `videoUrl` (null = no local video, returns nothing).
 * `observe(id)` is a ref callback for each card; a thumb is made when its card shows.
 */
export function useShotThumbs(videoUrl: string | null, session: Session, shots: Shot[]) {
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const wanted = useRef<string[]>([])
  const made = useRef(new Set<string>())
  const urls = useRef<string[]>([])
  const kick = useRef<() => void>(() => {})
  const io = useRef<IntersectionObserver | null>(null)
  const els = useRef(new Map<string, Element>())
  const shotsRef = useRef(shots)
  shotsRef.current = shots
  const sessionRef = useRef(session)
  sessionRef.current = session

  useEffect(() => {
    made.current = new Set()
    wanted.current = []
    setThumbs({})
    if (!videoUrl || typeof document === "undefined") return
    const state = { dead: false }
    const v = document.createElement("video")
    v.muted = true
    v.playsInline = true
    v.preload = "auto"
    v.src = videoUrl
    const canvas = document.createElement("canvas")
    canvas.width = TW
    canvas.height = TH
    const ctx = canvas.getContext("2d")
    let busy = false
    let ready = false
    v.addEventListener("loadeddata", () => { ready = true; kick.current() }, { once: true })

    const run = async () => {
      if (busy || !ready || state.dead || !ctx) return
      const id = wanted.current.shift()
      if (!id) return
      const shot = shotsRef.current.find((s) => s.id === id)
      if (!shot || made.current.has(id)) { kick.current(); return }
      busy = true
      made.current.add(id)
      try {
        await seek(v, shot.t, state)
        if (state.dead) return
        const { sx, sy, sw, sh } = cropFor(sessionRef.current, shot, v.videoWidth, v.videoHeight)
        ctx.drawImage(v, sx, sy, sw, sh, 0, 0, TW, TH)
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.72))
        if (blob && !state.dead) {
          const url = URL.createObjectURL(blob)
          urls.current.push(url)
          setThumbs((m) => ({ ...m, [id]: url }))
        }
      } catch {
        // No thumb for this one; the card keeps its drawn court.
      } finally {
        busy = false
        if (!state.dead) kick.current()
      }
    }
    kick.current = () => { void run() }

    io.current = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.shot
          if (!id || made.current.has(id)) continue
          if (e.isIntersecting) { if (!wanted.current.includes(id)) wanted.current.push(id) }
          else wanted.current = wanted.current.filter((x) => x !== id)
        }
        kick.current()
      },
      { rootMargin: "0px 200px" }
    )
    for (const el of els.current.values()) io.current.observe(el)

    return () => {
      state.dead = true
      io.current?.disconnect()
      io.current = null
      kick.current = () => {}
      v.removeAttribute("src")
      v.load()
      for (const u of urls.current) URL.revokeObjectURL(u)
      urls.current = []
    }
  }, [videoUrl])

  const observe = useCallback((id: string) => (el: HTMLElement | null) => {
    const old = els.current.get(id)
    if (old && old !== el) { io.current?.unobserve(old); els.current.delete(id) }
    if (el) {
      el.dataset.shot = id
      els.current.set(id, el)
      io.current?.observe(el)
    }
  }, [])

  return { thumbs, observe }
}
