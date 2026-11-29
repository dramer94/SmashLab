// Runs the app's shuttle detector over a whole session range (not just rallies)
// and writes per-frame shuttle points. Lab only.
// usage: npx tsx scripts/rally-lab/shuttle-scan.ts <session.json> <video> <out.json>
import { readFileSync, writeFileSync } from "fs"
import { spawn, execFileSync } from "child_process"
import { defaultDetectOptions, defaultLinkOptions, detectCandidates, linkTracks, type ShuttleCandidate } from "../../lib/analysis/shuttle"

const [sessFile, video, out] = process.argv.slice(2)
const s = JSON.parse(readFileSync(sessFile, "utf8"))
const W = Number(process.env.W || 640), H = Math.round(W * 9 / 16), FPS = 30, N = W * H
const start = Number(process.env.FROM ?? s.range.start), end = Number(process.env.TO ?? s.range.end)
const off = (t: number) => (s.offCamera ?? []).some((c: any) => t >= c.start && t <= c.end)

// Empty-court background: median of 21 frames spread over the range.
const bgFrames: Uint8Array[] = []
for (let i = 0; i < 21; i++) {
  const t = start + ((i + 0.5) / 21) * (end - start)
  if (off(t)) continue
  const b = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `scale=${W}:${H}`, "-pix_fmt", "gray", "-f", "rawvideo", "-"], { maxBuffer: N * 2 })
  bgFrames.push(new Uint8Array(b))
}
const bg = new Uint8Array(N), tmp = new Uint8Array(bgFrames.length)
for (let p = 0; p < N; p++) { for (let k = 0; k < bgFrames.length; k++) tmp[k] = bgFrames[k][p]; tmp.sort(); bg[p] = tmp[tmp.length >> 1] }

const xs = s.corners.map((c: any) => c.x * W)
const minX = Math.min(...xs) - 0.12 * W, maxX = Math.max(...xs) + 0.12 * W
const allowed = (x: number, y: number) => x >= minX && x <= maxX && y > 0.02 * H
const dopt = defaultDetectOptions(W), lopt = defaultLinkOptions(W)

const ff = spawn("ffmpeg", ["-v", "error", "-ss", String(start), "-i", video, "-t", String(end - start), "-vf", `scale=${W}:${H},fps=${FPS}`, "-pix_fmt", "gray", "-f", "rawvideo", "-"])
let buf = Buffer.alloc(0)
const win: Uint8Array[] = []
const cands: ShuttleCandidate[][] = []
let f = 0
ff.stdout.on("data", (d: Buffer) => {
  buf = Buffer.concat([buf, d])
  while (buf.length >= N) {
    win.push(new Uint8Array(buf.subarray(0, N))); buf = buf.subarray(N)
    if (win.length === 3) {
      const t = start + (f + 1) / FPS
      cands.push(off(t) ? [] : detectCandidates(win[0], win[1], win[2], W, H, dopt, allowed, bg))
      win.shift(); f++
      if (f % 900 === 0) process.stderr.write(`${Math.round(f / FPS)}s `)
    }
  }
})
ff.on("close", () => {
  const pts = linkTracks([[], ...cands], lopt)
  const res = pts.map((p, i) => (p ? { t: +(start + i / FPS).toFixed(3), x: +(p.x / W).toFixed(4), y: +(p.y / H).toFixed(4) } : null)).filter(Boolean)
  writeFileSync(out, JSON.stringify(res))
  console.log("\nframes", cands.length, "shuttle points", res.length)
})
