/**
 * Canvas layout check across a viewport matrix.
 *
 *   npm run dev            # in another shell, on :5199
 *   node tools/layout.mjs
 *
 * Asserts two things at every size: the canvas fits inside the viewport, and
 * it is centred in both axes. Exits non-zero on the first failure.
 *
 * This exists because `tools/shot.mjs` captures at a single 960x640 viewport,
 * and 960x640 happens to be the one size where zoom 2 fills the window exactly
 * — free space is zero, so both a centring bug and an overflow bug vanish. A
 * one-resolution harness cannot see either. See issue #1.
 */
import { chromium } from 'playwright';

const base = process.env.SHOT_URL || 'http://127.0.0.1:5199/lab/';
const shotDir = process.env.SHOT_DIR || null;

/** Slack in px for sub-pixel rounding when a gap is split across two sides. */
const CENTER_TOLERANCE = 2;

const VIEWPORTS = [
  ['desktop-1920', 1920, 1080],
  ['laptop-1440', 1440, 900],
  ['harness-960', 960, 640],
  ['tablet-768', 768, 1024],
  ['phone-390', 390, 844],
  ['phone-360', 360, 740],
];

const browser = await chromium.launch();
const failures = [];

for (const [name, width, height] of VIEWPORTS) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);

  const m = await page.evaluate(() => {
    const rect = document.querySelector('canvas').getBoundingClientRect();
    return {
      zoom: window.__game.scale.zoom,
      x: Math.round(rect.x), y: Math.round(rect.y),
      w: Math.round(rect.width), h: Math.round(rect.height),
      vw: window.innerWidth, vh: window.innerHeight,
    };
  });

  const gaps = { l: m.x, r: m.vw - (m.x + m.w), t: m.y, b: m.vh - (m.y + m.h) };
  const problems = [];
  if (gaps.l < 0 || gaps.r < 0) problems.push(`overflows horizontally (${gaps.l}/${gaps.r})`);
  if (gaps.t < 0 || gaps.b < 0) problems.push(`overflows vertically (${gaps.t}/${gaps.b})`);
  if (Math.abs(gaps.l - gaps.r) > CENTER_TOLERANCE) problems.push(`off-centre horizontally (${gaps.l}/${gaps.r})`);
  if (Math.abs(gaps.t - gaps.b) > CENTER_TOLERANCE) problems.push(`off-centre vertically (${gaps.t}/${gaps.b})`);

  const status = problems.length ? `FAIL — ${problems.join('; ')}` : 'ok';
  console.log(
    `${name.padEnd(14)} ${String(m.vw).padStart(4)}x${String(m.vh).padStart(4)} ` +
    `zoom ${String(m.zoom).padEnd(5)} canvas ${m.w}x${m.h}  ${status}`
  );
  if (problems.length) failures.push(`${name}: ${problems.join('; ')}`);

  if (shotDir) await page.screenshot({ path: `${shotDir}/${name}.png` });
  await page.close();
}

await browser.close();

if (failures.length) {
  console.error(`\n${failures.length} viewport(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll viewports fit and centred.');
