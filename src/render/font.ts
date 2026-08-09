/**
 * A 5x7 pixel font, authored here as ASCII art and baked into a texture at
 * boot so the HUD can use a real bitmap font instead of the browser's
 * anti-aliased system monospace (which is what made the old HUD read as
 * debug output rather than as part of the game).
 *
 * Covers ASCII 32..95 contiguously — space through underscore, i.e. digits,
 * punctuation and uppercase. HUD copy is upper-cased on the way in.
 */

import Phaser from 'phaser';
import { P } from './palette';
import { makeCanvas } from './gfx';

export const FONT_KEY = 'pixelfont';
export const FONT_KEY_DARK = 'pixelfont-dark';
export const GLYPH_W = 6;
export const GLYPH_H = 8;
export const FIRST_CHAR = 32;

// prettier-ignore
const GLYPHS: string[] = [
  '...../...../...../...../...../...../.....', // (space)
  '..#../..#../..#../..#../...../..#../.....', // !
  '.#.#./.#.#./...../...../...../...../.....', // "
  '...../.#.#./#####/.#.#./#####/.#.#./.....', // #
  '..#../.####/#.#../.###./..#.#/####./..#..', // $
  '##..#/##..#/...#./..#../.#.../#..##/#..##', // %
  '.##../#..#./.##../#.#.#/#..#./#..#./.##.#', // &
  '..#../..#../...../...../...../...../.....', // '
  '...#./..#../.#.../.#.../.#.../..#../...#.', // (
  '.#.../..#../...#./...#./...#./..#../.#...', // )
  '...../#.#.#/.###./#####/.###./#.#.#/.....', // *
  '...../..#../..#../#####/..#../..#../.....', // +
  '...../...../...../...../...../..#../.#...', // ,
  '...../...../...../#####/...../...../.....', // -
  '...../...../...../...../...../..#../.....', // .
  '....#/...#./..#../..#../.#.../#..../.....', // /
  '.###./#...#/#..##/#.#.#/##..#/#...#/.###.', // 0
  '..#../.##../..#../..#../..#../..#../.###.', // 1
  '.###./#...#/....#/...#./..#../.#.../#####', // 2
  '####./....#/....#/.###./....#/....#/####.', // 3
  '...#./..##./.#.#./#..#./#####/...#./...#.', // 4
  '#####/#..../####./....#/....#/#...#/.###.', // 5
  '.###./#..../#..../####./#...#/#...#/.###.', // 6
  '#####/....#/...#./..#../..#../.#.../.#...', // 7
  '.###./#...#/#...#/.###./#...#/#...#/.###.', // 8
  '.###./#...#/#...#/.####/....#/....#/.###.', // 9
  '...../..#../...../...../..#../...../.....', // :
  '...../..#../...../...../..#../..#../.#...', // ;
  '...#./..#../.#.../#..../.#.../..#../...#.', // <
  '...../...../#####/...../#####/...../.....', // =
  '.#.../..#../...#./....#/...#./..#../.#...', // >
  '.###./#...#/....#/...#./..#../...../..#..', // ?
  '.###./#...#/#.###/#.###/#..../#..../.###.', // @
  '.###./#...#/#...#/#####/#...#/#...#/#...#', // A
  '####./#...#/#...#/####./#...#/#...#/####.', // B
  '.###./#...#/#..../#..../#..../#...#/.###.', // C
  '###../#..#./#...#/#...#/#...#/#..#./###..', // D
  '#####/#..../#..../####./#..../#..../#####', // E
  '#####/#..../#..../####./#..../#..../#....', // F
  '.###./#...#/#..../#.###/#...#/#...#/.###.', // G
  '#...#/#...#/#...#/#####/#...#/#...#/#...#', // H
  '.###./..#../..#../..#../..#../..#../.###.', // I
  '..###/...#./...#./...#./...#./#..#./.##..', // J
  '#...#/#..#./#.#../##.../#.#../#..#./#...#', // K
  '#..../#..../#..../#..../#..../#..../#####', // L
  '#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#', // M
  '#...#/##..#/#.#.#/#..##/#...#/#...#/#...#', // N
  '.###./#...#/#...#/#...#/#...#/#...#/.###.', // O
  '####./#...#/#...#/####./#..../#..../#....', // P
  '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#', // Q
  '####./#...#/#...#/####./#.#../#..#./#...#', // R
  '.####/#..../#..../.###./....#/....#/####.', // S
  '#####/..#../..#../..#../..#../..#../..#..', // T
  '#...#/#...#/#...#/#...#/#...#/#...#/.###.', // U
  '#...#/#...#/#...#/#...#/#...#/.#.#./..#..', // V
  '#...#/#...#/#...#/#.#.#/#.#.#/##.##/#...#', // W
  '#...#/#...#/.#.#./..#../.#.#./#...#/#...#', // X
  '#...#/#...#/.#.#./..#../..#../..#../..#..', // Y
  '#####/....#/...#./..#../.#.../#..../#####', // Z
  '.###./.#.../.#.../.#.../.#.../.#.../.###.', // [
  '#..../.#.../..#../..#../...#./....#/.....', // \
  '.###./...#./...#./...#./...#./...#./.###.', // ]
  '..#../.#.#./#...#/...../...../...../.....', // ^
  '...../...../...../...../...../...../#####', // _
];

const COLS = 16;
const ROWS = Math.ceil(GLYPHS.length / COLS);

function bake(scene: Phaser.Scene, key: string, fg: number, shadow: number | null) {
  const { pix, refresh } = makeCanvas(scene, key, COLS * GLYPH_W, ROWS * GLYPH_H);
  for (let i = 0; i < GLYPHS.length; i++) {
    const ox = (i % COLS) * GLYPH_W;
    const oy = ((i / COLS) | 0) * GLYPH_H;
    const rows = GLYPHS[i].split('/');
    // 1px drop shadow first so glyphs stay legible over busy terrain.
    if (shadow !== null) {
      for (let y = 0; y < rows.length; y++) {
        for (let x = 0; x < 5; x++) {
          if (rows[y][x] === '#') pix.px(ox + x, oy + y + 1, shadow, 0.75);
        }
      }
    }
    for (let y = 0; y < rows.length; y++) {
      for (let x = 0; x < 5; x++) {
        if (rows[y][x] === '#') pix.px(ox + x, oy + y, fg);
      }
    }
  }
  refresh();

  const chars = Array.from({ length: GLYPHS.length }, (_, i) => String.fromCharCode(FIRST_CHAR + i)).join('');
  const data = Phaser.GameObjects.RetroFont.Parse(scene, {
    image: key,
    width: GLYPH_W,
    height: GLYPH_H,
    chars,
    charsPerRow: COLS,
    'offset.x': 0,
    'offset.y': 0,
    'spacing.x': 0,
    'spacing.y': 0,
    lineSpacing: 2,
  });
  scene.cache.bitmapFont.add(key, data);
}

export function generateFont(scene: Phaser.Scene) {
  bake(scene, FONT_KEY, P.parch3, P.ink);
  bake(scene, FONT_KEY_DARK, P.ink2, null);
}

/** The font has no lowercase — normalise on the way in. */
export function fontText(s: string): string {
  return s.toUpperCase().replace(/[^\x20-\x5f\n]/g, '');
}

/** Rendered width of a string in the pixel font. */
export function textWidth(s: string): number {
  return fontText(s).length * GLYPH_W;
}

/** Convenience: a bitmap-text HUD label. */
export function label(
  scene: Phaser.Scene, x: number, y: number, s: string, tint = 0xffffff, key = FONT_KEY,
): Phaser.GameObjects.BitmapText {
  const t = scene.add.bitmapText(x, y, key, fontText(s));
  if (tint !== 0xffffff) t.setTint(tint);
  return t;
}
