/**
 * LLM policy — an actual Claude agent playing the farm economy.
 *
 * OFF BY DEFAULT. It costs one API call per tick, so `npm run arena` never
 * touches it unless you pass `--llm`. Everything it emits goes through the same
 * `validateAction` firewall as the scripted policies; malformed output is
 * counted as an invalid action rather than crashing the episode.
 *
 * Requires ANTHROPIC_API_KEY (or an `ant auth login` profile) and the optional
 * `@anthropic-ai/sdk` dependency.
 */
import { CROPS } from '../config';
import { ArenaAction, Observation, validateAction } from './core';
import { Policy } from './policies';

const MODEL = 'claude-opus-5';

const SYSTEM = `You are an agent running a small retro farm economy in a benchmark arena.

Goal: maximize NET WORTH (gold + seed inventory value + standing crop value) after the
final tick. You act once per tick.

Rules that actually bind you:
- Actions cost agent energy. Your energy budget per tick is in the observation; actions
  beyond it silently fail and count against you as invalid actions.
- Tiles must be tilled before planting, and planting consumes a seed from inventory.
  Seeds are bought with gold (BUY_SEEDS), at most one market order per tick.
- Crops go stage 0 -> 1 -> 2. Only stage 2 is harvestable. Watering doubles growth speed
  for one tick. Harvesting leaves the tile tilled.
- Weather: rain waters every crop for free (do not spend actions watering); drought stops
  unwatered crops from growing at all; storm can destroy immature crops.

Crop economics (seedCost / harvestValue / growthTicks):
${Object.entries(CROPS)
  .map(([k, v]) => `- ${k}: ${v.seedCost}g / ${v.harvestValue}g / ${v.growthTicks}`)
  .join('\n')}

Respond with JSON only, matching the schema. Keep the action list within the energy budget.`;

const SCHEMA = {
  type: 'object',
  properties: {
    reasoning: { type: 'string', description: 'One short sentence on the plan this tick.' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['TILL_SOIL', 'PLANT_CROP', 'WATER_CROP', 'HARVEST_CROP', 'BUY_SEEDS', 'IDLE'],
          },
          x: { type: 'integer' },
          y: { type: 'integer' },
          cropType: { type: 'string', enum: Object.keys(CROPS) },
          qty: { type: 'integer' },
        },
        required: ['type'],
        additionalProperties: false,
      },
    },
  },
  required: ['reasoning', 'actions'],
  additionalProperties: false,
} as const;

/** Trim the observation to what matters — full tile lists blow up the prompt. */
function compact(obs: Observation) {
  return {
    tick: obs.tick,
    gold: obs.gold,
    weather: obs.weather,
    netWorth: obs.netWorth,
    seedInv: obs.seedInv,
    energyBudget: obs.energyBudget,
    tilled: obs.tiles.filter((t) => t.state === 'tilled').map((t) => [t.x, t.y]),
    crops: obs.tiles
      .filter((t) => t.state === 'crop')
      .map((t) => [t.x, t.y, t.cropType, t.stage, t.watered ? 1 : 0, t.ticksRemaining]),
    emptyTiles: obs.emptyTiles.slice(0, 40).map((t) => [t.x, t.y]),
  };
}

export interface LlmPolicyOptions {
  model?: string;
  /** Reuse one client across episodes. */
  verbose?: boolean;
}

export async function makeLlmPolicy(opts: LlmPolicyOptions = {}): Promise<Policy> {
  let Anthropic: any;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error(
      '--llm requires the optional dependency @anthropic-ai/sdk. Run: npm install @anthropic-ai/sdk',
    );
  }
  const client = new Anthropic(); // resolves ANTHROPIC_API_KEY or an `ant auth login` profile

  return {
    name: 'llm',
    async act(obs: Observation): Promise<ArenaAction[]> {
      try {
        const response = await client.messages.create({
          model: opts.model ?? MODEL,
          max_tokens: 2000,
          system: SYSTEM,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
          messages: [{ role: 'user', content: JSON.stringify(compact(obs)) }],
        });
        if (response.stop_reason === 'refusal') return [];
        const text = response.content.find((b: any) => b.type === 'text')?.text ?? '{}';
        const parsed = JSON.parse(text);
        if (opts.verbose) console.log(`    [llm t${obs.tick}] ${parsed.reasoning}`);
        const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
        // Invalid actions are left in place on purpose: step() counts them, so
        // "how often does the model emit garbage" becomes a logged feature.
        return actions.filter((a: unknown) => a && typeof a === 'object') as ArenaAction[];
      } catch (err) {
        console.error(`    [llm] call failed at tick ${obs.tick}: ${(err as Error).message}`);
        return [];
      }
    },
  };
}

export { validateAction };
