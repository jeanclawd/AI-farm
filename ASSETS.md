# Assets and provenance

**This repository ships no third-party art, fonts, or audio. There is nothing
here to attribute, because every pixel is generated at runtime by code in
`src/render/`.**

If you add an asset later, it goes in this file with its exact source URL and a
verified licence, or it does not go in at all.

## How the art is made

`BootScene` runs a handful of generator functions before any scene starts. Each
one draws into an HTML canvas with integer-pixel primitives and registers the
result as a Phaser texture. Total cost is around **100 ms and 26 textures** at
boot; nothing is fetched over the network.

| Module | Produces | Notes |
| --- | --- | --- |
| `src/render/palette.ts` | the colour system | Two low-chroma terrain ramps (olive, umber), one cool ramp (water), rationed saturated accents for crops/agents/gold. Single source of truth for every other module. |
| `src/render/gfx.ts` | drawing primitives | Seeded PRNG (mulberry32), stable per-cell hash, pixel/rect/line/ellipse, 4×4 Bayer ordered dither, canvas + frame-slicing helpers. |
| `src/render/font.ts` | `pixelfont` bitmap font | A 5×7 face covering ASCII 32–95, authored as ASCII art in that file and baked into a texture, then registered via `Phaser.GameObjects.RetroFont`. Originally drawn for this project. |
| `src/render/terrain.ts` | 96-frame tileset | Grass variants plus 4-bit-mask autotile sets for dirt path, tilled soil, watered soil, water and fencing. |
| `src/render/sprites.ts` | props, crops, agents, FX | Trees, rock, scarecrow, signpost, barn; 4 crops × 3 growth stages; 8-frame farmer sheets per agent; rain/splash/spark/mote/leaf/shadow/glow particles. |
| `src/render/ui.ts` | HUD chrome | Nine-slice carved-wood panels (light and dark) and a 12-icon sheet. |
| `src/render/atmosphere.ts` | lighting + weather | Ambient keyframes, sun-shaft quads, rain/mote emitters, lightning, vignette. |

Because it is all code, the look is reproducible and tweakable from one place:
change a ramp in `palette.ts` and the tiles, sprites, particles and HUD all
move together.

## Determinism

Every generator is seeded (`rng(seed)` / `hash2(x, y, salt)`), so the same build
produces byte-identical textures on every load. Nothing depends on `Math.random`
at bake time.

## Third-party code

The only runtime dependency is [Phaser 3](https://github.com/phaserjs/phaser)
(MIT), declared in `package.json`. Dev-only: Vite, TypeScript, tsx, Playwright,
`@anthropic-ai/sdk`.
