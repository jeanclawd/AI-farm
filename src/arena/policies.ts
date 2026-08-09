/**
 * Baseline policies for the arena.
 *
 * A policy is a pure-ish function from an Observation to a list of actions for
 * the current tick. It must not read FarmState directly — the Observation is
 * the whole contract, which is what lets the LLM policy be a drop-in.
 *
 * The first four policies are the v1 leaderboard, kept verbatim in their
 * decision logic so the before/after comparison is honest. They only gained the
 * *mechanically required* minimum for v2: produce now lands in `stock` rather
 * than in gold, so a policy that never sells scores nothing. Each of the four
 * therefore got the dumbest possible sell rule — dump everything, every tick —
 * which is exactly what a myopic policy would do, and exactly what endogenous
 * price impact is designed to punish.
 *
 * The last three are new and exist to exploit the v2 mechanics: capital
 * (`investor`), the price cycle (`market-timer`) and soil/risk (`agronomist`).
 */
import { CROPS, CropType } from '../config';
import {
  ARENA,
  ArenaAction,
  Capital,
  Observation,
  UPGRADES,
  UPGRADE_TYPES,
  UpgradeType,
  makeRng,
} from './core';

export interface Policy {
  name: string;
  /** Called once per tick. May be async (the LLM policy is). */
  act(obs: Observation): ArenaAction[] | Promise<ArenaAction[]>;
  /** Optional per-episode reset for stateful policies. */
  reset?(seed: number): void;
}

const CROP_TYPES = Object.keys(CROPS) as CropType[];

/** Ticks from planting to mature, ignoring watering. */
function ticksToMature(c: CropType): number {
  return CROPS[c].growthTicks + Math.ceil(CROPS[c].growthTicks / 2);
}

/** Static profit per tile per tick — the v1 ranking, now deliberately naive. */
function staticRoi(c: CropType): number {
  return (CROPS[c].harvestValue - CROPS[c].seedCost) / ticksToMature(c);
}

const BY_ROI = [...CROP_TYPES].sort((a, b) => staticRoi(b) - staticRoi(a));

/** How many agent actions this tick's energy can pay for (travel excluded). */
function actionBudget(obs: Observation): number {
  return Math.floor(obs.energyBudget / (ARENA.actionEnergy + 2));
}

/** Dump the whole barn every tick, cheapest possible liquidation rule. */
function sellEverything(obs: Observation): ArenaAction[] {
  const out: ArenaAction[] = [];
  const held = CROP_TYPES.filter((c) => obs.stock[c] >= 1).sort(
    (a, b) => obs.stock[b] * obs.prices[b] - obs.stock[a] * obs.prices[a],
  );
  for (const c of held.slice(0, ARENA.maxSellsPerTick)) {
    out.push({ type: 'SELL_CROP', cropType: c, qty: Math.floor(obs.stock[c]) });
  }
  return out;
}

// --- 1. plant-and-wait (trivial scripted baseline) ---------------------------

/**
 * The dumbest thing that still plays the game: till a fixed block, keep it
 * planted with the cheapest crop, harvest whatever matures, never water, never
 * think about weather. This is the floor the leaderboard is measured against.
 */
export function plantAndWait(): Policy {
  const CROP: CropType = 'wheat';
  return {
    name: 'plant-and-wait',
    act(obs) {
      const out: ArenaAction[] = sellEverything(obs);
      let budget = actionBudget(obs);

      for (const t of obs.tiles) {
        if (budget <= 0) break;
        if (t.state === 'crop' && t.stage === 2) {
          out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
          budget--;
        }
      }
      if (obs.seedInv[CROP] < 4 && obs.gold >= obs.seedPrices[CROP] * 10) {
        out.push({ type: 'BUY_SEEDS', cropType: CROP, qty: 10 });
      }
      for (const t of obs.tiles) {
        if (budget <= 0) break;
        if (t.state === 'tilled' && obs.seedInv[CROP] > 0) {
          out.push({ type: 'PLANT_CROP', x: t.x, y: t.y, cropType: CROP });
          budget--;
        }
      }
      const tilledOrCrop = obs.tiles.length;
      if (budget > 0 && tilledOrCrop < 16) {
        for (const e of obs.emptyTiles.slice(0, budget)) {
          out.push({ type: 'TILL_SOIL', x: e.x, y: e.y });
        }
      }
      return out;
    },
  };
}

// --- 2. greedy (ROI heuristic) ----------------------------------------------

/**
 * Ranks crops by *static* profit-per-tile-per-tick, waters to halve growth
 * time, keeps a seed buffer, and expands tilled area while gold allows.
 * Weather-aware: skips watering in the rain (free) and during drought waters
 * aggressively, since an unwatered crop makes little progress.
 *
 * This is the v1 champion, unchanged. It is myopic in three specific ways that
 * v2 is built to expose: it ranks by the *base* price table rather than the
 * live market, it sells the instant it harvests (maximising its own price
 * impact), and it never spends gold on anything that does not pay back this
 * tick, so it never buys capital.
 */
export function greedy(): Policy {
  return {
    name: 'greedy',
    act(obs) {
      const out: ArenaAction[] = sellEverything(obs);
      let budget = actionBudget(obs);

      // 1. Harvest everything mature — pure income, always worth it.
      for (const t of obs.tiles) {
        if (budget <= 0) break;
        if (t.state === 'crop' && t.stage === 2) {
          out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
          budget--;
        }
      }

      // 2. Water (skip when raining — rain waters for free).
      if (obs.weather !== 'rain') {
        const waterable = obs.tiles
          .filter((t) => t.state === 'crop' && t.stage! < 2 && !t.watered)
          .sort((a, b) => staticRoi(b.cropType!) - staticRoi(a.cropType!));
        const waterCap = obs.weather === 'drought' ? budget : Math.ceil(budget / 2);
        for (const t of waterable.slice(0, Math.max(0, waterCap))) {
          out.push({ type: 'WATER_CROP', x: t.x, y: t.y });
          budget--;
        }
      }

      // 3. Restock seeds for the best crop we can afford to actually plant.
      const best =
        BY_ROI.find((c) => obs.gold >= obs.seedPrices[c] * 3) ?? BY_ROI[BY_ROI.length - 1];
      const tilled = obs.tiles.filter((t) => t.state === 'tilled');
      if (obs.seedInv[best] < tilled.length && obs.gold >= obs.seedPrices[best] * 4) {
        const affordable = Math.floor((obs.gold * 0.6) / obs.seedPrices[best]);
        const qty = Math.max(1, Math.min(affordable, tilled.length + 4));
        out.push({ type: 'BUY_SEEDS', cropType: best, qty });
      }

      // 4. Plant, best crop we hold seeds for.
      for (const t of tilled) {
        if (budget <= 0) break;
        const crop = BY_ROI.find((c) => obs.seedInv[c] > 0);
        if (!crop) break;
        out.push({ type: 'PLANT_CROP', x: t.x, y: t.y, cropType: crop });
        budget--;
      }

      // 5. Expand: keep a few spare tilled tiles ready for next tick.
      if (budget > 0 && tilled.length < 6) {
        for (const e of obs.emptyTiles.slice(0, Math.min(budget, 3))) {
          out.push({ type: 'TILL_SOIL', x: e.x, y: e.y });
        }
      }
      return out;
    },
  };
}

// --- 3. legacy-heuristic (the in-game AI loop) -------------------------------

/**
 * A faithful port of `AIManagerScene.simulateLLM` — the heuristic the shipped
 * game runs in place of a real LLM. Included so the leaderboard says something
 * about the actual game, not just about policies written for the benchmark.
 * Its known weakness: it picks the crop it holds the *most* seeds of, not the
 * most profitable one, and it never buys seeds.
 */
export function legacyHeuristic(): Policy {
  return {
    name: 'legacy-heuristic',
    act(obs) {
      const out: ArenaAction[] = sellEverything(obs);
      let idle = obs.agents.filter((a) => a.energy >= ARENA.actionEnergy).length;

      // Strategy 1: harvest up to 2 mature crops.
      for (const t of obs.tiles.filter((t) => t.state === 'crop' && t.stage === 2).slice(0, 2)) {
        if (idle <= 0) break;
        out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
        idle--;
      }
      // Strategy 2: water up to 2 unwatered crops.
      for (const t of obs.tiles
        .filter((t) => t.state === 'crop' && !t.watered && t.stage! < 2)
        .slice(0, 2)) {
        if (idle <= 0) break;
        out.push({ type: 'WATER_CROP', x: t.x, y: t.y });
        idle--;
      }
      // Strategy 3: plant one, using whichever crop we hold most seeds of.
      const tilled = obs.tiles.filter((t) => t.state === 'tilled');
      const bestCrop = CROP_TYPES.filter((c) => obs.seedInv[c] > 0).sort(
        (a, b) => obs.seedInv[b] - obs.seedInv[a],
      )[0];
      if (idle > 0 && bestCrop && tilled.length > 0) {
        out.push({ type: 'PLANT_CROP', x: tilled[0].x, y: tilled[0].y, cropType: bestCrop });
        idle--;
      }
      // Strategy 4: till when running low on prepared soil.
      if (idle > 0 && tilled.length < 3 && obs.emptyTiles.length > 0) {
        out.push({ type: 'TILL_SOIL', x: obs.emptyTiles[0].x, y: obs.emptyTiles[0].y });
      }
      return out;
    },
  };
}

// --- 4. random (seeded noise floor) -----------------------------------------

/**
 * Uniformly random legal-shaped actions. Not competitive, but it widens the
 * outcome distribution in the episode log, which is what makes the tabular
 * prediction task non-degenerate.
 */
export function randomPolicy(seed = 1): Policy {
  let rng = makeRng(seed);
  return {
    name: 'random',
    reset(s: number) {
      rng = makeRng(s ^ 0x5eed);
    },
    act(obs) {
      const out: ArenaAction[] = [];
      const budget = actionBudget(obs);
      for (let i = 0; i < budget; i++) {
        const r = rng();
        const crop = CROP_TYPES[Math.floor(rng() * CROP_TYPES.length)];
        if (r < 0.15 && obs.emptyTiles.length) {
          const t = obs.emptyTiles[Math.floor(rng() * obs.emptyTiles.length)];
          out.push({ type: 'TILL_SOIL', x: t.x, y: t.y });
        } else if (r < 0.3) {
          out.push({ type: 'BUY_SEEDS', cropType: crop, qty: 1 + Math.floor(rng() * 5) });
        } else if (r < 0.42) {
          out.push({ type: 'SELL_CROP', cropType: crop, qty: 1 + Math.floor(rng() * 6) });
        } else if (r < 0.46) {
          out.push({
            type: 'BUY_UPGRADE',
            upgrade: UPGRADE_TYPES[Math.floor(rng() * UPGRADE_TYPES.length)],
          });
        } else if (obs.tiles.length) {
          const t = obs.tiles[Math.floor(rng() * obs.tiles.length)];
          const kind = rng();
          if (kind < 0.34) out.push({ type: 'PLANT_CROP', x: t.x, y: t.y, cropType: crop });
          else if (kind < 0.67) out.push({ type: 'WATER_CROP', x: t.x, y: t.y });
          else out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
        } else {
          out.push({ type: 'IDLE' });
        }
      }
      return out;
    },
  };
}

// =============================================================================
// v2 policies — these read the market, the capital sheet and the soil.
// =============================================================================

/** Mean of the trailing price window; the policy's estimate of "fair value". */
function fairValue(obs: Observation, c: CropType): number {
  const h = obs.priceHistory[c];
  if (!h.length) return CROPS[c].harvestValue;
  return h.reduce((a, b) => a + b, 0) / h.length;
}

/**
 * Where the price is likely to be `h` ticks from now, assuming it decays toward
 * fair value at the market's mean-reversion rate. This is the whole edge over a
 * myopic policy: what matters when you *plant* is the price at *harvest*.
 */
function forecastPrice(obs: Observation, c: CropType, h: number): number {
  const fv = fairValue(obs, c);
  const decay = Math.pow(1 - ARENA.priceMeanRevert, h);
  return fv + (obs.prices[c] - fv) * decay;
}

/** Rough probability a crop survives its whole growth window in this weather. */
function survival(obs: Observation, c: CropType, stormRate: number): number {
  const p = ARENA.stormLossChance * (1 - CROPS[c].hardiness);
  return Math.pow(1 - p * stormRate, ticksToMature(c));
}

/**
 * Farmhand actions a full plant→harvest cycle costs.
 *
 * Plant + harvest are one each; watering is the variable part, and it scales
 * with how long the crop is in the ground, because a crop only moves at double
 * speed on ticks it was watered. This is what makes corn expensive in *labour*
 * despite being the most valuable per tile, and it is the whole reason
 * irrigation (which zeroes the variable term) reorders the crop ranking.
 */
function actionsPerCycle(cap: Capital, c: CropType): number {
  if (cap.irrigation > 0) return 2;
  return 2 + (ticksToMature(c) / 2) * 0.6;
}

/**
 * Expected gold per *farmhand action* from planting crop `c` on a tile of the
 * given fertility. Energy, not land, is the binding constraint for most of an
 * episode, so this — not profit per tile — is the correct ranking.
 */
function valuePerAction(
  obs: Observation,
  c: CropType,
  fertility: number,
  lastCrop: CropType | undefined,
  stormRate: number,
): number {
  const h = ticksToMature(c);
  const price = forecastPrice(obs, c, h);
  const units = CROPS[c].baseYield * fertility;
  const gross = price * units * survival(obs, c, stormRate);
  const net = gross - obs.seedPrices[c];

  // Charge the soil we are about to burn at replacement cost: the fertility
  // this harvest removes takes `depletion / fallowRegen` ticks of fallow to put
  // back, and a tile-tick is worth roughly this crop's own profit rate.
  const relief = lastCrop && lastCrop !== c ? ARENA.rotationRelief : 1;
  const fallowTicks = (CROPS[c].depletion * relief) / ARENA.fallowRegen;
  const soilCost = fallowTicks * Math.max(0, net / h);

  return (net - soilCost) / actionsPerCycle(obs.capital, c);
}

/** Observed storm frequency so far — a cheap read on the hidden climate. */
function makeStormTracker() {
  let storms = 0;
  let ticks = 0;
  return {
    reset() {
      storms = 0;
      ticks = 0;
    },
    update(obs: Observation) {
      ticks++;
      if (obs.weather === 'storm') storms++;
    },
    /** Shrunk toward the prior 0.08 so early ticks are not wild. */
    rate(): number {
      return (storms + 0.08 * 10) / (ticks + 10);
    },
  };
}

/**
 * Shared farm plumbing: harvest, water, plant, till. The three v2 policies
 * differ only in `chooseCrop`, `wantUpgrade` and `sellPlan`, which keeps the
 * comparison between them about strategy rather than about implementation
 * quality.
 */
function farmCore(
  obs: Observation,
  budget: number,
  chooseCrop: (fertility: number, lastCrop: CropType | undefined) => CropType | null,
  opts: { tillTarget: number; waterFrac: number },
): { actions: ArenaAction[]; budget: number } {
  const out: ArenaAction[] = [];

  // Harvest everything mature.
  for (const t of obs.tiles) {
    if (budget <= 0) break;
    if (t.state === 'crop' && t.stage === 2) {
      out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
      budget--;
    }
  }

  // Water — pointless in rain, and free forever once irrigation is bought.
  if (obs.weather !== 'rain' && obs.capital.irrigation === 0 && budget > 0) {
    const waterable = obs.tiles
      .filter((t) => t.state === 'crop' && t.stage! < 2 && !t.watered)
      .sort((a, b) => obs.prices[b.cropType!] - obs.prices[a.cropType!]);
    const cap = obs.weather === 'drought' ? budget : Math.ceil(budget * opts.waterFrac);
    for (const t of waterable.slice(0, Math.max(0, cap))) {
      if (budget <= 0) break;
      out.push({ type: 'WATER_CROP', x: t.x, y: t.y });
      budget--;
    }
  }

  // Plant the most fertile tilled tiles first.
  const tilled = obs.tiles
    .filter((t) => t.state === 'tilled')
    .sort((a, b) => b.fertility - a.fertility);
  const want = new Map<CropType, number>();
  const plantable: { t: (typeof tilled)[number]; c: CropType }[] = [];
  let simBudget = budget;
  for (const t of tilled) {
    if (simBudget <= 0) break;
    // Leave the worst soil fallow to recover rather than farming it to death.
    if (t.fertility < 0.55 && tilled.length > 4) continue;
    const c = chooseCrop(t.fertility, t.lastCrop);
    if (!c) continue;
    plantable.push({ t, c });
    want.set(c, (want.get(c) ?? 0) + 1);
    simBudget--;
  }

  // One seed order per tick: buy for whichever crop we are shortest of.
  let shortfallCrop: CropType | null = null;
  let shortfall = 0;
  for (const [c, n] of want) {
    const gap = n + 3 - obs.seedInv[c];
    if (gap > shortfall) {
      shortfall = gap;
      shortfallCrop = c;
    }
  }
  if (shortfallCrop && shortfall > 0) {
    const price = obs.seedPrices[shortfallCrop];
    const qty = Math.min(shortfall + 4, Math.floor((obs.gold * 0.5) / price));
    if (qty > 0) out.push({ type: 'BUY_SEEDS', cropType: shortfallCrop, qty });
  }

  const held = { ...obs.seedInv };
  for (const { t, c } of plantable) {
    if (budget <= 0) break;
    if (held[c] <= 0) continue;
    held[c]--;
    out.push({ type: 'PLANT_CROP', x: t.x, y: t.y, cropType: c });
    budget--;
  }

  // Till toward the target working area. More tiles than you can plant is not
  // waste: idle tilled soil is what regenerates fertility.
  if (budget > 0 && obs.tiles.length < opts.tillTarget) {
    for (const e of obs.emptyTiles.slice(0, Math.min(budget, 2))) {
      out.push({ type: 'TILL_SOIL', x: e.x, y: e.y });
      budget--;
    }
  }
  return { actions: out, budget };
}

/**
 * Sell into strength, in slices. Selling `n` units in one order walks the book
 * down, and dumping raises `soldThisTick`, which pushes the price down further
 * next tick — so the correct behaviour is to trickle, and to hold when the
 * price is below fair value (unless spoilage makes waiting expensive).
 */
function sellSmart(obs: Observation, patience: number): ArenaAction[] {
  const out: ArenaAction[] = [];
  const spoil = obs.capital.silo > 0 ? ARENA.spoilRateWithSilo : ARENA.spoilRate;
  const ranked = CROP_TYPES.filter((c) => obs.stock[c] >= 1).sort(
    (a, b) => obs.prices[b] / fairValue(obs, b) - obs.prices[a] / fairValue(obs, a),
  );
  for (const c of ranked.slice(0, ARENA.maxSellsPerTick)) {
    const rel = obs.prices[c] / fairValue(obs, c);
    const stock = Math.floor(obs.stock[c]);
    // How much of the barn to move: everything on a spike, a trickle otherwise.
    let frac: number;
    if (rel >= 1.06) frac = 0.8;
    else if (rel >= 0.99) frac = 0.4;
    else frac = spoil > 0.02 ? 0.3 : 0.1 * patience;
    // Never let the barn rot: spoilage compounds on anything held too long.
    if (stock > 12) frac = Math.max(frac, 0.5);
    const qty = Math.max(1, Math.floor(stock * frac));
    if (qty >= 1) out.push({ type: 'SELL_CROP', cropType: c, qty });
  }
  return out;
}

// --- 5. investor (the capex archetype) --------------------------------------

/**
 * Buys the farm before it farms.
 *
 * Deliberately *front-loads*: for the first third of the episode it spends
 * almost everything on capital, keeping only a thin seed float, and accepts
 * visibly worse output while it does. Irrigation first (it removes the entire
 * watering action class and immunises the farm against drought), then
 * farmhands. Every purchase is gated on payback period against ticks
 * remaining — the explicit forward-looking calculation greedy cannot make.
 *
 * Weakness, by construction: upkeep is a fixed cost against a variable
 * revenue. On a short horizon, or in a climate that suppresses output, the
 * capital never earns back its purchase price *plus* its upkeep, and this
 * policy finishes below a heuristic that simply banked the cash.
 */
export function investor(horizon = 120, buyCapital = true, name = 'investor'): Policy {
  const storms = makeStormTracker();
  return {
    name,
    reset() {
      storms.reset();
    },
    act(obs) {
      storms.update(obs);
      const sr = storms.rate();
      const remaining = Math.max(0, horizon - obs.tick);
      const out: ArenaAction[] = sellSmart(obs, 1);

      // --- Capital budgeting -------------------------------------------------
      const bestVpa = Math.max(1, ...CROP_TYPES.map((c) => valuePerAction(obs, c, 1, undefined, sr)));
      // Actions unlocked per tick by +4 energy, valued at the best crop.
      const actionValue = bestVpa;
      const gainPerTick: Record<UpgradeType, number> = {
        hand: (ARENA.energyRegen / (ARENA.actionEnergy + 2)) * actionValue - UPGRADES.hand.upkeep,
        // Irrigation frees the watering actions on every tile in the ground and
        // removes drought stalls outright.
        irrigation:
          obs.capital.irrigation > 0
            ? 0
            : (obs.energyBudget / (ARENA.actionEnergy + 2)) * 0.3 * actionValue -
              UPGRADES.irrigation.upkeep,
        silo:
          (ARENA.spoilRate - ARENA.spoilRateWithSilo) *
          CROP_TYPES.reduce((n, c) => n + obs.stock[c] * obs.prices[c], 0) *
          2,
      };

      // Front-loading window: spend down to a thin buffer early, be strict late.
      const earlyPhase = obs.tick < horizon * 0.35;
      const buffer = earlyPhase ? 25 : 120;
      const paybackMargin = earlyPhase ? 1.4 : 2.2;

      let pick: UpgradeType | null = null;
      let bestPayback = Infinity;
      for (const u of UPGRADE_TYPES) {
        const cost = obs.upgradeCosts[u];
        if (!Number.isFinite(cost) || cost + buffer > obs.gold) continue;
        const g = gainPerTick[u];
        if (g <= 0) continue;
        const payback = cost / g;
        if (payback * paybackMargin > remaining) continue;
        if (payback < bestPayback) {
          bestPayback = payback;
          pick = u;
        }
      }
      if (pick && buyCapital) out.push({ type: 'BUY_UPGRADE', upgrade: pick });

      // --- Farming: plain expected value per action --------------------------
      const choose = (fert: number, last: CropType | undefined): CropType | null => {
        let best: CropType | null = null;
        let bestV = 0;
        for (const c of CROP_TYPES) {
          if (ticksToMature(c) > remaining) continue;
          const v = valuePerAction(obs, c, fert, last, sr);
          if (v > bestV) {
            bestV = v;
            best = c;
          }
        }
        return best;
      };
      out.push(...farmCore(obs, actionBudget(obs), choose, { tillTarget: 24, waterFrac: 0.6 }).actions);
      return out;
    },
  };
}

// --- 6. market-timer (the arbitrage archetype) ------------------------------

/**
 * Trades the cobweb instead of out-producing it.
 *
 * Two commitments. First, it plants *contrarian*: the crop furthest below its
 * trailing mean, on the reasoning that mean reversion will have carried the
 * price back up by the time it matures — and it refuses whatever is spiking
 * now, because that is precisely what will be cheap in ten ticks. Second, it
 * *holds*: it buys a silo immediately and then sells only into strength,
 * letting the barn fill through troughs.
 *
 * Weakness, by construction: it is capital-light, so its throughput is low, and
 * in a calm market there is no spike to sell into — it just pays spoilage and
 * forgoes the sales a dumber policy already banked. It needs volatility to eat.
 */
export function marketTimer(horizon = 120): Policy {
  const storms = makeStormTracker();
  return {
    name: 'market-timer',
    reset() {
      storms.reset();
    },
    act(obs) {
      storms.update(obs);
      const sr = storms.rate();
      const remaining = Math.max(0, horizon - obs.tick);
      const endgame = remaining <= 12;

      // --- Selling: hold for spikes, then liquidate at the bell --------------
      const out: ArenaAction[] = [];
      const ranked = CROP_TYPES.filter((c) => obs.stock[c] >= 1).sort(
        (a, b) => obs.prices[b] / fairValue(obs, b) - obs.prices[a] / fairValue(obs, a),
      );
      for (const c of ranked.slice(0, ARENA.maxSellsPerTick)) {
        const rel = obs.prices[c] / fairValue(obs, c);
        const stock = Math.floor(obs.stock[c]);
        let frac = 0;
        if (endgame) frac = 0.45; // the barn is worthless after the last tick
        else if (rel >= 1.1) frac = 0.9;
        else if (rel >= 1.03) frac = 0.55;
        else if (stock > 16) frac = 0.4; // never let the barn rot outright
        else if (obs.capital.silo === 0 && stock > 6) frac = 0.35;
        const qty = Math.floor(stock * frac);
        if (qty >= 1) out.push({ type: 'SELL_CROP', cropType: c, qty });
      }

      // --- Capital: the silo only. Holding inventory is the whole edge. ------
      if (obs.capital.silo === 0 && obs.gold >= obs.upgradeCosts.silo + 30 && remaining > 30) {
        out.push({ type: 'BUY_UPGRADE', upgrade: 'silo' });
      }

      const choose = (fert: number, last: CropType | undefined): CropType | null => {
        let best: CropType | null = null;
        let bestV = 0;
        for (const c of CROP_TYPES) {
          if (ticksToMature(c) > remaining) continue;
          // valuePerAction already forecasts the harvest-time price; the tilt
          // pushes further toward whatever is currently beaten down.
          const dip = fairValue(obs, c) / Math.max(1e-6, obs.prices[c]);
          const v = valuePerAction(obs, c, fert, last, sr) * Math.pow(dip, 1.1);
          if (v > bestV) {
            bestV = v;
            best = c;
          }
        }
        return best;
      };
      out.push(...farmCore(obs, actionBudget(obs), choose, { tillTarget: 18, waterFrac: 0.55 }).actions);
      return out;
    },
  };
}

// --- 7. agronomist (the land / robustness archetype) ------------------------

/**
 * Plays the land and the weather, and ignores the market entirely.
 *
 * Wide tilled area so a large fraction of soil is always fallow and
 * regenerating, hard preference for rotation over repeat planting, and a
 * hardiness tilt that grows as it observes more storms — in a bad climate it
 * retreats to wheat and simply refuses to lose crops. Sells on a steady
 * schedule rather than timing anything.
 *
 * Its one piece of capital is irrigation, bought as weather insurance rather
 * than as a throughput play; it never hires, so its labour supply is fixed.
 *
 * Weakness, by construction: in a calm, high-price climate the insurance is
 * wasted and the hardiness tilt keeps it in low-value crops while the others
 * bank corn.
 */
export function agronomist(horizon = 120): Policy {
  const storms = makeStormTracker();
  return {
    name: 'agronomist',
    reset() {
      storms.reset();
    },
    act(obs) {
      storms.update(obs);
      const sr = storms.rate();
      const remaining = Math.max(0, horizon - obs.tick);
      const out: ArenaAction[] = sellSmart(obs, 1);

      if (
        obs.capital.irrigation === 0 &&
        obs.gold >= obs.upgradeCosts.irrigation + 60 &&
        remaining > 45
      ) {
        out.push({ type: 'BUY_UPGRADE', upgrade: 'irrigation' });
      }

      const choose = (fert: number, last: CropType | undefined): CropType | null => {
        let best: CropType | null = null;
        let bestV = 0;
        // The more storms it has seen, the more it pays up for hardiness.
        const fear = Math.min(2.2, sr / 0.07);
        for (const c of CROP_TYPES) {
          if (ticksToMature(c) > remaining) continue;
          if (last === c && fert < 0.85) continue; // never repeat on tired soil
          const v =
            valuePerAction(obs, c, fert, last, sr) *
            Math.pow(CROPS[c].hardiness, 0.55 * fear) *
            (last && last !== c ? 1.15 : 1);
          if (v > bestV) {
            bestV = v;
            best = c;
          }
        }
        return best;
      };
      out.push(...farmCore(obs, actionBudget(obs), choose, { tillTarget: 40, waterFrac: 0.75 }).actions);
      return out;
    },
  };
}

// --- Registry ---------------------------------------------------------------

export const SCRIPTED_POLICIES: Record<string, () => Policy> = {
  'plant-and-wait': plantAndWait,
  greedy,
  'legacy-heuristic': legacyHeuristic,
  random: () => randomPolicy(1),
  investor: () => investor(),
  lean: () => investor(120, false, 'lean'),
  'market-timer': () => marketTimer(),
  agronomist: () => agronomist(),
};

/**
 * Build the roster for an episode of `ticks` ticks. The v2 policies need the
 * horizon: "is this upgrade worth it?" and "can this crop still finish?" are
 * both questions about time remaining, and hard-coding 120 would quietly make
 * them wrong at any other episode length.
 */
export function makeScriptedPolicies(ticks = 120): Policy[] {
  return [
    plantAndWait(),
    greedy(),
    legacyHeuristic(),
    randomPolicy(1),
    investor(ticks),
    investor(ticks, false, 'lean'),
    marketTimer(ticks),
    agronomist(ticks),
  ];
}
