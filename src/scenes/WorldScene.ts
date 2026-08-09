import Phaser from 'phaser';
import {
  TILE_SIZE, MAP_COLS, MAP_ROWS, TILE, CROPS, CropType,
  AGENT_DEFS, GROWTH_TICK_MS, GAME_WIDTH, GAME_HEIGHT,
} from '../config';
import { TILESET_KEY, VT, maskOf, grassVariant } from '../render/terrain';
import { hash2 } from '../render/gfx';
import {
  PROP_KEY, PROP, CROP_KEY, cropFrame, registerAgentAnims,
} from '../render/sprites';
import { Atmosphere, WeatherKind } from '../render/atmosphere';
import { CROP_RAMPS } from '../render/palette';
import { FONT_KEY, fontText } from '../render/font';

/** Per-tile crop data stored via Phaser Data Manager pattern */
interface CropData {
  type: CropType;
  stage: number;       // 0=seed, 1=sprout, 2=mature
  watered: boolean;
  ticksRemaining: number;
}

/** Agent game object with data-manager state */
interface FarmAgent extends Phaser.GameObjects.Sprite {
  agentId: string;
  agentName: string;
  shadow: Phaser.GameObjects.Image;
}

/** Depth bands. Anything that moves is y-sorted inside its band. */
const D = {
  GROUND: 0, SOIL: 1, SHADOW: 2, CROP: 3, FENCE: 4, ACTOR: 6,
  BUBBLE: 40, CURSOR: 55, ATMOS: 60,
  // Lights must sit *above* the ambient multiply quad, otherwise the night
  // tint darkens the very thing that is supposed to be emitting light.
  LIGHT: 60.5,
} as const;

const SOIL_TILES: number[] = [TILE.TILLED_SOIL, TILE.PLANTED_SEED, TILE.SPROUT, TILE.MATURE_PLANT];

export class WorldScene extends Phaser.Scene {
  // Logical layers — indices are the game's source of truth and are consumed by
  // serializeState()/AIManagerScene. They are never rendered; the *_vis layers
  // below draw the same information with autotiling and palette discipline.
  private groundLayer!: Phaser.Tilemaps.TilemapLayer;
  private cropsLayer!: Phaser.Tilemaps.TilemapLayer;
  private objectsLayer!: Phaser.Tilemaps.TilemapLayer;

  private groundVis!: Phaser.Tilemaps.TilemapLayer;
  private soilVis!: Phaser.Tilemaps.TilemapLayer;
  private fenceVis!: Phaser.Tilemaps.TilemapLayer;

  private map!: Phaser.Tilemaps.Tilemap;
  private agents: FarmAgent[] = [];
  private cursor!: Phaser.GameObjects.Image;
  private hover!: Phaser.GameObjects.Image;
  private cropDataMap: Map<string, CropData> = new Map();
  private selectedTool: 'till' | 'plant' | 'water' | 'harvest' = 'till';
  private selectedCrop: CropType = 'tomato';
  private nameLabels: Phaser.GameObjects.BitmapText[] = [];

  private cropSprites: Map<string, Phaser.GameObjects.Sprite> = new Map();
  private cropList: Phaser.GameObjects.Sprite[] = [];
  private propShadows: Phaser.GameObjects.Image[] = [];
  private propSprites: Phaser.GameObjects.Image[] = [];

  private atmos!: Atmosphere;
  private burst!: Phaser.GameObjects.Particles.ParticleEmitter;
  private leafBurst!: Phaser.GameObjects.Particles.ParticleEmitter;
  private splash!: Phaser.GameObjects.Particles.ParticleEmitter;

  private wind = 0;
  private lamps: Phaser.GameObjects.Image[] = [];
  private fireflies!: Phaser.GameObjects.Particles.ParticleEmitter;
  private nightness = 0;

  // Resources exposed for UIScene and AIManagerScene
  public gold = 100;
  public seeds: Record<CropType, number> = { tomato: 10, carrot: 8, corn: 5, wheat: 12 };
  public harvested: Record<CropType, number> = { tomato: 0, carrot: 0, corn: 0, wheat: 0 };
  public dayCount = 1;

  constructor() {
    super({ key: 'WorldScene' });
  }

  create() {
    this.buildTilemap();
    this.buildProps();
    this.buildFx();
    this.spawnAgents();
    this.setupInput();
    this.startGrowthTimer();

    this.atmos = new Atmosphere(this, GAME_WIDTH, GAME_HEIGHT, D.ATMOS);
    this.atmos.onNightness = (n) => {
      if (Math.abs(n - this.nightness) < 0.01) return;
      this.nightness = n;
      for (const l of this.lamps) { l.setAlpha(n * 0.55); l.setVisible(n > 0.02); }
      if (n > 0.45 && !this.fireflies.emitting) this.fireflies.start();
      else if (n <= 0.45 && this.fireflies.emitting) this.fireflies.stop();
    };
    this.rollWeather();
    this.seedStartingField();
    this.applyUrlOverrides();

    this.events.emit('world-ready');
  }

  /** Read-only handle for the HUD. */
  public get atmosphere() { return this.atmos; }

  /**
   * `?time=0.82&weather=storm&daylen=20` — pin the sky for screenshots and for
   * eyeballing a specific hour without waiting for the cycle to come round.
   */
  private applyUrlOverrides() {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    const t = q.get('time');
    if (t !== null && !Number.isNaN(Number(t))) this.atmos.phase = Number(t) % 1;
    const len = q.get('daylen');
    if (len !== null && Number(len) > 0) this.atmos.dayLength = Number(len);
    const w = q.get('weather');
    if (w && ['sunny', 'rain', 'drought', 'storm'].includes(w)) {
      this.atmos.setWeather(w as WeatherKind);
      this.weatherLocked = true;
    }
    this.events.emit('weather-changed', this.atmos.weather);
  }

  private weatherLocked = false;

  // --- Tilemap ---

  private buildTilemap() {
    const groundData = this.generateGroundLayer();
    const cropsData = this.emptyLayer();
    const objectsData = this.generateObjectsLayer();

    this.map = this.make.tilemap({ data: groundData, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    const tileset = this.map.addTilesetImage('farm-tiles', TILESET_KEY, TILE_SIZE, TILE_SIZE)!;
    this.groundLayer = this.map.createLayer(0, tileset, 0, 0)!;
    this.groundLayer.setVisible(false);

    const cropsMap = this.make.tilemap({ data: cropsData, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    this.cropsLayer = cropsMap.createLayer(0, cropsMap.addTilesetImage('farm-tiles', TILESET_KEY, TILE_SIZE, TILE_SIZE)!, 0, 0)!;
    this.cropsLayer.setVisible(false);

    const objMap = this.make.tilemap({ data: objectsData, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    this.objectsLayer = objMap.createLayer(0, objMap.addTilesetImage('farm-tiles', TILESET_KEY, TILE_SIZE, TILE_SIZE)!, 0, 0)!;
    this.objectsLayer.setVisible(false);

    // --- visual layers -----------------------------------------------------
    const blank = this.emptyLayer();

    const gMap = this.make.tilemap({ data: blank.map(r => r.slice()), tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    this.groundVis = gMap.createLayer(0, gMap.addTilesetImage('vis', TILESET_KEY, TILE_SIZE, TILE_SIZE)!, 0, 0)!;
    this.groundVis.setDepth(D.GROUND);

    const sMap = this.make.tilemap({ data: blank.map(r => r.slice()), tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    this.soilVis = sMap.createLayer(0, sMap.addTilesetImage('vis', TILESET_KEY, TILE_SIZE, TILE_SIZE)!, 0, 0)!;
    this.soilVis.setDepth(D.SOIL);

    const fMap = this.make.tilemap({ data: blank.map(r => r.slice()), tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    this.fenceVis = fMap.createLayer(0, fMap.addTilesetImage('vis', TILESET_KEY, TILE_SIZE, TILE_SIZE)!, 0, 0)!;
    this.fenceVis.setDepth(D.FENCE);

    this.paintGround();
    this.paintFences();

    this.hover = this.add.image(0, 0, 'tile-hl').setOrigin(0).setDepth(D.SOIL + 0.5).setVisible(false);
    this.cursor = this.add.image(0, 0, 'cursor').setOrigin(0).setDepth(D.CURSOR).setAlpha(0.9);
    this.tweens.add({ targets: this.cursor, alpha: 0.45, duration: 700, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  /** Paint the static terrain once, autotiling paths and water. */
  private paintGround() {
    const isPath = (x: number, y: number) => this.groundLayer.getTileAt(x, y)?.index === TILE.DIRT_PATH;
    const isWater = (x: number, y: number) => this.groundLayer.getTileAt(x, y)?.index === TILE.WATER;

    for (let y = 0; y < MAP_ROWS; y++) {
      for (let x = 0; x < MAP_COLS; x++) {
        const idx = this.groundLayer.getTileAt(x, y)?.index ?? TILE.GRASS;
        let vis: number;
        if (idx === TILE.WATER) vis = VT.WATER + maskOf(x, y, isWater);
        else if (idx === TILE.DIRT_PATH) vis = VT.PATH + maskOf(x, y, isPath);
        else if (idx === TILE.FLOWER) vis = VT.GRASS + 4 + ((x * 3 + y * 5) & 3);
        else vis = VT.GRASS + grassVariant(x, y);
        this.groundVis.putTileAt(vis, x, y);
      }
    }
  }

  private paintFences() {
    const isFence = (x: number, y: number) => {
      const i = this.objectsLayer.getTileAt(x, y)?.index;
      return i === TILE.FENCE_POST || i === TILE.FENCE_RAIL;
    };
    for (let y = 0; y < MAP_ROWS; y++) {
      for (let x = 0; x < MAP_COLS; x++) {
        if (isFence(x, y)) this.fenceVis.putTileAt(VT.FENCE + maskOf(x, y, isFence), x, y);
      }
    }
  }

  /** Repaint one soil cell and its neighbours (the mask depends on them). */
  private refreshSoil(tx: number, ty: number) {
    const isSoil = (x: number, y: number) => {
      const i = this.cropsLayer.getTileAt(x, y)?.index;
      return i !== undefined && SOIL_TILES.includes(i);
    };
    for (const [dx, dy] of [[0, 0], [0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      const x = tx + dx, y = ty + dy;
      if (x < 0 || y < 0 || x >= MAP_COLS || y >= MAP_ROWS) continue;
      if (!isSoil(x, y)) { this.soilVis.removeTileAt(x, y); continue; }
      const wet = this.cropDataMap.get(`${x},${y}`)?.watered ?? false;
      this.soilVis.putTileAt((wet ? VT.SOIL_WET : VT.SOIL) + maskOf(x, y, isSoil), x, y);
    }
  }

  private generateGroundLayer(): number[][] {
    const data: number[][] = [];
    for (let y = 0; y < MAP_ROWS; y++) {
      const row: number[] = [];
      for (let x = 0; x < MAP_COLS; x++) {
        // A meandering stream down the right margin. A pond in a four-tile
        // strip just reads as a blue rectangle; a stream that runs off both
        // edges of the frame reads as landscape.
        if (Math.abs(x - (27.4 + Math.sin(y * 0.52) * 0.95)) < 1.0 + hash2(x, y, 5) * 0.25) {
          row.push(TILE.WATER);
        }
        else if (y === 2 && x >= 3 && x <= 25) row.push(TILE.DIRT_PATH);
        else if (x === 3 && y >= 2 && y <= 16) row.push(TILE.DIRT_PATH);
        else if (x === 14 && y >= 2 && y <= 16) row.push(TILE.DIRT_PATH);
        else if (x === 25 && y >= 2 && y <= 16) row.push(TILE.DIRT_PATH);
        else if (y === 16 && x >= 3 && x <= 25) row.push(TILE.DIRT_PATH);
        else if ((x + y * 7) % 23 === 0 && y > 0 && y < MAP_ROWS - 2) row.push(TILE.FLOWER);
        else row.push(TILE.GRASS);
      }
      data.push(row);
    }
    return data;
  }

  private generateObjectsLayer(): number[][] {
    const data: number[][] = [];
    for (let y = 0; y < MAP_ROWS; y++) {
      const row: number[] = [];
      for (let x = 0; x < MAP_COLS; x++) {
        if (y === 4 && x >= 4 && x <= 13) row.push(TILE.FENCE_RAIL);
        else if (y === 15 && x >= 4 && x <= 13) row.push(TILE.FENCE_RAIL);
        else if (x === 4 && y >= 4 && y <= 15) row.push(TILE.FENCE_POST);
        else if (x === 13 && y >= 4 && y <= 15) row.push(TILE.FENCE_POST);
        else if (y === 4 && x >= 15 && x <= 24) row.push(TILE.FENCE_RAIL);
        else if (y === 15 && x >= 15 && x <= 24) row.push(TILE.FENCE_RAIL);
        else if (x === 15 && y >= 4 && y <= 15) row.push(TILE.FENCE_POST);
        else if (x === 24 && y >= 4 && y <= 15) row.push(TILE.FENCE_POST);
        else if (y === 0 && (x === 0 || x === 1 || x === 28 || x === 29)) row.push(TILE.TREE);
        else if (y === 17 && (x === 20 || x === 22)) row.push(TILE.ROCK);
        else row.push(-1);
      }
      data.push(row);
    }
    return data;
  }

  private emptyLayer(): number[][] {
    return Array.from({ length: MAP_ROWS }, () => Array.from({ length: MAP_COLS }, () => -1));
  }

  // --- Props ---

  private addProp(frame: number, tx: number, ty: number, shadowScale = 1) {
    const px = tx * TILE_SIZE + TILE_SIZE / 2;
    const py = ty * TILE_SIZE + TILE_SIZE;
    const shadow = this.add.image(px, py - 2, 'fx-shadow')
      .setOrigin(0.5, 0.5).setDepth(D.SHADOW).setScale(shadowScale, shadowScale * 0.7).setAlpha(0.5);
    const s = this.add.image(px, py, PROP_KEY, frame).setOrigin(0.5, 1).setDepth(D.ACTOR - 1 + ty * 0.001);
    this.propShadows.push(shadow);
    this.propSprites.push(s);
    return s;
  }

  private buildProps() {
    // Trees: the object layer only reserves cells; the art is a 32x48 sprite so
    // canopies can break the grid and overhang the treeline.
    // A treeline down both margins frames the plots and gives the composition
    // something to sit inside. Sprites are 32x48 so they overhang their cell.
    const trees: [number, number, number][] = [
      [PROP.TREE_A, 1, 4], [PROP.TREE_C, 0, 7], [PROP.TREE_B, 1, 17],
      [PROP.TREE_A, 29, 3], [PROP.TREE_C, 29, 9], [PROP.TREE_B, 29, 15],
      [PROP.TREE_C, 18, 1], [PROP.TREE_A, 8, 1], [PROP.TREE_B, 22, 1],
    ];
    for (const [f, x, y] of trees) this.addProp(f, x, y, 1.5);
    this.addProp(PROP.ROCK, 26, 17, 1.1);
    this.addProp(PROP.ROCK, 20, 17, 1.0);
    // Kept on path cells so they never fight with a crop for a tile.
    this.addProp(PROP.SCARECROW, 14, 8, 0.9);
    this.addProp(PROP.SCARECROW, 25, 12, 0.9);
    this.addProp(PROP.SIGN, 3, 6, 0.8);

    // The barn anchors the top-left of the composition and gives the eye
    // somewhere to land that isn't a grid.
    this.add.image(24, 13 * TILE_SIZE, 'barn')
      .setOrigin(0.5, 1).setDepth(D.ACTOR - 1 + 13 * 0.001);
    // Warm spill from the barn windows, faded in by the day/night cycle.
    this.lamps.push(
      this.add.image(24, 13 * TILE_SIZE - 14, 'fx-glow')
        .setDepth(D.LIGHT).setBlendMode(Phaser.BlendModes.ADD)
        .setTint(0xffc768).setScale(1.9).setAlpha(0),
    );
  }

  /**
   * A farm that has clearly been worked already. Purely presentational: no
   * seeds are consumed and no gold is spent, it just means the player never
   * opens on an empty field. Rows are staggered by crop and by growth stage so
   * the autotiled soil and all three plant stages are visible immediately.
   */
  private seedStartingField() {
    // Two-row blocks with ragged ends: a farm is worked in beds, and a single
    // tile-tall strip just reads as a brown bar.
    const rows: [CropType, number, number, number, number][] = [
      // crop, x0, x1, y, stage
      ['tomato', 5, 12, 6, 2],
      ['tomato', 5, 11, 7, 2],
      ['carrot', 5, 12, 9, 1],
      ['carrot', 6, 12, 10, 1],
      ['wheat', 5, 10, 12, 2],
      ['corn', 16, 22, 6, 2],
      ['corn', 17, 22, 7, 2],
      ['tomato', 16, 23, 9, 0],
      ['wheat', 17, 23, 11, 1],
      ['wheat', 17, 22, 12, 1],
    ];
    for (const [type, x0, x1, y, stage] of rows) {
      for (let x = x0; x <= x1; x++) {
        const key = `${x},${y}`;
        this.cropsLayer.putTileAt(
          stage === 0 ? TILE.PLANTED_SEED : stage === 1 ? TILE.SPROUT : TILE.MATURE_PLANT, x, y,
        );
        this.cropDataMap.set(key, {
          type, stage,
          watered: (x + y) % 3 === 0,
          ticksRemaining: Math.max(1, CROPS[type].growthTicks - stage),
        });
        this.spawnCropSprite(key, x, y, type, stage);
        this.refreshSoil(x, y);
      }
    }
    // A little bare tilled ground for contrast with the planted rows.
    for (let x = 6; x <= 11; x++) this.tillSoil(x, 13);
    for (let x = 17; x <= 22; x++) this.tillSoil(x, 13);
  }

  private buildFx() {
    this.burst = this.add.particles(0, 0, 'fx-spark', {
      lifespan: 520, speed: { min: 18, max: 62 }, angle: { min: 200, max: 340 },
      gravityY: 130, scale: { start: 1, end: 0 }, alpha: { start: 1, end: 0.2 },
      emitting: false,
    }).setDepth(D.ACTOR + 2);

    this.leafBurst = this.add.particles(0, 0, 'fx-leaf', {
      lifespan: 900, speed: { min: 10, max: 40 }, angle: { min: 190, max: 350 },
      gravityY: 40, rotate: { start: 0, end: 220 }, alpha: { start: 1, end: 0 },
      emitting: false,
    }).setDepth(D.ACTOR + 2);

    // Fireflies: the cheapest way to make night feel like somewhere you'd want
    // to stand. One emitter, ~12 live particles.
    this.fireflies = this.add.particles(0, 0, 'fx-spark', {
      x: { min: 0, max: GAME_WIDTH }, y: { min: 40, max: GAME_HEIGHT - 50 },
      lifespan: 4200, speedX: { min: -12, max: 12 }, speedY: { min: -10, max: 10 },
      alpha: { start: 0.9, end: 0 }, quantity: 1, frequency: 340,
      scale: { min: 0.6, max: 1 }, tint: 0xd9f27a,
      blendMode: Phaser.BlendModes.ADD,
    }).setDepth(D.LIGHT).stop();

    this.splash = this.add.particles(0, 0, 'fx-drop', {
      lifespan: 420, speed: { min: 14, max: 46 }, angle: { min: 210, max: 330 },
      gravityY: 150, scale: { start: 1, end: 0.4 }, alpha: { start: 0.95, end: 0 },
      emitting: false,
    }).setDepth(D.ACTOR + 2);
  }

  // --- Agents ---

  private spawnAgents() {
    for (const def of AGENT_DEFS) {
      registerAgentAnims(this, def.id);

      const px = def.startX * TILE_SIZE + TILE_SIZE / 2;
      const py = def.startY * TILE_SIZE + TILE_SIZE;

      const shadow = this.add.image(px, py - 2, 'fx-shadow')
        .setOrigin(0.5).setDepth(D.SHADOW).setAlpha(0.5);

      const agent = this.add.sprite(px, py, `sprite_${def.id}`, 0) as FarmAgent;
      agent.setOrigin(0.5, 1);
      agent.agentId = def.id;
      agent.agentName = def.name;
      agent.shadow = shadow;
      agent.setDepth(D.ACTOR);
      agent.play(`${def.id}-idle`);

      agent.setData('state', 'IDLE');
      agent.setData('energy', 100);
      agent.setData('targetX', null);
      agent.setData('targetY', null);
      agent.setData('task', null);

      // Each farmhand carries a lantern once the light goes.
      const lamp = this.add.image(px, py - 12, 'fx-glow')
        .setDepth(D.LIGHT).setBlendMode(Phaser.BlendModes.ADD)
        .setTint(0xffd489).setScale(1.15).setAlpha(0);
      agent.setData('lamp', lamp);
      this.lamps.push(lamp);

      const label = this.add.bitmapText(px, py - 30, FONT_KEY, fontText(def.name))
        .setOrigin(0.5, 1).setDepth(D.BUBBLE).setAlpha(0.85);
      this.nameLabels.push(label);

      this.agents.push(agent);
    }
  }

  // --- Input ---

  private setupInput() {
    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      const tx = Math.floor(pointer.worldX / TILE_SIZE);
      const ty = Math.floor(pointer.worldY / TILE_SIZE);
      this.cursor.setPosition(tx * TILE_SIZE, ty * TILE_SIZE);
      this.hover.setPosition(tx * TILE_SIZE, ty * TILE_SIZE).setVisible(this.isFarmable(tx, ty));
    });

    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      const tx = Math.floor(pointer.worldX / TILE_SIZE);
      const ty = Math.floor(pointer.worldY / TILE_SIZE);
      if (tx < 0 || tx >= MAP_COLS || ty < 0 || ty >= MAP_ROWS) return;
      this.handleTileClick(tx, ty);
    });

    this.input.keyboard?.on('keydown-ONE', () => { this.selectedTool = 'till'; this.events.emit('tool-changed', this.selectedTool); });
    this.input.keyboard?.on('keydown-TWO', () => { this.selectedTool = 'plant'; this.events.emit('tool-changed', this.selectedTool); });
    this.input.keyboard?.on('keydown-THREE', () => { this.selectedTool = 'water'; this.events.emit('tool-changed', this.selectedTool); });
    this.input.keyboard?.on('keydown-FOUR', () => { this.selectedTool = 'harvest'; this.events.emit('tool-changed', this.selectedTool); });

    this.input.keyboard?.on('keydown-Q', () => { this.selectedCrop = 'tomato'; this.events.emit('crop-changed', this.selectedCrop); });
    this.input.keyboard?.on('keydown-W', () => { this.selectedCrop = 'carrot'; this.events.emit('crop-changed', this.selectedCrop); });
    this.input.keyboard?.on('keydown-E', () => { this.selectedCrop = 'corn'; this.events.emit('crop-changed', this.selectedCrop); });
    this.input.keyboard?.on('keydown-R', () => { this.selectedCrop = 'wheat'; this.events.emit('crop-changed', this.selectedCrop); });
  }

  private isFarmable(tx: number, ty: number) {
    if (tx < 0 || tx >= MAP_COLS || ty < 0 || ty >= MAP_ROWS) return false;
    const objTile = this.objectsLayer.getTileAt(tx, ty);
    if (objTile && objTile.index !== -1) return false;
    const g = this.groundLayer.getTileAt(tx, ty);
    return !(g && (g.index === TILE.WATER || g.index === TILE.DIRT_PATH));
  }

  private handleTileClick(tx: number, ty: number) {
    const key = `${tx},${ty}`;
    if (!this.isFarmable(tx, ty)) return;

    switch (this.selectedTool) {
      case 'till': this.tillSoil(tx, ty, key); break;
      case 'plant': this.plantCrop(tx, ty, key); break;
      case 'water': this.waterCrop(tx, ty, key); break;
      case 'harvest': this.harvestCrop(tx, ty, key); break;
    }

    this.sendAgentTo(tx, ty);
  }

  // --- Farming Actions ---

  public tillSoil(tx: number, ty: number, key?: string) {
    key = key ?? `${tx},${ty}`;
    if (this.cropDataMap.has(key)) return;
    this.cropsLayer.putTileAt(TILE.TILLED_SOIL, tx, ty);
    this.refreshSoil(tx, ty);
    this.puffAt(tx, ty, 0x8a6039, 5);
  }

  public plantCrop(tx: number, ty: number, key?: string, cropType?: CropType) {
    key = key ?? `${tx},${ty}`;
    const crop = cropType ?? this.selectedCrop;
    const tile = this.cropsLayer.getTileAt(tx, ty);
    if (!tile || tile.index !== TILE.TILLED_SOIL) return;
    if (this.cropDataMap.has(key)) return;
    if (this.seeds[crop] <= 0) return;

    this.seeds[crop]--;
    this.gold -= CROPS[crop].seedCost;

    this.cropsLayer.putTileAt(TILE.PLANTED_SEED, tx, ty);
    this.cropDataMap.set(key, { type: crop, stage: 0, watered: false, ticksRemaining: CROPS[crop].growthTicks });
    this.refreshSoil(tx, ty);
    this.spawnCropSprite(key, tx, ty, crop, 0);
  }

  public waterCrop(tx: number, ty: number, key?: string) {
    key = key ?? `${tx},${ty}`;
    const crop = this.cropDataMap.get(key);
    if (!crop || crop.stage >= 2) return;
    crop.watered = true;
    this.refreshSoil(tx, ty);
    this.splash.emitParticleAt(tx * TILE_SIZE + 8, ty * TILE_SIZE + 12, 7);
    const s = this.cropSprites.get(key);
    if (s) this.tweens.add({ targets: s, scaleY: 1.15, duration: 120, yoyo: true, ease: 'Sine.easeOut' });
  }

  public harvestCrop(tx: number, ty: number, key?: string) {
    key = key ?? `${tx},${ty}`;
    const crop = this.cropDataMap.get(key);
    if (!crop || crop.stage < 2) return;

    this.gold += CROPS[crop.type].harvestValue;
    this.harvested[crop.type]++;
    this.cropDataMap.delete(key);
    this.cropsLayer.putTileAt(TILE.TILLED_SOIL, tx, ty);
    this.refreshSoil(tx, ty);

    const cx = tx * TILE_SIZE + 8, cy = ty * TILE_SIZE + 10;
    this.burst.setParticleTint(CROP_RAMPS[crop.type][2]);
    this.burst.emitParticleAt(cx, cy, 10);
    this.leafBurst.emitParticleAt(cx, cy, 5);
    this.floatValue(cx, cy - 6, `+${CROPS[crop.type].harvestValue}`);

    const s = this.cropSprites.get(key);
    if (s) {
      this.cropSprites.delete(key);
      this.cropList.splice(this.cropList.indexOf(s), 1);
      this.tweens.add({
        targets: s, scaleY: 0.2, scaleX: 1.3, alpha: 0, y: s.y - 4,
        duration: 180, ease: 'Back.easeIn', onComplete: () => s.destroy(),
      });
    }
  }

  // --- Crop sprites ---

  private spawnCropSprite(key: string, tx: number, ty: number, type: CropType, stage: number) {
    const s = this.add.sprite(tx * TILE_SIZE + 8, ty * TILE_SIZE + TILE_SIZE + 1, CROP_KEY, cropFrame(type, stage));
    s.setOrigin(0.5, 1).setDepth(D.CROP + ty * 0.001);
    // Mirror and nudge each plant so a planted row doesn't read as a stamp
    // repeated eight times.
    s.setFlipX(((tx * 7 + ty * 3) & 1) === 0);
    s.x += ((tx * 5 + ty * 11) % 3) - 1;
    s.y += ((tx * 3 + ty * 5) % 2);
    (s as unknown as { __phase: number }).__phase = (tx * 13 + ty * 7) % 63;
    s.setScale(0.4, 0.4);
    this.tweens.add({ targets: s, scaleX: 1, scaleY: 1, duration: 260, ease: 'Back.easeOut' });
    this.cropSprites.set(key, s);
    this.cropList.push(s);
  }

  private growCropSprite(key: string, type: CropType, stage: number) {
    const s = this.cropSprites.get(key);
    if (!s) return;
    s.setFrame(cropFrame(type, stage));
    // Growth pop: overshoot then settle. Easing does the storytelling here.
    this.tweens.add({ targets: s, scaleY: 1.25, scaleX: 0.85, duration: 130, yoyo: true, ease: 'Quad.easeOut' });
    if (stage >= 2) {
      this.burst.setParticleTint(CROP_RAMPS[type][2]);
      this.burst.emitParticleAt(s.x, s.y - 10, 4);
    }
  }

  private puffAt(tx: number, ty: number, tint: number, n: number) {
    this.burst.setParticleTint(tint);
    this.burst.emitParticleAt(tx * TILE_SIZE + 8, ty * TILE_SIZE + 12, n);
  }

  private floatValue(x: number, y: number, text: string) {
    const t = this.add.bitmapText(x, y, FONT_KEY, fontText(text))
      .setOrigin(0.5, 1).setDepth(D.BUBBLE).setTint(0xf5d067);
    this.tweens.add({
      targets: t, y: y - 14, alpha: 0, duration: 900, ease: 'Quad.easeOut',
      onComplete: () => t.destroy(),
    });
  }

  // --- Growth Timer ---

  private startGrowthTimer() {
    this.time.addEvent({ delay: GROWTH_TICK_MS, callback: this.tickGrowth, callbackScope: this, loop: true });
  }

  private tickGrowth() {
    this.dayCount++;
    if (this.dayCount % 3 === 0) this.rollWeather();

    const raining = this.atmos && (this.atmos.weather === 'rain' || this.atmos.weather === 'storm');

    for (const [key, crop] of this.cropDataMap.entries()) {
      if (crop.stage >= 2) continue;

      const reduction = crop.watered || raining ? 2 : 1;
      crop.ticksRemaining -= reduction;
      crop.watered = false;

      if (crop.ticksRemaining <= 0) {
        crop.stage++;
        const [tx, ty] = key.split(',').map(Number);

        if (crop.stage === 1) {
          this.cropsLayer.putTileAt(TILE.SPROUT, tx, ty);
          crop.ticksRemaining = Math.ceil(CROPS[crop.type].growthTicks / 2);
        } else if (crop.stage === 2) {
          this.cropsLayer.putTileAt(TILE.MATURE_PLANT, tx, ty);
        }
        this.growCropSprite(key, crop.type, crop.stage);
      }
      const [tx, ty] = key.split(',').map(Number);
      this.refreshSoil(tx, ty);
    }

    this.events.emit('day-tick', this.dayCount);
  }

  /** Visual weather. Persistent and sunny-biased, so screenshots aren't all grey. */
  private rollWeather() {
    if (this.weatherLocked) return;
    const table: Record<WeatherKind, [WeatherKind, number][]> = {
      sunny: [['sunny', 0.6], ['rain', 0.22], ['drought', 0.1], ['storm', 0.08]],
      rain: [['sunny', 0.45], ['rain', 0.38], ['drought', 0.05], ['storm', 0.12]],
      drought: [['sunny', 0.5], ['rain', 0.16], ['drought', 0.3], ['storm', 0.04]],
      storm: [['sunny', 0.4], ['rain', 0.4], ['drought', 0.05], ['storm', 0.15]],
    };
    const row = table[this.atmos?.weather ?? 'sunny'];
    let r = Math.random(), pick: WeatherKind = 'sunny';
    for (const [k, p] of row) { if (r < p) { pick = k; break; } r -= p; }
    this.atmos?.setWeather(pick);
    this.events.emit('weather-changed', pick);
  }

  /** Lets the arena/AI side drive the sky if it wants to. */
  public setWeather(kind: WeatherKind) {
    this.atmos?.setWeather(kind);
    this.events.emit('weather-changed', kind);
  }

  // --- Agent Movement ---

  private sendAgentTo(tx: number, ty: number) {
    const idle = this.agents
      .filter(a => a.getData('state') === 'IDLE')
      .sort((a, b) => {
        const da = Math.abs(a.x - tx * TILE_SIZE) + Math.abs(a.y - ty * TILE_SIZE);
        const db = Math.abs(b.x - tx * TILE_SIZE) + Math.abs(b.y - ty * TILE_SIZE);
        return da - db;
      });
    if (idle.length === 0) return;
    this.moveAgent(idle[0], tx, ty);
  }

  public moveAgent(agent: FarmAgent, tx: number, ty: number) {
    const targetX = tx * TILE_SIZE + TILE_SIZE / 2;
    const targetY = ty * TILE_SIZE + TILE_SIZE;

    agent.setData('state', 'MOVING');
    agent.setData('targetX', tx);
    agent.setData('targetY', ty);

    const distance = Phaser.Math.Distance.Between(agent.x, agent.y, targetX, targetY);
    const duration = (distance / TILE_SIZE) * 200;

    if (targetX < agent.x) agent.setFlipX(true);
    else if (targetX > agent.x) agent.setFlipX(false);

    agent.play(`${agent.agentId}-walk`, true);

    this.tweens.add({
      targets: agent,
      x: targetX,
      y: targetY,
      duration: Math.max(duration, 100),
      // Ease-out on arrival reads as a person slowing down, not a tween ending.
      ease: 'Sine.easeInOut',
      onComplete: () => {
        agent.setData('state', 'IDLE');
        agent.setData('targetX', null);
        agent.setData('targetY', null);
        agent.play(`${agent.agentId}-work`, true);
        this.time.delayedCall(700, () => {
          if (agent.getData('state') === 'IDLE') agent.play(`${agent.agentId}-idle`, true);
        });
      },
    });
  }

  // --- Public API for AIManagerScene ---

  public injectActions(actions: GameAction[]) {
    for (const action of actions) this.executeAction(action);
  }

  private executeAction(action: GameAction) {
    switch (action.type) {
      case 'TILL_SOIL': this.tillSoil(action.x, action.y); break;
      case 'PLANT_CROP':
        this.tillSoil(action.x, action.y);
        this.plantCrop(action.x, action.y, undefined, action.cropType as CropType);
        break;
      case 'WATER_CROP': this.waterCrop(action.x, action.y); break;
      case 'HARVEST_CROP': this.harvestCrop(action.x, action.y); break;
      case 'CHANGE_WEATHER':
        if (action.text) this.setWeather(action.text as WeatherKind);
        break;
      case 'MOVE_AGENT': {
        const agent = this.agents.find(a => a.agentId === action.agentId);
        if (agent) this.moveAgent(agent, action.x, action.y);
        break;
      }
      case 'AGENT_SPEAK': {
        const agent = this.agents.find(a => a.agentId === action.agentId);
        if (agent && action.text) this.showSpeechBubble(agent, action.text);
        break;
      }
    }
  }

  private showSpeechBubble(agent: FarmAgent, text: string) {
    const msg = fontText(text);
    const w = msg.length * 6 + 8;
    // Stack bubbles by agent index: two farmhands on the same tile would
    // otherwise print one on top of the other.
    const lift = 34 + this.agents.indexOf(agent) * 11;
    const container = this.add.container(agent.x, agent.y - lift).setDepth(D.BUBBLE);
    const bg = this.add.nineslice(0, 0, 'ui-panel-dark', undefined, w, 16, 6, 6, 6, 6).setOrigin(0.5, 1);
    const t = this.add.bitmapText(0, -4, 'pixelfont', msg).setOrigin(0.5, 1);
    const tail = this.add.triangle(0, 0, -3, 0, 3, 0, 0, 4, 0x241b15).setOrigin(0.5, 0);
    container.add([bg, tail, t]);
    container.setScale(0.6);
    this.tweens.add({ targets: container, scale: 1, duration: 160, ease: 'Back.easeOut' });
    this.tweens.add({
      targets: container, alpha: 0, y: container.y - 8, delay: 2200, duration: 700,
      onComplete: () => container.destroy(),
    });
  }

  /** Serialize current game state for AI observation */
  public serializeState(): GameState {
    const farmMap: number[][] = [];
    for (let y = 0; y < MAP_ROWS; y++) {
      const row: number[] = [];
      for (let x = 0; x < MAP_COLS; x++) {
        const cropTile = this.cropsLayer.getTileAt(x, y);
        if (cropTile && cropTile.index !== -1) row.push(cropTile.index);
        else {
          const groundTile = this.groundLayer.getTileAt(x, y);
          row.push(groundTile ? groundTile.index : 0);
        }
      }
      farmMap.push(row);
    }

    return {
      day: this.dayCount,
      gold: this.gold,
      seeds: { ...this.seeds },
      harvested: { ...this.harvested },
      agents: this.agents.map(a => ({
        id: a.agentId,
        name: a.agentName,
        state: a.getData('state'),
        x: Math.floor(a.x / TILE_SIZE),
        y: Math.floor((a.y - 1) / TILE_SIZE),
        energy: a.getData('energy'),
      })),
      farmMap,
      crops: Array.from(this.cropDataMap.entries()).map(([key, data]) => ({ position: key, ...data })),
    };
  }

  update(time: number, delta: number) {
    this.atmos.update(time, delta);

    const sun = this.atmos.sunDir;
    const night = this.atmos.isNight;

    // Wind: one shared scalar so every plant in the field leans together.
    const gust = this.atmos.weather === 'storm' ? 0.22 : this.atmos.weather === 'rain' ? 0.1 : 0.05;
    this.wind = gust * (0.7 + 0.3 * Math.sin(time / 2600));

    for (let i = 0; i < this.cropList.length; i++) {
      const s = this.cropList[i];
      const ph = (s as unknown as { __phase: number }).__phase;
      s.rotation = this.wind * Math.sin(time / 520 + ph);
    }

    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      // Stagger the label heights so three farmhands standing shoulder to
      // shoulder don't render as one unreadable word.
      this.nameLabels[i].setPosition(Math.round(agent.x), Math.round(agent.y - 26 - (i % 2) * 7));
      agent.setDepth(D.ACTOR + agent.y * 0.001);

      if (this.nightness > 0.02) {
        const lamp = agent.getData('lamp') as Phaser.GameObjects.Image;
        lamp.setPosition(Math.round(agent.x), Math.round(agent.y - 12));
      }

      const sh = agent.shadow;
      sh.setPosition(Math.round(agent.x + sun.x * sun.len * 0.9), Math.round(agent.y - 2));
      sh.setScale(0.55 + sun.len * 0.16, 0.5).setAlpha(night ? 0.16 : 0.42);
      sh.setRotation(sun.x * 0.18);
    }

    for (const s of this.propShadows) {
      s.setAlpha(night ? 0.14 : 0.4);
      s.scaleX = Math.abs(s.scaleX) * (sun.x < 0 ? -1 : 1);
    }
  }
}

// --- Types ---

export interface GameAction {
  type: string;
  agentId?: string;
  x: number;
  y: number;
  cropType?: string;
  text?: string;
}

export interface GameState {
  day: number;
  gold: number;
  seeds: Record<string, number>;
  harvested: Record<string, number>;
  agents: { id: string; name: string; state: string; x: number; y: number; energy: number }[];
  farmMap: number[][];
  crops: { position: string; type: string; stage: number; watered: boolean; ticksRemaining: number }[];
}
