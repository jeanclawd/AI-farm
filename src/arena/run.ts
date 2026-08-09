#!/usr/bin/env node
/**
 * Arena runner: play every policy on every seed, score them, write the episode
 * logs, print a leaderboard.
 *
 *   npm run arena                          # defaults: 120 ticks, seeds 0..9
 *   npm run arena -- --ticks 200 --seeds 0-19
 *   npm run arena -- --llm --seeds 0-1 --ticks 40   # costs API calls
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FarmState, Observation, advanceWeather, initState, netWorth, observe, step } from './core';
import { Policy, SCRIPTED_POLICIES } from './policies';
import { EPISODE_COLUMNS, TICK_COLUMNS, tickRow, toCsv } from './log';
import { CROPS, CropType } from '../config';

interface Options {
  ticks: number;
  seeds: number[];
  out: string;
  llm: boolean;
  verbose: boolean;
}

function parseArgs(argv: string[]): Options {
  const o: Options = { ticks: 120, seeds: range(0, 9), out: 'arena/data', llm: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ticks') o.ticks = Number(argv[++i]);
    else if (a === '--seeds') o.seeds = parseSeeds(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--llm') o.llm = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: arena [--ticks N] [--seeds 0-9|0,1,2] [--out DIR] [--llm] [--verbose]');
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
  finalGold: number;
  finalNetWorth: number;
  totalHarvested: number;
  totalInvalid: number;
  rows: (string | number)[][];
}

async function runEpisode(
  policy: Policy,
  seed: number,
  ticks: number,
): Promise<EpisodeResult> {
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

  const totalHarvested = (Object.keys(CROPS) as CropType[]).reduce(
    (n, c) => n + s.harvested[c],
    0,
  );
  return {
    episodeId,
    policy: policy.name,
    seed,
    finalGold: Math.round(s.gold * 100) / 100,
    finalNetWorth: netWorth(s),
    totalHarvested,
    totalInvalid,
    rows,
  };
}

function leaderboard(results: EpisodeResult[]): string {
  const byPolicy = new Map<string, EpisodeResult[]>();
  for (const r of results) {
    if (!byPolicy.has(r.policy)) byPolicy.set(r.policy, []);
    byPolicy.get(r.policy)!.push(r);
  }
  // Wins are per seed: highest net worth on that seed takes it.
  const wins = new Map<string, number>();
  const bySeed = new Map<number, EpisodeResult[]>();
  for (const r of results) {
    if (!bySeed.has(r.seed)) bySeed.set(r.seed, []);
    bySeed.get(r.seed)!.push(r);
  }
  for (const rs of bySeed.values()) {
    const best = rs.reduce((a, b) => (b.finalNetWorth > a.finalNetWorth ? b : a));
    wins.set(best.policy, (wins.get(best.policy) ?? 0) + 1);
  }

  const rows = [...byPolicy.entries()]
    .map(([name, rs]) => {
      const nw = rs.map((r) => r.finalNetWorth);
      const mean = nw.reduce((a, b) => a + b, 0) / nw.length;
      const sd = Math.sqrt(nw.reduce((a, b) => a + (b - mean) ** 2, 0) / nw.length);
      return {
        policy: name,
        meanNetWorth: mean,
        sd,
        min: Math.min(...nw),
        max: Math.max(...nw),
        meanGold: rs.reduce((a, b) => a + b.finalGold, 0) / rs.length,
        meanHarvest: rs.reduce((a, b) => a + b.totalHarvested, 0) / rs.length,
        invalid: rs.reduce((a, b) => a + b.totalInvalid, 0),
        wins: wins.get(name) ?? 0,
      };
    })
    .sort((a, b) => b.meanNetWorth - a.meanNetWorth);

  const head = ['#', 'policy', 'mean_net_worth', 'sd', 'min', 'max', 'mean_gold', 'harvests', 'wins', 'invalid'];
  const body = rows.map((r, i) => [
    String(i + 1),
    r.policy,
    r.meanNetWorth.toFixed(1),
    r.sd.toFixed(1),
    r.min.toFixed(0),
    r.max.toFixed(0),
    r.meanGold.toFixed(1),
    r.meanHarvest.toFixed(1),
    String(r.wins),
    String(r.invalid),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) =>
    cells.map((c, i) => (i <= 1 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...body.map(line)].join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const policies: Policy[] = Object.values(SCRIPTED_POLICIES).map((f) => f());
  if (opts.llm) {
    const { makeLlmPolicy } = await import('./llmPolicy');
    policies.push(await makeLlmPolicy({ verbose: opts.verbose }));
  }

  console.log(
    `arena: ${policies.length} policies x ${opts.seeds.length} seeds x ${opts.ticks} ticks`,
  );

  const results: EpisodeResult[] = [];
  for (const p of policies) {
    for (const seed of opts.seeds) {
      const r = await runEpisode(p, seed, opts.ticks);
      results.push(r);
      if (opts.verbose) {
        console.log(`  ${r.episodeId}: net worth ${r.finalNetWorth} (gold ${r.finalGold})`);
      }
    }
  }

  // Rank + winner flag, computed within each seed so the ML target is a fair
  // comparison across policies that faced identical weather.
  const bySeed = new Map<number, EpisodeResult[]>();
  for (const r of results) {
    if (!bySeed.has(r.seed)) bySeed.set(r.seed, []);
    bySeed.get(r.seed)!.push(r);
  }
  const episodeRows: (string | number)[][] = [];
  for (const rs of bySeed.values()) {
    const sorted = [...rs].sort((a, b) => b.finalNetWorth - a.finalNetWorth);
    sorted.forEach((r, i) => {
      episodeRows.push([
        r.episodeId,
        r.policy,
        r.seed,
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
  writeFileSync(
    join(opts.out, 'ticks.csv'),
    toCsv(TICK_COLUMNS, results.flatMap((r) => r.rows)),
  );
  writeFileSync(join(opts.out, 'episodes.csv'), toCsv(EPISODE_COLUMNS, episodeRows));

  console.log(`\n${leaderboard(results)}\n`);
  console.log(
    `wrote ${results.reduce((n, r) => n + r.rows.length, 0)} tick rows and ` +
      `${episodeRows.length} episode rows to ${opts.out}/`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
