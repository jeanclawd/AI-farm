import Phaser from 'phaser';
import { GAME_WIDTH, GAME_HEIGHT, CROPS, CropType } from '../config';
import { WorldScene } from './WorldScene';
import { FONT_KEY, fontText } from '../render/font';
import { ICON_KEY, ICON, PANEL_KEY, PANEL_DARK_KEY, PANEL_EDGE } from '../render/ui';
import { P, CROP_RAMPS } from '../render/palette';
import type { WeatherKind } from '../render/atmosphere';

const TOOL_ICON: Record<string, number> = {
  till: ICON.HOE, plant: ICON.SEED, water: ICON.DROP, harvest: ICON.SICKLE,
};
const WEATHER_ICON: Record<WeatherKind, number> = {
  sunny: ICON.SUN, rain: ICON.RAIN, storm: ICON.BOLT, drought: ICON.CLOUD,
};

/**
 * UIScene: HUD overlay running in parallel with WorldScene.
 *
 * Everything sits in carved-wood panels using the game's own bitmap font, so
 * the interface reads as part of the world rather than as an overlay someone
 * forgot to remove. Icons carry meaning wherever a word isn't needed.
 */
export class UIScene extends Phaser.Scene {
  private goldText!: Phaser.GameObjects.BitmapText;
  private dayText!: Phaser.GameObjects.BitmapText;
  private clockHand!: Phaser.GameObjects.Rectangle;
  private clockIcon!: Phaser.GameObjects.Image;
  private weatherIcon!: Phaser.GameObjects.Image;
  private weatherText!: Phaser.GameObjects.BitmapText;
  private toolIcon!: Phaser.GameObjects.Image;
  private toolText!: Phaser.GameObjects.BitmapText;
  private cropChip!: Phaser.GameObjects.Rectangle;
  private cropText!: Phaser.GameObjects.BitmapText;
  private seedCounts: Phaser.GameObjects.BitmapText[] = [];
  private harvestText!: Phaser.GameObjects.BitmapText;
  private aiLogText!: Phaser.GameObjects.BitmapText;
  private aiLogLines: string[] = [];
  private goldShown = 100;

  constructor() {
    super({ key: 'UIScene' });
  }

  private panel(x: number, y: number, w: number, h: number, dark = false) {
    return this.add.nineslice(
      x, y, dark ? PANEL_DARK_KEY : PANEL_KEY, undefined, w, h,
      PANEL_EDGE, PANEL_EDGE, PANEL_EDGE, PANEL_EDGE,
    ).setOrigin(0);
  }

  private text(x: number, y: number, s: string, tint: number = P.ink2) {
    return this.add.bitmapText(x, y, FONT_KEY, fontText(s)).setTint(tint);
  }

  create() {
    // --- top-left: day + time-of-day dial ---------------------------------
    this.panel(3, 3, 96, 20);
    this.clockIcon = this.add.image(13, 13, ICON_KEY, ICON.SUN).setOrigin(0.5);
    this.clockHand = this.add.rectangle(13, 13, 1, 5, P.ink).setOrigin(0.5, 1);
    this.dayText = this.text(23, 9, 'DAY 1', P.parch3);

    // --- gold -------------------------------------------------------------
    this.panel(102, 3, 74, 20);
    this.add.image(113, 13, ICON_KEY, ICON.COIN).setOrigin(0.5);
    this.goldText = this.text(123, 9, '100', P.gold4);

    // --- weather ----------------------------------------------------------
    this.panel(179, 3, 92, 20);
    this.weatherIcon = this.add.image(190, 13, ICON_KEY, ICON.SUN).setOrigin(0.5);
    this.weatherText = this.text(200, 9, 'CLEAR', P.parch3);

    // --- tool + crop ------------------------------------------------------
    this.panel(274, 3, 100, 20);
    this.toolIcon = this.add.image(285, 13, ICON_KEY, ICON.HOE).setOrigin(0.5);
    this.toolText = this.text(295, 9, 'TILL', P.parch3);

    this.panel(377, 3, 100, 20);
    this.cropChip = this.add.rectangle(388, 13, 7, 7, CROP_RAMPS.tomato[2]).setOrigin(0.5);
    this.add.rectangle(388, 13, 9, 9, P.ink).setOrigin(0.5).setDepth(-1);
    this.cropText = this.text(397, 9, 'TOMATO', P.parch3);

    // --- bottom: seed rack + basket --------------------------------------
    const rackY = GAME_HEIGHT - 34;
    this.panel(3, rackY, 214, 31);
    this.text(10, rackY + 6, 'SEED RACK', P.parch0);
    const order: CropType[] = ['tomato', 'carrot', 'corn', 'wheat'];
    order.forEach((c, i) => {
      const x = 12 + i * 50;
      const y = rackY + 14;
      this.add.image(x + 5, y + 5, ICON_KEY, ICON.SEED).setOrigin(0.5);
      // A colour swatch under each packet ties it to the crop it grows.
      this.add.rectangle(x + 5, y + 11, 9, 2, CROP_RAMPS[c][1]).setOrigin(0.5);
      this.text(x + 13, y + 1, CROPS[c].name.slice(0, 3), P.parch0);
      this.seedCounts.push(this.text(x + 13, y + 8, '0', P.parch3));
    });

    this.panel(221, rackY, 156, 31);
    this.add.image(232, rackY + 11, ICON_KEY, ICON.BASKET).setOrigin(0.5);
    this.text(242, rackY + 7, 'HARVEST', P.parch0);
    this.harvestText = this.text(229, rackY + 19, 'NONE', P.parch3);

    // --- controls ---------------------------------------------------------
    this.panel(381, rackY, 96, 31, true);
    this.text(388, rackY + 7, '1234 TOOLS', P.parch1);
    this.text(388, rackY + 17, 'QWER CROPS', P.parch1);

    // --- AI activity log --------------------------------------------------
    const logX = GAME_WIDTH - 142, logY = 27;
    this.panel(logX, logY, 139, 60, true);
    this.add.image(logX + 11, logY + 11, ICON_KEY, ICON.SPROUT).setOrigin(0.5);
    this.text(logX + 21, logY + 7, 'FARMHAND AI', P.leaf3);
    this.aiLogText = this.add.bitmapText(logX + 8, logY + 20, FONT_KEY, '').setTint(P.parch2);

    // --- events -----------------------------------------------------------
    const worldScene = this.scene.get('WorldScene') as WorldScene;
    worldScene.events.on('tool-changed', (tool: string) => {
      this.toolText.setText(fontText(tool));
      this.toolIcon.setFrame(TOOL_ICON[tool] ?? ICON.HOE);
      this.pop(this.toolIcon);
    });
    worldScene.events.on('crop-changed', (crop: CropType) => {
      this.cropText.setText(fontText(CROPS[crop].name));
      this.cropChip.fillColor = CROP_RAMPS[crop][2];
      this.pop(this.cropChip);
    });
    worldScene.events.on('day-tick', (day: number) => {
      this.dayText.setText(fontText(`DAY ${day}`));
      this.pop(this.dayText);
    });
    worldScene.events.on('weather-changed', (w: WeatherKind) => {
      this.weatherIcon.setFrame(WEATHER_ICON[w] ?? ICON.SUN);
      this.weatherText.setText(fontText(
        w === 'sunny' ? 'CLEAR' : w === 'drought' ? 'DRY SPELL' : w === 'rain' ? 'RAIN' : 'STORM',
      ));
      this.pop(this.weatherIcon);
    });

    const aiScene = this.scene.get('AIManagerScene');
    aiScene.events.on('ai-action', (msg: string) => this.addAILog(msg));

    // WorldScene picks its opening weather before this scene exists, so pull
    // the current value once rather than waiting for the next change event.
    this.time.delayedCall(0, () => {
      const w = worldScene.atmosphere?.weather;
      if (w) worldScene.events.emit('weather-changed', w);
    });
  }

  private pop(o: Phaser.GameObjects.GameObject & { setScale?: (x: number, y?: number) => unknown }) {
    this.tweens.add({ targets: o, scaleX: 1.25, scaleY: 1.25, duration: 90, yoyo: true, ease: 'Quad.easeOut' });
  }

  addAILog(msg: string) {
    // Clip rather than wrap: a ragged second line breaks the panel's rhythm and
    // the tail of "harvest carrot" carries no information anyway.
    this.aiLogLines.push(fontText(`> ${msg}`).slice(0, 21));
    if (this.aiLogLines.length > 4) this.aiLogLines.shift();
    this.aiLogText.setText(this.aiLogLines.join('\n'));
  }

  update() {
    const worldScene = this.scene.get('WorldScene') as WorldScene;
    if (!worldScene || !worldScene.scene.isActive()) return;

    // Gold counts up rather than snapping — a harvest should feel earned.
    if (this.goldShown !== worldScene.gold) {
      const diff = worldScene.gold - this.goldShown;
      this.goldShown += Math.sign(diff) * Math.max(1, Math.ceil(Math.abs(diff) / 8));
      if (Math.sign(worldScene.gold - this.goldShown) !== Math.sign(diff)) this.goldShown = worldScene.gold;
      this.goldText.setText(fontText(String(this.goldShown)));
    }

    const order: CropType[] = ['tomato', 'carrot', 'corn', 'wheat'];
    order.forEach((c, i) => {
      const v = String(worldScene.seeds[c]);
      if (this.seedCounts[i].text !== v) this.seedCounts[i].setText(v);
    });

    const harvestStr = Object.entries(worldScene.harvested)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${CROPS[k as CropType].name.slice(0, 3)} ${v}`)
      .join('  ');
    const next = fontText(harvestStr || 'NONE');
    if (this.harvestText.text !== next) this.harvestText.setText(next);

    // Sun/moon dial mirrors the world's actual lighting phase.
    const atmos = worldScene.atmosphere;
    if (atmos) {
      const t = atmos.timeOfDay;
      this.clockHand.setRotation(t * Math.PI * 2);
      const night = atmos.isNight;
      this.clockIcon.setFrame(night ? ICON.MOON : ICON.SUN);
    }
  }
}
