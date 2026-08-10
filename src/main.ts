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
  // NONE + a manually chosen zoom (see fitCanvas). FIT would happily land on
  // 2.37x, which makes every 1px detail shimmer as things move.
  //
  // NO_CENTER is deliberate: autoCenter positions the canvas by writing
  // marginLeft/marginTop of half the free space, and the page already centres
  // it with flexbox. Running both stacks the offsets and pushes the canvas to
  // three quarters of the free space instead of half.
  scale: {
    mode: Phaser.Scale.NONE,
    autoCenter: Phaser.Scale.NO_CENTER,
  },
  backgroundColor: '#0d0b12',
  scene: [BootScene, AIManagerScene, WorldScene, UIScene],
};

const game = new Phaser.Game(config);

/**
 * Pick the zoom that fills the viewport without overflowing it.
 *
 * At or above 1x we floor to an integer, because a fractional upscale makes
 * every 1px detail shimmer as things move. Below 1x there is no integer to
 * floor to: a phone that can only afford 0.81x used to be clamped to 1x, which
 * pushed a 480px canvas into a 390px viewport and let `overflow: hidden` clip
 * the HUD off both edges. Under Scale.NONE the zoom only sizes the CSS box —
 * the backing store stays GAME_WIDTH x GAME_HEIGHT — so scaling down is a
 * plain CSS downscale and costs nothing at render time.
 */
function fitCanvas() {
  const raw = Math.min(
    window.innerWidth / GAME_WIDTH,
    window.innerHeight / GAME_HEIGHT,
  );

  let z: number;
  if (raw >= 1) {
    // Integer only. No margin is subtracted here: trimming even 24px can cost
    // a whole doubling (960x640 would drop from 2x to 1x), and the bezel is a
    // box-shadow, so sitting flush against the viewport edge is harmless.
    z = Math.floor(raw + 0.001);
  } else {
    // Below 1x, buy a little breathing room and floor to 1/100 so rounding can
    // never push the canvas back over the edge it was shrunk to clear.
    const margin = 8;
    const fitted = Math.min(
      (window.innerWidth - margin) / GAME_WIDTH,
      (window.innerHeight - margin) / GAME_HEIGHT,
    );
    z = Math.max(0.2, Math.floor(fitted * 100) / 100);
  }

  if (game.scale.zoom !== z) game.scale.setZoom(z);
}

window.addEventListener('resize', fitCanvas);
window.addEventListener('orientationchange', fitCanvas);
// Mobile browsers collapse the URL bar without firing a window resize; the
// visual viewport is the only thing that reports the change.
window.visualViewport?.addEventListener('resize', fitCanvas);
game.events.once('ready', fitCanvas);
fitCanvas();

// Handy for tooling / screenshots.
(window as unknown as { __game: Phaser.Game }).__game = game;
