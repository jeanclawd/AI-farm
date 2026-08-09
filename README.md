# AI Farm 🌾

A pixel-perfect retro farming simulation where AI agents autonomously tend a tile-based world. Built with **Phaser 3** + TypeScript as a proof-of-concept for an LLM-driven game loop.

> 🏢 This project evolved from [AI-office](https://github.com/jeanclawd/AI-office) — the original office sim concept. The farm is the same architecture, built properly.

![Screenshot](./screenshot.png)

**Live demo:** [jeanclawd.github.io/AI-farm](https://jeanclawd.github.io/AI-farm)

---

## What It Does

Three AI agents — **Noe**, **Tibo**, and **Lisa** — autonomously manage two fenced farm plots every 6 seconds:

1. **Harvest** mature crops
2. **Water** unwatered plants
3. **Plant** seeds in tilled soil
4. **Till** new soil when plots are running low

You can play alongside them using keyboard tools.

## Controls

| Key | Action |
|---|---|
| `[1]` Till | Prepare soil for planting |
| `[2]` Plant | Sow the selected crop |
| `[3]` Water | Speed up growth (2×) |
| `[4]` Harvest | Collect mature crops for gold |
| `[Q/W/E/R]` | Select crop (Tomato / Carrot / Corn / Wheat) |

Click any tile to interact. The nearest idle agent will walk over.

## Architecture

Three parallel Phaser scenes:

```
BootScene       → bakes every texture from code (see src/render/, no image files)
WorldScene      → tilemap, agents, farming mechanics, lighting, weather, serialized state
UIScene         → HUD overlay (gold, day/time dial, weather, seed rack, AI activity log)
AIManagerScene  → headless AI loop: observe → generate → inject
```

`WorldScene` keeps three *logical* tilemap layers whose tile indices are the
game's source of truth (and what `serializeState()` hands to the AI), and draws
them through three separate *visual* layers that autotile and shade the same
data. Rendering can therefore be reworked without touching game state.

The AI loop every tick:
1. **Serialize** full game state to JSON
2. **Generate** actions (heuristics now, LLM call in production)
3. **Validate** actions through an allowlist firewall
4. **Inject** into the world one action per frame

## Quick Start

```bash
npm install
npm run dev        # dev server at localhost:5173
npm run build      # production build
npm run arena      # headless benchmark — see ARENA.md
```

## Arena 🏆

The farm also runs **headless and seeded** as an agent benchmark. Policies (and
optionally a real LLM agent) run the economy for N ticks and are ranked on net worth:

```bash
npm run arena -- --ticks 120 --seeds 0-59

#  policy            mean_net_worth     sd   min   max  mean_gold  harvests  wins  invalid
-  ----------------  --------------  -----  ----  ----  ---------  --------  ----  -------
1  greedy                    3494.0  175.4  3131  3914     2926.3      93.0    60      534
2  random                    1798.3  119.1  1416  2093       48.3      34.6     0    22428
3  plant-and-wait            1314.8   28.4  1246  1401     1043.3     136.9     0      869
4  legacy-heuristic           916.4   34.8   805   940      916.4      34.3     0        0
```

Every run emits a tabular episode log (one row per tick), which makes the arena a
tabular-ML dataset: from the **first 20 of 120 ticks**, predict the winner and the
final net worth. `arena/predict.py` does it with [TabICL](https://api.tabicl.org)
(R² 0.987, MAE 72 g against an 819 g spread), with a scikit-learn fallback.

→ **[ARENA.md](./ARENA.md)** — how to run it, what the numbers mean, log schema.

## Crops

| Crop | Seed Cost | Harvest Value | Growth Ticks |
|---|---|---|---|
| Tomato | 10g | 35g | 5 |
| Carrot | 5g | 15g | 3 |
| Corn | 15g | 50g | 7 |
| Wheat | 3g | 10g | 4 |

## Tech Stack

- [Phaser 3.90](https://phaser.io/) — game engine
- TypeScript + Vite — build tooling
- GitHub Actions + Pages — CI/CD

## Look and feel

All art is generated procedurally at boot — no image, font or audio files ship
with this repo. See [ASSETS.md](./ASSETS.md) for what generates what and why.

The world runs a day/night cycle with directional shadows, lantern glows after
dark, and four weather states (clear, rain, dry spell, storm) that tint the
scene and drive particles. For screenshots and for eyeballing a particular hour,
the sky can be pinned from the URL:

```
?time=0.79        # 0 = midnight, 0.5 = noon
&weather=storm    # sunny | rain | drought | storm
&daylen=9000      # seconds of real time per in-game day
```

`node tools/shot.mjs out.png 4000 '?time=0.79&weather=storm'` captures a frame
with Playwright and prints frame stats plus any console errors.

## Docs

- [ASSETS.md](./ASSETS.md) — asset provenance (spoiler: it's all code)
- [ARENA.md](./ARENA.md) — headless benchmark arena + tabular episode logs
- [RETRO_FARM_SPEC.md](./RETRO_FARM_SPEC.md) — full technical spec
- [AUTONOMOUS_OFFICE.md](./AUTONOMOUS_OFFICE.md) — the blueprint this was built from

## Related

- [AI-office](https://github.com/jeanclawd/AI-office) — the original office sim this grew out of
