#!/usr/bin/env node
/**
 * Arena runner: play every policy on every seed, score them, write the episode
 * logs, print a leaderboard, a pairwise win-rate matrix and a per-climate
 * breakdown.
 *
 *   npm run arena                          # defaults: 120 ticks, seeds 0..9
 *   npm run arena -- --ticks 200 --seeds 0-19
 *   npm run arena -- --llm --seeds 0-1 --ticks 40   # costs API calls
 *
 * The win-rate matrix is not decoration. A mean-net-worth leaderboard cannot
 * distinguish "one policy dominates" from "several policies win different
 * regimes", and the whole point of the v2 economy is to produce the second.
 * The matrix, the 3-cycle scan and the replicator dynamics that follow it are
 * the standard empirical-game-theoretic balance harness — see
 * `docs/DESIGN-RESEARCH.md` §7 for the sources.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Climate,
  FarmState,
  Observation,
  advanceWeather,
  initState,
  marketStep,
  netWorth,
  observe,
  step,
} from './core';
import { Policy, makeScriptedPolicies } from './policies';
import { EPISODE_COLUMNS, TICK_COLUMNS, tickRow, toCsv } from './log';
import { CROPS, CropType } from '../config';

interface Options {
  ticks: number;
  seeds: number[];
  out: string;
  llm: boolean;
  verbose: boolean;
  only: string[] | null;
  shared: boolean;
}

function parseArgs(argv: string[]): Options {
  const o: Options = {
    ticks: 120,
    seeds: range(0, 9),
    out: 'arena/data',
    llm: false,
    verbose: false,
    only: null,
    shared: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ticks') o.ticks = Number(argv[++i]);
    else if (a === '--seeds') o.seeds = parseSeeds(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--llm') o.llm = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--only') o.only = argv[++i].split(',');
    else if (a === '--shared') o.shared = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        'usage: arena [--ticks N] [--seeds 0-9|0,1,2] [--out DIR] [--only p1,p2] [--shared] [--llm] [--verbose]',
      );
      process.exit(0);
    }
  }
  return o;
}

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function parseSeeds(spec: string): number[] {
  if (spec.includes('-')) {
    const [a, b] = spec.split('-').map(Number);
    return range(a, b);
  }
  return spec.split(',').map(Number);
}

interface EpisodeResult {
  episodeId: string;
  policy: string;
  seed: number;
  climate: Climate;
  finalGold: number;
  finalNetWorth: number;
  totalHarvested: number;
  totalInvalid: number;
  rows: (string | number)[][];
}

async function runEpisode(policy: Policy, seed: number, ticks: number): Promise<EpisodeResult> {
  policy.reset?.(seed);
  const s: FarmState = initState(seed);
  const episodeId = `${policy.name}__s${seed}`;
  const rows: (string | number)[][] = [];
  let totalInvalid = 0;

  for (let t = 0; t < ticks; t++) {
    advanceWeather(s);
    const obs: Observation = observe(s);
    const actions = await policy.act(obs);
    const st = step(s, actions);
    totalInvalid += st.nInvalid;
    rows.push(tickRow(episodeId, policy.name, s, st, actions.length));
  }

  const totalHarvested = (Object.keys(CROPS) as CropType[]).reduce((n, c) => n + s.harvested[c], 0);
  return {
    episodeId,
    policy: policy.name,
    seed,
    climate: s.climate,
    finalGold: Math.round(s.gold * 100) / 100,
    finalNetWorth: netWorth(s),
    totalHarvested,
    totalInvalid,
    rows,
  };
}

/**
 * Shared-market tournament: every policy runs its own farm, on its own soil,
 * with its own labour — but all of them sell into **one** market.
 *
 * This is the mode where interaction exists. In solo episodes a policy can only
 * crash the price it charges itself, so the only route to intransitivity is
 * regime heterogeneity. Here, a policy that dumps its harvest the instant it
 * lands (greedy, plant-and-wait) depresses the price *everyone* receives, which
 * hurts a high-volume producer far more than a low-volume one that is waiting
 * for a spike. That is counter-positioning, and it is what produces genuine
 * rock-paper-scissors structure rather than a ladder.
 *
 * Weather and the market are shared; soil, labour, gold and luck are not.
 */
async function runTournament(
  policies: Policy[],
  seed: number,
  ticks: number,
): Promise<EpisodeResult[]> {
  const farms = policies.map(() => initState(seed));
  // One market object, aliased into every farm.
  const market = farms[0].market;
  market.depth = policies.length;
  for (const f of farms) f.market = market;
  policies.forEach((p) => p.reset?.(seed));

  const rowsPer = policies.map<(string | number)[][]>(() => []);
  const invalid = new Array(policies.length).fill(0);
  const ids = policies.map((p) => `${p.name}__s${seed}`);

  for (let t = 0; t < ticks; t++) {
    advanceWeather(farms[0]);
    for (const f of farms) f.weather = farms[0].weather;

    const stats = [];
    for (let i = 0; i < policies.length; i++) {
      const obs = observe(farms[i]);
      const actions = await policies[i].act(obs);
      // Market is held back until every farm has traded.
      stats.push({ st: step(farms[i], actions, false), n: actions.length });
    }
    marketStep(farms[0]);
    for (let i = 0; i < policies.length; i++) {
      invalid[i] += stats[i].st.nInvalid;
      rowsPer[i].push(tickRow(ids[i], policies[i].name, farms[i], stats[i].st, stats[i].n));
    }
  }

  return policies.map((p, i) => ({
    episodeId: ids[i],
    policy: p.name,
    seed,
    climate: farms[i].climate,
    finalGold: Math.round(farms[i].gold * 100) / 100,
    finalNetWorth: netWorth(farms[i]),
    totalHarvested: (Object.keys(CROPS) as CropType[]).reduce(
      (n, c) => n + farms[i].harvested[c],
      0,
    ),
    totalInvalid: invalid[i],
    rows: rowsPer[i],
  }));
}

// --- Reporting ---------------------------------------------------------------

function table(head: string[], body: string[][]): string {
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) =>
    cells.map((c, i) => (i <= 1 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...body.map(line)].join('\n');
}

function groupBySeed(results: EpisodeResult[]): Map<number, EpisodeResult[]> {
  const m = new Map<number, EpisodeResult[]>();
  for (const r of results) {
    if (!m.has(r.seed)) m.set(r.seed, []);
    m.get(r.seed)!.push(r);
  }
  return m;
}

function leaderboard(results: EpisodeResult[], names: string[]): string {
  const wins = new Map<string, number>();
  for (const rs of groupBySeed(results).values()) {
    const best = rs.reduce((a, b) => (b.finalNetWorth > a.finalNetWorth ? b : a));
    wins.set(best.policy, (wins.get(best.policy) ?? 0) + 1);
  }
  const nSeeds = groupBySeed(results).size;

  const rows = names
    .map((name) => {
      const rs = results.filter((r) => r.policy === name);
      const nw = rs.map((r) => r.finalNetWorth);
      const mean = nw.reduce((a, b) => a + b, 0) / nw.length;
      const sd = Math.sqrt(nw.reduce((a, b) => a + (b - mean) ** 2, 0) / nw.length);
      return {
        policy: name,
        meanNetWorth: mean,
        sd,
        min: Math.min(...nw),
        max: Math.max(...nw),
        meanHarvest: rs.reduce((a, b) => a + b.totalHarvested, 0) / rs.length,
        invalid: rs.reduce((a, b) => a + b.totalInvalid, 0),
        wins: wins.get(name) ?? 0,
      };
    })
    .sort((a, b) => b.meanNetWorth - a.meanNetWorth);

  return table(
    ['#', 'policy', 'mean_net_worth', 'sd', 'min', 'max', 'harvests', 'wins', 'win%', 'invalid'],
    rows.map((r, i) => [
      String(i + 1),
      r.policy,
      r.meanNetWorth.toFixed(1),
      r.sd.toFixed(1),
      r.min.toFixed(0),
      r.max.toFixed(0),
      r.meanHarvest.toFixed(1),
      String(r.wins),
      ((100 * r.wins) / nSeeds).toFixed(0) + '%',
      String(r.invalid),
    ]),
  );
}

/** `w[i][j]` = fraction of seeds on which policy i finished above policy j. */
function winRateMatrix(results: EpisodeResult[], names: string[]): number[][] {
  const n = names.length;
  const w = Array.from({ length: n }, () => new Array(n).fill(0));
  const counts = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const rs of groupBySeed(results).values()) {
    const byName = new Map(rs.map((r) => [r.policy, r.finalNetWorth]));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const a = byName.get(names[i]);
        const b = byName.get(names[j]);
        if (a === undefined || b === undefined) continue;
        counts[i][j]++;
        if (a > b) w[i][j]++;
        else if (a === b) w[i][j] += 0.5;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) w[i][j] = counts[i][j] ? w[i][j] / counts[i][j] : 0.5;
  }
  return w;
}

function renderMatrix(w: number[][], names: string[]): string {
  const short = names.map((n) => n.slice(0, 8));
  const head = ['vs', ...short, 'mean'];
  const body = w.map((row, i) => [
    names[i],
    ...row.map((v, j) => (i === j ? '—' : (100 * v).toFixed(0))),
    (
      (100 * row.filter((_, j) => j !== i).reduce((a, b) => a + b, 0)) /
      (names.length - 1)
    ).toFixed(0),
  ]);
  return table(head, body);
}

/**
 * Condorcet 3-cycles: A beats B beats C beats A on pairwise majorities. This is
 * the form intransitivity takes in a benchmark where policies do not share an
 * episode — different policies win different regions of seed space, and the
 * pairwise majority relation is therefore not guaranteed to be a total order.
 */
function findCycles(w: number[][], names: string[], threshold = 0.5): string[] {
  const n = names.length;
  const beats = (i: number, j: number) => w[i][j] > threshold;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        if (i === j || j === k || i === k) continue;
        if (i > j || i > k) continue; // canonical rotation, list each cycle once
        if (beats(i, j) && beats(j, k) && beats(k, i)) {
          out.push(
            `${names[i]} > ${names[j]} (${(100 * w[i][j]).toFixed(0)}%)  >  ` +
              `${names[k]} (${(100 * w[j][k]).toFixed(0)}%)  >  ` +
              `${names[i]} (${(100 * w[k][i]).toFixed(0)}%)`,
          );
        }
      }
    }
  }
  return out;
}

/**
 * Replicator dynamics on the antisymmetric payoff matrix M = 2W - 1. If the
 * population collapses onto one policy the game has a dominant strategy; if it
 * settles on a mixture, several policies are genuinely viable.
 */
function replicator(w: number[][], names: string[], steps = 20000, dt = 0.01): string {
  const n = names.length;
  const m = w.map((row, i) => row.map((v, j) => (i === j ? 0 : 2 * v - 1)));
  let x = new Array(n).fill(1 / n);
  for (let s = 0; s < steps; s++) {
    const mx = m.map((row) => row.reduce((a, v, j) => a + v * x[j], 0));
    const avg = mx.reduce((a, v, i) => a + v * x[i], 0);
    const next = x.map((xi, i) => Math.max(0, xi + dt * xi * (mx[i] - avg)));
    const tot = next.reduce((a, b) => a + b, 0);
    x = next.map((v) => v / tot);
  }
  return names
    .map((nm, i) => `${nm} ${(100 * x[i]).toFixed(1)}%`)
    .filter((_, i) => x[i] > 0.001)
    .join('   ');
}

function byClimate(results: EpisodeResult[], names: string[]): string {
  const climates = [...new Set(results.map((r) => r.climate))].sort();
  const bySeed = groupBySeed(results);
  const wins = new Map<string, Map<string, number>>();
  const seedCount = new Map<string, number>();
  for (const rs of bySeed.values()) {
    const cl = rs[0].climate;
    seedCount.set(cl, (seedCount.get(cl) ?? 0) + 1);
    const best = rs.reduce((a, b) => (b.finalNetWorth > a.finalNetWorth ? b : a));
    if (!wins.has(cl)) wins.set(cl, new Map());
    const m = wins.get(cl)!;
    m.set(best.policy, (m.get(best.policy) ?? 0) + 1);
  }
  const head = ['climate', 'seeds', ...names.map((n) => n.slice(0, 8))];
  const body = climates.map((cl) => [
    cl,
    String(seedCount.get(cl) ?? 0),
    ...names.map((n) => String(wins.get(cl)?.get(n) ?? 0)),
  ]);
  return table(head, body);
}

/**
 * Pairwise win rates restricted to one climate at a time.
 *
 * This is where context-dependence becomes checkable rather than anecdotal: if
 * A beats B in `stormy` and B beats A in `fair`, the pair has no regime-free
 * ordering, and a cycle assembled from different regimes is a genuine
 * non-transitivity of the *design*, not sampling noise on one matrix.
 */
function perClimateReport(results: EpisodeResult[], names: string[]): string {
  const climates = [...new Set(results.map((r) => r.climate))].sort();
  const out: string[] = [];
  const reversals: string[] = [];
  const mats = new Map<Climate, number[][]>();

  for (const cl of climates) {
    const sub = results.filter((r) => r.climate === cl);
    const nSeeds = new Set(sub.map((r) => r.seed)).size;
    const w = winRateMatrix(sub, names);
    mats.set(cl, w);
    out.push(`\n--- climate: ${cl}  (${nSeeds} seeds) ---\n`);
    out.push(renderMatrix(w, names));
    const cyc = findCycles(w, names);
    if (cyc.length) {
      out.push(`  3-cycles within ${cl}: ${cyc.length}`);
      for (const c of cyc.slice(0, 6)) out.push(`    ${c}`);
    }
  }

  // Pairs whose ordering flips between regimes.
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const hi: string[] = [];
      const lo: string[] = [];
      for (const cl of climates) {
        const v = mats.get(cl)![i][j];
        if (v > 0.55) hi.push(`${cl} ${(100 * v).toFixed(0)}%`);
        if (v < 0.45) lo.push(`${cl} ${(100 * v).toFixed(0)}%`);
      }
      if (hi.length && lo.length) {
        reversals.push(
          `${names[i]} beats ${names[j]} in [${hi.join(', ')}] but loses in [${lo.join(', ')}]`,
        );
      }
    }
  }
  out.push(`\nregime reversals (pairs with no climate-free ordering): ${reversals.length}`);
  for (const r of reversals) out.push(`  ${r}`);
  return out.join('\n');
}

// --- Main --------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  let policies: Policy[] = makeScriptedPolicies(opts.ticks);
  if (opts.only) policies = policies.filter((p) => opts.only!.includes(p.name));
  if (opts.llm) {
    const { makeLlmPolicy } = await import('./llmPolicy');
    policies.push(await makeLlmPolicy({ verbose: opts.verbose }));
  }
  const names = policies.map((p) => p.name);

  console.log(`arena: ${policies.length} policies x ${opts.seeds.length} seeds x ${opts.ticks} ticks`);

  const results: EpisodeResult[] = [];
  if (opts.shared) {
    console.log('mode: shared market — every policy trades into one order book');
    for (const seed of opts.seeds) {
      const rs = await runTournament(policies, seed, opts.ticks);
      results.push(...rs);
      if (opts.verbose) {
        for (const r of rs) console.log(`  ${r.episodeId} [${r.climate}]: ${r.finalNetWorth}`);
      }
    }
  } else {
    for (const p of policies) {
      for (const seed of opts.seeds) {
        const r = await runEpisode(p, seed, opts.ticks);
        results.push(r);
        if (opts.verbose) {
          console.log(`  ${r.episodeId} [${r.climate}]: net worth ${r.finalNetWorth}`);
        }
      }
    }
  }

  // Rank + winner flag, computed within each seed so the ML target is a fair
  // comparison across policies that faced identical weather and market.
  const episodeRows: (string | number)[][] = [];
  for (const rs of groupBySeed(results).values()) {
    const sorted = [...rs].sort((a, b) => b.finalNetWorth - a.finalNetWorth);
    sorted.forEach((r, i) => {
      episodeRows.push([
        r.episodeId,
        r.policy,
        r.seed,
        r.climate,
        opts.ticks,
        r.finalGold,
        r.finalNetWorth,
        r.totalHarvested,
        r.totalInvalid,
        i + 1,
        i === 0 ? 1 : 0,
      ]);
    });
  }

  mkdirSync(opts.out, { recursive: true });
  writeFileSync(join(opts.out, 'ticks.csv'), toCsv(TICK_COLUMNS, results.flatMap((r) => r.rows)));
  writeFileSync(join(opts.out, 'episodes.csv'), toCsv(EPISODE_COLUMNS, episodeRows));

  console.log(`\n${leaderboard(results, names)}\n`);

  const w = winRateMatrix(results, names);
  console.log('pairwise win rate (%) — row policy finished above column policy\n');
  console.log(renderMatrix(w, names));

  const cycles = findCycles(w, names);
  console.log(`\nCondorcet 3-cycles at the 50% threshold: ${cycles.length}`);
  for (const c of cycles.slice(0, 12)) console.log(`  ${c}`);

  console.log(`\nreplicator dynamics fixed point:\n  ${replicator(w, names)}`);

  console.log('\nwins by climate regime\n');
  console.log(byClimate(results, names));
  console.log(perClimateReport(results, names));

  console.log(
    `\nwrote ${results.reduce((n, r) => n + r.rows.length, 0)} tick rows and ` +
      `${episodeRows.length} episode rows to ${opts.out}/`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
