/**
 * Headless, deterministic farm-economy core.
 *
 * This is the game-state reducer extracted from `WorldScene` so an episode can
 * run without Phaser, without a browser, and without `Math.random()`.
 *
 * It shares the economic constants (`CROPS`) and the plot geometry with the
 * rendered game via `../config`, so the two cannot silently drift on prices or
 * growth times. See ARENA.md for what remains coupled to Phaser.
 *
 * ## v2: the depth redesign
 *
 * v1 of this simulation was greedy-solvable by construction — see
 * `docs/DESIGN-RESEARCH.md`. Payoffs were linear and separable across tiles,
 * prices were constant and exogenous, there was nothing to invest in, and the
 * only stochasticity (storms) was applied uniformly regardless of what the
 * policy had chosen, so it could not punish risk-taking. A one-step-lookahead
 * ROI heuristic won 60 seeds out of 60.
 *
 * v2 adds four couplings, each aimed at a specific structural property that
 * makes greedy optimal:
 *
 *  1. **Endogenous prices (`Market`)** — harvest no longer converts straight to
 *     gold. It goes into `stock`, and selling moves the price against you
 *     (price impact). Prices mean-revert toward a hidden, drifting demand
 *     index. Because the plant→sell lag is 5–11 ticks, planting what is
 *     expensive *today* is the classic cobweb mistake: you dump into the
 *     market you yourself flooded. Breaks *separability* and *exogeneity*.
 *
 *  2. **Capital (`Capital`)** — gold buys farmhands (more energy, the binding
 *     constraint), irrigation (free watering) and a silo (less spoilage).
 *     Each costs now and pays back over ~25–40 ticks, so a myopic policy that
 *     only ever compares this tick's marginal returns never buys any of it.
 *     Adds a *convex* region to an otherwise concave payoff surface.
 *
 *  3. **Heterogeneous risk + per-seed climate** — crops differ in `hardiness`
 *     and `waterNeed`, and each seed draws a `climate` that reweights the
 *     weather chain and the demand volatility. Risk is now a *choice*, so it
 *     can be punished, and the right choice differs by regime, which is what
 *     produces context-dependent winners.
 *
 *  4. **Soil fertility** — repeated harvests of a depleting crop on the same
 *     tile drive yield down; fallow tiles recover; rotating crops halves the
 *     depletion. Directly penalises the monoculture that greedy converges to.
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

const CROP_TYPES = Object.keys(CROPS) as CropType[];

/** Box–Muller, driven by the episode RNG so it stays reproducible. */
function gauss(rng: () => number): number {
  const u = Math.max(1e-9, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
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
  maxSellsPerTick: 2,
  maxUpgradesPerTick: 1,
  /** Base chance a storm destroys a *maximally fragile* immature crop. */
  stormLossChance: 0.22,

  // --- Market ---------------------------------------------------------------
  /** Pull of the price toward base * demand, per tick. */
  priceMeanRevert: 0.12,
  /** Price drop per unit sold, as a fraction of the crop's base price. */
  priceImpact: 0.09,
  /** AR(1) persistence of the hidden demand index. */
  demandPersistence: 0.88,
  priceFloor: 0.3,
  priceCeil: 2.0,
  /** Fraction of a crop's base seed cost that floats with its sell price. */
  seedPriceElasticity: 0.45,
  /** Ticks of price history handed to policies. */
  priceHistoryLen: 12,

  // --- Stock ----------------------------------------------------------------
  /** Fraction of unsold stock lost per tick without a silo. */
  spoilRate: 0.035,
  spoilRateWithSilo: 0.006,

  // --- Soil -----------------------------------------------------------------
  fertilityMin: 0.3,
  fertilityMax: 1.2,
  /** Fertility recovered per tick by a tilled tile with nothing growing. */
  fallowRegen: 0.05,
  /** Depletion multiplier when the new crop differs from the previous one. */
  rotationRelief: 0.5,
} as const;

/** Capital goods. Cost now, pay back over tens of ticks. */
export const UPGRADES = {
  /** +1 farmhand: +4 energy/tick and one more body to parallelise with. */
  hand: { maxLevel: 3, baseCost: 120, costGrowth: 1.75, upkeep: 3 },
  /** Auto-waters every crop each tick; removes the whole WATER action class. */
  irrigation: { maxLevel: 1, baseCost: 150, costGrowth: 1, upkeep: 2 },
  /** Near-eliminates spoilage, which is what makes holding stock viable. */
  silo: { maxLevel: 1, baseCost: 90, costGrowth: 1, upkeep: 0 },
} as const;

export type UpgradeType = keyof typeof UPGRADES;
export const UPGRADE_TYPES = Object.keys(UPGRADES) as UpgradeType[];

/** Price to go from `level` to `level + 1`. Infinity when maxed. */
export function upgradeCost(u: UpgradeType, level: number): number {
  const d = UPGRADES[u];
  if (level >= d.maxLevel) return Infinity;
  return Math.round(d.baseCost * Math.pow(d.costGrowth, level));
}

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

/**
 * Per-episode climate. Drawn from the seed, so it is a *regime* variable: it is
 * the same for every policy on a given seed (fair comparison) but differs
 * across seeds, which is what lets different policies win different subsets of
 * the seed pool instead of one policy winning all of them.
 */
export const CLIMATES = ['fair', 'stormy', 'arid', 'volatile'] as const;
export type Climate = (typeof CLIMATES)[number];

interface ClimateDef {
  /** Multiplicative reweighting of the [sunny, rain, drought, storm] columns. */
  weatherBias: number[];
  /** Multiplier on storm crop-loss probability. */
  stormSeverity: number;
  /** Std-dev of the per-tick shock to the hidden demand index. */
  demandSigma: number;
}

const CLIMATE_DEFS: Record<Climate, ClimateDef> = {
  fair: { weatherBias: [1.15, 1.0, 0.7, 0.6], stormSeverity: 0.85, demandSigma: 0.05 },
  stormy: { weatherBias: [0.8, 1.1, 0.5, 3.0], stormSeverity: 1.6, demandSigma: 0.06 },
  arid: { weatherBias: [1.0, 0.45, 3.0, 0.7], stormSeverity: 0.9, demandSigma: 0.06 },
  volatile: { weatherBias: [1.0, 1.0, 1.0, 1.0], stormSeverity: 1.0, demandSigma: 0.15 },
};

// --- State -------------------------------------------------------------------

export interface PlotTile {
  /** 'tilled' = bare soil ready to plant; 'crop' = has a growing/mature crop. */
  state: 'tilled' | 'crop';
  /** 0.3..1.2. Multiplies harvest yield. */
  fertility: number;
  /** What grew here last, for the rotation bonus. */
  lastCrop?: CropType;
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

/**
 * The endogenous market. `demand` is *hidden* from policies — they only see
 * realised prices, so inferring the drift is a genuine inference problem
 * rather than a lookup.
 */
export interface Market {
  price: Record<CropType, number>;
  seedPrice: Record<CropType, number>;
  /** Hidden AR(1) demand index, ~1.0. Not exposed in the Observation. */
  demand: Record<CropType, number>;
  /** Units sold this tick, used to compute price impact in the market phase. */
  soldThisTick: Record<CropType, number>;
  /** Most recent prices, oldest first, one entry per past tick. */
  history: Record<CropType, number[]>;
  /**
   * Number of farms trading in this market. Price impact is divided by it, so
   * a shared market is genuinely deeper than a single-farm one rather than
   * simply eight times more crowded — otherwise the tournament degenerates
   * into "whoever spends least wins", which is what it did first try.
   */
  depth: number;
}

export type Capital = Record<UpgradeType, number>;

export interface FarmState {
  seed: number;
  tick: number;
  gold: number;
  weather: Weather;
  climate: Climate;
  seedInv: Record<CropType, number>;
  /** Harvested but unsold produce. Spoils, and must be sold to become gold. */
  stock: Record<CropType, number>;
  harvested: Record<CropType, number>;
  market: Market;
  capital: Capital;
  /** Gold actually spent on capital, for depreciated net-worth accounting. */
  capitalSpend: number;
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
  nSell: number;
  nUpgrade: number;
  nInvalid: number;
  /** Gold received from SELL_CROP this tick. */
  sellRevenue: number;
  /** Market value of produce moved into stock by HARVEST this tick. */
  harvestRevenue: number;
  seedSpend: number;
  capitalSpend: number;
  upkeepPaid: number;
  stormLosses: number;
  spoilage: number;
}

function emptyTickStats(): TickStats {
  return {
    nTill: 0,
    nPlant: 0,
    nWater: 0,
    nHarvest: 0,
    nBuy: 0,
    nSell: 0,
    nUpgrade: 0,
    nInvalid: 0,
    sellRevenue: 0,
    harvestRevenue: 0,
    seedSpend: 0,
    capitalSpend: 0,
    upkeepPaid: 0,
    stormLosses: 0,
    spoilage: 0,
  };
}

// --- Actions -----------------------------------------------------------------

export type ArenaAction =
  | { type: 'TILL_SOIL'; x: number; y: number }
  | { type: 'PLANT_CROP'; x: number; y: number; cropType: CropType }
  | { type: 'WATER_CROP'; x: number; y: number }
  | { type: 'HARVEST_CROP'; x: number; y: number }
  | { type: 'BUY_SEEDS'; cropType: CropType; qty: number }
  | { type: 'SELL_CROP'; cropType: CropType; qty: number }
  | { type: 'BUY_UPGRADE'; upgrade: UpgradeType }
  | { type: 'IDLE' };

const VALID_ACTIONS = [
  'TILL_SOIL',
  'PLANT_CROP',
  'WATER_CROP',
  'HARVEST_CROP',
  'BUY_SEEDS',
  'SELL_CROP',
  'BUY_UPGRADE',
  'IDLE',
];

/** Data-driven firewall, mirroring `AIManagerScene.validateAction`. */
export function validateAction(a: unknown): a is ArenaAction {
  if (!a || typeof a !== 'object') return false;
  const act = a as Record<string, unknown>;
  if (typeof act.type !== 'string' || !VALID_ACTIONS.includes(act.type)) return false;
  if (act.type === 'IDLE') return true;
  if (act.type === 'BUY_UPGRADE') {
    return typeof act.upgrade === 'string' && act.upgrade in UPGRADES;
  }
  if (act.type === 'BUY_SEEDS' || act.type === 'SELL_CROP') {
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
  /** Unsold produce sitting in the barn. */
  stock: Record<CropType, number>;
  harvested: Record<CropType, number>;
  /** Current sell price per unit. Moves with your own sales and hidden demand. */
  prices: Record<CropType, number>;
  /** Current seed cost per unit. Floats with the sell price. */
  seedPrices: Record<CropType, number>;
  /** Trailing sell prices, oldest first — the only window onto hidden demand. */
  priceHistory: Record<CropType, number[]>;
  capital: Capital;
  /** Cost of the next level of each upgrade; Infinity when maxed. */
  upgradeCosts: Record<UpgradeType, number>;
  /** Gold per tick owed for capital already bought. */
  upkeep: number;
  agents: { id: string; name: string; x: number; y: number; energy: number }[];
  /** Only non-empty tiles, in deterministic scan order. */
  tiles: {
    x: number;
    y: number;
    state: 'tilled' | 'crop';
    fertility: number;
    lastCrop?: CropType;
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
      tiles.push({ x, y, state: 'tilled', fertility: round2(t.fertility), lastCrop: t.lastCrop });
    } else {
      tiles.push({
        x,
        y,
        state: 'crop',
        fertility: round2(t.fertility),
        lastCrop: t.lastCrop,
        cropType: t.crop!.type,
        stage: t.crop!.stage,
        watered: t.crop!.watered,
        ticksRemaining: t.crop!.ticksRemaining,
      });
    }
  }

  const prices = {} as Record<CropType, number>;
  const seedPrices = {} as Record<CropType, number>;
  const priceHistory = {} as Record<CropType, number[]>;
  const stock = {} as Record<CropType, number>;
  for (const c of CROP_TYPES) {
    prices[c] = round2(s.market.price[c]);
    seedPrices[c] = round2(s.market.seedPrice[c]);
    priceHistory[c] = s.market.history[c].map(round2);
    stock[c] = round2(s.stock[c]);
  }

  const upgradeCosts = {} as Record<UpgradeType, number>;
  for (const u of UPGRADE_TYPES) upgradeCosts[u] = upgradeCost(u, s.capital[u]);

  return {
    tick: s.tick,
    gold: s.gold,
    weather: s.weather,
    netWorth: netWorth(s),
    seedInv: { ...s.seedInv },
    stock,
    harvested: { ...s.harvested },
    prices,
    seedPrices,
    priceHistory,
    capital: { ...s.capital },
    upgradeCosts,
    upkeep: upkeepPerTick(s),
    agents: s.agents.map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y, energy: a.energy })),
    tiles,
    emptyTiles,
    energyBudget: s.agents.reduce((n, a) => n + a.energy, 0),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// --- Scoring -----------------------------------------------------------------

export function upkeepPerTick(s: FarmState): number {
  let n = 0;
  for (const u of UPGRADE_TYPES) n += UPGRADES[u].upkeep * s.capital[u];
  return n;
}

/**
 * What `qty` units of crop `c` would actually fetch if you sold them, walking
 * the same price-impact schedule `SELL_CROP` uses. This is *not* qty × price:
 * the marginal unit of a large position is worth far less than the first, and
 * past roughly 18 units the book is on the floor.
 */
function bookValue(s: FarmState, c: CropType, qty: number): number {
  if (qty <= 0) return 0;
  const base = CROPS[c].harvestValue;
  const stepDown = (base * ARENA.priceImpact * 0.5) / s.market.depth;
  const floor = base * ARENA.priceFloor;
  const p0 = s.market.price[c];
  const whole = Math.floor(qty);
  let v = 0;
  for (let i = 0; i < whole; i++) v += Math.max(floor, p0 - stepDown * (i + 1));
  v += (qty - whole) * Math.max(floor, p0 - stepDown * (whole + 1));
  return v;
}

/**
 * Primary score: what the farm could actually be walked away with.
 *
 * The v1 version marked everything to the sticker price, which is fine when
 * prices are exogenous and fixed. With an endogenous market it is a bug, and a
 * severe one: it let a policy till the whole map, plant it, never harvest, and
 * book 51 standing crops at full price — a random policy won 80% of seeds that
 * way on the first v2 run. Liquidation accounting closes it:
 *
 *  - Produce (in the barn *and* still in the ground) is aggregated per crop and
 *    valued through `bookValue`, so a hoard is marked down by the price impact
 *    of the sale that would be needed to realise it.
 *  - Crops still in the ground are additionally discounted for the labour still
 *    owed and the storm risk not yet survived: a mature crop counts 0.75 of a
 *    unit, a sprout 0.35, a fresh seed 0.10. At those rates a newly planted
 *    tile is worth strictly less than the seed spent on it, so planting is
 *    never free score.
 *  - Seeds resell at 80% — an inventory is not cash.
 *  - Capital carries at half of what was paid, enough that buying a farmhand
 *    is not free score and over-capitalising late is a real mistake.
 */
export function netWorth(s: FarmState): number {
  let v = s.gold + s.capitalSpend * 0.5;

  const units = {} as Record<CropType, number>;
  for (const c of CROP_TYPES) {
    units[c] = s.stock[c];
    v += s.seedInv[c] * s.market.seedPrice[c] * 0.8;
  }
  for (const t of s.tiles.values()) {
    if (t.state !== 'crop' || !t.crop) continue;
    const y = CROPS[t.crop.type].baseYield * t.fertility;
    const f = t.crop.stage === 2 ? 0.75 : t.crop.stage === 1 ? 0.35 : 0.1;
    units[t.crop.type] += y * f;
  }
  for (const c of CROP_TYPES) v += bookValue(s, c, units[c]);

  return Math.round(v * 100) / 100;
}

// --- Init & step -------------------------------------------------------------

export function initState(seed: number): FarmState {
  const rng = makeRng(seed);
  // Burn a few draws so neighbouring seeds do not produce near-identical worlds.
  for (let i = 0; i < 4; i++) rng();
  const climate = CLIMATES[Math.floor(rng() * CLIMATES.length)];

  const price = {} as Record<CropType, number>;
  const seedPrice = {} as Record<CropType, number>;
  const demand = {} as Record<CropType, number>;
  const stock = {} as Record<CropType, number>;
  const soldThisTick = {} as Record<CropType, number>;
  const history = {} as Record<CropType, number[]>;
  for (const c of CROP_TYPES) {
    // Each seed starts the market somewhere different: another regime axis.
    const d = 0.82 + 0.36 * rng();
    demand[c] = d;
    price[c] = CROPS[c].harvestValue * d;
    seedPrice[c] = CROPS[c].seedCost;
    stock[c] = 0;
    soldThisTick[c] = 0;
    history[c] = [];
  }

  const s: FarmState = {
    seed,
    tick: 0,
    gold: ARENA.startGold,
    weather: 'sunny',
    climate,
    seedInv: { ...ARENA.startSeeds },
    stock,
    harvested: { tomato: 0, carrot: 0, corn: 0, wheat: 0 },
    market: { price, seedPrice, demand, soldThisTick, history, depth: 1 },
    capital: { hand: 0, irrigation: 0, silo: 0 },
    capitalSpend: 0,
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
  repriceSeeds(s);
  return s;
}

function repriceSeeds(s: FarmState) {
  for (const c of CROP_TYPES) {
    const rel = s.market.price[c] / CROPS[c].harvestValue;
    s.market.seedPrice[c] =
      CROPS[c].seedCost * (1 - ARENA.seedPriceElasticity + ARENA.seedPriceElasticity * rel);
  }
}

function rollWeather(s: FarmState): Weather {
  const bias = CLIMATE_DEFS[s.climate].weatherBias;
  const row = WEATHER_TRANSITIONS[s.weather].map((p, i) => p * bias[i]);
  const total = row.reduce((a, b) => a + b, 0);
  const r = s.rng() * total;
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

function tileAt(s: FarmState, x: number, y: number): PlotTile | undefined {
  return s.tiles.get(`${x},${y}`);
}

function applyAction(s: FarmState, a: ArenaAction): boolean {
  const st = s.tickStats;
  switch (a.type) {
    case 'IDLE':
      return true;

    case 'BUY_SEEDS': {
      if (st.nBuy >= ARENA.maxBuysPerTick) return false;
      const qty = Math.floor(a.qty);
      const cost = s.market.seedPrice[a.cropType] * qty;
      if (qty <= 0 || cost > s.gold) return false;
      s.gold -= cost;
      s.seedInv[a.cropType] += qty;
      st.nBuy++;
      st.seedSpend += cost;
      return true;
    }

    case 'SELL_CROP': {
      if (st.nSell >= ARENA.maxSellsPerTick) return false;
      const qty = Math.min(Math.floor(a.qty), Math.floor(s.stock[a.cropType]));
      if (qty <= 0) return false;
      // Walk the book: each unit is sold slightly cheaper than the last, so a
      // single huge dump is strictly worse than spreading the same volume out.
      const p0 = s.market.price[a.cropType];
      const step = (CROPS[a.cropType].harvestValue * ARENA.priceImpact) / s.market.depth;
      let revenue = 0;
      for (let i = 0; i < qty; i++) {
        revenue += Math.max(
          CROPS[a.cropType].harvestValue * ARENA.priceFloor,
          p0 - step * (i + 1) * 0.5,
        );
      }
      s.stock[a.cropType] -= qty;
      s.gold += revenue;
      s.market.soldThisTick[a.cropType] += qty;
      st.nSell++;
      st.sellRevenue += revenue;
      return true;
    }

    case 'BUY_UPGRADE': {
      if (st.nUpgrade >= ARENA.maxUpgradesPerTick) return false;
      const level = s.capital[a.upgrade];
      const cost = upgradeCost(a.upgrade, level);
      if (!Number.isFinite(cost) || cost > s.gold) return false;
      s.gold -= cost;
      s.capital[a.upgrade] = level + 1;
      s.capitalSpend += cost;
      st.nUpgrade++;
      st.capitalSpend += cost;
      if (a.upgrade === 'hand') {
        s.agents.push({
          id: `agent_hired_${s.capital.hand}`,
          name: `Hand ${s.capital.hand}`,
          x: 9,
          y: 3,
          energy: ARENA.energyMax,
        });
      }
      return true;
    }

    case 'TILL_SOIL': {
      const key = `${a.x},${a.y}`;
      if (s.tiles.has(key)) return false; // already tilled or planted
      if (!claimAgent(s, a.x, a.y)) return false;
      s.tiles.set(key, { state: 'tilled', fertility: 1 });
      st.nTill++;
      return true;
    }

    case 'PLANT_CROP': {
      const t = tileAt(s, a.x, a.y);
      if (!t || t.state !== 'tilled') return false;
      if (s.seedInv[a.cropType] <= 0) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      s.seedInv[a.cropType]--;
      t.state = 'crop';
      t.crop = {
        type: a.cropType,
        stage: 0,
        watered: false,
        ticksRemaining: CROPS[a.cropType].growthTicks,
      };
      st.nPlant++;
      return true;
    }

    case 'WATER_CROP': {
      const t = tileAt(s, a.x, a.y);
      if (!t || t.state !== 'crop' || !t.crop) return false;
      if (t.crop.stage >= 2 || t.crop.watered) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      t.crop.watered = true;
      st.nWater++;
      return true;
    }

    case 'HARVEST_CROP': {
      const t = tileAt(s, a.x, a.y);
      if (!t || t.state !== 'crop' || !t.crop || t.crop.stage < 2) return false;
      if (!claimAgent(s, a.x, a.y)) return false;
      const c = t.crop.type;
      const def = CROPS[c];
      // Stochastic yield: even a perfectly-played tile is a lottery ticket.
      const noise = 0.65 + 0.7 * s.rng();
      const units = Math.max(1, Math.round(def.baseYield * t.fertility * noise));
      s.stock[c] += units;
      s.harvested[c] += units;
      st.harvestRevenue += units * s.market.price[c];

      // Soil cost, halved when this is a rotation rather than a repeat.
      const relief = t.lastCrop && t.lastCrop !== c ? ARENA.rotationRelief : 1;
      t.fertility = Math.max(ARENA.fertilityMin, t.fertility - def.depletion * relief);
      t.lastCrop = c;
      t.state = 'tilled';
      t.crop = undefined;
      st.nHarvest++;
      return true;
    }
  }
}

/**
 * Growth phase, mirroring `WorldScene.tickGrowth` with weather layered on top:
 *  - rain       waters every crop for free
 *  - irrigation waters every crop for free, permanently
 *  - drought    stalls growth in proportion to the crop's `waterNeed`
 *  - storm      can destroy an immature crop, in proportion to `1 - hardiness`
 */
function growthPhase(s: FarmState) {
  const rain = s.weather === 'rain';
  const drought = s.weather === 'drought';
  const storm = s.weather === 'storm';
  const irrigated = s.capital.irrigation > 0;
  const severity = CLIMATE_DEFS[s.climate].stormSeverity;

  for (const t of s.tiles.values()) {
    if (t.state !== 'crop' || !t.crop) continue;
    const crop = t.crop;
    const def = CROPS[crop.type];

    if (storm && crop.stage < 2) {
      const p = ARENA.stormLossChance * (1 - def.hardiness) * severity;
      if (s.rng() < p) {
        t.state = 'tilled';
        t.crop = undefined;
        t.lastCrop = crop.type;
        s.tickStats.stormLosses++;
        continue;
      }
    }
    if (crop.stage >= 2) continue;

    if (rain || irrigated) crop.watered = true;
    let reduction = crop.watered ? 2 : 1;
    if (drought && !crop.watered) {
      // waterNeed 1.0 => total stall; waterNeed 0.3 => mostly unaffected.
      reduction = s.rng() < def.waterNeed ? 0 : 1;
    } else if (drought) {
      reduction = 1;
    }
    crop.watered = false;
    crop.ticksRemaining -= reduction;

    if (crop.ticksRemaining <= 0) {
      crop.stage++;
      if (crop.stage === 1) {
        crop.ticksRemaining = Math.ceil(def.growthTicks / 2);
      }
    }
  }

  // Fallow soil recovers. This is the reason to till more tiles than you can
  // keep planted, which greedy never does.
  for (const t of s.tiles.values()) {
    if (t.state === 'tilled') {
      t.fertility = Math.min(ARENA.fertilityMax, t.fertility + ARENA.fallowRegen);
    }
  }
}

/**
 * Market phase. Runs *after* actions, so a sale's impact is felt from the next
 * tick onward and the price a policy observed is the price it actually got.
 */
function marketPhase(s: FarmState) {
  const sigma = CLIMATE_DEFS[s.climate].demandSigma;
  for (const c of CROP_TYPES) {
    const base = CROPS[c].harvestValue;

    // Hidden demand: AR(1) around 1.0. Policies never see this directly.
    const d = s.market.demand[c];
    s.market.demand[c] = 1 + ARENA.demandPersistence * (d - 1) + sigma * gauss(s.rng);

    const target = base * s.market.demand[c];
    let p = s.market.price[c];
    p += ARENA.priceMeanRevert * (target - p);
    p -= (base * ARENA.priceImpact * s.market.soldThisTick[c]) / s.market.depth;
    s.market.price[c] = Math.min(base * ARENA.priceCeil, Math.max(base * ARENA.priceFloor, p));
    s.market.soldThisTick[c] = 0;

    const h = s.market.history[c];
    h.push(s.market.price[c]);
    if (h.length > ARENA.priceHistoryLen) h.shift();
  }
  repriceSeeds(s);
}

/** Spoilage, then upkeep. Both are the running cost of a big operation. */
function upkeepPhase(s: FarmState) {
  const rate = s.capital.silo > 0 ? ARENA.spoilRateWithSilo : ARENA.spoilRate;
  for (const c of CROP_TYPES) {
    const lost = s.stock[c] * rate;
    s.stock[c] -= lost;
    s.tickStats.spoilage += lost * s.market.price[c];
  }

  const due = upkeepPerTick(s);
  if (due <= 0) return;
  if (s.gold >= due) {
    s.gold -= due;
    s.tickStats.upkeepPaid = due;
    return;
  }
  // Risk of ruin: a farm that over-capitalised and cannot make payroll loses a
  // hand. Capital is not a one-way ratchet.
  s.tickStats.upkeepPaid = s.gold;
  s.gold = 0;
  if (s.capital.hand > 0) {
    s.capital.hand--;
    s.capitalSpend = Math.max(0, s.capitalSpend - upgradeCost('hand', s.capital.hand));
    const idx = s.agents.findIndex((a) => a.id.startsWith('agent_hired_'));
    if (idx >= 0) s.agents.splice(idx, 1);
  }
}

/**
 * Advance the world one tick, applying (already-generated) policy actions.
 *
 * `runMarket` exists for the shared-market tournament: when several farms trade
 * in one market, the market must be stepped exactly once per tick after every
 * farm has placed its orders, not once per farm. See `marketStep`.
 */
export function step(s: FarmState, actions: unknown[], runMarket = true): TickStats {
  s.tickStats = emptyTickStats();

  for (const raw of actions) {
    if (!validateAction(raw)) {
      s.tickStats.nInvalid++;
      continue;
    }
    if (!applyAction(s, raw)) s.tickStats.nInvalid++;
  }

  growthPhase(s);
  if (runMarket) marketPhase(s);
  upkeepPhase(s);

  for (const a of s.agents) {
    a.energy = Math.min(ARENA.energyMax, a.energy + ARENA.energyRegen);
  }

  s.tick++;
  return s.tickStats;
}

/** Step the market once. Used by the shared-market tournament runner. */
export function marketStep(s: FarmState) {
  marketPhase(s);
}

/** Weather for the upcoming tick. Called before the policy observes. */
export function advanceWeather(s: FarmState) {
  s.weather = rollWeather(s);
}
