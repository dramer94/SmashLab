// Checks lib/analysis/pose.ts packing and the share fit, with no browser:
// pack -> unpack round trip (error <= half a step of 1/1022), thinning, poseAt,
// and the pose bytes for 5 min of doubles against the share cap.
// Uses real joints from pose-run.py when present (.work/pose/check/pose-*.json),
// else made-up ones. usage: npx tsx scripts/rally-lab/pose-check.ts
import { existsSync, readdirSync, readFileSync } from "fs"
import { buildResult } from "../../lib/analysis/engine"
import { JOINTS, packPose, POSE_CONF, POSE_FPS, poseAt, poseFrames, posePlayers, poseWindows, thinPose, type PoseFrame } from "../../lib/analysis/pose"
import { fitForShare, jsonBytes, SHARE_MAX } from "../../lib/analysis/share-fit"
import type { Session, Side } from "../../lib/analysis/types"

let fails = 0
const ok = (cond: boolean, what: string) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) fails++ }

// --- Joints: real when the lab run left some, else made up.
const DIR = ".work/pose/check/"
const frames: PoseFrame[] = []
const real = existsSync(DIR) ? readdirSync(DIR).filter((f) => /^pose-.*\.json$/.test(f)) : []
for (const f of real) {
  const rows: { t: number; side: Side; slot: number; kp: [number, number, number][] }[] = JSON.parse(readFileSync(DIR + f, "utf8"))
  for (const r of rows) {
    const kp = r.kp.map(([x, y, c]) => (c >= POSE_CONF && x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null))
    if (kp.filter(Boolean).length >= 5) frames.push({ t: r.t, side: r.side, slot: r.slot, kp })
  }
}
if (!frames.length) {
  for (let i = 0; i < 300; i++) for (const side of ["near", "far"] as Side[]) for (const slot of [0, 1]) {
    frames.push({ t: 10 + i / POSE_FPS, side, slot, kp: Array.from({ length: JOINTS }, (_, j) => (j === 3 && i % 7 === 0 ? null : { x: 0.3 + 0.01 * j + 0.001 * i, y: 0.4 + 0.02 * j })) })
  }
}
console.log(`${frames.length} player-frames (${real.length ? `real, ${real.join(", ")}` : "made up"})`)

// --- Round trip.
const pose = packPose(frames)
const back = poseFrames(pose)
ok(back.length === frames.length, `round trip keeps all ${frames.length} player-frames`)
// Frame i of a run comes back at start + i/fps: match the nearest within a quarter frame.
const near = (f: PoseFrame) => back.find((g) => g.side === f.side && g.slot === f.slot && Math.abs(g.t - f.t) < 0.25 / POSE_FPS)
let maxErr = 0, nullMismatch = 0, missingFrame = 0
for (const f of frames) {
  const g = near(f)
  if (!g) { missingFrame++; continue }
  f.kp.forEach((p, j) => {
    const q = g.kp[j]
    if (!p !== !q) nullMismatch++
    else if (p && q) maxErr = Math.max(maxErr, Math.abs(p.x - q.x), Math.abs(p.y - q.y))
  })
}
ok(missingFrame === 0, `every frame time comes back (missing ${missingFrame})`)
ok(nullMismatch === 0, `not-seen joints stay not seen (${nullMismatch} differ)`)
ok(maxErr <= 0.5 / 1022 + 1e-9, `largest joint error ${(maxErr * 1000).toFixed(3)} / 1000 of the frame (<= ${(500 / 1022).toFixed(3)})`)

// --- poseAt: on a stored frame it returns that frame; far away, nothing.
const f0 = frames[Math.floor(frames.length / 2)]
const at = poseAt(pose, f0.side, f0.slot, f0.t)
ok(!!at && at.every((p, j) => !p === !f0.kp[j] && (!p || Math.abs(p.x - f0.kp[j]!.x) < 0.002)), "poseAt on a stored frame gives that frame")
ok(poseAt(pose, f0.side, f0.slot, 99999) === null, "poseAt far from any frame gives nothing")

// --- Thinning.
const thin = thinPose(pose, 2)
const thinN = poseFrames(thin).length
ok(thin.fps === POSE_FPS / 2 && Math.abs(thinN - frames.length / 2) <= pose.runs.length, `thinned to ${thin.fps} fps: ${thinN} player-frames`)

// --- Bytes: per player-frame, then 5 min of doubles from the IMG_6058 session's rallies.
const bytes = jsonBytes(pose)
const perPF = bytes / frames.length
console.log(`packed ${bytes.toLocaleString()} B = ${perPF.toFixed(1)} B a player-frame (runs: ${pose.runs.length})`)
const SESS = "scripts/rally-lab/lab-data/s6058-0.json"
if (existsSync(SESS)) {
  const s = JSON.parse(readFileSync(SESS, "utf8")) as Session
  const result = buildResult(s)
  const winS = poseWindows(s, result).reduce((a, w) => a + w.end - w.start, 0)
  const span = s.range.end - s.range.start
  const n = posePlayers(s).length
  const est5 = (winS / span) * 300 * POSE_FPS * n * perPF
  const base = jsonBytes(s)
  console.log(`IMG_6058 0-300: ${span.toFixed(0)} s, rally windows ${winS.toFixed(0)} s (${((100 * winS) / span).toFixed(0)} %), ${n} players`)
  console.log(`pose for 5 min of doubles ≈ ${Math.round(est5 / 1000)} KB at ${POSE_FPS} fps, ${Math.round(est5 / 2000)} KB thinned; session without pose ${Math.round(base / 1000)} KB; cap ${SHARE_MAX / 1000} KB`)
  // Fit a session carrying a pose of that size (repeat the real runs).
  const runs = [] as typeof pose.runs
  while (runs.length * (bytes / pose.runs.length) < est5) runs.push(...pose.runs)
  const fat = { ...s, pose: { ...pose, runs } }
  const fit = fitForShare(fat)
  console.log(`fitForShare: ${fit.pose}, ${Math.round(fit.bytes / 1000)} KB`)
  ok(fit.bytes <= SHARE_MAX || fit.over, "fitForShare ends under the cap (or says it can't)")
  ok(fitForShare(s).pose === "none", "a session without pose is left alone")
} else console.log(`(no ${SESS}: 5-min estimate skipped)`)

console.log(fails ? `${fails} FAILED` : "all ok")
process.exit(fails ? 1 : 0)
