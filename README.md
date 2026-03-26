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
BootScene       → procedurally generates all textures (no image files)
WorldScene      → tilemap, agents, farming mechanics, serialized state
UIScene         → HUD overlay (gold, day counter, AI activity log)
AIManagerScene  → headless AI loop: observe → generate → inject
```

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
```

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

## Docs

- [RETRO_FARM_SPEC.md](./RETRO_FARM_SPEC.md) — full technical spec
- [AUTONOMOUS_OFFICE.md](./AUTONOMOUS_OFFICE.md) — the blueprint this was built from

## Related

- [AI-office](https://github.com/jeanclawd/AI-office) — the original office sim this grew out of
