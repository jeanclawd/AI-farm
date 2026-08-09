import Phaser from 'phaser';
import { GAME_WIDTH, GAME_HEIGHT } from './config';
import { BootScene } from './scenes/BootScene';
import { WorldScene } from './scenes/WorldScene';
import { UIScene } from './scenes/UIScene';
import { AIManagerScene } from './scenes/AIManagerScene';

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  pixelArt: true,
  roundPixels: true,
  antialias: false,
  width: GAME_WIDTH,
  height: GAME_HEIGHT,
  // NONE + a manually chosen integer zoom. FIT would happily land on 2.37x,
  // which makes every 1px detail shimmer as things move.
  scale: {
    mode: Phaser.Scale.NONE,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  backgroundColor: '#0d0b12',
  scene: [BootScene, AIManagerScene, WorldScene, UIScene],
};

const game = new Phaser.Game(config);

function fitInteger() {
  const z = Math.max(1, Math.floor(Math.min(
    window.innerWidth / GAME_WIDTH,
    window.innerHeight / GAME_HEIGHT,
  ) + 0.001));
  if (game.scale.zoom !== z) game.scale.setZoom(z);
}

window.addEventListener('resize', fitInteger);
game.events.once('ready', fitInteger);
fitInteger();

// Handy for tooling / screenshots.
(window as unknown as { __game: Phaser.Game }).__game = game;
