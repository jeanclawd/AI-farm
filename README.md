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
npm run arena -- --seeds 0-99 --shared    # the headline mode: one shared market

#  policy       win%    #  policy            win%
-  ----------   ----    -  ----------------  ----
1  agronomist    44%    5  plant-and-wait      ~0%
2  greedy        33%    6  market-timer         0%
3  investor      22%    7  random              ~0%
4  lean          ~1%    8  legacy-heuristic    ~0%
```

**The first version of this benchmark was broken, and the fix is the interesting
part.** `greedy` used to win **60 seeds out of 60** — not because it was clever, but
because the economy satisfied the Rado–Edmonds conditions, which make greedy
*provably* optimal. The economy was rebuilt around endogenous prices, capital with
delayed payoff, per-seed climate regimes and soil depletion. No policy now clears
50%, and the ranking **rotates completely with the horizon**:

| Pair | 40 ticks | 120 | 240 |
|---|---|---|---|
| `greedy` vs `investor` | 85% | 68% | 12% |
| `agronomist` vs `greedy` | 7% | 60% | 75% |
| `investor` vs `agronomist` | 86% | 36% | 96% |

Every run emits a tabular episode log (one row per tick), which makes the arena a
tabular-ML dataset: from the **first 20 of 120 ticks**, predict the winner and the
final net worth. `arena/predict.py` does it with [TabICL](https://api.tabicl.org),
with a scikit-learn fallback. Winner accuracy fell from a degenerate **1.000 to
0.865** against a 0.875 majority baseline — the *drop* is the result, because the old
label was a deterministic function of the policy. Regression stays learnable at
R² 0.65–0.78.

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

- [CHANGELOG.md](./CHANGELOG.md) — **start here for what's new**: every change across the
  economy redesign and the visual overhaul, in one place
- [ASSETS.md](./ASSETS.md) — asset provenance (spoiler: it's all code)
- [ARENA.md](./ARENA.md) — headless benchmark arena + tabular episode logs
- [docs/DESIGN-RESEARCH.md](./docs/DESIGN-RESEARCH.md) — why greedy dominated the first
  arena (the sim was accidentally a matroid), what the game-design literature says to do
  about it, and a ranked shortlist of mechanics. Ends with a list of citations that
  *could not be verified* and shouldn't be quoted without checking.
- [docs/ARENA-V2-RESULTS.md](./docs/ARENA-V2-RESULTS.md) — before/after win-rate matrices,
  the horizon and climate reversals, new TabICL numbers, and what's still shallow
- [RETRO_FARM_SPEC.md](./RETRO_FARM_SPEC.md) — full technical spec
- [AUTONOMOUS_OFFICE.md](./AUTONOMOUS_OFFICE.md) — the blueprint this was built from

## Related

- [AI-office](https://github.com/jeanclawd/AI-office) — the original office sim this grew out of
