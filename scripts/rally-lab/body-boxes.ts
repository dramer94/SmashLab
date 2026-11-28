// Body box (1280x720 px) of every tracked player every 0.5 s, for fix-identities.py.
// usage: npx tsx body-boxes.ts <session.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs"
import { applyHomography, computeHomography, markPoints } from "../../lib/analysis/geometry.ts"
const s = JSON.parse(readFileSync(process.argv[2], "utf8"))
const H = computeHomography(markPoints(s.marks), s.corners)!
const W = 1280, Hh = 720
const out: { t: number; key: string; x: number; y: number; w: number; h: number }[] = []
for (const f of s.track) {
  if (Math.round(f.t * 10) % 5) continue
  for (const side of ["far", "near"]) for (let slot = 0; slot < 2; slot++) {
    const p = f[side][slot]
    if (!p) continue
    const a = applyHomography(H, p), b = applyHomography(H, { x: p.x + 0.5, y: p.y }), c = applyHomography(H, { x: p.x, y: p.y + 0.5 })
    const ppm = Math.max(Math.hypot((b.x - a.x) * W, (b.y - a.y) * Hh), Math.hypot((c.x - a.x) * W, (c.y - a.y) * Hh)) * 2
    const h = ppm * 1.7, w = h * 0.42
    out.push({ t: f.t, key: `${side}${slot}`, x: Math.round(a.x * W - w / 2), y: Math.round(a.y * Hh - h), w: Math.round(w), h: Math.round(h) })
  }
}
writeFileSync(process.argv[3], JSON.stringify({ range: s.range, boxes: out }))
console.log(process.argv[3], out.length, "boxes")
