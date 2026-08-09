# Why the arena was boring, and what the literature says to do about it

*A design-research note for `jeanclawd/AI-farm`, written after a greedy one-step-lookahead heuristic won 60 seeds out of 60.*

---

## 0. The observation that started this

The v1 arena benchmark produced this leaderboard over 60 seeds × 120 ticks:

```
#  policy            mean_net_worth     sd   min   max  wins
1  greedy                    3494.0  175.4  3131  3914    60
2  random                    1798.3  119.1  1416  2093     0
3  plant-and-wait            1314.8   28.4  1246  1401     0
4  legacy-heuristic           916.4   34.8   805   940     0
```

Sixty out of sixty, at nearly double the runner-up's mean. And the coefficient of variation *within* greedy (175/3494 ≈ 5%) was an order of magnitude smaller than the gap to second place (94%). No amount of luck could ever flip a seed.

The downstream damage was worse than the boredom: the arena's whole point is that its episode log is a tabular ML dataset, and the headline task is "from the first 20 ticks, predict which run wins its seed." With one policy always winning, the label is a deterministic function of the policy, and TabICL scored **1.000 accuracy, 15/15 seeds** — a degenerate benchmark, not a result.

**The claim of this document is that none of that is a tuning problem. It is a theorem about the v1 rules.**

---

## 1. What makes a decision interesting

The founding slogan is Sid Meier's "a game is a series of interesting decisions," from his GDC 2012 lecture [*Interesting Decisions*](https://www.gdcvault.com/play/1015756/Interesting) (where he refers back to the original coinage as being from "a GDC far, far away" — cite the 2012 talk, not the widely-repeated "GDC 1989," for which no primary record surfaced). The operationally useful half of the talk is the *negative* definition, preserved in [Game Developer's writeup](https://www.gamedeveloper.com/design/gdc-2012-sid-meier-on-how-to-see-games-as-sets-of-interesting-decisions):

> "It's easier to look at it as what is not an interesting decision. If a player always chooses the first from among a set of three choices, it's probably not an interesting choice; nor is a random selection."

This is the load-bearing sentence. Meier's own test for a failed decision is exactly our failure mode — a policy that always picks the same option. By his criterion, v1 contained *zero* interesting decisions regardless of how many action types the API exposed.

Keith Burgun's critique is that "interesting" is a value judgement rather than a definition. As summarised in [InformIT's *The Definition of Game*](https://www.informit.com/articles/article.aspx?p=2819037&seqNum=3), Meier "is saying very little about the definition of the word *game* … and quite a bit about what he personally believes makes for a good game." Burgun's counter-definition, from [*Game Design Theory*](https://www.routledge.com/Game-Design-Theory-A-New-Philosophy-for-Understanding-Games/Burgun/p/book/9781466554207), is *"a system of rules in which agents compete by making **ambiguous**, **endogenously meaningful** decisions."*

Those two adjectives are far more actionable for us than Meier's one:

- **Ambiguous** — the outcome cannot be known in advance. v1 was unambiguous by construction: every option's expected value was computable from visible state, and the price table never moved.
- **Endogenously meaningful** — the choice must perturb the system itself. In v1 each tile resolved independently; choices accrued but never compounded or interfered.

David Sirlin supplies the balance vocabulary in [*Balancing Multiplayer Games, Part 1*](https://www.sirlin.net/articles/balancing-multiplayer-games-part-1-definitions): "A multiplayer game is *balanced* if a reasonably large number of options available to the player are viable," and "if an expert player can consistently beat other experts by just doing one move or one tactic, we have to call that game *imbalanced*." His [GDC 2009 handout](https://sirlin.squarespace.com/s/GDC-2009-sirlin-handout6.pdf) adds the warning that matters most for a project tempted to fix shallowness by adding content: piling on mechanics is *more* likely to produce a situation that "degenerates and robs the game of all its viable options, except for one or two dominant strategies." **Content volume is not a defence against greedy dominance.**

Dan Felder states the symptom most crisply in [*Design 101: Balancing Games*](https://www.gamedeveloper.com/design/design-101-balancing-games): "If a single card or even an entire strategy is too powerful, the game breaks down because there's only one correct decision… A powerful strategy game experience is one where there are multiple viable strategies… Some strategies can be stronger than others overall, but they should still have weaknesses that can be exploited by other strategies."

---

## 2. Greedy dominance is the standard failure mode of resource sims

The reference text is Soren Johnson's *Game Developer* column, [**"Water Finds a Crack"**](https://www.designer-notes.com/game-developer-column-17-water-finds-a-crack/), whose thesis line is the most-quoted sentence in this literature:

> **"Given the opportunity, players will optimize the fun out of a game."**

and whose mechanism is stated precisely:

> "a single, dominant strategy actually takes away choice from a game because all other options are provably sub-optimal."

Johnson's worked economic-sim example is **Infinite City Sleaze** in *Civilization*: because a large share of bonuses were granted *per city*, "50 size-2 cities are more powerful than 5 size-20 cities." That is a **linear, separable** reward structure — value scales with the count of an atomic action — and linear separability is precisely what makes greedy optimal (§3). Critically, **the shipped fix in Civ IV was not more content but a superlinear cost term**: a per-city maintenance cost that scaled with the *total* number of cities. This is the single most transferable precedent in the whole review.

Shipped-with-a-dominant-strategy case studies:

| Game | Dominant strategy | Fix |
|---|---|---|
| *Civilization* I–III | **ICS** — spam small cities; per-city bonuses linear in city count | *Civ IV*: per-city maintenance scaling with total cities ([Water Finds a Crack](https://www.designer-notes.com/game-developer-column-17-water-finds-a-crack/)) |
| *Magic: The Gathering* Standard 1998–99 | **"Combo Winter"** — Urza's Saga combo decks winning as early as turn one | Emergency bans of Tolarian Academy, Windfall, Time Spiral, Dream Halls, Memory Jar and others ([MTG Wiki](https://mtg.fandom.com/wiki/Combo_Winter), [MTGGoldfish](https://www.mtggoldfish.com/articles/evolution-of-magic-banned-and-restricted-combo-winter)) |
| *Civilization IV* | **"Stack of Doom"** — pile every unit on one tile; no positional trade-off | *Civ V*: one-unit-per-tile — though designer Jon Shafer later called it a mistake with knock-on AI damage ([PC Gamer](https://www.pcgamer.com/jon-shafer-criticizes-every-decision-he-made-in-designing-civ-v-explains-how-at-the-gates-will-differ/)) |

The MTG case is the evidence that a dominant strategy is an existential product risk, not a polish item: large numbers of players stopped playing entirely.

---

## 3. The decision-theoretic reason: v1 was accidentally a matroid

This is the strongest analytical spine available, and it is a theorem rather than an opinion.

**The Rado–Edmonds theorem.** Greedy is optimal on a downward-closed set family for *every* linear weighting **if and only if** that family is a matroid. [Wikipedia's *Matroid*](https://en.wikipedia.org/wiki/Matroid) states the converse explicitly:

> "if a family *F* of sets, closed under taking subsets, has the property that, no matter how the sets are weighted, the greedy algorithm finds a maximum-weight set in the family, then *F* must be the family of independent sets of a matroid."

See Edmonds, [*Matroids and the greedy algorithm*](https://link.springer.com/content/pdf/10.1007/BF01584082.pdf), *Mathematical Programming* (1971); Korte & Lovász's broader **greedoid** class via [Wikipedia's *Greedy algorithm*](https://en.wikipedia.org/wiki/Greedy_algorithm); and [an exact characterisation of greedy structures](https://epubs.siam.org/doi/10.1137/0406021) in *SIAM J. Discrete Math*.

**The translation to v1.** A turn-based economic sim in which

1. each turn's choice set does not depend on prior choices (**hereditary / downward-closed**),
2. payoffs add across turns with no interaction terms (**linear objective**), and
3. resources are freely substitutable,

is isomorphic to weighted matroid optimisation, and greedy is **provably optimal by construction**. v1 satisfied all three: the crop price table was a constant, every tile resolved independently, and the only real constraint (farmhand energy) regenerated at a fixed rate. It was a knapsack wearing a farming costume.

**What breaks greedy optimality** — four levers, each violating one hypothesis:

- **Submodularity / diminishing returns.** Under a monotone submodular objective with a cardinality constraint, greedy is only a *(1 − 1/e) ≈ 0.632* approximation — [Nemhauser, Wolsey & Fisher (1978)](https://link.springer.com/article/10.1007/BF01588971), *Math. Programming* 14:265–294. That ~37% gap *is* the strategic depth. (Caveat: [Torrico, Singh & Pokutta](https://arxiv.org/abs/2002.04063) note greedy does far better than the bound in practice, so diminishing returns alone is a weak lever.)
- **Supermodularity / complementarity.** If two investments are complements — A is only worth building once you have B — one-step lookahead is blind to the combination. This is what makes engine-building games deep, and it is the economic content of [Milgrom & Roberts on complementarities](https://www.gsb.stanford.edu/faculty-research/publications/complementarities-fit-strategy-structure-organizational-change).
- **Non-hereditary choice sets.** Taking A this turn must *remove* or *unlock* options later.
- **Convex / superlinear costs.** Exactly Civ IV's per-city maintenance: the marginal cost of the *n*-th unit of the greedy action rises with *n*, so the greedy trajectory crosses its own break-even point.

**The RL statement of the same thing.** Sutton & Barto, [*Reinforcement Learning: An Introduction*](http://incompleteideas.net/book/the-book-2nd.html) §3.3: with γ = 0 "the agent is 'myopic' in being concerned only with maximizing immediate rewards," and this is optimal precisely when each action influences only the immediate reward. Once actions change *state* rather than only score, myopia breaks. The restless-bandit literature shows myopic optimality survives only under restrictive structural conditions ([Liu, Zhao & Krishnamachari](https://arxiv.org/pdf/0712.0035)), and the general problem is PSPACE-hard. Design translation: **a game is myopia-proof only to the extent that actions change state, not just score.**

**Benchmark degeneracy is the same disease.** A dataset whose labels are overwhelmingly one class is solved by a majority-class dummy that ignores its input. The stronger version is reward hacking: OpenAI's [*Faulty Reward Functions in the Wild*](https://openai.com/index/faulty-reward-functions/) describes a *CoastRunners* boat that abandoned the race to farm respawning targets while out-scoring humans; formalised in [*Concrete Problems in AI Safety*](https://arxiv.org/abs/1606.06565) and surveyed in DeepMind's [*Specification gaming*](https://deepmind.google/blog/specification-gaming-the-flip-side-of-ai-ingenuity/). Johnson's "players will optimize the fun out of a game" and Amodei's reward hacking are the same phenomenon described from two disciplines.

---

## 4. Mechanisms that defeat myopic play

### 4.1 Opportunity cost and tempo

Worker placement is the purest encoding: one worker per action space, so taking a resource is simultaneously a denial and a forfeiture. *Agricola*'s action set [grows by one each round over fourteen rounds](https://en.wikipedia.org/wiki/Agricola_(board_game)) — the menu itself is a clock.

The 18xx family is the most aggressive implementation. Fogus's [*18XX: A System of Systems*](https://blog.fogus.me/games/18XX/intro.html) names the central myopia trap: train "rusting," where obsolescence "wip[es] old models out of the game, flipping a company from one that reaps healthy revenue to an insolvent one." A greedy operator maximises this round's dividend; a correct operator withholds earnings to fund the train that will still be legal in three rounds. And it is *weaponised*: "Force a rival to buy an expensive train early, their treasury empties, delaying track upgrades."

Competitive Magic supplies the sharpest vocabulary. Brian Weissman, [the "father of card advantage"](https://www.tcgplayer.com/content/article/Cementing-Card-Advantage-%E2%80%94-An-Interview-with-Brian-Weissman/e9dc67d6-f532-48a9-8d09-dd45691adaf8/), framed the non-myopic objective as resource stock rather than board state. Mike Flores's [*Who's the Beatdown?*](http://gameanalysis.net/?p=775) is the counterweight: "If you are the beatdown deck, you have to kill your opponent faster than he can kill you… Misassignment of Role = Game Loss." In decision-theoretic terms this is the statement that **the correct discount factor is state-dependent and endogenous to the matchup** — a strong template, because it makes the right horizon something the player must *infer*.

### 4.2 Convex returns and the payback rule

The mechanism that actually inverts greedy play is a payoff convex over some region — an investment whose cumulative return crosses its cost only after several periods. A [*Terraforming Mars* valuation post](https://boardgamestrategist.wordpress.com/2019/10/27/terraforming-mars-victory-point-cards/) states the invariant with surprising precision: "I like to estimate how many terms of production I will get out of the card and subtract it from the cost… you will break even in 5 turns. So this card is worth playing as long as there are more than 5 turns left in the game."

**Payback period > remaining horizon ⇒ greedy is correct. Payback period < remaining horizon ⇒ investment is correct.** That single inequality is the design invariant, and it is the one this redesign leans on hardest.

Siggy's ["Capital in board games"](https://freethoughtblogs.com/atrivialknot/2023/09/25/capital-in-board-games/) treats engine assets as capital with an interest rate and notes the theoretically optimal play is bang-bang — "invest your resources into the capital with the highest interest rates, and then suddenly pivot into dumping all your resources into victory points" — while naming the cost of unmoderated convexity: the runaway-leader problem, where "any early gap between the players may grow until it becomes an insurmountable lead."

Digital economies bound the curve deliberately. *Factorio*'s [Friday Facts #161](https://www.factorio.com/blog/post/fff-161) makes infinite research cost `1000*2^(l-6)` so that convex *cost* outruns convex *benefit* at the tail. *Stardew Valley* offers a tempo-versus-value pair rather than a pure ramp: preserves jars turn around in [~2–3 days versus ~6.25 for wine](https://www.stardewprofit.com/blog/keg-vs-jar-profit-guide), so kegs win on profit per item but jars win "when your bottleneck is time."

*Offworld Trading Company* is the instructive counter-case: Soren Johnson installed a *negative* feedback loop on top of a convex economy, so that ["dump a bunch of iron on the market and its price will crater"](https://www.matchstickeyes.com/2014/10/01/offworld-trading-company-interview-with-soren-johnson/). In [OTC Designer Notes #17](https://designer-notes.com/?p=1149) he writes that "the hardest part of the game design to get right… was the stock market," which produced a rush/turtle/boom rock-paper-scissors that emerged "basically on accident."

### 4.3 Diminishing returns is the wrong lever on its own

The reason concave-only economies are boring is the Nemhauser–Wolsey–Fisher bound above. **If every payoff curve is concave, one-step lookahead is provably near-optimal and the "strategic" game is a sorting exercise.** Diminishing returns is the right tool for *bounding* runaway leaders, but it cannot generate depth. Depth requires at least one region where marginal returns *increase*, plus a horizon short enough that the invest/cash-out switch is a genuine judgement, plus agency that can shorten that horizon on you.

---

## 5. Uncertainty, risk, and why determinism cannot punish greed

The structural argument: **a deterministic simulation has no variance, so a policy maximising expected value is indistinguishable from one maximising risk-adjusted value.** v1's only stochasticity was an 8% storm roll applied uniformly regardless of what the policy had chosen — so no choice was riskier than any other, and risk-taking could not be punished. Risk management becomes a skill only when the *distribution* depends on the decision.

The formal frame is the POMDP — Kaelbling, Littman & Cassandra (1998), [*Planning and Acting in Partially Observable Stochastic Domains*](https://people.csail.mit.edu/lpk/papers/aij98-pomdp.pdf) — where the agent acts on a belief over hidden state. Hidden state converts "compute the optimum" into "invest in information, then act."

Exploration versus exploitation: [Robbins (1952)](https://www.semanticscholar.org/paper/Some-aspects-of-the-sequential-design-of-Robbins/b77aa53b45f6aa1873780d0fa7aad50efb422458); Gittins's [dynamic allocation indices](https://academic.oup.com/jrsssb/article/42/3/342/7027620); [Auer, Cesa-Bianchi & Fischer (2002)](https://link.springer.com/article/10.1023/A:1013689704352) on UCB1; and Lattimore & Szepesvári's free [*Bandit Algorithms*](https://tor-lattimore.com/downloads/book/book.pdf). If payoff distributions are unknown, optimal play is an *index* policy trading mean against uncertainty — a genuinely interesting decision. In a deterministic sim the index collapses to the mean and the decision disappears.

**Risk of ruin.** Kelly (1956), [*A New Interpretation of Information Rate*](https://archive.org/details/bstj35-4-917), gives the bet-sizing rule maximising long-run *geometric* growth. Because wealth dynamics are multiplicative, an arithmetic-EV maximiser over-bets, and with an absorbing bankruptcy state it goes broke with probability → 1. **Multiplicative wealth plus an absorbing ruin state is the cheapest available mechanism for punishing greed — the mathematics does the punishing, no opponent required.**

**Input versus output randomness.** Burgun's [*Randomness and Game Design*](https://www.gamedeveloper.com/design/randomness-and-game-design) distinguishes **input randomness** (informs the player *before* the decision — map generation, tile draws) from **output randomness** (noise injected between decision and outcome — combat dice), arguing the latter produces "imagined depth" by severing the causal link. Richard Garfield's counterweight, in [*Luck and Skill in Games*](https://gdcvault.com/play/1019678/Luck-and-Skill-in), is that luck and skill are orthogonal axes rather than opposites. *(Unverified: no GDC talk titled "Understanding Randomness" was found; and no citable Geoff Engelstein source for this taxonomy.)* Design position adopted here: favour input randomness for the *decision* layer (visible prices, observable weather) and reserve output randomness for magnitudes that are *hedgeable*.

---

## 6. Intransitivity, endogenous prices, and multi-agent interaction

### 6.1 Intransitivity

Balduzzi et al. (2019), [*Open-ended Learning in Symmetric Zero-sum Games*](https://arxiv.org/abs/1901.08106), states the problem exactly: "If the game is approximately transitive, then self-play generates sequences of agents of increasing strength," whereas nontransitive games "can exhibit strategic cycles, and there is no longer a clear objective." They formalise the **empirical gamescape** and decompose a game into transitive and cyclic components. Czarnecki et al. (2020), [*Real World Games Look Like Spinning Tops*](https://proceedings.neurips.cc/paper/2020/hash/ca172e964907a97d5ebd876bfdd4adbd-Abstract.html), gives the geometry: an upright axis of transitive strength and a radial axis of non-transitivity, widest at mid skill. [*Measuring the Non-Transitivity in Chess*](https://arxiv.org/abs/2110.11737) confirms it on over a billion games.

Scale in a real game: the [AlphaStar *Nature* paper](https://www.nature.com/articles/s41586-019-1724-z) reports roughly **3,000,000 rock-paper-scissors cycles** in its league at a ≥70% win-rate threshold. Elo fails under such structure because it assumes a transitive latent strength; Balduzzi et al.'s [*Re-evaluating Evaluation*](https://arxiv.org/pdf/1806.02643) proposes **Nash averaging**, which is invariant to cloning.

How designers construct intransitivity, in increasing subtlety:

1. **Explicit counter relationships** — the RTS hard-counter triangle ([Game Developer](https://www.gamedeveloper.com/design/rock-paper-scissors-design-in-strategy-games)). Cheap, but shallow: the cycle lives in a lookup table.
2. **Commitment plus imperfect information** — cycles emerge with no counter table when players commit resources *before* observing, and each commitment is exploitable by a different response.
3. **Tempo / value / control archetypes** — aggro beats value, value beats control-lite, control beats aggro. The economic-sim analogue is **fast expansion vs capital-intensive efficiency vs market manipulation**: expansion out-tempos capex, capex out-produces manipulators over a long horizon, manipulators punish the over-extended expander via price crashes. This is the archetype cycle worth engineering, because it is emergent from the economy rather than bolted on.

### 6.2 Endogenous prices — the cobweb

The exact mechanism we want is the cobweb theorem: Mordecai Ezekiel (1938), [*The Cobweb Theorem*](https://academic.oup.com/qje/article-abstract/52/2/255/1862362), *QJE* 52(2):255–280. Producers face a **production lag**: they choose acreage this season based on *last* season's price. Naive expectations plus a lag yields oscillation — everyone plants what was profitable, supply overshoots, price craters, everyone abandons it, price spikes. Whether it converges or diverges depends on the relative slopes of supply and demand. (Historiography: [Poitras, *JHET* 2022](https://www.cambridge.org/core/journals/journal-of-the-history-of-economic-thought/article/cobweb-theory-market-stability-and-price-expectations/EF014F2F0378CB5CE259E12E5CDD5C2D).)

**This is the single most valuable import in the review: a lagged negative feedback loop is exactly what punishes a myopic policy while rewarding a forward-looking one**, with no AI opponent and no rubber-banding. Ernest Adams' [*Designer's Notebook: Positive Feedback*](https://www.gamedeveloper.com/design/designer-s-notebook-positive-feedback) supplies the distinction that matters: cobweb dynamics are *endogenous* negative feedback, a consequence of the simulation, whereas rubber-banding is *exogenous* negative feedback applied to outcomes. The former rewards skill; the latter is widely criticised for punishing it.

*EVE Online* is the large-scale natural experiment — CCP employed a Lead Economist and published [Quarterly Economic Newsletters](https://cdn1.eveonline.com/community/QEN/QEN_Q4-2010.pdf).

### 6.3 Multi-agent interaction

Rosenthal (1973) introduces [**congestion games**](https://www.semanticscholar.org/paper/A-class-of-games-possessing-pure-strategy-Nash-Rosenthal/bc5125043a7f43b6030bb1ac6210b74434750d8f): players choose subsets of shared resources whose per-unit cost is non-decreasing in the number of users. This is the clean formal skeleton for "everyone plants the profitable crop." Hardin (1968), [*The Tragedy of the Commons*](https://www.science.org/doi/abs/10.1126/science.162.3859.1243), supplies the depletion variant: individually rational extraction from a shared *stock* destroys it — soil fertility, aquifers, fisheries. A stock, not just a flow, is what makes greed self-defeating over a long horizon.

The tabletop analogue is blocking: one worker per action space in *Caylus* and *Agricola*. The lesson: **first-mover advantage is created by making the best action exclusive, and counter-positioning is created by making the second-best action better when everyone crowds the first** — the discrete-time cobweb in miniature.

---

## 7. How to tell whether you fixed it: balance-testing methodology

**Win-rate matrix (the primitive).** Play every ordered pair many times; build `A[i][j]` = win rate of *i* against *j*. Work with the antisymmetric form `M = 2A − 1`. Reading it:

- **Dominant strategy:** row *i* is positive against all others.
- **Transitive structure:** rows permute to upper-triangular-positive — a ladder. Bad.
- **Cyclic structure:** count 3-cycles where *i* beats *j* beats *k* beats *i* (AlphaStar used a ≥70% threshold).

**Replicator dynamics.** Update `ẋᵢ = xᵢ((Mx)ᵢ − xᵀMx)`. A single attracting fixed point ⇒ dominance or a stable mix; limit cycles ⇒ genuine intransitivity. [Tuyls et al. (2020)](https://arxiv.org/abs/1803.06376) derive how many samples per cell you need for the empirical meta-game's equilibrium to be an ε-Nash of the true one.

**α-Rank.** [Omidshafiei et al. (2019)](https://www.nature.com/articles/s41598-019-45619-9) replaces Nash with Markov–Conley chains, capturing cycles rather than discarding them.

**Exploitability / NashConv and PSRO.** [Lanctot et al. (2017)](https://arxiv.org/abs/1711.00832). For a designer, PSRO doubles as an automated dominant-strategy hunter: if one best-response iteration beats the whole existing population, you have found the degenerate line.

**EGTA**, the umbrella: [Wellman, Tuyls & Greenwald's survey](https://arxiv.org/abs/2403.04018), *JAIR* 82 (2025).

**Restricted play** — the most directly usable method here. Jaffe et al. (2012), [*Evaluating Competitive Game Balance with Restricted Play*](https://homes.cs.washington.edu/~zoran/jaffe2012ecg.pdf) (AIIDE): play an agent *forbidden* from using mechanic X against an unrestricted one. The win-rate drop measures how load-bearing X is. If forbidding a mechanic costs nothing, it is decorative; if it costs everything, it is dominant. **This repo implements it directly: the `lean` policy is `investor` with capital purchases disabled and nothing else changed.**

---

## 8. Ranked shortlist of mechanics for *this* game

Ranked by expected depth per unit of implementation cost. "Greedy failure targeted" names the theorem hypothesis it breaks.

| # | Mechanic | Greedy failure it targets | Cost | Risk it introduces |
|---|---|---|---|---|
| **1** | **Endogenous prices with production lag** (sell price falls with volume sold, mean-reverts to a hidden drifting demand index; harvest lands in `stock` and must be sold separately) | *Linear, exogenous objective.* Greedy ranks crops by a constant table and sells the instant it harvests, maximising its own price impact. The plant→sell lag makes "plant what is dear today" the cobweb mistake. | **Medium.** New `Market` state, a `SELL_CROP` action, a market phase. | Over-tuned impact collapses the whole economy and the cheapest policy wins by spending least — **this happened; see §9.** |
| **2** | **Capital with delayed compounding payoff** (farmhands = more energy; irrigation = free watering; silo = less spoilage — each with per-tick upkeep) | *Concave-only payoff surface.* Adds the convex region without which one-step lookahead is provably near-optimal. Payback ~25–40 ticks against a 120-tick horizon puts it exactly on Terraforming Mars' break-even inequality. | **Medium.** `Capital` state, `BUY_UPGRADE`, upkeep phase. | Runaway leader (Siggy's warning): capital that always pays makes "buy capital" the new dominant strategy — **this happened too; see §9.** |
| **3** | **Heterogeneous risk + per-seed climate regime** (crops differ in `hardiness`/`waterNeed`; each seed draws fair/stormy/arid/volatile) | *Risk is not a choice.* v1's uniform storm roll could not punish risk-taking. Makes the distribution depend on the decision, and makes the *right* decision differ by regime. | **Low.** Extra crop fields, a climate table, a reweighted weather chain. | Regimes that are merely "harder" rather than "different" change nothing — they must invert the ranking, not scale it. |
| **4** | **Soil fertility with depletion, fallow recovery and a rotation bonus** | *Separability across tiles, and Hardin's stock problem.* Makes a tile's history matter and directly penalises monoculture. | **Low.** One float per tile plus a growth-phase term. | Weak on its own; mostly amplifies #1 by forcing crop diversification. |
| **5** | **Liquidation-based scoring** (mark stock and standing crops through the price-impact schedule, not at sticker price) | *Not a game mechanic — a scoring bug fix.* Mark-to-sticker lets a policy hoard unrealisable inventory. | **Low.** | None; strictly more honest. Should have been in v1. |
| **6** | **Shared market across policies** (all policies farm separately but trade into one order book, with depth scaled by participant count) | *No interaction at all.* Solo episodes make direct counter-positioning impossible, so intransitivity can only come from regime heterogeneity. This is the only mechanic here that creates genuine multi-agent structure. | **Medium.** A tournament runner; market must step once per tick, not once per farm. | Changes the benchmark's meaning (results are no longer per-policy-independent), and needs depth scaling or it degenerates instantly. |
| 7 | Tech tree / prerequisite graph over upgrades | *Hereditary choice sets.* Commitment and path dependence. | High | Beeline orthodoxy — one path dominates and the tree becomes decoration. |
| 8 | Contracts / futures (commit to deliver N units at tick T for a fixed price) | Forces an explicit forecast; adds hedging against #1's volatility. | High | Easy to make risk-free and therefore free money. |
| 9 | Explicit crop counter-table (crop A depresses crop B's price) | Manufactures intransitivity directly. | Low | **Rejected.** Bolted-on lookup-table cycles are exactly the shallow version §6.1 warns against. |

**Selected for implementation: 1 + 2 + 3 + 4 + 5, with 6 added as a second mode after 1–5 proved insufficient on their own.** Items 7–9 are left for future work.

---

## 9. What actually happened when we built it

Documented here because two of the three failures were predicted by the table above, and the third was a scoring bug that the literature would not have caught.

1. **Mark-to-sticker scoring is exploitable.** First v2 run: `random` won 80% of seeds. It tilled the entire map, planted 51 tiles, never harvested, and booked every standing crop at full market price. Fixed by valuing produce through the same order-book walk `SELL_CROP` uses (#5), plus stage discounts steep enough that a freshly planted tile is worth strictly *less* than the seed spent on it.

2. **Capital became the new dominant strategy.** With prices endogenous and capital available, `investor` won 73% — exactly Siggy's runaway-leader warning. The cause was structural: energy is the binding constraint in every regime, and capital relieves energy, so capital is a *universal* answer and therefore transitively dominant. Adding upkeep barely dented it.

3. **Market depth is what caps capital.** The fix that worked was raising price impact until the market *saturates*: past roughly 1 unit/tick/crop the book is on the floor, so producing more is worthless and diversifying across crops becomes mandatory. A sweep over `priceImpact` (0.055 → 0.09 → 0.14 → 0.20) traded dominance for collapse; 0.09 was the knee. This is Civ IV's per-city maintenance in another costume: a superlinear cost on repeating the greedy action.

4. **Solo episodes cannot produce counter-positioning.** With each policy in its own market, the only available source of intransitivity is regime heterogeneity across seeds. Adding the shared market (#6) is what finally brought the top policy under 50% — but only after scaling depth by participant count, since eight farms in a one-farm market simply floors every price and hands the win to whoever spends least (`plant-and-wait` won 62% in that broken intermediate version).

The honest summary is that **items 1–4 of the shortlist were necessary but not sufficient**; the depth cap (#1 tuned to saturation) and the shared market (#6) did most of the work of breaking dominance, and the climate regimes plus the horizon did most of the work of producing context-dependence.

---

## 10. Verification flags

Claims below could not be fully verified and should not be cited without further checking.

- **"Orthogonal differentiation" is Harvey Smith, not Richard Garfield** — GDC 2003, *Orthogonal Unit Differentiation* ([materials](https://www.witchboy.net/articles/articlesoud/)). No evidence Garfield coined it. The Chalmers `gdp3` pattern host was unreachable at time of writing.
- **Sid Meier, GDC 1989** — widely repeated as the original venue; no primary record found. Cite the 2012 talk.
- **Soren Johnson, "Playing to Lose"** — no such column or talk located; likely a conflation with *Playing the Odds*. See his [writings index](https://www.designer-notes.com/writings/).
- **"Design for Theorycrafting"** ([Game Developer](https://www.gamedeveloper.com/design/design-for-theorycrafting)) is by **Alex Vu**, not Soren Johnson; it *quotes* Johnson.
- **Frank Lantz** — [*Hearts and Minds*](https://www.gdcvault.com/play/1020788/Hearts-and) and *The Beauty of Games* are real and on-topic, but no verbatim attributable quote on dominant strategies was extracted. Background only.
- **Sutton & Barto §3.3 wording** — `incompleteideas.net` serves a self-signed certificate; the phrasing was reconstructed from indexed copies. Verify against the PDF before quoting in print.
- **Offworld Trading Company, "the buy/sell mechanic auto-balances the game"** — surfaced only via search snippets of designer-notes.com. Confirm against the primary post before quoting.
- **Richard Garfield, "Understanding Randomness"** — no GDC talk by that title found; the verifiable titles are *Luck and Skill in Games* (GDC Vault) and *Luck in Games* (ITU Copenhagen).
- **Stardew Valley ROI figures** — community calculators, not developer statements; version-dependent.
- **Brass: Birmingham, RimWorld, Anno, Capitalism Lab, Port Royale** — searched but no sources of usable quality found. Omitted rather than asserted.
