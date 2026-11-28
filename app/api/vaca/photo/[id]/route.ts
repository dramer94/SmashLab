import { NextResponse } from "next/server"
import { VACA_ORIGIN, vacaRoster } from "@/lib/vaca"

const MAX_BYTES = 8 * 1024 * 1024

/**
 * A VACA player's profile photo, served from our origin so the browser can read
 * its pixels (face fingerprint). Not an open proxy: the id is looked up in the
 * VACA roster and only that player's "/players/..." image on vacabc.my is fetched.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let picture: string | null = null
  try {
    picture = (await vacaRoster()).find((p) => p.id === id)?.picture ?? null
  } catch {
    return NextResponse.json({ error: "VACA unavailable" }, { status: 502 })
  }
  if (!picture) return NextResponse.json({ error: "No photo" }, { status: 404 })

  const res = await fetch(VACA_ORIGIN + picture, { next: { revalidate: 86400 } })
  const type = res.headers.get("content-type") ?? ""
  if (!res.ok || !type.startsWith("image/")) return NextResponse.json({ error: "Photo unavailable" }, { status: 502 })
  const body = await res.arrayBuffer()
  if (body.byteLength > MAX_BYTES) return NextResponse.json({ error: "Photo too large" }, { status: 502 })
  return new NextResponse(body, {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
