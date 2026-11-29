/** Optional YouTube copy of the session video, for the shared results page. */
export interface YouTubeLink {
  /** The 11-character video id. */
  id: string
  /** Seconds to add to analysis time to get YouTube time (if the upload was trimmed). Default 0. */
  offsetS?: number
}

const ID = /^[A-Za-z0-9_-]{11}$/

/**
 * The video id from a YouTube link or a bare id, or null.
 * Accepts youtube.com/watch?v=, youtu.be/, youtube.com/shorts/, /embed/, /live/
 * (with or without www./m./music.) and the 11-character id on its own.
 */
export function parseYouTubeId(input: string): string | null {
  const s = input.trim()
  if (ID.test(s)) return s
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "")
  let id: string | null = null
  if (host === "youtu.be") id = u.pathname.split("/")[1] ?? null
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v")
    else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)
      id = m ? m[1] : null
    }
  }
  return id && ID.test(id) ? id : null
}

/** Re-validate a stored/posted value: a clean link, or undefined for anything else. */
export function cleanYouTube(x: unknown): YouTubeLink | undefined {
  if (!x || typeof x !== "object") return undefined
  const { id, offsetS } = x as { id?: unknown; offsetS?: unknown }
  if (typeof id !== "string" || !ID.test(id)) return undefined
  const off = typeof offsetS === "number" && Number.isFinite(offsetS) ? Math.max(-86400, Math.min(86400, Math.round(offsetS * 1000) / 1000)) : 0
  return off ? { id, offsetS: off } : { id }
}
