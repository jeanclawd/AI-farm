import Phaser from 'phaser';
import { GAME_WIDTH, GAME_HEIGHT, AGENT_DEFS } from '../config';
import { generateTerrain } from '../render/terrain';
import { generateProps, generateCrops, generateAgents, generateFx, generateBarn } from '../render/sprites';
import { generateVignette } from '../render/atmosphere';
import { generateUi } from '../render/ui';
import { generateFont } from '../render/font';

/**
 * BootScene: bakes every texture the game uses.
 *
 * Nothing is loaded from disk — the whole look is drawn procedurally into
 * canvas textures here, once, at ~10ms. That keeps the repo asset-free (and
 * therefore licence-free) and means the palette in `render/palette.ts` is the
 * single source of truth for how the game looks.
 */
export class BootScene extends Phaser.Scene {
  constructor() {
    super({ key: 'BootScene' });
  }

  create() {
    const t0 = performance.now();

    generateFont(this);
    generateTerrain(this);
    generateProps(this);
    generateBarn(this);
    generateCrops(this);
    generateAgents(this, AGENT_DEFS.map(d => d.id));
    generateFx(this);
    generateVignette(this, GAME_WIDTH, GAME_HEIGHT);
    generateUi(this);

    // eslint-disable-next-line no-console
    console.info(`[boot] baked ${Object.keys(this.textures.list).length} textures in ${(performance.now() - t0).toFixed(1)}ms`);

    this.scene.start('WorldScene');
    this.scene.launch('UIScene');
    this.scene.launch('AIManagerScene');
  }
}
