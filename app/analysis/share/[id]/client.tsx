"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Film } from "lucide-react"
import { CourtMap, PlayersTable, RallyList, ShotTypeChart, SummaryTiles } from "@/components/analysis/results-panels"
import { CoachPanel } from "@/components/analysis/coach-panel"
import { RallyTimeline } from "@/components/analysis/rally-timeline"
import { RallyEndingsList } from "@/components/analysis/rally-sheet"
import { VideoReview } from "@/components/analysis/video-review"
import { YouTubePlayer } from "@/components/analysis/youtube-player"
import { ScoreCard } from "@/components/analysis/score-card"
import { ShotCards } from "@/components/analysis/shot-cards"
import { CoverageIntensity } from "@/components/analysis/coverage-intensity"
import { FlightPanels } from "@/components/analysis/flight-panels"
import { buildResult } from "@/lib/analysis/engine"
import { buildOverlayModel } from "@/lib/analysis/overlay"
import { withDefaults, type Brand } from "@/lib/analysis/effects"
import { cleanYouTube } from "@/lib/analysis/youtube"
import type { Session } from "@/lib/analysis/types"

const NO_BRAND: Brand = { text: "", logo: null }
const noop = () => {}

export function SharedResults({ session }: { session: Session }) {
  const result = useMemo(() => buildResult(session), [session])
  const youtube = useMemo(() => cleanYouTube(session.youtube), [session.youtube])
  const effects = useMemo(() => withDefaults(session.effects), [session.effects])
  // Stats on the YouTube video: always the telemetry look, no focus zoom (we can't zoom the iframe).
  const stats = useMemo(
    () => ({
      model: buildOverlayModel(session, result),
      effects: { ...effects, theme: "telemetry" as const, focus: null },
      aspect: session.video.width && session.video.height ? session.video.width / session.video.height : 16 / 9,
    }),
    [session, result, effects]
  )
  const [fileUrl, setFileUrl] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [seekRequest, setSeekRequest] = useState<{ t: number; n: number; play?: boolean } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  useEffect(() => () => { if (fileUrl) URL.revokeObjectURL(fileUrl) }, [fileUrl])

  const hasVideo = !!youtube || !!fileUrl
  /** Jump whichever video is showing (YouTube or the viewer's own file) to analysis time t. */
  const seek = (t: number) => {
    if (!hasVideo) return
    setSeekRequest({ t, n: Date.now(), play: true })
    document.getElementById("watch")?.scrollIntoView({ behavior: "smooth", block: "start" })
  }
  const goShot = (id: string) => {
    const s = result.shots.find((x) => x.id === id)
    if (!s) return
    setSelectedId(id)
    seek(s.t - 0.6)
  }

  return (
    <div className="space-y-6">
      <div id="watch" className="scroll-mt-20">
        {youtube ? (
          <YouTubePlayer link={youtube} seekRequest={seekRequest} stats={stats} />
        ) : (
          <div className="space-y-3">
            {fileUrl ? (
              <VideoReview
                session={session}
                result={result}
                videoUrl={fileUrl}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onEditShot={noop}
                onAddShot={noop}
                seekRequest={seekRequest}
                effects={effects}
                brand={NO_BRAND}
                readOnly
              />
            ) : null}
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-[var(--card)] px-4 py-3">
              <Film className="h-4 w-4 shrink-0 text-gray-400" />
              <p className="min-w-0 flex-1 text-sm text-gray-400">
                {fileUrl ? "Playing your copy of the video. It stays on this device." : "No video attached. If you have the video file, pick it to watch along."}
              </p>
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                className="rounded-md border border-white/10 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5"
              >
                {fileUrl ? "Pick another file" : "Pick video file"}
              </button>
              <input
                ref={fileInput}
                type="file"
                accept="video/*"
                className="hidden"
                aria-label="Video file"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) setFileUrl(URL.createObjectURL(f))
                  e.target.value = ""
                }}
              />
            </div>
          </div>
        )}
      </div>
      <ScoreCard session={session} result={result} />
      {/* Real thumbnails only from the viewer's own file (made in memory); YouTube viewers get drawn cards. */}
      <ShotCards session={session} result={result} videoUrl={fileUrl} selectedId={selectedId} onShot={goShot} />
      <CoverageIntensity session={session} result={result} onSeek={hasVideo ? seek : undefined} />
      <FlightPanels session={session} result={result} onSeek={hasVideo ? seek : undefined} />
      <SummaryTiles result={result} />
      <RallyTimeline session={session} result={result} onSeek={seek} />
      <RallyEndingsList session={session} result={result} onReplay={seek} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <PlayersTable result={result} session={session} />
          <ShotTypeChart result={result} session={session} />
        </div>
        <CourtMap result={result} session={session} onShot={goShot} />
      </div>
      <CoachPanel session={session} result={result} onSeek={hasVideo ? seek : undefined} />
      <RallyList
        result={result}
        session={session}
        onRally={(r) => { setSelectedId(r.shots[0]?.id ?? null); seek(r.start - 0.8) }}
        onToggleWinner={noop}
        onShot={goShot}
        readOnly
      />
    </div>
  )
}
