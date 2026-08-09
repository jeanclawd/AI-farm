/**
 * A deliberately limited, hand-tuned palette in the "warm harvest" family.
 *
 * Discipline (this is the whole point of the file — resist adding hues):
 *  - Terrain lives on two long ramps only: OLIVE (grass) and UMBER (soil/wood).
 *    Both are low-chroma so they never compete with anything living.
 *  - Water is the single cool ramp. It is the coldest thing in the frame.
 *  - Saturated colour is *rationed* and reserved for crops, agents and gold.
 *    If a pixel is bright and saturated, it should be something the player wants.
 *  - Every ramp shifts hue as it darkens (greens toward blue-green, browns
 *    toward red-brown), which is what stops procedural pixel art looking
 *    like arithmetic.
 */

export const P = {
  // --- olive / grass ramp --------------------------------------------------
  grass0: 0x1c2f24,
  grass1: 0x2c4a30,
  grass2: 0x3f6739,
  grass3: 0x568345,
  grass4: 0x6f9e52,
  grass5: 0x8fba66,

  // --- umber / soil ramp ---------------------------------------------------
  soil0: 0x241610,
  soil1: 0x3a2519,
  soil2: 0x513423,
  soil3: 0x6c482d,
  soil4: 0x8a6039,
  soil5: 0xa87d4d,

  // --- wood ----------------------------------------------------------------
  wood0: 0x201409,
  wood1: 0x3b2614,
  wood2: 0x593a1f,
  wood3: 0x7d552f,
  wood4: 0xa2774a,
  wood5: 0xc59a68,

  // --- water (the only cool ramp) -----------------------------------------
  water0: 0x14303f,
  water1: 0x1c4d63,
  water2: 0x266f88,
  water3: 0x3b95a6,
  water4: 0x76c4c8,
  water5: 0xb8e6df,

  // --- stone ---------------------------------------------------------------
  stone0: 0x2b2b33,
  stone1: 0x474753,
  stone2: 0x676777,
  stone3: 0x8a8a99,
  stone4: 0xb0b0ba,

  // --- rationed accents ----------------------------------------------------
  red0: 0x6e1f22,
  red1: 0xa32f2c,
  red2: 0xd44c37,
  red3: 0xef7c50,

  orange1: 0xa8511c,
  orange2: 0xd97b25,
  orange3: 0xf2a03c,

  gold0: 0x6b4a12,
  gold1: 0xa8791f,
  gold2: 0xd8a636,
  gold3: 0xf5d067,
  gold4: 0xfff0b0,

  wheat1: 0x9c7c34,
  wheat2: 0xc9a44e,
  wheat3: 0xe6cd82,

  leaf1: 0x2f6b32,
  leaf2: 0x458f3c,
  leaf3: 0x6cb44f,

  violet1: 0x5a3570,
  violet2: 0x8a55a6,
  violet3: 0xc38fd6,

  sky1: 0x39518c,
  sky2: 0x6f8ec4,

  // --- neutrals / UI -------------------------------------------------------
  ink: 0x140f0c,
  ink2: 0x241b15,
  parch0: 0x6b5136,
  parch1: 0x9b7a52,
  parch2: 0xd8c39a,
  parch3: 0xf2e6c8,
  bone: 0xf4efe0,
  skin1: 0xb5764f,
  skin2: 0xe0a878,
  skin3: 0xf6d3aa,
} as const;

/** number -> '#rrggbb' */
export function css(hex: number): string {
  return '#' + (hex & 0xffffff).toString(16).padStart(6, '0');
}

/** number -> 'rgba(r,g,b,a)' */
export function rgba(hex: number, a: number): string {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  return `rgba(${r},${g},${b},${a})`;
}

/** Linear blend of two packed colours. */
export function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff;
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff;
  return (
    (((ar + (br - ar) * t) | 0) << 16) |
    (((ag + (bg - ag) * t) | 0) << 8) |
    (((ab + (bb - ab) * t) | 0))
  );
}

/** Per-agent 3-step clothing ramps, kept inside the palette family. */
export const AGENT_RAMPS: Record<string, [number, number, number]> = {
  agent_noe: [P.red0, P.red1, P.red2],
  agent_tibo: [P.leaf1, P.leaf2, P.leaf3],
  agent_lisa: [P.violet1, P.violet2, P.violet3],
};

/** Crop colour identity — shared by sprites, HUD chips and particles. */
export const CROP_RAMPS: Record<string, [number, number, number]> = {
  tomato: [P.red0, P.red1, P.red2],
  carrot: [P.orange1, P.orange2, P.orange3],
  corn: [P.gold1, P.gold2, P.gold3],
  wheat: [P.wheat1, P.wheat2, P.wheat3],
};
