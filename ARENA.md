# AI Farm Arena 🌾🏆

A benchmark arena on top of the farm sim. LLM agents and scripted policies run the
farm economy for N ticks, get leaderboarded — and every run emits a **tabular episode
log** that turns the arena into a tabular-foundation-model demo: *from only the first
20 ticks, predict who wins and what the farm ends up worth.*

```bash
npm install
npm run arena                     # 4 policies x 10 seeds x 120 ticks, ~1s
python3 arena/predict.py          # TabICL FaaS on the resulting dataset
```

---

## 1. Why there's a second copy of the rules

`WorldScene` keeps game state *inside Phaser*: crop tiles live in a `TilemapLayer`,
growth is driven by a `Phaser.Time` event, agent movement by tweens, and the whole
thing needs a canvas. You cannot run it headless, and it calls no seeded RNG because
it has no RNG at all — the shipped game is fully deterministic and therefore has
nothing to benchmark.

So `src/arena/core.ts` is the **game-state reducer, extracted from the rendering
layer**: a plain `Map<string, PlotTile>` grid, a `step(state, actions)` function, and
a seeded `mulberry32`. Nothing was rewritten in the sim — `WorldScene` is untouched.

**What's shared (cannot drift):** `CROPS` prices and growth times, `AGENT_DEFS`, and
the two fenced plot zones all come from `src/config.ts`, the same module the game
imports.

**What's re-implemented and could drift:** the growth rule (`tickGrowth`), the
till → plant → water → harvest transitions, and the action allowlist. These mirror
`WorldScene` / `AIManagerScene` line for line, but they are a second copy. If you
change farming rules in `WorldScene`, change them here too.

**Deliberate divergences from the shipped game**, made so the economy can actually run
for 120 ticks and be scored:

| | Shipped game | Arena |
|---|---|---|
| Seeds | Fixed starting stock, planting costs a seed **and** gold; economy stalls when seeds run out | `BUY_SEEDS` market order (≤1/tick) at `seedCost` gold; planting costs a seed only |
| Agents | Walk to tiles via tweens; "idle" gates work | Energy budget: 5 per action + 1 per 4 tiles travelled, +4/tick regen, cap 100 |
| Weather | None | Seeded Markov chain: `sunny` / `rain` / `drought` / `storm` |
| RNG | None | `mulberry32(seed)`, the only source of nondeterminism |

Weather is what makes seeds matter: **rain** waters every crop for free, **drought**
stops unwatered crops from growing at all, **storm** destroys immature crops with 8%
probability each.

Determinism is verified — same seed, byte-identical `ticks.csv`.

---

## 2. Scoring

**Net worth** = `gold` + seed inventory at purchase price + standing crops
(mature = full harvest value, sprout = 50%, seed = 25%).

Gold alone would reward harvesting everything on the last tick and punish a farm that
happens to be mid-cycle; counting only crops would reward dumping the entire treasury
into seeds. Net worth is neutral to buying seeds (gold in, equal value out), so the
only way to grow it is to actually finish crop cycles.

A **win** is per seed: highest net worth among the policies that faced identical
weather. `mean_net_worth` across seeds is the ranking column; `wins` is the tiebreak
you should look at if the spread is close.

---

## 3. Policies

| Policy | What it is |
|---|---|
| `plant-and-wait` | Trivial scripted floor. Tills a block, keeps it planted with wheat, harvests, never waters, ignores weather. |
| `greedy` | ROI heuristic: ranks crops by profit-per-tile-per-tick, waters to halve growth (skips it in the rain, doubles down in drought), keeps a seed buffer, expands tilled area. |
| `legacy-heuristic` | Faithful port of `AIManagerScene.simulateLLM` — the heuristic the shipped game runs in place of an LLM. Included so the leaderboard says something about the *actual game*. |
| `random` | Seeded uniform noise. Not competitive; it's there to widen the outcome distribution so the ML task isn't degenerate. |
| `llm` | **Off by default** (`--llm`). A real Claude agent: observation → JSON actions, one API call per tick, through the same validation firewall. Needs `ANTHROPIC_API_KEY`. |

A policy is just `(obs: Observation) => ArenaAction[]`. It never touches `FarmState`,
which is why the LLM policy is a drop-in.

Every action — scripted or model-generated — goes through `validateAction`, the same
allowlist idea as the in-game firewall. Rejected and unaffordable actions are counted
in `n_invalid` rather than throwing, so "how much garbage does this policy emit" is a
logged feature.

---

## 4. Leaderboard (real output)

```
$ npm run arena -- --ticks 120 --seeds 0-59
arena: 4 policies x 60 seeds x 120 ticks

#  policy            mean_net_worth     sd   min   max  mean_gold  harvests  wins  invalid
-  ----------------  --------------  -----  ----  ----  ---------  --------  ----  -------
1  greedy                    3494.0  175.4  3131  3914     2926.3      93.0    60      534
2  random                    1798.3  119.1  1416  2093       48.3      34.6     0    22428
3  plant-and-wait            1314.8   28.4  1246  1401     1043.3     136.9     0      869
4  legacy-heuristic           916.4   34.8   805   940      916.4      34.3     0        0
```

How to read it:

- **`greedy` wins all 60 seeds**, ~3.8× the game's own heuristic. Its edge is crop
  choice (corn and tomato clear ~3.1 g/tile/tick; wheat clears 1.2) plus watering.
- **`legacy-heuristic` finishes last** and never emits an invalid action — it is
  perfectly well-behaved and economically naive. It picks the crop it holds the *most
  seeds of*, never buys more, and stops at 3 tilled tiles, so it plateaus at ~34
  harvests and its net worth is pure gold (no inventory, no standing crops).
- **`plant-and-wait` has the most harvests (137) and the second-worst score** — the
  clearest signal in the table that throughput is not the objective. It farms wheat,
  which is barely profitable.
- **`random` places second on net worth with 48 gold** — it stumbles into planting
  high-value crops and dies holding them. Its 22,428 invalid actions are the tell.

---

## 5. Episode log schema

Two joinable CSVs in `arena/data/`, keyed on `episode_id` (`<policy>__s<seed>`).

**`ticks.csv`** — one row per (episode, tick). 28 columns, all numeric except
`episode_id` / `policy` / `weather`.

| Group | Columns |
|---|---|
| Keys | `episode_id`, `policy`, `seed`, `tick` |
| World | `weather` |
| Stocks | `gold`, `net_worth`, `seeds_total`, `seed_value`, `tilled_tiles`, `planted_tiles`, `seed_stage_crops`, `sprout_stage_crops`, `mature_crops`, `watered_crops`, `plot_utilization`, `harvested_total`, `mean_agent_energy` |
| Flows (this tick) | `harvest_revenue_tick`, `seed_spend_tick`, `storm_losses_tick` |
| Actions (this tick) | `n_actions`, `n_till`, `n_plant`, `n_water`, `n_harvest`, `n_buy`, `n_invalid` |

**`episodes.csv`** — one outcome row per episode: `episode_id`, `policy`, `seed`,
`n_ticks`, `final_gold`, `final_net_worth`, `total_harvested`, `total_invalid`,
`rank_in_seed`, `winner`.

The stock/flow split is on purpose: stocks are meaningful as a *level* at the end of
the observation window, flows are meaningful as a *mean* over it. `arena/predict.py`
builds features exactly that way.

---

## 6. Prediction demo — the TFM bit

```bash
python3 arena/predict.py                 # stdlib only, calls the TabICL FaaS via curl
python3 arena/predict.py --window 5      # give the model less history
python3 arena/predict.py --sklearn       # force the local baseline
```

24 features from the first 20 ticks of each episode (levels at `t=20`, means over the
window, net-worth/gold slope, weather fractions). Two targets: `winner` (binary) and
`final_net_worth` (regression). The split is **leave-seeds-out** — all four episodes
of a held-out seed move to test together, so the weather sequence a test episode faced
never appears in the training context.

**`policy` is deliberately not a feature.** With it, both tasks collapse to a lookup.

Real output, 180 train / 60 test episodes:

```
engine: TabICL FaaS (https://api.tabicl.org) -- 10.83s clf, 15.36s reg

[1] winner classification (from first 20 ticks)
  accuracy            1.000   (majority-class baseline 0.750)
  winner precision    1.000
  winner recall       1.000
  seeds where exactly one episode was flagged and it was the true winner: 15/15

[2] final_net_worth regression (from first 20 ticks)
  MAE                     72.3  (predict-the-mean baseline 818.7)
  R^2                    0.987
  RMSE                   115.0
```

Local scikit-learn baseline on the identical split, for reference:

```
engine: sklearn (HistGradientBoosting)
[1] accuracy 1.000 | [2] MAE 89.4, R^2 0.981, RMSE 138.1
```

**What these numbers actually mean.** The regression is the real result: predicting
final net worth to ±72 g on a target with an 819 g spread, from 20 of 120 ticks, and
TabICL beats a tuned-free gradient-boosting baseline on the same features (72.3 vs
89.4 MAE) with no training run at all — the whole "fit" is shipping 180 rows as
context.

The **classification is near-degenerate and should be read as a sanity check, not a
result**: `greedy` wins all 60 seeds, and its early dynamics (buying seeds, watering,
climbing net worth) are unmistakable within a handful of ticks. `--window 5` is still
1.000. It becomes a real task the moment two policies are close — the honest fix is
more competitive policies, not more features.

---

## 7. Running the LLM policy

```bash
export ANTHROPIC_API_KEY=...
npm run arena -- --llm --seeds 0-1 --ticks 40 --verbose
```

One API call per tick per episode, so that line is 80 calls. It is excluded from the
default run for exactly that reason. The model gets the compacted observation as JSON
and answers with a JSON-schema-constrained action list; malformed or unaffordable
actions land in `n_invalid` instead of crashing the episode.

---

## 8. Layout

```
src/arena/core.ts        headless reducer, seeded RNG, weather, scoring
src/arena/policies.ts    plant-and-wait / greedy / legacy-heuristic / random
src/arena/llmPolicy.ts   optional Claude agent (dynamic import, --llm only)
src/arena/log.ts         CSV schema
src/arena/run.ts         CLI: run episodes, rank, write logs
arena/predict.py         TabICL FaaS (+ sklearn fallback) prediction demo
arena/data/              ticks.csv, episodes.csv
```

## 9. Known gaps

- The reducer is a second copy of the farming rules; a change in `WorldScene` will not
  propagate automatically. Only the economic constants are shared.
- No arena visualisation — the browser game still runs its own `AIManagerScene` loop
  and does not read arena policies.
- The winner-classification task is too easy (see §6).
- The LLM policy is single-turn per tick with no memory across ticks.
