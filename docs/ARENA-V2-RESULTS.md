# Arena v2: did the redesign work?

Measured results for the depth redesign described in [`DESIGN-RESEARCH.md`](./DESIGN-RESEARCH.md).
All numbers below are reproducible from this commit; the commands are given inline.

**Acceptance criteria, from the brief:**

1. No single policy wins the large majority of seeds (greedy was 60/60; target ≤ ~50%).
2. At least one context-dependent or intransitive result.
3. The TabICL winner-prediction task stops being degenerate. *A lower accuracy here is a better result.*

**Verdict: all three met.** Details and caveats below, including the parts that are still shallow —
most notably that the intransitivity achieved is *regime-conditioned* rather than a true
within-matrix rock-paper-scissors cycle.

---

## 1. Before

```
npx tsx src/arena/run.ts --ticks 120 --seeds 0-59      # at commit 9163135
```

```
#  policy            mean_net_worth     sd   min   max  mean_gold  harvests  wins  invalid
1  greedy                    3494.0  175.4  3131  3914     2926.3      93.0    60      534
2  random                    1798.3  119.1  1416  2093       48.3      34.6     0    22428
3  plant-and-wait            1314.8   28.4  1246  1401     1043.3     136.9     0      869
4  legacy-heuristic           916.4   34.8   805   940      916.4      34.3     0        0
```

Greedy took **60 of 60 seeds** at 1.94× the runner-up's mean. Greedy's own coefficient of variation
was 5% against a 94% gap to second place: no realisation of the noise could ever flip a seed.

---

## 2. After — shared market (the headline mode)

```
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99 --shared
```

100 seeds, 8 policies, 120 ticks. Every policy farms its own soil with its own labour, but all
of them sell into one order book whose depth scales with the number of participants.

```
#  policy            mean_net_worth     sd   min   max  harvests  wins  win%  invalid
1  agronomist                2497.5  522.2  1490  3662     276.4    44   44%      971
2  investor                  2345.5  741.7  1360  4559     174.9    22   22%      864
3  greedy                    2317.6  470.8  1419  3459      90.9    33   33%     1003
4  lean                      1925.2  314.8  1238  2608     161.7     0    0%      741
5  plant-and-wait            1731.2  225.2  1278  2391     494.0     1    1%     1321
6  market-timer              1701.0  285.1  1141  2354     170.3     0    0%      732
7  random                    1208.7  237.2   746  2008      80.7     0    0%    55884
8  legacy-heuristic           895.3  105.2   638  1096      72.5     0    0%       10
```

**Pairwise win-rate matrix** — row policy finished above column policy, % of the 100 seeds:

```
vs                plant-an  greedy  legacy-h  random  investor  lean  market-t  agronomi  mean
plant-and-wait    —             15       100      97        15    28        46         2    43
greedy            85             —       100     100        68    95        95        40    83
legacy-heuristic  0              0         —       5         0     0         0         0     1
random            3              0        95       —         0     2         5         0    15
investor          85            32       100     100         —   100        98        36    79
lean              72             5       100      98         0     —        91        14    54
market-timer      54             5       100      95         2     9         —         9    39
agronomist        98            60       100     100        64    86        91         —    86
```

**Criterion 1: met.** Top policy is at **44%**, down from 100%. Three policies win a meaningful
share of seeds (44 / 33 / 22) and no policy exceeds 50%.

Note the near-tie in *means* between the top three (2498 / 2346 / 2318) against standard deviations
of 470–740. That is the healthy regime: outcome variance is now comparable to the between-policy
gap, so which policy wins a given seed genuinely depends on the seed.

### Solo mode, for comparison

```
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99
```

```
#  policy            mean_net_worth     sd   min   max  harvests  wins  win%
1  investor                  1534.9  225.0   955  2150     207.9    51   51%
2  lean                      1474.9  233.2  1063  2240     188.8    22   22%
3  agronomist                1346.8  283.9   718  2041     285.8    10   10%
4  market-timer              1321.0  191.9   955  1947     210.9    12   12%
5  greedy                    1187.3  253.9   605  1838      90.7     5    5%
6  random                    1101.9  197.6   668  1624      81.2     0    0%
7  legacy-heuristic           984.1   94.7   705  1212      72.9     0    0%
8  plant-and-wait             960.8   46.1   855  1080     494.0     0    0%
```

Solo mode is **worse but still far better than v1**: `investor` takes 51%, right at the boundary.
Greedy falls from first to fifth. Reported rather than hidden — solo episodes have no interaction,
so the only available source of non-dominance is regime heterogeneity, and that is not quite enough
on its own. This is why the shared market exists.

---

## 3. Criterion 2 — context dependence and intransitivity

### 3a. The ranking rotates completely with the horizon

Same 100 seeds, same shared market, only `--ticks` changes.

| horizon | 1st | 2nd | 3rd |
|---|---|---|---|
| **40 ticks** | greedy **78%** | investor 9% | plant-and-wait 9% |
| **120 ticks** | agronomist **44%** | greedy 33% | investor 22% |
| **240 ticks** | investor **88%** | greedy 11% | agronomist 1% |

Pairwise, for the three archetypes:

| pair | 40 ticks | 120 ticks | 240 ticks |
|---|---|---|---|
| greedy vs investor | **85%** | 68% | **12%** |
| agronomist vs greedy | **7%** | 60% | **75%** |
| investor vs agronomist | **86%** | 36% | **96%** |

**Every one of the three pairs reverses.** Each archetype is the top policy in exactly one regime
and the bottom of the three in another:

- 40 ticks: greedy > investor > agronomist
- 120 ticks: agronomist > greedy > investor
- 240 ticks: investor > agronomist > greedy

This is a genuine cyclic rotation of the ranking over a parameter, and it is exactly the
payback-period-versus-horizon inequality from the literature made empirical: capital that cannot
repay itself before the bell is a liability, and capital that can, compounds.

### 3b. The ranking also reverses with the climate regime

From the same 120-tick shared run, the runner's automatic scan for pairs with no climate-free ordering:

```
regime reversals (pairs with no climate-free ordering): 6
  plant-and-wait beats greedy       in [arid 65%] but loses in [fair 0%, stormy 7%, volatile 8%]
  plant-and-wait beats investor     in [arid 65%] but loses in [fair 0%, stormy 7%, volatile 8%]
  plant-and-wait beats lean         in [arid 88%] but loses in [fair 11%, stormy 20%, volatile 16%]
  plant-and-wait beats market-timer in [arid 88%] but loses in [fair 36%, stormy 33%, volatile 44%]
  greedy         beats agronomist   in [stormy 70%] but loses in [arid 0%, fair 25%]
  investor       beats agronomist   in [stormy 60%] but loses in [arid 24%, fair 11%, volatile 44%]
```

Wins by climate (100 seeds):

```
climate   seeds  plant-an  greedy  legacy-h  random  investor  lean  market-t  agronomi
arid      17            0       0         0       0         4     0         0        13
fair      28            0       7         0       0         2     0         0        19
stormy    30            0      18         0       0         7     0         0         5
volatile  25            1       8         0       0         9     0         0         7
```

Arid seeds go to the soil-and-irrigation specialist almost uniformly (13/17); stormy seeds go to
the fast-cycling policies that replace losses quickly (greedy 18/30); volatile seeds split three ways.

### 3c. What we did *not* get

**No Condorcet 3-cycle appears within any single win-rate matrix**, at the 50% threshold, in any
regime or at any horizon. The runner scans for them and prints the count; it is zero everywhere.
Replicator dynamics on each individual matrix therefore still converge to a single policy.

This is a real limitation and it is worth being precise about why. In this benchmark a policy's
score depends on the opponents only through the shared price level, not through any targeted
interaction — there is no blocking, no denial, no ability to take the action another policy wanted.
That is enough to make the *level* of everyone's payoff interdependent, but not enough to make the
*ordering* cyclic within a fixed regime. Genuine within-matrix cycles would need mechanic #7 or #8
from the shortlist (exclusive actions, contracts) — see `DESIGN-RESEARCH.md` §8.

What we have instead is **regime-conditioned intransitivity**: the ordering is a total order for
any fixed (horizon, climate), but there is no total order that survives across regimes.

---

## 4. Criterion 3 — the ML task is no longer degenerate

Task: from the **first 20 ticks only**, predict whether an episode will take the top net worth on
its seed. The policy name is deliberately not a feature.

### On the dataset committed in `arena/data/` (40 seeds, shared market, 320 episodes)

```
python3 arena/predict.py --test-seeds 12
```

| | v1 (60 seeds, 4 policies) | v2 (40 seeds, 8 policies, shared) |
|---|---|---|
| majority-class baseline | 0.750 | 0.875 |
| **TabICL accuracy** | **1.000** | **0.865** |
| lift over baseline | +0.250 | **−0.010** |
| winner precision | 1.000 | 0.429 |
| winner recall | 1.000 | 0.250 |
| seeds where exactly one episode was flagged *and* it was the true winner | **15/15** | **2/12** |
| net-worth regression R² | 0.987 | 0.652 |
| regression MAE vs predict-the-mean | 72.3 vs 818.7 | 271.6 vs 528.9 |

### Larger sample (100 seeds, shared market, 800 episodes)

Not committed — 17 MB of `ticks.csv` — but reproducible with
`npx tsx src/arena/run.ts --ticks 120 --seeds 0-99 --shared && python3 arena/predict.py --test-seeds 30`:

```
accuracy 0.887 (majority-class baseline 0.875)   precision 0.588   recall 0.333
seeds where exactly one episode was flagged and it was the true winner: 7/30
regression: MAE 223.6 (baseline 518.7), R^2 0.783
```

### Reading these numbers

**This is the intended direction, and it is worth being blunt about why a worse score is a better
result.** In v1 the winner was a *deterministic function of the policy* — `greedy` won all 60 seeds
— so any feature correlated with "is this greedy" solved the task, and `--window 5` was still
1.000. The label carried no information about the economy.

In v2 the classifier lands within ±1 point of the majority-class baseline: **0.865 (below baseline)
on the committed dataset, 0.887 (+1.2 points) at 100 seeds.** Accuracy is the wrong headline metric
under 8-way imbalance — a model that predicts "not the winner" for everything scores 0.875 — so the
honest reads are the exact-winner rate and precision. Those show real but modest signal: 2/12 and
7/30 seeds identified outright, against a 1-in-8 (12.5%) chance rate, with precision 0.43–0.59.

The regression stays genuinely learnable (R² 0.65–0.78, MAE roughly half the predict-the-mean
baseline) while no longer being nearly deterministic. That is the healthier place for it: the first
20 ticks now constrain the outcome without determining it.

The gap between the two sample sizes (0.865 vs 0.887) is itself informative — with only 28 training
seeds the task is at the edge of what is learnable at all, which is exactly what you would expect
once the winner depends on a climate regime and a horizon interaction rather than on policy identity.

---

## 5. What still feels shallow

Reported plainly rather than papered over.

1. **No within-matrix cycles**, as detailed in §3c. The intransitivity is regime-conditioned, which
   is weaker than a true rock-paper-scissors payoff structure.
2. **`market-timer` does not work.** It wins 0/100 seeds in shared mode and 12/100 solo. Its
   contrarian-planting-plus-hold thesis is sound on paper and is the direct implementation of the
   cobweb argument, but low throughput costs it more than good timing earns. Either the volatility
   regime needs to be far more extreme, or the policy needs to stop being capital-light. It is left
   in as an honest negative result rather than deleted or quietly buffed.
3. **`legacy-heuristic` and `random` are now hopeless** (1% and 15% mean pairwise). The v2 economy
   has more places to be wrong, so the floor dropped further than the ceiling rose. This widens the
   outcome distribution usefully for the ML task but says nothing good about the shipped in-game AI.
4. **Energy is still the master constraint.** Almost every good decision reduces to "buy more
   actions, then spend them well." Market depth caps how far that goes, but it remains the spine of
   the game. A second, genuinely different bottleneck (land quality, water rights, contracted
   delivery windows) would do more for depth than further tuning of the existing one.
5. **The climates are coarse.** Four hard-coded regimes drawn uniformly is a blunt instrument
   compared with, say, sampling the weather/demand parameters continuously — which would also stop
   policies from being able to fingerprint the regime from a handful of observations.
6. **Constants were tuned against the benchmark.** `priceImpact` in particular was chosen by sweeping
   {0.055, 0.09, 0.14, 0.20} and picking the knee. That is legitimate balance work, but it does mean
   the headline numbers are not out-of-sample with respect to that one parameter. The horizon and
   climate reversals in §3 were *not* tuned for and are the more trustworthy evidence.

---

## 6. Reproducing everything

```bash
npm install

# headline: shared-market tournament, 100 seeds
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99 --shared

# solo mode (one market per policy)
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99

# the horizon reversal
npx tsx src/arena/run.ts --ticks  40 --seeds 0-99 --shared
npx tsx src/arena/run.ts --ticks 240 --seeds 0-99 --shared

# restricted play: is capital load-bearing? `lean` is `investor` with buying disabled
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99 --shared --only investor,lean,greedy

# the ML task, on the committed dataset
python3 arena/predict.py --test-seeds 12

# the ML task at 100 seeds (regenerate the data first)
npx tsx src/arena/run.ts --ticks 120 --seeds 0-99 --shared
python3 arena/predict.py --test-seeds 30
```

The runner prints the leaderboard, the pairwise win-rate matrix, a Condorcet 3-cycle scan,
replicator-dynamics fixed point, per-climate matrices and the regime-reversal list on every run.
