// node --experimental-strip-types --test html-to-markdown.test.ts   (in a repo: adjust the import paths / runner)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlToMarkdown } from './html-to-markdown'
import { normalisePath, buildLlmsTxt } from './serve-markdown'

const page = (body: string, head = '') => `<!DOCTYPE html><html><head><title>T &amp; Co</title><meta name="description" content="Desc">${head}</head><body>${body}</body></html>`
const md = (body: string, head = '') => htmlToMarkdown(page(body, head), { baseUrl: 'https://x.test/a/b' }).markdown

test('front matter carries title, description, canonical', () => {
  const r = htmlToMarkdown(page('<main><p>Hi</p></main>', '<link rel="canonical" href="/c">'), { baseUrl: 'https://x.test/a' })
  assert.equal(r.title, 'T & Co')
  assert.equal(r.canonical, 'https://x.test/c')
  assert.match(r.markdown, /^---\ntitle: "T & Co"\ndescription: "Desc"\nurl: https:\/\/x\.test\/c\n---\n/)
})

test('headings, paragraphs, bold, links become markdown; links are absolute', () => {
  const out = md('<main><h1>Big<br>Title</h1><p>Hello <b>world</b> <a href="/go">go</a>next</p></main>')
  assert.match(out, /^# Big Title$/m)
  assert.match(out, /Hello \*\*world\*\* \[go\]\(https:\/\/x\.test\/go\) next/)
})

test('scripts, styles, nav inside main, buttons and hidden parts are dropped', () => {
  const out = md('<nav>MENU</nav><main><script>var a="<p>x</p>"</script><style>.a{}</style><nav>CRUMB</nav><button>Click</button><div hidden>SECRET</div><div aria-hidden="true">DECOR</div><p>Keep</p></main><footer>FOOT</footer>')
  for (const gone of ['MENU', 'var a', '.a{', 'CRUMB', 'Click', 'SECRET', 'DECOR', 'FOOT']) assert.ok(!out.includes(gone), gone)
  assert.match(out, /Keep/)
})

test('without <main>, site chrome is dropped but content kept', () => {
  const out = md('<header>HEAD</header><nav>MENU</nav><div><p>Body text</p></div><footer>FOOT</footer>')
  assert.ok(!out.includes('MENU') && !out.includes('FOOT') && !out.includes('HEAD'))
  assert.match(out, /Body text/)
})

test('lists and tables', () => {
  const out = md('<main><ul><li>One</li><li>Two</li></ul><ol><li>A</li><li>B</li></ol><table><tr><th>N</th><th>V</th></tr><tr><td>a|b</td><td>1</td></tr></table></main>')
  assert.match(out, /^- One\n- Two$/m)
  assert.match(out, /^1\. A\n2\. B$/m)
  assert.match(out, /\| N \| V \|\n\| --- \| --- \|\n\| a\\\|b \| 1 \|/)
})

test('pictures are left out; an image-only link keeps its alt as the label', () => {
  const out = md('<main><img src="/a.png" alt="A photo"><a href="/p"><img src="/b.png" alt="Poster"></a></main>')
  assert.ok(!out.includes('a.png') && !out.includes('A photo'))
  assert.match(out, /\[Poster\]\(https:\/\/x\.test\/p\)/)
})

test('Next.js streamed chunks (hidden div id="S:0") are kept', () => {
  const out = md('<main><p>Shell</p></main><div hidden id="S:0"><p>Streamed text</p></div>')
  assert.match(out, /Streamed text/)
})

test('entities and attribute quotes containing ">"', () => {
  const out = md('<main><p data-x="a > b">Caf&eacute; &amp; &#8211; &#x2713; 5 &lt; 6</p></main>')
  assert.match(out, /&eacute; & – ✓ 5 < 6/)
})

test('normalisePath: accepts pages, strips .md, blocks private and odd paths', () => {
  const deny = ['/admin', '/dashboard']
  assert.equal(normalisePath('/', deny), '/')
  assert.equal(normalisePath('/index.md', deny), '/')
  assert.equal(normalisePath('blog/post.md', deny), '/blog/post')
  assert.equal(normalisePath('/blog/', deny), '/blog')
  for (const bad of ['/api/x', '/_next/static/a', '/admin', '/Admin/users', '/dashboard/1', '/a/../b', '/logo.png', '/sitemap.xml', '/a?b=1', '/%E0%A4%A']) assert.equal(normalisePath(bad, deny), null, bad)
  assert.equal(normalisePath('/administrator', deny), '/administrator')
})

test('buildLlmsTxt', () => {
  const t = buildLlmsTxt({ name: 'Site', summary: 'What it is.', sections: [{ title: 'Pages', links: [{ title: 'Home', url: 'https://x.test/', note: 'start' }] }, { title: 'Empty', links: [] }] })
  assert.equal(t, '# Site\n\n> What it is.\n\n## Pages\n\n- [Home](https://x.test/): start\n')
})

test('title streamed into <body> (Next 15.5+) is found; <title> inside an <svg> icon is ignored', () => {
  const html = '<!DOCTYPE html><html><head></head><body><svg><title>Icon</title></svg><main><p>Hi</p></main><title>Real title</title><meta name="description" content="Real desc"><link rel="canonical" href="https://x.test/real"></body></html>'
  const r = htmlToMarkdown(html, { baseUrl: 'http://localhost:1/x' })
  assert.equal(r.title, 'Real title')
  assert.equal(r.description, 'Real desc')
  assert.equal(r.canonical, 'https://x.test/real')
})
