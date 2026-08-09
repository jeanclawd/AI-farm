/**
 * Baseline policies for the arena.
 *
 * A policy is a pure-ish function from an Observation to a list of actions for
 * the current tick. It must not read FarmState directly — the Observation is
 * the whole contract, which is what lets the LLM policy be a drop-in.
 */
import { CROPS, CropType } from '../config';
import { ARENA, ArenaAction, Observation, makeRng } from './core';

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

/** Profit per tile per tick — the natural ranking for what to plant. */
function roi(c: CropType): number {
  return (CROPS[c].harvestValue - CROPS[c].seedCost) / ticksToMature(c);
}

const BY_ROI = [...CROP_TYPES].sort((a, b) => roi(b) - roi(a));

/** How many agent actions this tick's energy can pay for (travel excluded). */
function actionBudget(obs: Observation): number {
  return Math.floor(obs.energyBudget / (ARENA.actionEnergy + 2));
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
      const out: ArenaAction[] = [];
      let budget = actionBudget(obs);

      for (const t of obs.tiles) {
        if (budget <= 0) break;
        if (t.state === 'crop' && t.stage === 2) {
          out.push({ type: 'HARVEST_CROP', x: t.x, y: t.y });
          budget--;
        }
      }
      if (obs.seedInv[CROP] < 4 && obs.gold >= CROPS[CROP].seedCost * 10) {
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
 * Ranks crops by profit-per-tile-per-tick, waters to halve growth time, keeps a
 * seed buffer, and expands tilled area while gold allows. Weather-aware: skips
 * watering in the rain (free) and during drought waters aggressively, since an
 * unwatered crop makes no progress at all.
 */
export function greedy(): Policy {
  return {
    name: 'greedy',
    act(obs) {
      const out: ArenaAction[] = [];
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
          .sort((a, b) => roi(b.cropType!) - roi(a.cropType!));
        const waterCap = obs.weather === 'drought' ? budget : Math.ceil(budget / 2);
        for (const t of waterable.slice(0, Math.max(0, waterCap))) {
          out.push({ type: 'WATER_CROP', x: t.x, y: t.y });
          budget--;
        }
      }

      // 3. Restock seeds for the best crop we can afford to actually plant.
      const best = BY_ROI.find((c) => obs.gold >= CROPS[c].seedCost * 3) ?? BY_ROI[BY_ROI.length - 1];
      const tilled = obs.tiles.filter((t) => t.state === 'tilled');
      if (obs.seedInv[best] < tilled.length && obs.gold >= CROPS[best].seedCost * 4) {
        const affordable = Math.floor((obs.gold * 0.6) / CROPS[best].seedCost);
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
      const out: ArenaAction[] = [];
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
        if (r < 0.2 && obs.emptyTiles.length) {
          const t = obs.emptyTiles[Math.floor(rng() * obs.emptyTiles.length)];
          out.push({ type: 'TILL_SOIL', x: t.x, y: t.y });
        } else if (r < 0.4) {
          out.push({ type: 'BUY_SEEDS', cropType: crop, qty: 1 + Math.floor(rng() * 5) });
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

// --- Registry ---------------------------------------------------------------

export const SCRIPTED_POLICIES: Record<string, () => Policy> = {
  'plant-and-wait': plantAndWait,
  greedy,
  'legacy-heuristic': legacyHeuristic,
  random: () => randomPolicy(1),
};
