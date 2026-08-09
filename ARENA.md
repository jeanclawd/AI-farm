# AI Farm Arena 🌾🏆

A benchmark arena on top of the farm sim. LLM agents and scripted policies run the
farm economy for N ticks, get leaderboarded — and every run emits a **tabular episode
log** that turns the arena into a tabular-foundation-model demo: *from only the first
20 ticks, predict who wins and what the farm ends up worth.*

```bash
npm install
npm run arena                          # 8 policies x 10 seeds x 120 ticks, ~2s
npm run arena -- --seeds 0-99 --shared # the headline mode: one shared market
python3 arena/predict.py               # TabICL FaaS on the resulting dataset
```

> **v2 — the depth redesign.** v1 of this arena was greedy-solvable by construction: a
> one-step-lookahead ROI heuristic won **60 seeds out of 60**, and the ML task scored a
> degenerate 1.000 accuracy. The economy has been rebuilt around endogenous prices,
> capital with delayed payoff, per-seed climate regimes and soil depletion. The top
> policy is now at **44%**, and the ranking *rotates completely* with the horizon.
>
> - [`docs/DESIGN-RESEARCH.md`](docs/DESIGN-RESEARCH.md) — why greedy dominated (the sim
>   was accidentally a matroid), what the game-design and decision-theory literature says
>   to do about it, and a ranked shortlist of mechanics.
> - [`docs/ARENA-V2-RESULTS.md`](docs/ARENA-V2-RESULTS.md) — before/after win-rate
>   matrices, the horizon and climate reversals, the new TabICL numbers, and an honest
>   list of what is still shallow.
> - [`CHANGELOG.md`](CHANGELOG.md) — everything that changed between v1 and v2 in one
>   place: mechanics added, policies added, results, the three things that broke during
>   implementation, and the limitations carried forward on purpose.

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
| Weather | None | Seeded Markov chain: `sunny` / `rain` / `drought` / `storm`, reweighted by a per-seed **climate** |
| Prices | Constant table | **Endogenous market**: harvest lands in `stock`, `SELL_CROP` moves the price against you, prices mean-revert toward a hidden drifting demand index |
| Capital | None | `BUY_UPGRADE`: farmhands (+energy), irrigation (free watering), silo (less spoilage) — each with per-tick upkeep |
| Soil | None | Per-tile `fertility`: harvests deplete it, fallow tiles recover, rotating crops halves depletion |
| RNG | None | `mulberry32(seed)`, the only source of nondeterminism |

Weather is what makes seeds matter: **rain** waters every crop for free, **drought**
stalls crops in proportion to their `waterNeed`, **storm** destroys immature crops in
proportion to `1 - hardiness`. Each seed also draws a **climate** — `fair`, `stormy`,
`arid` or `volatile` — which reweights the weather chain and the market's volatility.
The climate is identical for every policy on a given seed, so comparisons stay fair,
but it differs across seeds, which is what lets different policies win different
regions of seed space.

Crops are now *orthogonally differentiated* rather than ranked: corn pays the most per
farmhand-action but is slow, storm-fragile and strips the soil; wheat pays least per
action but is fast, hardy and barely depletes. Which is correct depends on the climate,
on how much labour capital you have bought, and on where the price currently sits.

Determinism is verified — same seed, byte-identical `ticks.csv`.

---

## 2. Scoring

**Net worth = what the farm could actually be walked away with.**

`gold` + capital at half of what was paid + seeds at 80% + all produce — both in the
barn and still in the ground — valued through the *same price-impact schedule* that
`SELL_CROP` uses. Crops still in the ground are additionally discounted for the labour
still owed and the storm risk not yet survived: mature counts 0.75 of a unit, sprout
0.35, fresh seed 0.10.

Marking to the sticker price (as v1 did) is a bug once prices are endogenous, and a
severe one: it lets a policy till the whole map, plant it, never harvest, and book
every standing crop at full price. `random` won 80% of seeds that way on the first v2
run. Liquidation accounting closes it, and the stage discounts are steep enough that a
freshly planted tile is worth strictly *less* than the seed spent on it — so planting
is never free score.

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
| `investor` | **The capex archetype.** Front-loads capital for the first third of the episode, accepting worse early output. Every purchase gated on payback period against ticks remaining. Wins long horizons; loses short ones, where capital never repays its purchase price *plus* its upkeep. |
| `lean` | **Restricted-play control**: `investor` with capital purchases disabled and nothing else changed. Its gap to `investor` measures directly how load-bearing the capital mechanic is ([Jaffe et al., AIIDE 2012](https://homes.cs.washington.edu/~zoran/jaffe2012ecg.pdf)). |
| `market-timer` | **The arbitrage archetype.** Plants contrarian — whatever is furthest below its trailing mean, betting on mean reversion by harvest — buys a silo and holds stock for price spikes. Currently *does not work*; kept as an honest negative result. |
| `agronomist` | **The land/robustness archetype.** Wide tilled area so soil is always recovering, hard rotation preference, hardiness tilt that grows with observed storms. Buys irrigation as weather insurance, never hires. Wins arid and fair climates. |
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
$ npm run arena -- --ticks 120 --seeds 0-99 --shared
arena: 8 policies x 100 seeds x 120 ticks
mode: shared market — every policy trades into one order book

#  policy            mean_net_worth     sd   min   max  harvests  wins  win%  invalid
-  ----------------  --------------  -----  ----  ----  --------  ----  ----  -------
1  agronomist                2497.5  522.2  1490  3662     276.4    44   44%      971
2  investor                  2345.5  741.7  1360  4559     174.9    22   22%      864
3  greedy                    2317.6  470.8  1419  3459      90.9    33   33%     1003
4  lean                      1925.2  314.8  1238  2608     161.7     0    0%      741
5  plant-and-wait            1731.2  225.2  1278  2391     494.0     1    1%     1321
6  market-timer              1701.0  285.1  1141  2354     170.3     0    0%      732
7  random                    1208.7  237.2   746  2008      80.7     0    0%    55884
8  legacy-heuristic           895.3  105.2   638  1096      72.5     0    0%       10
```

For comparison, the v1 economy at commit `9163135`:

```
1  greedy                    3494.0  175.4  3131  3914  ...  wins 60/60
2  random                    1798.3  119.1  1416  2093  ...  wins  0
3  plant-and-wait            1314.8   28.4  1246  1401  ...  wins  0
4  legacy-heuristic           916.4   34.8   805   940  ...  wins  0
```

How to read the v2 table:

- **No policy wins a majority.** Three take a meaningful share (44 / 33 / 22), and the
  means of the top three sit within 8% of each other against standard deviations of
  470–740 — outcome variance is now comparable to the between-policy gap, which is the
  whole point. In v1, greedy's own CV was 5% against a 94% gap to second place.
- **The ranking rotates with the horizon.** At 40 ticks `greedy` takes 78%; at 120
  `agronomist` takes 44%; at 240 `investor` takes 88%. All three pairwise orderings
  among the archetypes reverse. That is the payback-period-versus-horizon inequality
  made empirical.
- **`greedy` is still strong, and that is fine.** It is a good tempo policy, and tempo
  is genuinely correct on short horizons and in stormy climates where crops keep dying
  and fast replacement beats efficiency. What it no longer is, is *universally* correct.
- **`market-timer` wins nothing.** Its thesis is sound but its throughput is too low.
  Left in as a documented negative result rather than quietly buffed.
- **`lean` vs `investor`** measures the capital mechanic directly: 0% vs 22%. Capital is
  load-bearing.

The runner prints a pairwise win-rate matrix, a Condorcet 3-cycle scan, a
replicator-dynamics fixed point, per-climate matrices, and an automatic scan for pairs
with no climate-free ordering. Full numbers and the honest caveats — including the fact
that **no within-matrix 3-cycle was achieved** — are in
[`docs/ARENA-V2-RESULTS.md`](docs/ARENA-V2-RESULTS.md).

---

## 5. Episode log schema

Two joinable CSVs in `arena/data/`, keyed on `episode_id` (`<policy>__s<seed>`).

**`ticks.csv`** — one row per (episode, tick). 46 columns, all numeric except
`episode_id` / `policy` / `climate` / `weather`.

| Group | Columns |
|---|---|
| Keys | `episode_id`, `policy`, `seed`, `tick` |
| World | `climate`, `weather` |
| Stocks | `gold`, `net_worth`, `seeds_total`, `seed_value`, `stock_units`, `stock_value`, `tilled_tiles`, `planted_tiles`, `seed_stage_crops`, `sprout_stage_crops`, `mature_crops`, `watered_crops`, `plot_utilization`, `mean_fertility`, `harvested_total`, `mean_agent_energy`, `n_agents` |
| Capital | `capital_hands`, `capital_irrigation`, `capital_silo` |
| Market | `price_tomato`, `price_carrot`, `price_corn`, `price_wheat`, `mean_price_index` |
| Flows (this tick) | `harvest_revenue_tick`, `sell_revenue_tick`, `seed_spend_tick`, `capital_spend_tick`, `upkeep_tick`, `spoilage_tick`, `storm_losses_tick` |
| Actions (this tick) | `n_actions`, `n_till`, `n_plant`, `n_water`, `n_harvest`, `n_buy`, `n_sell`, `n_upgrade`, `n_invalid` |

**`episodes.csv`** — one outcome row per episode: `episode_id`, `policy`, `seed`,
`climate`, `n_ticks`, `final_gold`, `final_net_worth`, `total_harvested`,
`total_invalid`, `rank_in_seed`, `winner`.

`climate` is included because it is the regime variable that determines *which* policy
should win. A model that cannot see it is missing the single most informative feature —
which is exactly what makes the prediction task interesting rather than a lookup.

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

Real output on the dataset committed in `arena/data/` (40 seeds, shared market,
224 train / 96 test episodes):

```
$ python3 arena/predict.py --test-seeds 12
engine: TabICL FaaS (https://api.tabicl.org) -- 10.1s clf, 9.9s reg

[1] winner classification (from first 20 ticks)
  accuracy            0.865   (majority-class baseline 0.875)
  winner precision    0.429
  winner recall       0.250
  seeds where exactly one episode was flagged and it was the true winner: 2/12

[2] final_net_worth regression (from first 20 ticks)
  MAE                    271.6  (predict-the-mean baseline 528.9)
  R^2                    0.652
  RMSE                   400.9
```

At 100 seeds (regenerate with `--seeds 0-99 --shared`; not committed, 17 MB):
accuracy 0.887, precision 0.588, 7/30 seeds identified outright, regression R² 0.783.

And the same script on the **v1** dataset, for contrast:

```
[1] accuracy 1.000  (majority-class baseline 0.750) | precision 1.000 | recall 1.000
    seeds where exactly one episode was flagged and it was the true winner: 15/15
[2] MAE 72.3 (baseline 818.7) | R^2 0.987
```

**A lower classification score here is the better result.** v1 was solved perfectly
because the winner was a deterministic function of the policy — `greedy` won all 60
seeds, so twenty ticks of anything correlated with "is this greedy" sufficed, and
`--window 5` was still 1.000. The label carried no information about the economy.

v2 lands within a point of the majority-class baseline in both directions (0.865 below
it at 40 seeds, 0.887 above it at 100). Accuracy is the wrong headline metric under
8-way imbalance — predicting "not the winner" for everything scores 0.875 — so the
honest reads are the exact-winner rate (2/12 and 7/30, against a 1-in-8 chance rate of
12.5%) and the precision (0.43–0.59). There is real signal; there is no longer a
giveaway.

The regression stays genuinely learnable (R² 0.65–0.78, MAE roughly half the
predict-the-mean baseline) while no longer being nearly deterministic. The first 20
ticks now *constrain* the outcome without *determining* it, which is the healthier place
for the task to sit.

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
