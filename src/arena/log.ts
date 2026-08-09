/**
 * Episode logging.
 *
 * Schema is designed to be a tabular ML dataset first and a debug log second:
 * one row per (episode, tick) in ticks.csv, one row per episode in
 * episodes.csv, joinable on `episode_id`. Every column is numeric or a small
 * categorical — no nested JSON, no free text.
 *
 * v2 adds the market, capital and soil channels. `climate` is included as an
 * episode-level categorical because it is the regime variable that determines
 * *which* policy should win — a model that cannot see it is missing the single
 * most informative feature, which is exactly what makes the prediction task
 * interesting rather than a policy-name lookup.
 */
import { CROPS, CropType } from '../config';
import { FarmState, TickStats, netWorth, allPlotTiles, UPGRADE_TYPES } from './core';

export const TICK_COLUMNS = [
  'episode_id',
  'policy',
  'seed',
  'climate',
  'tick',
  'weather',
  'gold',
  'net_worth',
  'seeds_total',
  'seed_value',
  'stock_units',
  'stock_value',
  'tilled_tiles',
  'planted_tiles',
  'seed_stage_crops',
  'sprout_stage_crops',
  'mature_crops',
  'watered_crops',
  'plot_utilization',
  'mean_fertility',
  'harvested_total',
  'harvest_revenue_tick',
  'sell_revenue_tick',
  'seed_spend_tick',
  'capital_spend_tick',
  'upkeep_tick',
  'spoilage_tick',
  'capital_hands',
  'capital_irrigation',
  'capital_silo',
  'price_tomato',
  'price_carrot',
  'price_corn',
  'price_wheat',
  'mean_price_index',
  'n_actions',
  'n_till',
  'n_plant',
  'n_water',
  'n_harvest',
  'n_buy',
  'n_sell',
  'n_upgrade',
  'n_invalid',
  'storm_losses_tick',
  'mean_agent_energy',
  'n_agents',
] as const;

export const EPISODE_COLUMNS = [
  'episode_id',
  'policy',
  'seed',
  'climate',
  'n_ticks',
  'final_gold',
  'final_net_worth',
  'total_harvested',
  'total_invalid',
  'rank_in_seed',
  'winner',
] as const;

const N_PLOT_TILES = allPlotTiles().length;
const CROP_LIST = Object.keys(CROPS) as CropType[];

export function tickRow(
  episodeId: string,
  policy: string,
  s: FarmState,
  st: TickStats,
  nActions: number,
): (string | number)[] {
  let tilled = 0;
  let planted = 0;
  let stage0 = 0;
  let stage1 = 0;
  let mature = 0;
  let watered = 0;
  let fertSum = 0;
  for (const t of s.tiles.values()) {
    fertSum += t.fertility;
    if (t.state === 'tilled') {
      tilled++;
      continue;
    }
    planted++;
    if (t.crop!.watered) watered++;
    if (t.crop!.stage === 0) stage0++;
    else if (t.crop!.stage === 1) stage1++;
    else mature++;
  }
  const nTiles = s.tiles.size;

  let seedsTotal = 0;
  let seedValue = 0;
  let stockUnits = 0;
  let stockValue = 0;
  let priceIndex = 0;
  for (const c of CROP_LIST) {
    seedsTotal += s.seedInv[c];
    seedValue += s.seedInv[c] * s.market.seedPrice[c];
    stockUnits += s.stock[c];
    stockValue += s.stock[c] * s.market.price[c];
    priceIndex += s.market.price[c] / CROPS[c].harvestValue;
  }
  const harvestedTotal = CROP_LIST.reduce((n, c) => n + s.harvested[c], 0);
  const meanEnergy = s.agents.reduce((n, a) => n + a.energy, 0) / s.agents.length;

  return [
    episodeId,
    policy,
    s.seed,
    s.climate,
    s.tick,
    s.weather,
    round2(s.gold),
    netWorth(s),
    seedsTotal,
    round2(seedValue),
    round2(stockUnits),
    round2(stockValue),
    tilled,
    planted,
    stage0,
    stage1,
    mature,
    watered,
    round2((tilled + planted) / N_PLOT_TILES),
    round2(nTiles ? fertSum / nTiles : 1),
    harvestedTotal,
    round2(st.harvestRevenue),
    round2(st.sellRevenue),
    round2(st.seedSpend),
    round2(st.capitalSpend),
    round2(st.upkeepPaid),
    round2(st.spoilage),
    s.capital.hand,
    s.capital.irrigation,
    s.capital.silo,
    round2(s.market.price.tomato),
    round2(s.market.price.carrot),
    round2(s.market.price.corn),
    round2(s.market.price.wheat),
    round2(priceIndex / CROP_LIST.length),
    nActions,
    st.nTill,
    st.nPlant,
    st.nWater,
    st.nHarvest,
    st.nBuy,
    st.nSell,
    st.nUpgrade,
    st.nInvalid,
    st.stormLosses,
    round2(meanEnergy),
    s.agents.length,
  ];
}

void UPGRADE_TYPES;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function toCsv(header: readonly string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) =>
    typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v);
  return [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n';
}
