/**
 * Procedural sprite atlases: props, crops, agents, and the small FX textures
 * the particle emitters chew through.
 *
 * Two rules keep everything looking like one hand:
 *  - light comes from the upper-left, so every volume gets a lighter top-left
 *    and a `soil0`-ish underside;
 *  - nothing gets a black outline. Silhouettes are separated by a darker step
 *    of the object's *own* ramp, which is what keeps the frame warm.
 */

import Phaser from 'phaser';
import { P, AGENT_RAMPS, CROP_RAMPS } from './palette';
import { Pix, makeCanvas, sliceGrid, rng } from './gfx';

// --- props -----------------------------------------------------------------

export const PROP_KEY = 'props';
export const PROP_W = 32;
export const PROP_H = 48;
export const PROP = { TREE_A: 0, TREE_B: 1, TREE_C: 2, ROCK: 3, SCARECROW: 4, SIGN: 5 } as const;

function tree(pix: Pix, ox: number, oy: number, seed: number, tall: boolean) {
  const r = rng(seed);
  const baseY = oy + PROP_H - 2;
  const trunkH = tall ? 16 : 12;

  // trunk
  const tx = ox + 15;
  pix.rect(tx - 2, baseY - trunkH, 5, trunkH, P.wood1);
  pix.rect(tx - 2, baseY - trunkH, 1, trunkH, P.wood3);
  pix.rect(tx + 2, baseY - trunkH, 1, trunkH, P.wood0);
  pix.px(tx, baseY - trunkH + 5, P.wood0);
  pix.px(tx - 1, baseY - trunkH + 9, P.wood2);
  // roots flaring into the grass
  pix.rect(tx - 4, baseY - 2, 3, 2, P.wood1);
  pix.rect(tx + 2, baseY - 2, 3, 2, P.wood1);
  pix.ellipse(tx, baseY, 7, 2, P.grass1, 0.6);

  // canopy: overlapping discs, dark base then two lit passes offset up-left
  const cy = baseY - trunkH - (tall ? 9 : 7);
  const blobs: [number, number, number][] = [];
  const n = 5 + ((r() * 2) | 0);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.5;
    blobs.push([tx + Math.cos(a) * (7 + r() * 3), cy + Math.sin(a) * (5 + r() * 2), 5 + r() * 3]);
  }
  blobs.push([tx, cy, 9]);
  for (const [bx, by, br] of blobs) pix.disc(bx, by, br, P.grass0);
  for (const [bx, by, br] of blobs) pix.disc(bx - 1, by - 1, br - 1, P.leaf1);
  for (const [bx, by, br] of blobs) pix.disc(bx - 2, by - 2, br - 2.4, P.leaf2);
  for (const [bx, by, br] of blobs) if (br > 6) pix.disc(bx - 3, by - 3.5, br - 4, P.leaf3);
  // leaf speckle for texture
  for (let i = 0; i < 26; i++) {
    const a = r() * Math.PI * 2, d = r() * 11;
    pix.px(tx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.75, r() > 0.5 ? P.leaf3 : P.grass0, 0.7);
  }
}

function rock(pix: Pix, ox: number, oy: number) {
  const bx = ox + 16, by = oy + PROP_H - 4;
  pix.ellipse(bx, by + 2, 9, 3, P.grass1, 0.5);
  // faceted block: three flat planes, no gradient
  pix.rect(bx - 8, by - 7, 16, 8, P.stone1);
  pix.rect(bx - 7, by - 10, 13, 5, P.stone1);
  pix.rect(bx - 6, by - 11, 10, 4, P.stone2);
  pix.rect(bx - 5, by - 12, 7, 3, P.stone3);
  pix.rect(bx - 8, by - 1, 16, 2, P.stone0);
  pix.line(bx + 1, by - 11, bx + 4, by - 2, P.stone0, 0.8);
  pix.px(bx - 4, by - 10, P.stone4);
  pix.px(bx - 3, by - 11, P.stone4);
  pix.px(bx + 5, by - 6, P.stone0);
}

function scarecrow(pix: Pix, ox: number, oy: number) {
  const cx = ox + 16, by = oy + PROP_H - 3;
  pix.ellipse(cx, by + 1, 6, 2, P.grass1, 0.5);
  // post + crossbar
  pix.rect(cx - 1, by - 26, 3, 26, P.wood2);
  pix.rect(cx - 1, by - 26, 1, 26, P.wood3);
  pix.rect(cx - 9, by - 20, 19, 2, P.wood2);
  pix.rect(cx - 9, by - 20, 19, 1, P.wood3);
  // straw wrists
  for (const sx of [cx - 10, cx + 8]) {
    pix.rect(sx, by - 19, 3, 4, P.wheat2);
    pix.px(sx + 1, by - 15, P.wheat1);
  }
  // shirt
  pix.rect(cx - 7, by - 21, 15, 12, P.red1);
  pix.rect(cx - 7, by - 21, 15, 1, P.red2);
  pix.rect(cx - 7, by - 10, 15, 1, P.red0);
  for (let i = 0; i < 4; i++) pix.px(cx - 5 + i * 4, by - 17, P.red0);
  pix.dither(cx - 7, by - 16, 15, 6, P.red0, 0.25, 1);
  // straw poking out the hem
  for (let i = 0; i < 7; i++) pix.px(cx - 6 + i * 2, by - 8, P.wheat2);
  // sack head
  pix.rect(cx - 5, by - 30, 11, 10, P.parch2);
  pix.rect(cx - 5, by - 30, 11, 1, P.parch3);
  pix.rect(cx - 5, by - 21, 11, 1, P.parch0);
  pix.rect(cx - 4, by - 27, 2, 2, P.ink2);
  pix.rect(cx + 2, by - 27, 2, 2, P.ink2);
  pix.rect(cx - 3, by - 24, 6, 1, P.ink2);
  // hat
  pix.rect(cx - 9, by - 31, 19, 2, P.wheat2);
  pix.rect(cx - 9, by - 30, 19, 1, P.wheat1);
  pix.rect(cx - 5, by - 35, 11, 4, P.wheat3);
  pix.rect(cx - 5, by - 35, 11, 1, P.wheat2);
}

function sign(pix: Pix, ox: number, oy: number) {
  const cx = ox + 16, by = oy + PROP_H - 3;
  pix.ellipse(cx, by + 1, 5, 2, P.grass1, 0.5);
  pix.rect(cx - 1, by - 16, 3, 16, P.wood2);
  pix.rect(cx - 1, by - 16, 1, 16, P.wood3);
  pix.rect(cx - 9, by - 24, 19, 9, P.wood3);
  pix.rect(cx - 9, by - 24, 19, 1, P.wood4);
  pix.rect(cx - 9, by - 16, 19, 1, P.wood1);
  pix.frame(cx - 9, by - 24, 19, 9, P.wood1);
  for (let i = 0; i < 3; i++) pix.rect(cx - 6 + i * 6, by - 21, 4, 1, P.wood1);
  pix.rect(cx - 6, by - 19, 10, 1, P.wood1);
}

export const BARN_KEY = 'barn';

/** The one building on the map. Gives the composition a focal mass. */
export const BARN_W = 46;
export const BARN_H = 38;

function barn(pix: Pix, ox: number, oy: number) {
  const w = BARN_W, h = BARN_H;
  const cx = ox + (w >> 1);
  const x0 = ox + 3, bw = w - 6;
  const roofTop = oy + 6, roofH = 10;
  const bodyTop = roofTop + roofH, bodyBot = oy + h - 3;

  // ground shadow
  pix.ellipse(cx, bodyBot + 1, 21, 3, P.grass1, 0.5);

  // body — barn red, plank-lined, darker down the right side
  pix.rect(x0, bodyTop, bw, bodyBot - bodyTop, P.red1);
  pix.rect(x0, bodyTop, bw, 1, P.red2);
  pix.rect(x0 + bw - 2, bodyTop, 2, bodyBot - bodyTop, P.red0);
  pix.rect(x0, bodyBot - 1, bw, 1, P.red0);
  for (let x = x0 + 3; x < x0 + bw - 2; x += 4) {
    pix.rect(x, bodyTop + 1, 1, bodyBot - bodyTop - 2, P.red0, 0.4);
  }

  // roof: a lit plane and a shaded plane meeting at the ridge
  for (let i = 0; i < roofH; i++) {
    pix.rect(x0 + i - 1, roofTop + i, bw - i * 2 + 2, 1, i < 4 ? P.wood3 : P.wood2);
  }
  pix.rect(x0 + 4, roofTop + 3, bw - 8, 1, P.wood4);
  pix.rect(x0 - 1, bodyTop - 1, bw + 2, 1, P.wood0);

  // hayloft door in the gable
  pix.rect(cx - 3, bodyTop + 1, 6, 6, P.wood1);
  pix.rect(cx - 3, bodyTop + 1, 6, 1, P.wood3);
  pix.rect(cx, bodyTop + 1, 1, 6, P.wood0);

  // main doors with white X bracing — the shape that says "barn" instantly
  const dw = 16, dh = 12;
  const dx = cx - (dw >> 1), dy = bodyBot - dh - 1;
  pix.rect(dx, dy, dw, dh, P.wood2);
  pix.rect(dx, dy, dw, 1, P.wood3);
  pix.rect(dx + 7, dy, 2, dh, P.wood0);
  pix.line(dx + 1, dy + dh - 1, dx + 6, dy + 1, P.parch2);
  pix.line(dx + 6, dy + dh - 1, dx + 1, dy + 1, P.parch2);
  pix.line(dx + 9, dy + dh - 1, dx + dw - 2, dy + 1, P.parch2);
  pix.line(dx + dw - 2, dy + dh - 1, dx + 9, dy + 1, P.parch2);
  pix.rect(dx, dy + dh - 1, dw, 1, P.wood0);

  // lit windows either side
  for (const wx of [x0 + 3, x0 + bw - 8]) {
    pix.rect(wx, bodyTop + 4, 5, 5, P.wood0);
    pix.rect(wx + 1, bodyTop + 5, 3, 3, P.gold1);
    pix.px(wx + 2, bodyTop + 5, P.gold3);
  }

  // weathervane
  pix.rect(cx, oy + 1, 1, 5, P.stone1);
  pix.rect(cx - 2, oy + 2, 5, 1, P.stone2);
  pix.px(cx + 3, oy + 1, P.gold2);
  pix.px(cx + 3, oy + 3, P.gold2);
}

export function generateBarn(scene: Phaser.Scene) {
  const { pix, refresh } = makeCanvas(scene, BARN_KEY, BARN_W, BARN_H);
  barn(pix, 0, 0);
  refresh();
}

export function generateProps(scene: Phaser.Scene) {
  const cols = 6;
  const { pix, refresh } = makeCanvas(scene, PROP_KEY, PROP_W * cols, PROP_H);
  tree(pix, PROP.TREE_A * PROP_W, 0, 11, true);
  tree(pix, PROP.TREE_B * PROP_W, 0, 27, false);
  tree(pix, PROP.TREE_C * PROP_W, 0, 41, true);
  rock(pix, PROP.ROCK * PROP_W, 0);
  scarecrow(pix, PROP.SCARECROW * PROP_W, 0);
  sign(pix, PROP.SIGN * PROP_W, 0);
  refresh();
  sliceGrid(scene, PROP_KEY, PROP_W, PROP_H, cols, 1);
}

// --- crops -----------------------------------------------------------------

export const CROP_KEY = 'crops';
export const CROP_W = 16;
export const CROP_H = 24;
export const CROP_ORDER = ['tomato', 'carrot', 'corn', 'wheat'] as const;

/** frame index for (type, stage 0..2) */
export function cropFrame(type: string, stage: number): number {
  const row = Math.max(0, CROP_ORDER.indexOf(type as (typeof CROP_ORDER)[number]));
  return row * 3 + Phaser.Math.Clamp(stage, 0, 2);
}

function seedling(pix: Pix, ox: number, oy: number, ramp: [number, number, number]) {
  const cx = ox + 8, by = oy + CROP_H - 3;
  pix.px(cx, by - 1, P.leaf1);
  pix.px(cx, by - 2, P.leaf2);
  pix.px(cx - 1, by - 2, P.leaf1);
  pix.px(cx + 1, by - 3, P.leaf2);
  pix.px(cx, by - 3, P.leaf3);
  pix.px(cx - 2, by - 1, ramp[0]);
}

function sprout(pix: Pix, ox: number, oy: number) {
  // Deliberately chunky: on dark tilled soil a two-pixel shoot disappears.
  const cx = ox + 8, by = oy + CROP_H - 3;
  pix.rect(cx, by - 8, 1, 8, P.leaf2);
  pix.rect(cx + 1, by - 7, 1, 7, P.leaf1);
  const leaf = (dx: number, y: number, len: number) => {
    for (let i = 1; i <= len; i++) {
      const yy = by + y - Math.round(i * 0.55);
      pix.px(cx + dx * i, yy, P.leaf3);
      pix.px(cx + dx * i, yy + 1, P.leaf2);
    }
  };
  leaf(-1, -4, 4);
  leaf(1, -6, 4);
  leaf(-1, -8, 3);
  pix.px(cx, by - 9, P.leaf3);
  pix.px(cx, by - 10, P.leaf2);
}

function tomato(pix: Pix, ox: number, oy: number) {
  const cx = ox + 8, by = oy + CROP_H - 3;
  // Bush first, so the fruit sits in front of it.
  pix.rect(cx, by - 14, 1, 14, P.leaf1);
  pix.rect(cx + 1, by - 13, 1, 13, P.leaf2);
  for (const [y, w] of [[-3, 5], [-7, 6], [-11, 5]] as const) {
    pix.rect(cx - w, by + y, w, 2, P.leaf1);
    pix.rect(cx + 1, by + y - 2, w, 2, P.leaf1);
    pix.rect(cx - w, by + y - 1, w, 1, P.leaf2);
    pix.rect(cx + 1, by + y - 3, w, 1, P.leaf2);
    pix.rect(cx - w, by + y - 2, 3, 1, P.leaf3);
    pix.rect(cx + w - 1, by + y - 4, 3, 1, P.leaf3);
  }
  const fruit = (fx: number, fy: number) => {
    pix.disc(fx, fy, 2.4, P.red1);
    pix.disc(fx - 1, fy - 1, 1.4, P.red2);
    pix.px(fx - 1, fy - 2, P.red3);
    pix.px(fx + 2, fy + 1, P.red0);
    pix.px(fx, fy - 3, P.leaf1);
  };
  fruit(cx - 4, by - 6);
  fruit(cx + 4, by - 10);
  fruit(cx + 1, by - 14);
}

function carrot(pix: Pix, ox: number, oy: number) {
  const cx = ox + 8, by = oy + CROP_H - 3;
  // shoulder of the root breaking the soil
  pix.ellipse(cx, by - 1, 4, 2, P.orange1);
  pix.ellipse(cx - 1, by - 2, 3, 1, P.orange2);
  pix.px(cx - 1, by - 2, P.orange3);
  // feathery fronds
  const r = rng(9);
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI / 2 + (i - 4) * 0.22 + (r() - 0.5) * 0.1;
    const len = 7 + r() * 4;
    const ex = cx + Math.cos(a) * len, ey = by - 3 + Math.sin(a) * len;
    pix.line(cx, by - 3, ex, ey, i % 2 ? P.leaf2 : P.leaf3);
    pix.line(cx + 1, by - 3, ex + 1, ey + 1, P.leaf1, 0.6);
    pix.px(ex, ey, P.leaf3);
    pix.px(ex + (i % 2 ? 1 : -1), ey + 1, P.leaf2);
  }
}

function corn(pix: Pix, ox: number, oy: number) {
  const cx = ox + 8, by = oy + CROP_H - 3;
  pix.rect(cx - 1, by - 20, 1, 20, P.leaf1);
  pix.rect(cx, by - 20, 1, 20, P.leaf3);
  pix.rect(cx + 1, by - 20, 1, 20, P.leaf2);
  // long arcing leaves
  for (const [y, dir] of [[-3, -1], [-7, 1], [-11, -1], [-15, 1], [-18, -1]] as const) {
    for (let i = 1; i <= 6; i++) {
      const yy = by + y - Math.round(i * i * 0.12);
      pix.px(cx + dir * i, yy, i < 4 ? P.leaf3 : P.leaf2);
      pix.px(cx + dir * i, yy + 1, P.leaf1);
      if (i < 3) pix.px(cx + dir * i, yy - 1, P.leaf2);
    }
  }
  // ear + silk
  pix.rect(cx + 2, by - 12, 3, 7, P.gold2);
  pix.rect(cx + 2, by - 12, 1, 7, P.gold3);
  pix.rect(cx + 4, by - 12, 1, 7, P.gold1);
  for (let y = -11; y < -5; y += 2) pix.px(cx + 3, by + y, P.gold4);
  pix.px(cx + 3, by - 13, P.wheat3);
  pix.px(cx + 4, by - 14, P.wheat2);
  // tassel
  pix.px(cx, by - 20, P.wheat3);
  pix.px(cx - 1, by - 21, P.wheat2);
  pix.px(cx + 1, by - 21, P.wheat2);
}

function wheat(pix: Pix, ox: number, oy: number) {
  const cx = ox + 8, by = oy + CROP_H - 3;
  const stalks: [number, number][] = [[-4, 0], [-2, 2], [0, -1], [2, 1], [4, 0]];
  for (const [dx, dy] of stalks) {
    const h = 13 + dy;
    const bend = dx * 0.12;
    for (let i = 0; i < h; i++) {
      pix.px(cx + dx + Math.round(bend * i), by - i, i > h - 6 ? P.wheat2 : P.leaf2);
    }
    const hx = cx + dx + Math.round(bend * h), hy = by - h;
    // grain head: a two-tone ladder
    for (let i = 0; i < 5; i++) {
      pix.px(hx, hy + i, P.wheat3);
      pix.px(hx - 1, hy + i + 1, P.wheat2);
      pix.px(hx + 1, hy + i, P.wheat2);
    }
    pix.px(hx, hy - 1, P.wheat3);
    pix.px(hx, hy - 3, P.wheat1);
  }
}

export function generateCrops(scene: Phaser.Scene) {
  const cols = 3, rows = 4;
  const { pix, refresh } = makeCanvas(scene, CROP_KEY, CROP_W * cols, CROP_H * rows);
  CROP_ORDER.forEach((type, r) => {
    const ramp = CROP_RAMPS[type];
    seedling(pix, 0, r * CROP_H, ramp);
    sprout(pix, CROP_W, r * CROP_H);
  });
  tomato(pix, CROP_W * 2, CROP_H * 0);
  carrot(pix, CROP_W * 2, CROP_H * 1);
  corn(pix, CROP_W * 2, CROP_H * 2);
  wheat(pix, CROP_W * 2, CROP_H * 3);
  refresh();
  sliceGrid(scene, CROP_KEY, CROP_W, CROP_H, cols, rows);
}

// --- agents ----------------------------------------------------------------

export const AGENT_W = 16;
export const AGENT_H = 24;
/** frames: 0-1 idle, 2-5 walk, 6-7 work */
export const AGENT_FRAMES = 8;

function farmer(
  pix: Pix, ox: number, oy: number, ramp: [number, number, number], frame: number,
) {
  const cx = ox + 8;
  const by = oy + AGENT_H - 2;
  const bob = frame === 1 ? 1 : frame >= 2 && frame <= 5 ? [0, -1, 0, -1][frame - 2] : 0;
  const swing = frame >= 2 && frame <= 5 ? [0, 1, 0, -1][frame - 2] : 0;
  const work = frame >= 6;
  const y = by + bob;

  // legs
  const legY = y - 6;
  if (swing === 0) {
    pix.rect(cx - 3, legY, 2, 6, P.wood1);
    pix.rect(cx + 1, legY, 2, 6, P.wood1);
  } else {
    pix.rect(cx - 4 - swing, legY, 2, 6, P.wood1);
    pix.rect(cx + 2 + swing, legY, 2, 6, P.wood1);
  }
  // boots
  pix.rect(cx - 4 - Math.max(0, -swing), y - 1, 3, 2, P.wood0);
  pix.rect(cx + 1 + Math.max(0, swing), y - 1, 3, 2, P.wood0);

  // torso / overalls
  pix.rect(cx - 4, y - 13, 9, 8, ramp[1]);
  pix.rect(cx - 4, y - 13, 9, 1, ramp[2]);
  pix.rect(cx - 4, y - 6, 9, 1, ramp[0]);
  pix.rect(cx + 3, y - 12, 1, 6, ramp[0]);   // shaded right edge
  // shirt sleeves
  pix.rect(cx - 5, y - 12, 2, 4, P.parch2);
  pix.rect(cx + 4, y - 12, 2, 4, P.parch1);
  // bib straps
  pix.px(cx - 2, y - 13, ramp[2]);
  pix.px(cx + 2, y - 13, ramp[2]);
  // button
  pix.px(cx + 1, y - 10, P.gold3);

  // arms
  const armY = work ? y - 12 : y - 9;
  pix.rect(cx - 6, armY, 2, work ? 3 : 4, P.skin2);
  pix.rect(cx + 5, armY, 2, work ? 3 : 4, P.skin2);

  // head
  pix.rect(cx - 3, y - 19, 7, 6, P.skin2);
  pix.rect(cx - 3, y - 19, 7, 1, P.skin3);
  pix.rect(cx + 3, y - 18, 1, 5, P.skin1);
  pix.px(cx - 2, y - 16, P.ink2);
  pix.px(cx + 1, y - 16, P.ink2);
  pix.px(cx, y - 14, P.skin1);

  // straw hat — the single silhouette cue that says "farmer" at 16px
  pix.rect(cx - 6, y - 20, 13, 2, P.wheat2);
  pix.rect(cx - 6, y - 19, 13, 1, P.wheat1);
  pix.rect(cx - 3, y - 23, 7, 3, P.wheat3);
  pix.rect(cx - 3, y - 23, 7, 1, P.wheat2);
  pix.rect(cx - 3, y - 21, 7, 1, ramp[1]);   // hatband in the agent's colour

  // held tool
  if (work) {
    pix.rect(cx + 6, y - 16, 1, 8, P.wood2);
    pix.rect(cx + 5, y - 17, 3, 1, P.stone3);
  } else {
    pix.rect(cx + 6, y - 13, 1, 7, P.wood2);
    pix.rect(cx + 5, y - 14, 3, 1, P.stone3);
  }
}

export function generateAgents(scene: Phaser.Scene, ids: string[]) {
  for (const id of ids) {
    const ramp = AGENT_RAMPS[id] ?? [P.wood1, P.wood3, P.wood4];
    const { pix, refresh } = makeCanvas(scene, `sprite_${id}`, AGENT_W * AGENT_FRAMES, AGENT_H);
    for (let f = 0; f < AGENT_FRAMES; f++) farmer(pix, f * AGENT_W, 0, ramp as [number, number, number], f);
    refresh();
    sliceGrid(scene, `sprite_${id}`, AGENT_W, AGENT_H, AGENT_FRAMES, 1);
  }
}

// --- fx --------------------------------------------------------------------

export function generateFx(scene: Phaser.Scene) {
  // soft contact shadow
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-shadow', 16, 8);
    pix.ellipse(8, 4, 7, 3.2, P.ink, 0.42);
    pix.ellipse(8, 4, 5, 2.2, P.ink, 0.3);
    refresh();
  }
  // rain streak
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-rain', 2, 8);
    pix.rect(0, 0, 1, 8, P.water4, 0.75);
    pix.rect(1, 2, 1, 5, P.water5, 0.4);
    refresh();
  }
  // splash / droplet
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-drop', 3, 3);
    pix.px(1, 0, P.water5); pix.px(0, 1, P.water4); pix.px(2, 1, P.water4); pix.px(1, 1, P.water5); pix.px(1, 2, P.water3);
    refresh();
  }
  // 2x2 spark (tinted per use)
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-spark', 2, 2);
    pix.rect(0, 0, 2, 2, 0xffffff);
    refresh();
  }
  // dust mote / pollen
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-mote', 2, 2);
    pix.px(0, 0, P.gold4); pix.px(1, 0, P.gold3); pix.px(0, 1, P.gold3); pix.px(1, 1, P.gold2);
    refresh();
  }
  // leaf fleck for harvest bursts
  {
    const { pix, refresh } = makeCanvas(scene, 'fx-leaf', 3, 2);
    pix.rect(0, 1, 3, 1, P.leaf1); pix.rect(1, 0, 2, 1, P.leaf3);
    refresh();
  }
  // Radial glow for lanterns. The one place a real gradient beats dithering:
  // it is additive light, not a surface, so banding would be the artefact.
  {
    if (scene.textures.exists('fx-glow')) scene.textures.remove('fx-glow');
    const tex = scene.textures.createCanvas('fx-glow', 48, 48)!;
    const ctx = tex.getContext();
    const g = ctx.createRadialGradient(24, 24, 0, 24, 24, 24);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.45)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.14)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 48, 48);
    tex.refresh();
  }
}

/** Registers the walk/idle/work animations for one agent id. */
export function registerAgentAnims(scene: Phaser.Scene, id: string) {
  const key = `sprite_${id}`;
  if (!scene.anims.exists(`${id}-idle`)) {
    scene.anims.create({ key: `${id}-idle`, frames: scene.anims.generateFrameNumbers(key, { frames: [0, 1] }), frameRate: 2.5, repeat: -1 });
    scene.anims.create({ key: `${id}-walk`, frames: scene.anims.generateFrameNumbers(key, { frames: [2, 3, 4, 5] }), frameRate: 9, repeat: -1 });
    scene.anims.create({ key: `${id}-work`, frames: scene.anims.generateFrameNumbers(key, { frames: [6, 7] }), frameRate: 6, repeat: -1 });
  }
}
