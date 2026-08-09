/**
 * HUD chrome: a carved-wood nine-slice panel and a sheet of 10x10 icons.
 *
 * The old HUD was white monospace on 70%-black rectangles — it read as a
 * debugger sitting on top of a game. Framing the same numbers in wood and
 * parchment, with an icon instead of a label wherever possible, is most of
 * the difference.
 */

import Phaser from 'phaser';
import { P } from './palette';
import { Pix, makeCanvas, sliceGrid } from './gfx';

export const PANEL_KEY = 'ui-panel';
export const PANEL_DARK_KEY = 'ui-panel-dark';
export const PANEL_EDGE = 6;

export const ICON_KEY = 'ui-icons';
export const ICON = {
  COIN: 0, SEED: 1, DROP: 2, HOE: 3, SICKLE: 4,
  SUN: 5, MOON: 6, CLOUD: 7, RAIN: 8, BOLT: 9,
  SPROUT: 10, BASKET: 11,
} as const;
const ICON_SIZE = 10;

function panel(pix: Pix, ox: number, oy: number, s: number, dark: boolean) {
  const face = dark ? P.ink2 : P.parch1;
  const faceHi = dark ? P.parch0 : P.parch2;
  const faceLo = dark ? P.ink : P.parch0;

  // outer bevel: dark rim, wood body, lit top edge
  pix.rect(ox, oy, s, s, P.wood0);
  pix.rect(ox + 1, oy + 1, s - 2, s - 2, P.wood2);
  pix.rect(ox + 1, oy + 1, s - 2, 1, P.wood4);
  pix.rect(ox + 1, oy + 1, 1, s - 2, P.wood3);
  pix.rect(ox + 1, oy + s - 2, s - 2, 1, P.wood1);
  pix.rect(ox + s - 2, oy + 1, 1, s - 2, P.wood1);

  // inner recess
  pix.rect(ox + 3, oy + 3, s - 6, s - 6, faceLo);
  pix.rect(ox + 4, oy + 4, s - 8, s - 8, face);
  pix.rect(ox + 4, oy + 4, s - 8, 1, faceHi);

  // corner pegs
  for (const [px, py] of [[2, 2], [s - 3, 2], [2, s - 3], [s - 3, s - 3]] as const) {
    pix.px(ox + px, oy + py, P.gold2);
    pix.px(ox + px, oy + py + (py < s / 2 ? 1 : -1), P.gold0);
  }
}

export function generatePanels(scene: Phaser.Scene) {
  const s = PANEL_EDGE * 2 + 4;
  {
    const { pix, refresh } = makeCanvas(scene, PANEL_KEY, s, s);
    panel(pix, 0, 0, s, false);
    refresh();
  }
  {
    const { pix, refresh } = makeCanvas(scene, PANEL_DARK_KEY, s, s);
    panel(pix, 0, 0, s, true);
    refresh();
  }
}

function icon(pix: Pix, i: number, draw: (p: Pix, x: number, y: number) => void) {
  draw(pix, (i % 6) * ICON_SIZE, ((i / 6) | 0) * ICON_SIZE);
}

export function generateIcons(scene: Phaser.Scene) {
  const cols = 6, rows = 2;
  const { pix, refresh } = makeCanvas(scene, ICON_KEY, cols * ICON_SIZE, rows * ICON_SIZE);

  icon(pix, ICON.COIN, (p, x, y) => {
    p.disc(x + 5, y + 5, 4, P.gold0);
    p.disc(x + 5, y + 5, 3.3, P.gold2);
    p.disc(x + 4, y + 4, 2.2, P.gold3);
    p.px(x + 3, y + 3, P.gold4);
    p.rect(x + 4, y + 3, 2, 4, P.gold1);
    p.rect(x + 3, y + 4, 4, 2, P.gold1);
  });
  icon(pix, ICON.SEED, (p, x, y) => {
    p.rect(x + 2, y + 2, 6, 7, P.parch2);
    p.rect(x + 2, y + 2, 6, 1, P.parch3);
    p.rect(x + 2, y + 8, 6, 1, P.parch0);
    p.rect(x + 3, y + 4, 4, 1, P.wood1);
    p.px(x + 4, y + 6, P.wood2); p.px(x + 6, y + 6, P.wood2);
  });
  icon(pix, ICON.DROP, (p, x, y) => {
    p.px(x + 5, y + 1, P.water4);
    p.rect(x + 4, y + 2, 3, 1, P.water3);
    p.rect(x + 3, y + 3, 5, 1, P.water3);
    p.disc(x + 5, y + 6, 3, P.water2);
    p.px(x + 4, y + 5, P.water5);
  });
  icon(pix, ICON.HOE, (p, x, y) => {
    p.line(x + 7, y + 1, x + 2, y + 7, P.wood3);
    p.line(x + 8, y + 1, x + 3, y + 7, P.wood2);
    p.rect(x + 1, y + 6, 4, 2, P.stone3);
    p.rect(x + 1, y + 8, 4, 1, P.stone1);
  });
  icon(pix, ICON.SICKLE, (p, x, y) => {
    p.line(x + 6, y + 6, x + 8, y + 9, P.wood3);
    for (let a = 0; a < 10; a++) {
      const t = -0.2 + a * 0.28;
      p.px(x + 5 + Math.cos(t) * 4, y + 5 - Math.sin(t) * 4, P.stone3);
    }
    p.px(x + 1, y + 5, P.stone4);
  });
  icon(pix, ICON.SUN, (p, x, y) => {
    p.disc(x + 5, y + 5, 3, P.gold3);
    p.disc(x + 4, y + 4, 1.6, P.gold4);
    for (const [dx, dy] of [[0, -5], [0, 5], [-5, 0], [5, 0], [-4, -4], [4, -4], [-4, 4], [4, 4]] as const)
      p.px(x + 5 + dx, y + 5 + dy, P.gold2);
  });
  icon(pix, ICON.MOON, (p, x, y) => {
    p.disc(x + 5, y + 5, 4, P.parch2);
    p.disc(x + 7, y + 3, 3.6, 0x000000, 0);      // no-op keeps shape symmetric
    p.disc(x + 7, y + 4, 3.4, P.sky1);
    p.px(x + 3, y + 6, P.parch0);
    p.px(x + 4, y + 3, P.parch3);
  });
  icon(pix, ICON.CLOUD, (p, x, y) => {
    p.disc(x + 4, y + 5, 2.6, P.parch2);
    p.disc(x + 7, y + 5, 2.2, P.parch2);
    p.rect(x + 2, y + 5, 7, 2, P.parch2);
    p.rect(x + 2, y + 7, 7, 1, P.parch0);
    p.px(x + 3, y + 3, P.parch3);
  });
  icon(pix, ICON.RAIN, (p, x, y) => {
    p.disc(x + 4, y + 3, 2.4, P.stone2);
    p.disc(x + 7, y + 3, 2, P.stone2);
    p.rect(x + 2, y + 3, 7, 2, P.stone2);
    p.rect(x + 2, y + 5, 7, 1, P.stone1);
    for (const dx of [1, 4, 7]) { p.px(x + dx + 1, y + 6, P.water3); p.px(x + dx + 1, y + 7, P.water4); }
  });
  icon(pix, ICON.BOLT, (p, x, y) => {
    p.disc(x + 4, y + 3, 2.4, P.stone1);
    p.disc(x + 7, y + 3, 2, P.stone1);
    p.rect(x + 2, y + 3, 7, 2, P.stone1);
    p.px(x + 6, y + 5, P.gold3); p.px(x + 5, y + 6, P.gold3);
    p.px(x + 6, y + 6, P.gold4); p.px(x + 4, y + 7, P.gold3); p.px(x + 5, y + 7, P.gold4);
    p.px(x + 3, y + 8, P.gold2);
  });
  icon(pix, ICON.SPROUT, (p, x, y) => {
    p.rect(x + 4, y + 4, 1, 5, P.leaf1);
    p.rect(x + 1, y + 3, 3, 1, P.leaf2); p.px(x + 1, y + 2, P.leaf3);
    p.rect(x + 5, y + 5, 3, 1, P.leaf2); p.px(x + 7, y + 4, P.leaf3);
    p.rect(x + 2, y + 9, 6, 1, P.soil3);
  });
  icon(pix, ICON.BASKET, (p, x, y) => {
    p.rect(x + 1, y + 4, 8, 5, P.wood3);
    p.rect(x + 1, y + 4, 8, 1, P.wood4);
    p.rect(x + 1, y + 8, 8, 1, P.wood1);
    for (let i = 0; i < 4; i++) p.rect(x + 2 + i * 2, y + 5, 1, 3, P.wood2);
    p.px(x + 3, y + 3, P.red2); p.px(x + 4, y + 3, P.red1);
    p.px(x + 6, y + 3, P.gold2); p.px(x + 7, y + 3, P.gold3);
  });

  refresh();
  sliceGrid(scene, ICON_KEY, ICON_SIZE, ICON_SIZE, cols, rows);
}

/** Selection cursor: animated corner brackets rather than a 1px white box. */
export function generateCursor(scene: Phaser.Scene) {
  const { pix, refresh } = makeCanvas(scene, 'cursor', 16, 16);
  const c = P.gold3;
  for (const [x, y, dx, dy] of [
    [0, 0, 1, 1], [15, 0, -1, 1], [0, 15, 1, -1], [15, 15, -1, -1],
  ] as const) {
    pix.px(x, y, c);
    pix.px(x + dx, y, c); pix.px(x + dx * 2, y, c);
    pix.px(x, y + dy, c); pix.px(x, y + dy * 2, c);
    pix.px(x + dx, y + dy, P.gold1);
  }
  refresh();
}

/** A soft highlight square used for hover feedback on farmable tiles. */
export function generateTileHighlight(scene: Phaser.Scene) {
  const { pix, refresh } = makeCanvas(scene, 'tile-hl', 16, 16);
  pix.rect(0, 0, 16, 16, P.gold4, 0.16);
  pix.dither(0, 0, 16, 16, P.gold4, 0.25);
  refresh();
}

export function generateUi(scene: Phaser.Scene) {
  generatePanels(scene);
  generateIcons(scene);
  generateCursor(scene);
  generateTileHighlight(scene);
}
