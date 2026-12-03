// usage: node run-seg.js <video> <from> <to> <markT> '<corners json>' <outSession>
const { chromium } = require('playwright');
const [file, from, to, markT, cornersJson, out] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined, args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage({ viewport: { width: 1440, height: 1100 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:3000') + '/analysis', { waitUntil: 'networkidle' });
  await p.evaluate(() => localStorage.clear());
  await p.setInputFiles('input[type=file][accept^="video"]', file);
  await p.getByText('Mark the court').first().waitFor();
  await p.getByRole('button', { name: 'doubles', exact: true }).click();
  await p.getByRole('button', { name: 'Two court lines' }).click();
  await p.getByLabel(/Farther line/).selectOption('farShort');
  await p.getByLabel(/Nearer line/).selectOption('nearShort');
  await p.locator('input[type=range]').first().fill(markT); await p.waitForTimeout(1500);
  await p.getByText('Clear and tap corners').click();
  const r = await p.locator('svg.cursor-crosshair').boundingBox(); const M = 0.1;
  const pts = JSON.parse(cornersJson), at = ([x, y]) => [r.x + (x / 1280 + M) / (1 + 2 * M) * r.width, r.y + (y / 720 + M) / (1 + 2 * M) * r.height];
  const close = pts.some((a, i) => pts.some((b, j) => i < j && Math.hypot(a[0] - b[0], a[1] - b[1]) < 120));
  if (!close) for (const c of pts) await p.mouse.click(...at(c));
  else {
    // A small court (e.g. a back court): a tap next to an existing point grabs that point
    // instead of adding one. Tap the points spread out from their centre, then drag each home.
    const cx = pts.reduce((s, c) => s + c[0], 0) / 4, cy = pts.reduce((s, c) => s + c[1], 0) / 4;
    const spread = pts.map(([x, y]) => [cx + (x - cx) * 4, cy + (y - cy) * 4]);
    for (const c of spread) await p.mouse.click(...at(c));
    for (let i = 0; i < 4; i++) { await p.mouse.move(...at(spread[i])); await p.mouse.down(); await p.mouse.move(...at(pts[i]), { steps: 8 }); await p.mouse.up(); }
  }
  await p.getByLabel('From (s)').fill(from);
  await p.getByLabel('To (s)').fill(to);
  const t0 = Date.now();
  await p.getByRole('button', { name: /Analyse video/ }).click();
  // Stop on an app error (e.g. the phone moved) instead of waiting for results forever.
  const outcome = await Promise.race([
    p.getByText('Shot sensitivity').waitFor({ timeout: 1500000 }).then(() => 'ok'),
    p.getByText(/camera moves in most of this clip|Court marks do not form/).first().waitFor({ timeout: 1500000 }).then(() => 'error'),
  ]);
  if (outcome === 'error') { console.log('APP ERROR:', (await p.getByText(/camera moves in most of this clip|Court marks do not form/).first().innerText()).slice(0, 200)); await b.close(); process.exit(2); }
  await p.waitForFunction(() => !!localStorage.getItem('smashlab.analysis.index'), null, { timeout: 30000 });
  const s = await p.evaluate(() => { const k = JSON.parse(localStorage.getItem('smashlab.analysis.index'))[0].id; return JSON.parse(localStorage.getItem('smashlab.analysis.' + k)) });
  require('fs').mkdirSync(require('path').dirname(out), { recursive: true }); require('fs').writeFileSync(out, JSON.stringify(s));
  console.log(out, 'took', Math.round((Date.now() - t0) / 1000), 's; detection', JSON.stringify(s.detection), 'colors', JSON.stringify(s.playerColors));
  await b.close();
})();
