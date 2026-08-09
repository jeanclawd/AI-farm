/**
 * Tiny pixel-art drawing toolkit.
 *
 * Everything the game renders is produced here at boot: no binary art assets
 * ship with the repo, so there is nothing to license and nothing to mis-credit.
 * All helpers work on integer pixel coordinates only — no anti-aliasing, no
 * sub-pixel geometry, no gradients.
 */

import { css, rgba } from './palette';

/** Deterministic 32-bit PRNG (mulberry32). Same seed => same art, every load. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable per-cell hash in [0,1) — used to vary tiles without storing anything. */
export function hash2(x: number, y: number, salt = 0): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(salt, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export class Pix {
  constructor(public ctx: CanvasRenderingContext2D) {
    ctx.imageSmoothingEnabled = false;
  }

  /** Single pixel. */
  px(x: number, y: number, c: number, a = 1) {
    this.ctx.fillStyle = a >= 1 ? css(c) : rgba(c, a);
    this.ctx.fillRect(x | 0, y | 0, 1, 1);
  }

  /** Filled rect. */
  rect(x: number, y: number, w: number, h: number, c: number, a = 1) {
    this.ctx.fillStyle = a >= 1 ? css(c) : rgba(c, a);
    this.ctx.fillRect(x | 0, y | 0, w | 0, h | 0);
  }

  /** 1px outline rect. */
  frame(x: number, y: number, w: number, h: number, c: number, a = 1) {
    this.rect(x, y, w, 1, c, a);
    this.rect(x, y + h - 1, w, 1, c, a);
    this.rect(x, y, 1, h, c, a);
    this.rect(x + w - 1, y, 1, h, c, a);
  }

  /** Bresenham line, 1px. */
  line(x0: number, y0: number, x1: number, y1: number, c: number, a = 1) {
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.px(x0, y0, c, a);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  /** Solid axis-aligned ellipse, snapped to the pixel grid. */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: number, a = 1) {
    for (let y = -ry; y <= ry; y++) {
      const w = Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry))) * rx;
      if (w < 0.5) continue;
      this.rect(Math.round(cx - w), Math.round(cy + y), Math.max(1, Math.round(w * 2)), 1, c, a);
    }
  }

  /** Solid disc. */
  disc(cx: number, cy: number, r: number, c: number, a = 1) {
    this.ellipse(cx, cy, r, r, c, a);
  }

  /**
   * Ordered 4x4 Bayer dither of `c` over the given rect at coverage `amount`
   * (0..1). The workhorse for terrain transitions — it lets two palette steps
   * blend without introducing a third colour.
   */
  dither(x: number, y: number, w: number, h: number, c: number, amount: number, phase = 0) {
    const B = [
      0, 8, 2, 10,
      12, 4, 14, 6,
      3, 11, 1, 9,
      15, 7, 13, 5,
    ];
    const thr = amount * 16;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const px = (x + i) | 0, py = (y + j) | 0;
        if (B[(((py + phase) & 3) * 4) + ((px + phase) & 3)] < thr) this.px(px, py, c);
      }
    }
  }

  /** Scatter n deterministic specks inside a rect. */
  speckle(x: number, y: number, w: number, h: number, c: number, n: number, seed: number) {
    const r = rng(seed);
    for (let i = 0; i < n; i++) {
      this.px(x + Math.floor(r() * w), y + Math.floor(r() * h), c);
    }
  }
}

/** Create (or replace) a canvas texture and hand back a Pix wrapper. */
export function makeCanvas(
  scene: Phaser.Scene, key: string, w: number, h: number,
): { pix: Pix; refresh: () => void; canvas: HTMLCanvasElement } {
  if (scene.textures.exists(key)) scene.textures.remove(key);
  const tex = scene.textures.createCanvas(key, w, h)!;
  const ctx = tex.getContext();
  ctx.imageSmoothingEnabled = false;
  return { pix: new Pix(ctx), refresh: () => tex.refresh(), canvas: tex.getCanvas() };
}

/**
 * Turn a tall single-column canvas into an indexed frame set, which is exactly
 * the layout Phaser's `addTilesetImage` expects for a 1-column tileset.
 */
export function sliceColumn(scene: Phaser.Scene, key: string, tile: number, count: number) {
  const tex = scene.textures.get(key);
  for (let i = 0; i < count; i++) tex.add(i, 0, 0, i * tile, tile, tile);
}

/** Slice a grid sheet into numbered frames, row-major. */
export function sliceGrid(
  scene: Phaser.Scene, key: string, fw: number, fh: number, cols: number, rows: number,
) {
  const tex = scene.textures.get(key);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) tex.add(r * cols + c, 0, c * fw, r * fh, fw, fh);
  }
}

/** 4-bit neighbour mask: 1=N 2=E 4=S 8=W. */
export const MASK = { N: 1, E: 2, S: 4, W: 8 } as const;
