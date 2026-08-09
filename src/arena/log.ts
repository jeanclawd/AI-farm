/**
 * Episode logging.
 *
 * Schema is designed to be a tabular ML dataset first and a debug log second:
 * one row per (episode, tick) in ticks.csv, one row per episode in
 * episodes.csv, joinable on `episode_id`. Every column is numeric or a small
 * categorical — no nested JSON, no free text.
 */
import { CROPS, CropType } from '../config';
import { FarmState, TickStats, netWorth, allPlotTiles } from './core';

export const TICK_COLUMNS = [
  'episode_id',
  'policy',
  'seed',
  'tick',
  'weather',
  'gold',
  'net_worth',
  'seeds_total',
  'seed_value',
  'tilled_tiles',
  'planted_tiles',
  'seed_stage_crops',
  'sprout_stage_crops',
  'mature_crops',
  'watered_crops',
  'plot_utilization',
  'harvested_total',
  'harvest_revenue_tick',
  'seed_spend_tick',
  'n_actions',
  'n_till',
  'n_plant',
  'n_water',
  'n_harvest',
  'n_buy',
  'n_invalid',
  'storm_losses_tick',
  'mean_agent_energy',
] as const;

export const EPISODE_COLUMNS = [
  'episode_id',
  'policy',
  'seed',
  'n_ticks',
  'final_gold',
  'final_net_worth',
  'total_harvested',
  'total_invalid',
  'rank_in_seed',
  'winner',
] as const;

const N_PLOT_TILES = allPlotTiles().length;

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
  for (const t of s.tiles.values()) {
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
  let seedsTotal = 0;
  let seedValue = 0;
  for (const c of Object.keys(CROPS) as CropType[]) {
    seedsTotal += s.seedInv[c];
    seedValue += s.seedInv[c] * CROPS[c].seedCost;
  }
  const harvestedTotal = (Object.keys(CROPS) as CropType[]).reduce(
    (n, c) => n + s.harvested[c],
    0,
  );
  const meanEnergy = s.agents.reduce((n, a) => n + a.energy, 0) / s.agents.length;

  return [
    episodeId,
    policy,
    s.seed,
    s.tick,
    s.weather,
    round2(s.gold),
    netWorth(s),
    seedsTotal,
    seedValue,
    tilled,
    planted,
    stage0,
    stage1,
    mature,
    watered,
    round2((tilled + planted) / N_PLOT_TILES),
    harvestedTotal,
    st.harvestRevenue,
    st.seedSpend,
    nActions,
    st.nTill,
    st.nPlant,
    st.nWater,
    st.nHarvest,
    st.nBuy,
    st.nInvalid,
    st.stormLosses,
    round2(meanEnergy),
  ];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function toCsv(header: readonly string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) =>
    typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v);
  return [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n';
}
