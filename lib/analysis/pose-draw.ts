// Draws body lines (skeletons) on the video overlay. Filled in by the pose job; a no-op until then.
import type { Session, Side } from "./types"

export function drawPose(
  _ctx: CanvasRenderingContext2D,
  _session: Session,
  _t: number,
  _map: { vx(x: number): number; vy(y: number): number; wu: number; colors: Record<Side, string> },
): void {}
