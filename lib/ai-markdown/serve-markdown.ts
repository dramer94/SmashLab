/**
 * serve-markdown — answers "give me this page as markdown" for one of our own pages.
 *
 * It fetches the SAME public page a person would get (no cookies, no auth forwarded),
 * converts it with html-to-markdown, and returns text/markdown. Same content, different
 * format: never add bot-only text here.
 *
 * Framework-agnostic (web Request/Response), so Next route handlers and Express can both use it.
 * Source of truth: ~/Claude-work/ai-visibility/shared/ (copied into each repo).
 */
import { htmlToMarkdown } from './html-to-markdown'

export interface AiMarkdownConfig {
  /** e.g. "https://rallylah.win" — used when the request host is not one of `hosts`. */
  canonicalOrigin: string
  /** Hostnames this app really serves. Anything else falls back to canonicalOrigin (blocks SSRF via Host header). */
  hosts: string[]
  /** Path prefixes that must never be converted (private or non-page areas). /api and /_next are always denied. */
  deny: string[]
  /** Optional: fetch from here instead of the public origin, e.g. "http://127.0.0.1:3000". */
  internalOrigin?: string
}

const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 100
const MAX_CACHE_BYTES = 300 * 1024
const MAX_HTML_BYTES = 6 * 1024 * 1024
const ALWAYS_DENY = ['/api', '/_next', '/ai-md']

interface Entry { at: number; status: number; body: string; canonical: string }
const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<Entry>>()

function plain(status: number, msg: string): Response {
  return new Response(msg + '\n', {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex', vary: 'Accept', 'cache-control': 'no-store' },
  })
}

/** Returns a clean absolute path ("/a/b") or null when the request is not a page we convert. */
export function normalisePath(raw: string, deny: string[]): string | null {
  let p = raw || '/'
  try { p = decodeURI(p) } catch { return null }
  if (p.length > 300 || /[\u0000-\u001f\\]/.test(p) || p.includes('..') || p.includes('?') || p.includes('#')) return null
  if (p[0] !== '/') p = '/' + p
  p = p.replace(/\/{2,}/g, '/')
  if (p.endsWith('.md')) p = p.slice(0, -3)
  if (p === '/index' || p === '') p = '/'
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  if (/\.[a-z0-9]{1,5}$/i.test(p)) return null // files (.png, .xml, .txt ...) are not pages
  const lower = p.toLowerCase()
  for (const d of [...ALWAYS_DENY, ...deny]) {
    const dd = d.toLowerCase().replace(/\/$/, '')
    if (dd && (lower === dd || lower.startsWith(dd + '/'))) return null
  }
  return p
}

function pickOrigin(request: Request, cfg: AiMarkdownConfig): string {
  const h = request.headers
  const host = (h.get('x-forwarded-host') || h.get('host') || '').split(',')[0].trim().toLowerCase()
  if (cfg.hosts.map((x) => x.toLowerCase()).includes(host)) return 'https://' + host
  if (process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return 'http://' + host
  return cfg.canonicalOrigin.replace(/\/$/, '')
}

async function load(origin: string, path: string, cfg: AiMarkdownConfig): Promise<Entry> {
  const publicUrl = origin + path
  const fetchUrl = (cfg.internalOrigin ? cfg.internalOrigin.replace(/\/$/, '') : origin) + path
  const headers: Record<string, string> = {
    accept: 'text/html',
    'user-agent': 'Mozilla/5.0 (compatible; SiteMarkdown/1.0; same-site text version)',
  }
  if (cfg.internalOrigin) {
    headers['x-forwarded-host'] = new URL(origin).host
    headers['x-forwarded-proto'] = new URL(origin).protocol.replace(':', '')
  }
  const res = await fetch(fetchUrl, { headers, redirect: 'follow', signal: AbortSignal.timeout(15000), cache: 'no-store' })
  // a redirect that left our own site (login provider, other domain) is not a page of ours
  const finalHost = new URL(res.url || fetchUrl).host.toLowerCase()
  const okHosts = [new URL(origin).host, ...(cfg.internalOrigin ? [new URL(cfg.internalOrigin).host] : []), ...cfg.hosts].map((x) => x.toLowerCase())
  if (!okHosts.includes(finalHost)) return { at: Date.now(), status: 404, body: '', canonical: publicUrl }
  if (res.status !== 200) return { at: Date.now(), status: res.status === 404 ? 404 : 502, body: '', canonical: publicUrl }
  if (!(res.headers.get('content-type') || '').includes('text/html')) return { at: Date.now(), status: 406, body: '', canonical: publicUrl }
  const html = await res.text()
  if (html.length > MAX_HTML_BYTES) return { at: Date.now(), status: 413, body: '', canonical: publicUrl }
  const finalPath = new URL(res.url || fetchUrl).pathname
  const r = htmlToMarkdown(html, { baseUrl: origin + finalPath })
  return { at: Date.now(), status: 200, body: r.markdown, canonical: r.canonical }
}

/**
 * The page to convert comes from `?path=/the/page` when present, otherwise from the request's own pathname.
 * (In Next 15/16 route handlers `request.url` is the ORIGINAL url, not the rewritten one, so the rewrite's
 * query never arrives: the pathname is the reliable source. A direct hit on /ai-md means the home page.)
 */
export async function serveMarkdown(request: Request, cfg: AiMarkdownConfig): Promise<Response> {
  const u = new URL(request.url)
  const raw = u.searchParams.get('path') ?? (u.pathname === '/ai-md' ? '/' : u.pathname)
  const path = normalisePath(raw, cfg.deny)
  if (!path) return plain(404, 'No text version for this address.')
  const origin = pickOrigin(request, cfg)
  const key = origin + path

  let entry = cache.get(key)
  if (!entry || Date.now() - entry.at > TTL_MS) {
    let p = inflight.get(key)
    if (!p) {
      p = load(origin, path, cfg).finally(() => inflight.delete(key))
      inflight.set(key, p)
    }
    try { entry = await p } catch { return plain(502, 'Could not read the page just now.') }
    if (entry.status === 200 && entry.body.length <= MAX_CACHE_BYTES) {
      if (cache.size >= MAX_ENTRIES) { const oldest = cache.keys().next().value; if (oldest !== undefined) cache.delete(oldest) }
      cache.set(key, entry)
    }
  }
  if (entry.status !== 200) return plain(entry.status, entry.status === 404 ? 'Page not found.' : 'No text version for this address.')

  return new Response(entry.body, {
    status: 200,
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      vary: 'Accept',
      'x-robots-tag': 'noindex', // the HTML page is the one search engines should index
      link: `<${entry.canonical}>; rel="canonical"`,
      'cache-control': 'public, max-age=300, s-maxage=600',
      'x-markdown-tokens': String(Math.ceil(entry.body.length / 4)),
    },
  })
}

// ---- llms.txt ---------------------------------------------------------------

export interface LlmsSection { title: string; links: { title: string; url: string; note?: string }[] }

/** Builds an llms.txt body (https://llmstxt.org): name, one-line summary, then sections of links. */
export function buildLlmsTxt(input: { name: string; summary: string; details?: string[]; sections: LlmsSection[] }): string {
  const out: string[] = [`# ${input.name}`, '', `> ${input.summary}`, '']
  for (const d of input.details || []) out.push(d, '')
  for (const s of input.sections) {
    if (!s.links.length) continue
    out.push(`## ${s.title}`, '')
    for (const l of s.links) out.push(`- [${l.title}](${l.url})${l.note ? `: ${l.note}` : ''}`)
    out.push('')
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
