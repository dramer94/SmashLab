import { NextResponse } from "next/server"
import { vacaRoster } from "@/lib/vaca"

export const revalidate = 3600

/** Active VACA players with a proxied photo URL: [{ id, name, photo }]. */
export async function GET() {
  try {
    const players = await vacaRoster()
    return NextResponse.json(
      players.map((p) => ({
        id: p.id,
        name: p.name,
        // The picture path is in the URL so a new photo gets a new (cache) key.
        photo: p.picture ? `/api/vaca/photo/${encodeURIComponent(p.id)}?v=${encodeURIComponent(p.picture)}` : null,
      })),
      { headers: { "Cache-Control": "public, max-age=600, stale-while-revalidate=3600" } }
    )
  } catch {
    return NextResponse.json({ error: "Could not reach the VACA player list." }, { status: 502 })
  }
}
