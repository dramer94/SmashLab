// VACA club roster (https://vacabc.my), used to name players in a Rally Analysis.
// Server-only: the browser reaches VACA through /api/vaca/* (CORS, and so the
// photo proxy can only ever fetch VACA player photos, never an arbitrary URL).
// The VACA players agreed to their profile photos being used for face matching.

export const VACA_ORIGIN = "https://vacabc.my"

export interface VacaPlayer {
  id: string
  name: string
  /** Path on vacabc.my, e.g. "/players/SYAFIQ.jpg", or null. */
  picture: string | null
}

interface RawPlayer {
  id?: unknown
  name?: unknown
  profilePicture?: unknown
  active?: unknown
  isJoker?: unknown
}

/** A safe same-site image path: "/players/<file>.<jpg|jpeg|png|webp>" (+ optional "?v=<digits>"), nothing else. */
function safePicture(p: unknown): string | null {
  if (typeof p !== "string") return null
  return /^\/players\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(jpe?g|png|webp)(\?v=\d+)?$/i.test(p) ? p : null
}

/** Active, non-joker VACA players (cached for an hour). */
export async function vacaRoster(): Promise<VacaPlayer[]> {
  const res = await fetch(`${VACA_ORIGIN}/api/players`, { next: { revalidate: 3600 } })
  if (!res.ok) throw new Error(`VACA players: HTTP ${res.status}`)
  const raw = (await res.json()) as RawPlayer[]
  if (!Array.isArray(raw)) throw new Error("VACA players: unexpected response")
  return raw
    .filter((p) => p.active === true && p.isJoker !== true && typeof p.id === "string" && typeof p.name === "string")
    .map((p) => ({ id: p.id as string, name: (p.name as string).trim(), picture: safePicture(p.profilePicture) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
