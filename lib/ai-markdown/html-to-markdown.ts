/**
 * html-to-markdown — turns one of OUR OWN rendered pages into plain markdown.
 *
 * Why it exists: AI agents that ask for `Accept: text/markdown` (or `<url>.md`) get the
 * same words a person sees, without layout, scripts or pictures. It must never add or
 * remove claims: it only reformats the HTML the site already serves (no cloaking).
 *
 * Dependency-free on purpose, so the identical file drops into every site.
 * Source of truth: ~/Claude-work/ai-visibility/shared/ (copied into each repo).
 */

export interface MarkdownResult {
  markdown: string
  title: string
  description: string
  canonical: string
}

interface Tok {
  kind: 'text' | 'open' | 'close'
  name: string
  text: string
  attrs: Record<string, string>
  selfClose: boolean
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
// Whole element dropped, content included.
const DROP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'canvas', 'video', 'audio', 'picture', 'object', 'embed', 'select', 'textarea', 'dialog', 'head', 'button', 'form', 'input', 'label'])
// Site chrome, dropped only when the page has no <main>.
const CHROME = new Set(['nav', 'footer', 'header', 'aside'])
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'figure', 'figcaption', 'address', 'details', 'summary', 'dl', 'dt', 'dd', 'fieldset', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'body', 'html', 'header', 'footer', 'nav', 'aside'])
const RAWTEXT = new Set(['script', 'style', 'textarea', 'title'])

const ENT: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®',
  trade: '™', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·', laquo: '«', raquo: '»', deg: '°',
  times: '×', rarr: '→', larr: '←', uarr: '↑', darr: '↓', check: '✓', zwnj: '', zwj: '', shy: '',
}

export function decodeEntities(s: string): string {
  if (s.indexOf('&') === -1) return s
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ''
      try { return String.fromCodePoint(code) } catch { return '' }
    }
    const v = ENT[e.toLowerCase()]
    return v === undefined ? m : v
  })
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const k = m[1].toLowerCase()
    if (!(k in out)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  }
  return out
}

/** Small HTML tokenizer: quotes inside tags and raw-text elements are handled. */
function tokenize(html: string): Tok[] {
  const toks: Tok[] = []
  const n = html.length
  const lower = html.toLowerCase()
  let i = 0
  const pushText = (t: string) => { if (t) toks.push({ kind: 'text', name: '', text: t, attrs: {}, selfClose: false }) }
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) { pushText(html.slice(i)); break }
    if (lt > i) pushText(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end === -1 ? n : end + 3
      continue
    }
    const next = html[lt + 1]
    if (next === '!' || next === '?') {
      const end = html.indexOf('>', lt)
      i = end === -1 ? n : end + 1
      continue
    }
    if (!next || !/[a-zA-Z/]/.test(next)) { pushText('<'); i = lt + 1; continue }
    // find the tag end, skipping quoted attribute values
    let j = lt + 1
    let q = ''
    while (j < n) {
      const c = html[j]
      if (q) { if (c === q) q = '' } else if (c === '"' || c === "'") q = c
      else if (c === '>') break
      j++
    }
    const raw = html.slice(lt + 1, j)
    i = j + 1
    if (raw[0] === '/') {
      toks.push({ kind: 'close', name: raw.slice(1).trim().toLowerCase(), text: '', attrs: {}, selfClose: false })
      continue
    }
    const nm = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(raw)
    if (!nm) continue
    const name = nm[1].toLowerCase()
    const selfClose = raw.endsWith('/') || VOID.has(name)
    toks.push({ kind: 'open', name, text: '', attrs: parseAttrs(raw.slice(nm[1].length)), selfClose })
    if (RAWTEXT.has(name) && !selfClose) {
      const close = lower.indexOf('</' + name, i)
      const end = close === -1 ? n : close
      pushText(html.slice(i, end))
      i = end
    }
  }
  return toks
}

function absUrl(href: string, base: string): string {
  const h = href.trim()
  if (!h || h[0] === '#' || /^(javascript|data|vbscript):/i.test(h)) return ''
  try { return new URL(h, base).toString() } catch { return '' }
}

function esc(s: string): string {
  return s.replace(/([\\`*_\[\]])/g, '\\$1')
}

export function htmlToMarkdown(html: string, opts: { baseUrl: string }): MarkdownResult {
  const toks = tokenize(html)

  // ---- page metadata -------------------------------------------------------
  let title = ''
  let description = ''
  let canonical = ''
  let svgDepth = 0
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]
    if (t.name === 'svg') { if (t.kind === 'open' && !t.selfClose) svgDepth++; else if (t.kind === 'close') svgDepth = Math.max(0, svgDepth - 1); continue }
    if (t.kind !== 'open' || svgDepth > 0) continue
    if (t.name === 'title' && !title && toks[k + 1]?.kind === 'text') title = decodeEntities(toks[k + 1].text).replace(/\s+/g, ' ').trim()
    else if (t.name === 'meta' && (t.attrs.name || '').toLowerCase() === 'description' && !description) description = (t.attrs.content || '').replace(/\s+/g, ' ').trim()
    else if (t.name === 'link' && (t.attrs.rel || '').toLowerCase() === 'canonical' && !canonical) canonical = absUrl(t.attrs.href || '', opts.baseUrl)
  }
  if (!canonical) canonical = opts.baseUrl

  const hasMain = toks.some((t) => t.kind === 'open' && (t.name === 'main' || t.attrs.role === 'main'))

  // ---- body walk -----------------------------------------------------------
  const out: string[] = []
  let line = ''
  const stack: { name: string; skip: boolean; main: boolean }[] = []
  let skipDepth = 0 // >0 while inside a dropped element
  let mainDepth = 0 // >0 while inside <main> (or Next.js streamed chunk)
  let pre = 0
  const lists: { ordered: boolean; n: number }[] = []
  let quote = 0
  // link state
  let linkHref = ''
  let linkStart = -1
  let linkImgAlt = ''
  // table state
  let row: string[] | null = null
  let cell: string | null = null
  let rowIsHeader = false
  let tableRows = 0
  let heading = 0 // >0 while inside h1..h6
  let afterLink = false // next word needs a space after a closed link
  const marks: number[] = [] // buffer position where each open **/* marker starts

  const emitting = () => skipDepth === 0 && (!hasMain || mainDepth > 0)
  const target = () => (cell !== null ? 'cell' : 'line')
  const add = (s: string) => {
    if (!emitting() || !s) return
    if (target() === 'cell') cell = (cell as string) + s
    else line += s
  }
  const flush = () => {
    afterLink = false
    marks.length = 0
    const t = pre ? line.replace(/\s+$/, '') : line.replace(/[ \t\u00a0]+/g, ' ').trim()
    line = ''
    if (!t) return
    out.push('> '.repeat(quote) + t)
  }
  const buf = () => (cell !== null ? cell : line)
  const setBuf = (v: string) => { if (cell !== null) cell = v; else line = v }
  const openMark = (m: string) => { marks.push(buf().length); add(m) }
  // An emphasis pair with nothing inside (icon fonts, empty spans) is removed instead of leaving "**".
  const closeMark = (m: string) => {
    const pos = marks.pop()
    const b = buf()
    if (pos === undefined || pos > b.length || !b.startsWith(m, pos)) return // buffer was flushed in between: no closer
    const inner = b.slice(pos + m.length)
    if (!inner.trim()) { setBuf(b.slice(0, pos)); return }
    const trail = inner.length - inner.trimEnd().length
    setBuf(b.slice(0, b.length - trail) + m + (trail ? ' ' : ''))
  }
  const blank = () => {
    flush()
    if (out.length && out[out.length - 1] !== '') out.push('')
  }

  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]

    if (t.kind === 'text') {
      if (!emitting()) continue
      if (pre) { add(decodeEntities(t.text)); continue }
      const txt = decodeEntities(t.text).replace(/\s+/g, ' ')
      if (txt === ' ' && (target() === 'line' ? line === '' || line.endsWith(' ') : (cell as string).endsWith(' '))) continue
      add((afterLink && /^[\p{L}\p{N}]/u.test(txt) ? ' ' : '') + esc(txt))
      afterLink = false
      continue
    }

    if (t.kind === 'open') {
      const a = t.attrs
      const streamed = a.hidden !== undefined && /^S:/.test(a.id || '') // Next.js streamed content
      const hidden = (a.hidden !== undefined && !streamed) || a['aria-hidden'] === 'true' || /display\s*:\s*none/i.test(a.style || '')
      const isMain = t.name === 'main' || a.role === 'main' || streamed
      const drop = DROP.has(t.name) || hidden || (!hasMain && CHROME.has(t.name)) || (hasMain && mainDepth > 0 && t.name === 'nav')
      if (!t.selfClose) {
        stack.push({ name: t.name, skip: drop, main: isMain })
        if (drop) skipDepth++
        if (isMain) mainDepth++
      }
      if (drop || !emitting()) continue

      switch (t.name) {
        case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
          blank(); add('#'.repeat(Number(t.name[1])) + ' '); heading++; break
        case 'br': if (target() === 'cell' || heading) add(' '); else flush(); break
        case 'hr': blank(); out.push('---', ''); break
        case 'li': {
          flush()
          const l = lists[lists.length - 1]
          const indent = '  '.repeat(Math.max(0, lists.length - 1))
          add(indent + (l && l.ordered ? `${++l.n}. ` : '- '))
          break
        }
        case 'ul': case 'ol':
          if (lists.length === 0) blank(); else flush()
          lists.push({ ordered: t.name === 'ol', n: 0 }); break
        case 'blockquote': blank(); quote++; break
        case 'pre': blank(); out.push('```'); pre++; break
        case 'code': if (!pre) add('`'); break
        case 'strong': case 'b': openMark('**'); break
        case 'em': case 'i': openMark('*'); break
        case 'a':
          if (afterLink) add(' ')
          afterLink = false
          linkHref = absUrl(a.href || '', opts.baseUrl)
          linkStart = target() === 'cell' ? (cell as string).length : line.length
          linkImgAlt = ''
          break
        case 'img':
          // text-only output: pictures are left out; keep alt text only as a link label
          if (linkStart >= 0 && a.alt) linkImgAlt = a.alt
          break
        case 'table': blank(); tableRows = 0; break
        case 'tr': flush(); row = []; rowIsHeader = false; break
        case 'th': case 'td': if (row) { cell = ''; if (t.name === 'th') rowIsHeader = true } break
        default:
          if (BLOCK.has(t.name)) { if (cell !== null) add(' '); else blank() }
      }
      continue
    }

    // ---- close tag ----
    let idx = -1
    for (let s = stack.length - 1; s >= 0; s--) if (stack[s].name === t.name) { idx = s; break }
    if (idx === -1) continue
    const wasEmitting = emitting()
    for (let s = stack.length - 1; s >= idx; s--) {
      const f = stack.pop()!
      if (f.skip) skipDepth--
      if (f.main) { if (wasEmitting && skipDepth === 0) blank(); mainDepth-- }
    }
    if (!wasEmitting) continue

    switch (t.name) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': heading = Math.max(0, heading - 1); blank(); break
      case 'li': flush(); break
      case 'ul': case 'ol': lists.pop(); if (lists.length === 0) blank(); else flush(); break
      case 'blockquote': flush(); quote = Math.max(0, quote - 1); out.push(''); break
      case 'pre': flush(); pre = Math.max(0, pre - 1); out.push('```', ''); break
      case 'code': if (!pre) add('`'); break
      case 'strong': case 'b': closeMark('**'); break
      case 'em': case 'i': closeMark('*'); break
      case 'a': {
        if (linkStart < 0) break
        const buf: string = target() === 'cell' ? (cell as string) : line
        let label: string = buf.slice(linkStart).replace(/\s+/g, ' ').trim()
        if (!label && linkImgAlt) label = esc(linkImgAlt.trim())
        const head: string = buf.slice(0, linkStart)
        const rebuilt: string = label ? (linkHref ? `${head}[${label}](${linkHref})` : head + label) : head
        if (target() === 'cell') cell = rebuilt; else line = rebuilt
        linkStart = -1; linkHref = ''
        afterLink = !!label
        break
      }
      case 'th': case 'td':
        if (row && cell !== null) { row.push(cell.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()); cell = null }
        break
      case 'tr':
        if (row && row.length) {
          out.push('| ' + row.join(' | ') + ' |')
          if (tableRows === 0) out.push('|' + row.map(() => ' --- ').join('|') + '|')
          tableRows++
        }
        row = null; cell = null; void rowIsHeader
        break
      case 'table': out.push(''); break
      default:
        if (BLOCK.has(t.name)) { if (cell !== null) add(' '); else blank() }
    }
  }
  flush()

  // ---- tidy ----------------------------------------------------------------
  const tidy: string[] = []
  for (const l of out) {
    const s = l.replace(/``/g, '').replace(/[ \t]+$/g, '')
    if (s === '' && (tidy.length === 0 || tidy[tidy.length - 1] === '')) continue
    if (/^(#{1,6}|[-*]|\d+\.|>)\s*$/.test(s.trim())) continue // empty heading / bullet
    tidy.push(s)
  }
  while (tidy.length && tidy[tidy.length - 1] === '') tidy.pop()

  const fm = ['---', `title: ${JSON.stringify(title)}`]
  if (description) fm.push(`description: ${JSON.stringify(description)}`)
  fm.push(`url: ${canonical}`, '---', '')
  return { markdown: fm.join('\n') + '\n' + tidy.join('\n') + '\n', title, description, canonical }
}
