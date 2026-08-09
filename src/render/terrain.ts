/**
 * Procedural terrain tileset.
 *
 * The old tileset was one flat colour per material, which is why the farm read
 * as a spreadsheet: every plot was a hard-edged rectangle of #5c3d2e. Here each
 * material is drawn *over* grass with a dithered, edge-aware rim, and the tile
 * chosen for a cell depends on its four neighbours (a 4-bit autotile mask).
 * Plots therefore get soft, organic borders instead of a bare grid.
 *
 * Layout of the generated 1-column tileset (16px tiles):
 *   0..7    grass variants (4 plain, 4 with detail/flowers)
 *   16..31  dirt path,   autotiled
 *   32..47  tilled soil, autotiled
 *   48..63  watered soil, autotiled
 *   64..79  water,       autotiled
 *   80..95  fence,       autotiled
 */

import Phaser from 'phaser';
import { P } from './palette';
import { Pix, makeCanvas, sliceColumn, rng, hash2 } from './gfx';

export const TS = 16;

export const VT = {
  GRASS: 0,     // + variant 0..7
  PATH: 16,     // + mask
  SOIL: 32,     // + mask
  SOIL_WET: 48, // + mask
  WATER: 64,    // + mask
  FENCE: 80,    // + mask
  COUNT: 96,
} as const;

export const TILESET_KEY = 'terrain';

/** 4-bit neighbour mask (N=1, E=2, S=4, W=8) from a predicate. */
export function maskOf(x: number, y: number, same: (x: number, y: number) => boolean): number {
  return (same(x, y - 1) ? 1 : 0) | (same(x + 1, y) ? 2 : 0) |
    (same(x, y + 1) ? 4 : 0) | (same(x - 1, y) ? 8 : 0);
}

/** Deterministic grass variant for a cell (patchy, not noisy). */
export function grassVariant(x: number, y: number): number {
  const patch = hash2(x >> 1, y >> 1, 7);       // 2x2 clumps => large-scale patchiness
  const fine = hash2(x, y, 3);
  if (fine > 0.955) return 4 + ((hash2(x, y, 11) * 4) | 0); // rare flower/detail tiles
  return patch < 0.34 ? 0 : patch < 0.68 ? 1 : patch < 0.9 ? 2 : 3;
}

// ---------------------------------------------------------------------------

function grassBase(pix: Pix, ox: number, oy: number, variant: number, seed: number) {
  // Base + two dithered steps: reads as a mown field rather than a flat swatch.
  // Variants differ by only a few percent of dither coverage: enough to break
  // the grid, not enough to read as a patchwork quilt.
  pix.rect(ox, oy, TS, TS, P.grass2);
  pix.dither(ox, oy, TS, TS, P.grass3, 0.42 + variant * 0.05, variant);
  pix.dither(ox, oy, TS, TS, P.grass4, 0.08 + variant * 0.03, variant + 1);
  pix.dither(ox, oy, TS, TS, P.grass1, 0.13 - variant * 0.02, variant + 2);

  const r = rng(seed);
  // Blades: a dark stem with a lighter tip. Two colours is enough to read.
  for (let i = 0; i < 5 + variant; i++) {
    const bx = ox + ((r() * TS) | 0);
    const by = oy + ((r() * (TS - 3)) | 0) + 1;
    pix.px(bx, by + 1, P.grass1);
    pix.px(bx, by, P.grass4);
    if (r() > 0.6) pix.px(bx + 1, by + 1, P.grass4);
  }
  for (let i = 0; i < 3; i++) pix.px(ox + ((r() * TS) | 0), oy + ((r() * TS) | 0), P.grass5);
}

function grassDetail(pix: Pix, ox: number, oy: number, kind: number, seed: number) {
  const r = rng(seed);
  const fx = ox + 5 + ((r() * 4) | 0);
  const fy = oy + 5 + ((r() * 4) | 0);
  if (kind === 0) {
    // white daisy cluster
    for (const [dx, dy] of [[0, 0], [3, 2], [-2, 3]] as const) {
      pix.px(fx + dx, fy + dy + 2, P.grass1);
      pix.px(fx + dx, fy + dy + 1, P.grass4);
      pix.px(fx + dx, fy + dy, P.bone);
      pix.px(fx + dx - 1, fy + dy, P.parch2);
      pix.px(fx + dx + 1, fy + dy, P.parch2);
      pix.px(fx + dx, fy + dy - 1, P.bone);
    }
  } else if (kind === 1) {
    // gold buttercups
    for (const [dx, dy] of [[0, 0], [4, 3]] as const) {
      pix.rect(fx + dx, fy + dy + 1, 1, 3, P.grass1);
      pix.px(fx + dx, fy + dy, P.gold3);
      pix.px(fx + dx - 1, fy + dy, P.gold2);
      pix.px(fx + dx + 1, fy + dy, P.gold2);
    }
  } else if (kind === 2) {
    // violet sprigs
    for (const [dx, dy] of [[0, 0], [3, 4], [-3, 2]] as const) {
      pix.rect(fx + dx, fy + dy + 1, 1, 3, P.grass1);
      pix.px(fx + dx, fy + dy, P.violet3);
      pix.px(fx + dx, fy + dy - 1, P.violet2);
    }
  } else {
    // small stones / bare patch
    pix.ellipse(fx, fy + 2, 4, 2, P.grass1);
    pix.px(fx - 1, fy + 1, P.stone2);
    pix.px(fx, fy + 1, P.stone3);
    pix.px(fx + 2, fy + 3, P.stone2);
  }
}

/**
 * Draw a dithered rim on the sides where the material stops, so the edge of a
 * plot fades into grass across ~3px instead of ending on a hard line.
 */
function rim(pix: Pix, ox: number, oy: number, mask: number, colour: number, depth = 3) {
  const strengths = [0.9, 0.55, 0.22];
  for (let d = 0; d < depth; d++) {
    const a = strengths[d] ?? 0.15;
    if (!(mask & 1)) pix.dither(ox, oy + d, TS, 1, colour, a, d);
    if (!(mask & 4)) pix.dither(ox, oy + TS - 1 - d, TS, 1, colour, a, d);
    if (!(mask & 8)) pix.dither(ox + d, oy, 1, TS, colour, a, d);
    if (!(mask & 2)) pix.dither(ox + TS - 1 - d, oy, 1, TS, colour, a, d);
  }
}

function soilTile(pix: Pix, ox: number, oy: number, mask: number, wet: boolean) {
  // Dry soil sits a full step lighter than it used to: at 16px a plot needs to
  // read as sunlit earth, and watering needs somewhere darker to go.
  const base = wet ? P.soil2 : P.soil3;
  const lo = wet ? P.soil1 : P.soil2;
  const hi = wet ? P.soil4 : P.soil5;

  grassBase(pix, ox, oy, 1, 999);
  pix.rect(ox, oy, TS, TS, base);
  pix.dither(ox, oy, TS, TS, lo, 0.34, 1);
  pix.dither(ox, oy, TS, TS, wet ? P.soil2 : P.soil3, 0.2, 3);

  // Furrows are *broken* mounds, not ruled lines: a continuous 1px highlight
  // across a whole row of tiles is what made the plots read as planks.
  const r = rng(mask * 977 + (wet ? 31 : 0));
  for (let row = 1; row < TS; row += 4) {
    let x = -((r() * 4) | 0);
    while (x < TS) {
      const len = 2 + ((r() * 4) | 0);
      const jitter = r() > 0.65 ? 1 : 0;
      pix.rect(ox + x, oy + row + jitter, len, 1, hi, wet ? 0.55 : 0.85);
      pix.rect(ox + x, oy + row + 1 + jitter, len, 2, lo, 0.5);
      x += len + 1 + ((r() * 3) | 0);
    }
  }
  // Clods: small two-tone lumps that catch the light from the upper left.
  for (let i = 0; i < 5; i++) {
    const cx = ox + ((r() * (TS - 2)) | 0), cy = oy + ((r() * (TS - 2)) | 0);
    pix.px(cx, cy, wet ? P.soil3 : P.soil5);
    pix.px(cx + 1, cy + 1, P.soil0, 0.7);
  }
  pix.speckle(ox, oy, TS, TS, wet ? P.soil2 : P.soil5, 5, mask * 31 + (wet ? 7 : 0));
  if (wet) {
    // Damp sheen: a couple of cool glints so watered plots are readable at a glance.
    pix.px(ox + 4, oy + 3, P.water3, 0.5);
    pix.px(ox + 11, oy + 9, P.water3, 0.5);
    pix.px(ox + 7, oy + 13, P.water2, 0.4);
  }

  // Grass creeping back over the untilled edges. Kept to two pixels: a single
  // ploughed row is only 16px tall, and a 3px rim on both sides eats it.
  rim(pix, ox, oy, mask, P.grass2, 2);
  // Lip of turned earth catching the light along the top edge.
  if (!(mask & 1)) pix.dither(ox, oy + 2, TS, 1, P.soil4, 0.5, 1);
}

function pathTile(pix: Pix, ox: number, oy: number, mask: number) {
  grassBase(pix, ox, oy, 1, 1234 + mask);
  pix.rect(ox, oy, TS, TS, P.soil3);
  pix.dither(ox, oy, TS, TS, P.soil4, 0.5, 2);
  pix.dither(ox, oy, TS, TS, P.soil2, 0.22, 0);
  pix.dither(ox, oy, TS, TS, P.soil5, 0.12, 1);
  // Trodden pebbles, grit and a couple of wheel scuffs.
  const r = rng(mask * 617 + 3);
  for (let i = 0; i < 4; i++) {
    const px0 = ox + ((r() * (TS - 3)) | 0), py0 = oy + ((r() * (TS - 1)) | 0);
    pix.rect(px0, py0, 2 + ((r() * 2) | 0), 1, P.soil2, 0.8);
  }
  pix.speckle(ox, oy, TS, TS, P.soil2, 6, mask * 17 + 5);
  pix.speckle(ox, oy, TS, TS, P.parch1, 3, mask * 29 + 9);
  pix.speckle(ox, oy, TS, TS, P.stone2, 2, mask * 37 + 1);
  // Grass creeping in from the verges keeps the track from looking laid down.
  rim(pix, ox, oy, mask, P.grass2, 4);
  rim(pix, ox, oy, mask, P.grass3, 1);
}

function waterTile(pix: Pix, ox: number, oy: number, mask: number) {
  // Held a step darker than the old tile: water is the coolest, deepest thing
  // on the map and shouldn't out-shout the crops.
  // Flat, calm base. The old version dithered two bright steps together and
  // came out as blue TV static; still water should be the quietest surface here.
  pix.rect(ox, oy, TS, TS, P.water1);
  pix.dither(ox, oy, TS, TS, P.water0, 0.3, 3);

  // Ripples: a few long horizontal dashes with a bright cap. Sparse on purpose.
  const r = rng(400 + mask);
  for (let i = 0; i < 3; i++) {
    const wx = ox + ((r() * (TS - 6)) | 0);
    const wy = oy + ((r() * TS) | 0);
    pix.rect(wx, wy, 4 + ((r() * 3) | 0), 1, P.water2);
    if (r() > 0.55) pix.rect(wx + 2, wy - 1, 2, 1, P.water3, 0.7);
  }

  /**
   * Shoreline: four bands out from the edge — foam, wet sand, dry sand, grass.
   * Four narrow steps read as a beach; two wide ones read as a border.
   */
  const bank = (dx: number, dy: number, w: number, h: number, horiz: boolean) => {
    const band = (i: number, colour: number, amt: number) => {
      const o = horiz ? [dx, dy + (dy === 0 ? i : -i)] : [dx + (dx === 0 ? i : -i), dy];
      pix.dither(ox + o[0], oy + o[1], horiz ? w : 1, horiz ? 1 : h, colour, amt, i);
    };
    band(0, P.water4, 0.55);
    band(1, P.soil4, 0.7);
    band(2, P.soil3, 0.55);
    band(3, P.grass3, 0.55);
    band(4, P.grass2, 0.4);
  };
  if (!(mask & 1)) bank(0, 0, TS, TS, true);
  if (!(mask & 4)) bank(0, TS - 1, TS, TS, true);
  if (!(mask & 8)) bank(0, 0, TS, TS, false);
  if (!(mask & 2)) bank(TS - 1, 0, TS, TS, false);
}

function fenceTile(pix: Pix, ox: number, oy: number, mask: number) {
  // Transparent background: the old fence tiles painted a full brown square,
  // which is what turned both plots into solid slabs.
  const railY = [5, 10];
  const horiz = (mask & 2) || (mask & 8);
  const vert = (mask & 1) || (mask & 4);

  if (horiz) {
    const x0 = ox + ((mask & 8) ? 0 : 5);
    const x1 = ox + ((mask & 2) ? TS : 11);
    const w = Math.max(1, x1 - x0);
    for (const y of railY) {
      pix.rect(x0, oy + y, w, 1, P.wood4);
      pix.rect(x0, oy + y + 1, w, 1, P.wood2);
      pix.rect(x0, oy + y + 2, w, 1, P.wood1);
      for (let x = x0 + 1; x < x0 + w; x += 5) pix.px(x, oy + y + 1, P.wood3);
    }
  }
  if (vert) {
    const y0 = oy + ((mask & 1) ? 0 : 4);
    const y1 = oy + ((mask & 4) ? TS : 12);
    for (const x of [5, 10]) { pix.rect(ox + x, y0, 1, y1 - y0, P.wood4); pix.rect(ox + x + 1, y0, 1, y1 - y0, P.wood2); }
  }

  // Post: every cell gets one so corners always resolve.
  pix.rect(ox + 6, oy + 2, 4, 13, P.wood1);
  pix.rect(ox + 6, oy + 2, 1, 13, P.wood3);
  pix.rect(ox + 7, oy + 2, 2, 13, P.wood2);
  pix.rect(ox + 6, oy + 2, 4, 1, P.wood4);
  pix.px(ox + 9, oy + 3, P.wood0);
  pix.rect(ox + 6, oy + 14, 4, 1, P.wood0);
  // grain
  pix.px(ox + 7, oy + 6, P.wood1);
  pix.px(ox + 8, oy + 10, P.wood3);
}

// ---------------------------------------------------------------------------

export function generateTerrain(scene: Phaser.Scene) {
  const { pix, refresh } = makeCanvas(scene, TILESET_KEY, TS, TS * VT.COUNT);

  // grass 0..7
  for (let v = 0; v < 8; v++) {
    const oy = (VT.GRASS + v) * TS;
    grassBase(pix, 0, oy, v < 4 ? v : 1, 100 + v * 13);
    if (v >= 4) grassDetail(pix, 0, oy, v - 4, 200 + v * 7);
  }
  for (let m = 0; m < 16; m++) pathTile(pix, 0, (VT.PATH + m) * TS, m);
  for (let m = 0; m < 16; m++) soilTile(pix, 0, (VT.SOIL + m) * TS, m, false);
  for (let m = 0; m < 16; m++) soilTile(pix, 0, (VT.SOIL_WET + m) * TS, m, true);
  for (let m = 0; m < 16; m++) waterTile(pix, 0, (VT.WATER + m) * TS, m);
  for (let m = 0; m < 16; m++) fenceTile(pix, 0, (VT.FENCE + m) * TS, m);

  refresh();
  sliceColumn(scene, TILESET_KEY, TS, VT.COUNT);
}
