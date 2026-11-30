// Draws body lines (skeletons) on the video overlay, from the optional pose scan
// (Session.pose, pose.ts). Called by telemetry.ts after the rings and name tags.
// Nothing is drawn without a scan, or when no stored frame is within 0.3 s.
import { BONES, poseAt, unpackPose } from "./pose"
import type { PoseTrack, Session, Side } from "./types"

const players = new WeakMap<PoseTrack, { side: Side; slot: number }[]>()

function whoIsIn(pose: PoseTrack) {
  let list = players.get(pose)
  if (!list) {
    const seen = new Set<string>()
    list = []
    for (const r of unpackPose(pose)) {
      const k = `${r.side}${r.slot}`
      if (!seen.has(k)) { seen.add(k); list.push({ side: r.side, slot: r.slot }) }
    }
    players.set(pose, list)
  }
  return list
}

export function drawPose(
  ctx: CanvasRenderingContext2D,
  session: Session,
  t: number,
  map: { vx(x: number): number; vy(y: number): number; wu: number; colors: Record<Side, string> },
): void {
  const pose = session.pose
  if (!pose?.runs?.length) return
  const { vx, vy, wu, colors } = map
  ctx.save()
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  for (const { side, slot } of whoIsIn(pose)) {
    const kp = poseAt(pose, side, slot, t, 0.3)
    if (!kp) continue
    ctx.strokeStyle = colors[side]
    ctx.shadowColor = colors[side]
    ctx.shadowBlur = 6 * wu
    ctx.lineWidth = 2 * wu
    ctx.globalAlpha = 0.9
    ctx.beginPath()
    let any = false
    for (const [a, b] of BONES) {
      const p = kp[a], q = kp[b]
      if (!p || !q) continue
      ctx.moveTo(vx(p.x), vy(p.y))
      ctx.lineTo(vx(q.x), vy(q.y))
      any = true
    }
    if (any) ctx.stroke()
    // Head: a small dot at the nose when it was seen.
    const nose = kp[0]
    if (nose) {
      ctx.shadowBlur = 0
      ctx.fillStyle = colors[side]
      ctx.beginPath()
      ctx.arc(vx(nose.x), vy(nose.y), 2.5 * wu, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}
