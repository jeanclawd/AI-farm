/**
 * Screenshot + frame-stat harness.
 *
 *   npm run dev                       # in another shell, on :5199
 *   node tools/shot.mjs out.png 4000 '?time=0.79&weather=storm&daylen=9000'
 *
 * The third argument is passed straight through to the game's URL overrides
 * (see WorldScene.applyUrlOverrides), so any hour of the day/night cycle and
 * any weather can be pinned for a repeatable capture.
 */
import { chromium } from 'playwright';

const out = process.argv[2] || 'shot.png';
const waitMs = Number(process.argv[3] || 4000);
const query = process.argv[4] || '';
// Must match vite's `base` (see vite.config.ts) or the dev server 404s.
const base = process.env.SHOT_URL || 'http://127.0.0.1:5199/lab/';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 });

const log = [];
page.on('console', m => {
  const t = m.text();
  if (t.includes('GPU stall') || t.includes('GL Driver Message')) return;
  if (m.type() === 'error' || m.type() === 'warning' || t.startsWith('[boot]')) log.push(`[${m.type()}] ${t}`);
});
page.on('pageerror', e => log.push(`[pageerror] ${e.message}`));

await page.goto(base + query, { waitUntil: 'networkidle' });
await page.waitForTimeout(waitMs);

const stats = await page.evaluate(() => new Promise(res => {
  const g = window.__game;
  let n = 0;
  const t0 = performance.now();
  const tick = () => {
    n++;
    if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
    else res({
      rafFps: Math.round(n / ((performance.now() - t0) / 1000)),
      phaserFps: Math.round(g.loop.actualFps),
      textures: Object.keys(g.textures.list).length,
      displayObjects: g.scene.scenes.reduce((a, s) => a + (s.children ? s.children.length : 0), 0),
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    });
  };
  requestAnimationFrame(tick);
}));

await page.screenshot({ path: out });
console.log('STATS  ', JSON.stringify(stats));
console.log('CONSOLE', log.length ? '\n' + log.join('\n') : 'clean');
await browser.close();
