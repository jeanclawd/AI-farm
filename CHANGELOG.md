# Changelog

All notable changes to the arena benchmark. The game itself (`src/scenes/**`) is
unchanged by these releases — see §1 of [`ARENA.md`](ARENA.md) for why the arena keeps a
second copy of the farming rules.

---

## [Visuals v2] — 2026-08-09 — the rendering overhaul

**One-line summary:** the game was two brown rectangles on flat green with a debug-text
HUD. It now has a coherent limited palette, autotiled terrain, a day/night cycle with
directional shadows, four weather states and a carved-wood HUD — with **no asset files at
all**, everything drawn from code at boot.

### Art direction

A **"warm harvest"** limited palette: two low-chroma terrain ramps (olive grass, umber
soil/wood), one cool ramp for water, and saturated colour **rationed** to crops, agents and
gold — so the only bright pixels in the frame are things the player wants. Ramps shift hue
as they darken, which is what stops procedurally-drawn pixel art reading as arithmetic.

### Added

New `src/render/` module. All 26 textures are baked at boot in ~100–125 ms.

- **`palette.ts`** — the single colour source for tiles, sprites, particles and HUD.
- **`gfx.ts`** — seeded PRNG, stable per-cell hash, pixel primitives, 4×4 Bayer dither.
- **`terrain.ts`** — a 96-frame tileset with **4-bit-mask autotiling** for path, tilled
  soil, watered soil, water and fencing. Plots get dithered, edge-aware borders instead of
  hard rectangles. (The old fence tile painted a full brown square — that is why both plots
  read as solid slabs in the before shot.)
- **`sprites.ts`** — trees, rock, scarecrow, sign and barn as oversized sprites that break
  the grid; 4 crops × 3 growth stages with distinct silhouettes; 8-frame farmer sheets.
- **`atmosphere.ts`** — ambient keyframes via one MULTIPLY and one ADD quad, golden-hour sun
  shafts, lantern glows and fireflies after dark, and four weather states with rain,
  splashes, lightning and shake.
- **`ui.ts` / `font.ts`** — a 5×7 bitmap font authored in-repo, carved-wood nine-slice
  panels, a 12-icon sheet, a time-of-day dial and a seed rack. Gold counts up rather than
  snapping.
- **URL overrides** `?time=&weather=&daylen=` for repeatable captures, plus
  `tools/shot.mjs` to grab a frame with Playwright and print frame stats and console errors.

### Changed

- `WorldScene` keeps its three logical tilemap layers with **identical tile indices** —
  still the source of truth for `serializeState()` and `AIManagerScene` — then hides them
  and mirrors them through visual layers. The AI loop and the arena reducer observe exactly
  what they did before.
- Crops became sprites, so they sway on one shared wind scalar, pop on growth and burst on
  harvest.
- Scaling switched to `Scale.NONE` with integer zoom, eliminating half-pixel shimmer.

### Performance

Profiled by hiding layers. The atmosphere quads originally cost **~16 of 20 fps** — pure
fill rate — so the MULTIPLY/ADD/shaft quads are now hidden whenever their alpha would be
negligible; at noon in clear weather they cost nothing. Rain was silently reaching ~400 live
sprites and is capped at 190 with a shortened lifespan. Crop sway is one shared sine in a
loop: no per-crop tweens, no per-frame allocation.

Measured 17–21 fps for the full scene, **but under headless Chromium on SwiftShader** —
software rasterisation. Treat that as a worst case, not a real-GPU number. Heap stayed flat
at 20–23 MB over a 60-second soak with no console errors or warnings.

### Asset provenance

**Zero third-party assets.** Nothing fetched, nothing to licence; the only runtime
dependency remains Phaser 3 (MIT). See [`ASSETS.md`](ASSETS.md), which also states the rule
for anything added later.

### Known limitations

1. **The barn is cramped** — a three-tile left margin forces it down to 46×38, so it reads
   small. Wants a wider map, which is level design rather than rendering.
2. **Agent name labels collide** when two farmhands stand on adjacent tiles. Staggering them
   vertically helps but does not solve it.
3. **Water has no animation** — ripples are baked into the tile.
4. **The two plots are still symmetric rectangles** framed by a path that reads slightly
   maze-like.
5. Mid-game the beds can revert to looking like bars, because the AI tills one-tile strips.
   That is policy behaviour, not rendering.

---

## [Arena v2] — 2026-08-09 — the depth redesign

**One-line summary:** v1's benchmark was greedy-solvable by construction, so it could not
have been interesting and its derived ML task could not have been non-degenerate. v2
rebuilds the economy so that no policy dominates and the ranking rotates with the horizon.

### Why v1 had to be rebuilt

`greedy` won **60 seeds out of 60** with a 94% margin over second place and a 5% coefficient
of variation — no noise realisation could ever have flipped a seed. That is not a strong
policy, it is a diagnosis of the simulation.

The cause was structural rather than a balance oversight. v1 satisfied the **Rado–Edmonds
conditions** — hereditary choice sets plus a linear, separable objective — which make greedy
*provably* optimal. Prices were a constant table, tiles resolved independently, there was
nothing to invest in, and the storm roll was applied uniformly regardless of what a policy
had chosen, so risk-taking could not be punished. Full argument in
[`docs/DESIGN-RESEARCH.md`](docs/DESIGN-RESEARCH.md) §3.

### Added — simulation mechanics

Each item names the theorem hypothesis it breaks. Selected from a ranked shortlist of nine
candidates (`DESIGN-RESEARCH.md` §8); items 7–9 were left for future work, and an explicit
crop counter-table was **rejected** as the shallow way to manufacture intransitivity.

1. **Endogenous market with production lag.** Sell price falls with volume sold and
   mean-reverts to a hidden drifting demand index. Harvest now lands in `stock` and must be
   sold separately via a new `SELL_CROP` action. *Breaks: linear exogenous objective.*
   Planting what is dear today becomes the classic cobweb mistake.
2. **Capital with delayed compounding payoff.** Farmhands (more energy), irrigation (free
   watering), silo (less spoilage) — each with per-tick upkeep and a payback period of
   ~25–40 ticks against a 120-tick horizon. *Breaks: the concave-only payoff surface* that
   made one-step lookahead near-optimal.
3. **Heterogeneous risk and per-seed climate regimes.** Crops carry `hardiness` and
   `waterNeed`; each seed draws fair / stormy / arid / volatile. *Breaks: risk not being a
   choice.* The regimes are designed to invert the ranking, not merely to be harder.
4. **Soil fertility** with depletion, fallow recovery and a rotation bonus. *Breaks:
   separability across tiles*, and penalises monoculture directly.
5. **Liquidation-based scoring.** Stock and standing crops are marked through the same
   order-book walk that `SELL_CROP` uses, not at sticker price. This is a bug fix, not a
   mechanic — it should have been in v1.
6. **Shared-market tournament mode** (`--shared`). All policies farm separately but trade
   into one order book, with depth scaled by participant count. The only change here that
   creates genuine multi-agent structure; added after 1–5 proved insufficient alone.

### Added — policies

Four new archetypes, bringing the roster to eight plus the optional LLM:

- **`investor`** — the capex archetype. Front-loads capital, gating every purchase on
  payback against ticks remaining. Wins long horizons, loses short ones.
- **`agronomist`** — the land/robustness archetype. Wide tilled area, hard rotation
  preference, hardiness tilt that grows with observed storms. Wins arid and fair climates.
- **`market-timer`** — the arbitrage archetype. Plants contrarian and holds stock for
  spikes. **Currently does not work**; retained as an honest negative result.
- **`lean`** — a restricted-play control: `investor` with capital purchases disabled and
  nothing else changed, so the gap between them measures how load-bearing capital actually
  is (Jaffe et al., AIIDE 2012).

### Changed — results

| | v1 | v2 (100 seeds, shared) |
|---|---|---|
| Top policy | `greedy` **60/60 — 100%** | `agronomist` **44%** |
| Runners-up | everything else at 0 | `greedy` 33%, `investor` 22% |
| TabICL winner accuracy | 1.000 (majority 0.750) | **0.865** (majority 0.875) |
| Exact-winner identification | 15/15 | **2/12** (chance 12.5%) |
| TabICL regression | R² 0.987 | R² 0.65–0.78 |

The **fall** in classification accuracy is the intended outcome: v1's label was a
deterministic function of the policy, so 1.000 measured nothing. The task is now genuinely
hard, and the regression stays learnable, so signal remains.

**Context dependence achieved.** All three archetype pairs reverse with the horizon, and
each archetype tops exactly one regime and bottoms another:

| Pair | 40 ticks | 120 | 240 |
|---|---|---|---|
| `greedy` vs `investor` | 85% | 68% | 12% |
| `agronomist` vs `greedy` | 7% | 60% | 75% |
| `investor` vs `agronomist` | 86% | 36% | 96% |

Six further policy pairs have no climate-free ordering.

### Added — documentation

- [`docs/DESIGN-RESEARCH.md`](docs/DESIGN-RESEARCH.md) — the literature review behind the
  redesign, the matroid argument, a ranked shortlist of nine mechanics, a post-mortem of
  what broke during implementation, and a §10 listing citations that **could not be
  verified** and should not be quoted without checking.
- [`docs/ARENA-V2-RESULTS.md`](docs/ARENA-V2-RESULTS.md) — before/after win-rate matrices,
  horizon and climate reversals, new TabICL numbers, and commands to reproduce every figure.
- `ARENA.md` — rewritten for v2.

### Fixed

- **Mark-to-sticker scoring was exploitable.** In the first v2 run `random` won 80% of seeds
  by tilling the whole map, planting 51 tiles, never harvesting, and booking every standing
  crop at full price. Fixed by item 5 above, plus stage discounts steep enough that a
  freshly planted tile is worth strictly *less* than the seed spent on it.
- **Capital became the new dominant strategy** — `investor` at 73%, the textbook runaway
  leader. Energy is the binding constraint in every regime and capital relieves energy, so
  capital was a universal answer. Upkeep barely dented it; raising price impact to market
  saturation is what capped it.
- **Shared market degenerated before depth scaling.** Eight farms in a one-farm market
  floored every price and handed the win to whoever spent least (`plant-and-wait` at 62%).

### Known limitations

Carried forward deliberately rather than tuned away:

1. **No within-matrix Condorcet cycle** at any horizon or climate — zero everywhere. The
   intransitivity is regime-conditioned, which is weaker than true rock-paper-scissors.
   Structural cause: policies interact only through the shared price *level*, never through
   targeted denial, which moves everyone's payoff without changing the ordering.
2. **`market-timer` wins 0/100** in shared mode. Kept, not buffed or deleted.
3. **`priceImpact` was tuned against the benchmark**, by sweeping {0.055, 0.09, 0.14, 0.20}
   and taking the knee. Legitimate balance work, but the headline win-rates are **not
   out-of-sample** with respect to that constant. The horizon and climate reversals were not
   tuned for and are the more trustworthy evidence.
4. **Energy remains the master constraint.** Most decisions still reduce to "buy actions,
   then spend them well." A genuinely different second bottleneck would add more depth than
   further tuning.
5. **Climates are four coarse buckets** drawn uniformly; continuous sampling would also stop
   policies fingerprinting the regime from a few observations.
6. **`legacy-heuristic` and `random` are now hopeless** (1% and 15% mean pairwise). The v2
   economy has more places to be wrong, so the floor fell further than the ceiling rose.

---

## [Arena v1] — 2026-08-09 — initial benchmark

### Added

- **Headless, seeded run mode.** The reducer was extracted to `src/arena/core.ts` as a plain
  grid plus `step(state, actions)` with a `mulberry32` RNG. `WorldScene` is **untouched** —
  the shipped game keeps its own loop. Economic constants are imported from the same
  `src/config.ts` the game uses, so prices cannot drift between the two.
- **Four baseline policies** — `plant-and-wait`, `greedy`, `random`, and `legacy-heuristic`
  (a faithful port of the in-game `simulateLLM`, so the leaderboard says something about the
  actual shipped game).
- **An optional LLM policy** behind `--llm`, JSON-schema-constrained through the same
  validation firewall. Off by default so the benchmark runs without API spend.
- **Episode logging** to two joinable CSVs — per-tick `ticks.csv` (28 columns, split into
  stocks and flows) and per-episode `episodes.csv` — designed as a tabular ML dataset.
- **`arena/predict.py`** — predicts the winner and final net worth from the first 20 of 120
  ticks via the TabICL FaaS, with a scikit-learn fallback.
- Determinism verified: same seed produces byte-identical `ticks.csv`.

### Known limitations at v1

- The reducer is a **second copy** of the farming rules; a change to `WorldScene` does not
  propagate. Three deliberate divergences are documented in `ARENA.md` §1.
- The benchmark is degenerate — see the v2 entry above.
- The LLM policy typechecks but **has never been executed** (no `ANTHROPIC_API_KEY` was
  available). Still true as of v2.
