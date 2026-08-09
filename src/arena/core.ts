/**
 * Headless, deterministic farm-economy core.
 *
 * This is the game-state reducer extracted from `WorldScene` so an episode can
 * run without Phaser, without a browser, and without `Math.random()`.
 *
 * It shares the economic constants (`CROPS`) and the plot geometry with the
 * rendered game via `../config`, so the two cannot silently drift on prices or
 * growth times. See ARENA.md for what remains coupled to Phaser.
 */
import { CROPS, CropType, AGENT_DEFS } from '../config';

// --- Seeded RNG (mulberry32) -------------------------------------------------

/** Deterministic PRNG. Same seed => same episode, always. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Constants ---------------------------------------------------------------

/** Arable interior of the two fenced plots (same zones the in-game AI uses). */
export const PLOT_ZONES = [
  { xMin: 5, xMax: 12, yMin: 5, yMax: 14 },
  { xMin: 16, xMax: 23, yMin: 5, yMax: 14 },
] as const;

export const ARENA = {
  startGold: 100,
  startSeeds: { tomato: 10, carrot: 8, corn: 5, wheat: 12 } as Record<CropType, number>,
  energyMax: 100,
  energyRegen: 4,
  actionEnergy: 5,
  /** Extra energy per 4 tiles travelled to reach the target tile. */
  travelEnergyPerTiles: 4,
  /** Market orders per tick (agent-free). */
  maxBuysPerTick: 1,
  stormLossChance: 0.08,
} as const;

export const WEATHERS = ['sunny', 'rain', 'drought', 'storm'] as const;
export type Weather = (typeof WEATHERS)[number];

/** Row-stochastic transition matrix over WEATHERS (persistent, sunny-biased). */
const WEATHER_TRANSITIONS: Record<Weather, number[]> = {
  //         sunny rain  drought storm
  sunny: [0.62, 0.24, 0.09, 0.05],
  rain: [0.42, 0.44, 0.06, 0.08],
  drought: [0.4, 0.18, 0.38, 0.04],
  storm: [0.5, 0.34, 0.06, 0.1],
};

// --- State -------------------------------------------------------------------

export interface PlotTile {
  /** 'tilled' = bare soil ready to plant; 'crop' = has a growing/mature crop. */
  state: 'tilled' | 'crop';
  crop?: {
    type: CropType;
    /** 0 = seed, 1 = sprout, 2 = mature (harvestable). */
    stage: number;
    watered: boolean;
    ticksRemaining: number;
  };
}

export interface ArenaAgent {
  id: string;
  name: string;
  x: number;
  y: number;
  energy: number;
}

export interface FarmState {
  seed: number;
  tick: number;
  gold: number;
  weather: Weather;
  seedInv: Record<CropType, number>;
  harvested: Record<CropType, number>;
  /** Key is `${x},${y}`. Absent = untouched grass. */
  tiles: Map<string, PlotTile>;
  agents: ArenaAgent[];
  rng: () => number;
  /** Per-tick counters, reset at the start of each tick. */
  tickStats: TickStats;
}

export interface TickStats {
  nTill: number;
  nPlant: number;
  nWater: number;
  nHarvest: number;
  nBuy: number;
  nInvalid: number;
  harvestRevenue: number;
  seedSpend: number;
  stormLosses: number;
}

function emptyTickStats(): TickStats {
  return {
    nTill: 0,
    nPlant: 0,
    nWater: 0,
    nHarvest: 0,
    nBuy: 0,
    nInvalid: 0,
    harvestRevenue: 0,
    seedSpend: 0,
    stormLosses: 0,
  };
}

// --- Actions -----------------------------------------------------------------

export type ArenaAction =
  | { type: 'TILL_SOIL'; x: number; y: number }
  | { type: 'PLANT_CROP'; x: number; y: number; cropType: CropType }
  | { type: 'WATER_CROP'; x: number; y: number }
  | { type: 'HARVEST_CROP'; x: number; y: number }
  | { type: 'BUY_SEEDS'; cropType: CropType; qty: number }
  | { type: 'IDLE' };

const VALID_ACTIONS = [
  'TILL_SOIL',
  'PLANT_CROP',
  'WATER_CROP',
  'HARVEST_CROP',
  'BUY_SEEDS',
  'IDLE',
];

/** Data-driven firewall, mirroring `AIManagerScene.validateAction`. */
export function validateAction(a: unknown): a is ArenaAction {
  if (!a || typeof a !== 'object') return false;
  const act = a as Record<string, unknown>;
  if (typeof act.type !== 'string' || !VALID_ACTIONS.includes(act.type)) return false;
  if (act.type === 'IDLE') return true;
  if (act.type === 'BUY_SEEDS') {
    return (
      typeof act.cropType === 'string' &&
      act.cropType in CROPS &&
      typeof act.qty === 'number' &&
      Number.isFinite(act.qty) &&
      act.qty > 0
    );
  }
  if (typeof act.x !== 'number' || typeof act.y !== 'number') return false;
  if (!inPlot(act.x, act.y)) return false;
  if (act.type === 'PLANT_CROP') {
    return typeof act.cropType === 'string' && act.cropType in CROPS;
  }
  return true;
}

export function inPlot(x: number, y: number): boolean {
  return PLOT_ZONES.some((z) => x >= z.xMin && x <= z.xMax && y >= z.yMin && y <= z.yMax);
}

export function allPlotTiles(): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const z of PLOT_ZONES) {
    for (let y = z.yMin; y <= z.yMax; y++) {
      for (let x = z.xMin; x <= z.xMax; x++) out.push({ x, y });
    }
  }
  return out;
}

// --- Observation (what a policy sees) ---------------------------------------

export interface Observation {
  tick: number;
  gold: number;
  weather: Weather;
  netWorth: number;
  seedInv: Record<CropType, number>;
  harvested: Record<CropType, number>;
  seedPrices: Record<CropType, number>;
  agents: { id: string; name: string; x: number; y: number; energy: number }[];
  /** Only non-empty tiles, in deterministic scan order. */
  tiles: {
    x: number;
    y: number;
    state: 'tilled' | 'crop';
    cropType?: CropType;
    stage?: number;
    watered?: boolean;
    ticksRemaining?: number;
  }[];
  /** Untouched grass tiles inside the fences, in deterministic scan order. */
  emptyTiles: { x: number; y: number }[];
  /** Energy budget available across all agents this tick. */
  energyBudget: number;
}

export function observe(s: FarmState): Observation {
  const tiles: Observation['tiles'] = [];
  const emptyTiles: { x: number; y: number }[] = [];
  for (const { x, y } of allPlotTiles()) {
    const t = s.tiles.get(`${x},${y}`);
    if (!t) {
      emptyTiles.push({ x, y });
    } else if (t.state === 'tilled') {
      tiles.push({ x, y, state: 'tilled' });
    } else {
      tiles.push({
        x,
        y,
        state: 'crop',
        cropType: t.crop!.type,
        stage: t.crop!.stage,
        watered: t.crop!.watered,
        ticksRemaining: t.crop!.ticksRemaining,
      });
    }
  }
  const seedPrices = {} as Record<CropType, number>;
  for (const c of Object.keys(CROPS) as CropType[]) seedPrices[c] = CROPS[c].seedCost;

  return {
    tick: s.tick,
    gold: s.gold,
    weather: s.weather,
    netWorth: netWorth(s),
    seedInv: { ...s.seedInv },
    harvested: { ...s.harvested },
    seedPrices,
    agents: s.agents.map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y, energy: a.energy })),
    tiles,
    emptyTiles,
    energyBudget: s.agents.reduce((n, a) => n + a.energy, 0),
  };
}

// --- Scoring -----------------------------------------------------------------

/**
 * Primary score. Gold plus the liquidation value of everything on the farm, so
 * a policy cannot win by hoarding unplanted seeds *or* by dumping its whole
 * treasury into crops that never mature.
 */
export function netWorth(s: FarmState): number {
  let v = s.gold;
  for (const c of Object.keys(CROPS) as CropType[]) v += s.seedInv[c] * CROPS[c].seedCost;
  for (const t of s.tiles.values()) {
    if (t.state !== 'crop' || !t.crop) continue;
    const full = CROPS[t.crop.type].harvestValue;
    v += t.crop.stage === 2 ? full : t.crop.stage === 1 ? full * 0.5 : full * 0.25;
  }
  return Math.round(v * 100) / 100;
}

// --- Init & step -------------------------------------------------------------

export function initState(seed: number): FarmState {
  const rng = makeRng(seed);
  return {
    seed,
    tick: 0,
    gold: ARENA.startGold,
    weather: 'sunny',
    seedInv: { ...ARENA.startSeeds },
    harvested: { tomato: 0, carrot: 0, corn: 0, wheat: 0 },
    tiles: new Map(),
    agents: AGENT_DEFS.map((d) => ({
      id: d.id,
      name: d.name,
      x: d.startX,
      y: d.startY,
      energy: ARENA.energyMax,
    })),
    rng,
    tickStats: emptyTickStats(),
  };
}

function rollWeather(s: FarmState): Weather {
  const row = WEATHER_TRANSITIONS[s.weather];
  const r = s.rng();
  let acc = 0;
  for (let i = 0; i < WEATHERS.length; i++) {
    acc += row[i];
    if (r < acc) return WEATHERS[i];
  }
  return 'sunny';
}

/** Cheapest agent (by travel cost) that can still afford the action. */
function claimAgent(s: FarmState, x: number, y: number): ArenaAgent | null {
  let best: ArenaAgent | null = null;
  let bestCost = Infinity;
  for (const a of s.agents) {
    const dist = Math.abs(a.x - x) + Math.abs(a.y - y);
    const cost = ARENA.actionEnergy + Math.floor(dist / ARENA.travelEnergyPerTiles);
    if (a.energy < cost) continue;
    if (cost < bestCost) {
      bestCost = cost;
      best = a;
    }
  }
  if (!best) return null;
  best.energy -= bestCost;
  best.x = x;
  best.y = y;
  return best;
}

function applyAction(s: FarmState, a: ArenaAction): boolean {
  const st = s.tickStats;
  switch (a.type) {
    case 'IDLE':
      return true;

    case 'BUY_SEEDS': {
      if (st.nBuy >= ARENA.maxBuysPerTick) return false;
      const qty = Math.floor(a.qty);
      const cost = CROPS[a.cropType].seedCost * qty;
      if (qty <= 0 || cost > s.gold) return false;
      s.gold -= cost;
      s.seedInv[a.cropType] += qty;
      st.nBuy++;
      st.seedSpend += cost;
      return true;
    }

    case 'TILL_SOIL': {
      const key = `${a.x},${a.y}`;
      if (s.tiles.has(key)) return false; // already tilled or planted
      if (!claimAgent(s, a.x, a.y)) return false;
      s.tiles.set(key, { state: 'tilled' });
      st.nTill++;
      return true;
    }

    case 'PLANT_CROP': {
      const key = `${a.x},${a.y}`;
      const t = s.tiles.get(key);
      if (!t || t.state !== 'tilled') return false;
      if (s.seedInv[a.cropType] <= 0) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      s.seedInv[a.cropType]--;
      s.tiles.set(key, {
        state: 'crop',
        crop: {
          type: a.cropType,
          stage: 0,
          watered: false,
          ticksRemaining: CROPS[a.cropType].growthTicks,
        },
      });
      st.nPlant++;
      return true;
    }

    case 'WATER_CROP': {
      const t = s.tiles.get(`${a.x},${a.y}`);
      if (!t || t.state !== 'crop' || !t.crop) return false;
      if (t.crop.stage >= 2 || t.crop.watered) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      t.crop.watered = true;
      st.nWater++;
      return true;
    }

    case 'HARVEST_CROP': {
      const key = `${a.x},${a.y}`;
      const t = s.tiles.get(key);
      if (!t || t.state !== 'crop' || !t.crop || t.crop.stage < 2) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      const value = CROPS[t.crop.type].harvestValue;
      s.gold += value;
      s.harvested[t.crop.type]++;
      st.harvestRevenue += value;
      s.tiles.set(key, { state: 'tilled' }); // soil stays tilled, as in WorldScene
      st.nHarvest++;
      return true;
    }
  }
}

/**
 * Growth phase, mirroring `WorldScene.tickGrowth` with weather layered on top:
 *  - rain     waters every crop for free
 *  - drought  halves growth (an unwatered crop makes no progress)
 *  - storm    can destroy an immature crop (seeded roll)
 */
function growthPhase(s: FarmState) {
  const rain = s.weather === 'rain';
  const drought = s.weather === 'drought';
  const storm = s.weather === 'storm';

  for (const [key, t] of s.tiles) {
    if (t.state !== 'crop' || !t.crop) continue;
    const crop = t.crop;

    if (storm && crop.stage < 2 && s.rng() < ARENA.stormLossChance) {
      s.tiles.set(key, { state: 'tilled' });
      s.tickStats.stormLosses++;
      continue;
    }
    if (crop.stage >= 2) continue;

    if (rain) crop.watered = true;
    let reduction = crop.watered ? 2 : 1;
    if (drought) reduction = crop.watered ? 1 : 0;
    crop.watered = false;
    crop.ticksRemaining -= reduction;

    if (crop.ticksRemaining <= 0) {
      crop.stage++;
      if (crop.stage === 1) {
        crop.ticksRemaining = Math.ceil(CROPS[crop.type].growthTicks / 2);
      }
    }
  }
}

/** Advance the world one tick, applying (already-generated) policy actions. */
export function step(s: FarmState, actions: unknown[]): TickStats {
  s.tickStats = emptyTickStats();

  for (const raw of actions) {
    if (!validateAction(raw)) {
      s.tickStats.nInvalid++;
      continue;
    }
    if (!applyAction(s, raw)) s.tickStats.nInvalid++;
  }

  growthPhase(s);

  for (const a of s.agents) {
    a.energy = Math.min(ARENA.energyMax, a.energy + ARENA.energyRegen);
  }

  s.tick++;
  return s.tickStats;
}

/** Weather for the upcoming tick. Called before the policy observes. */
export function advanceWeather(s: FarmState) {
  s.weather = rollWeather(s);
}
