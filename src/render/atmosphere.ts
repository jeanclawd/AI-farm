/**
 * Lighting and weather.
 *
 * Two full-screen quads do almost all the work: a MULTIPLY quad for ambient
 * colour (this is the "time of day") and an ADD quad for the warm/cool bounce.
 * Both are single draw calls with no per-frame allocation — the tint is
 * interpolated between keyframes and written straight onto the existing
 * objects. Long shadows are driven by the same phase value, so the whole scene
 * agrees about where the sun is.
 */

import Phaser from 'phaser';
import { P, mix } from './palette';

export type WeatherKind = 'sunny' | 'rain' | 'drought' | 'storm';

interface Key { t: number; mul: number; mulA: number; add: number; addA: number; }

/** Ambient keyframes over a normalised day (0 = midnight). */
const SKY: Key[] = [
  { t: 0.00, mul: 0x1e2a55, mulA: 0.70, add: 0x24356b, addA: 0.06 },
  { t: 0.17, mul: 0x413f78, mulA: 0.58, add: 0x5a4a80, addA: 0.06 },
  { t: 0.23, mul: 0xe8905c, mulA: 0.34, add: 0xff9a4a, addA: 0.12 },
  { t: 0.32, mul: 0xfff0d2, mulA: 0.12, add: 0xffd9a0, addA: 0.05 },
  { t: 0.50, mul: 0xffffff, mulA: 0.00, add: 0xfff4c8, addA: 0.05 },
  { t: 0.70, mul: 0xffd0a0, mulA: 0.16, add: 0xffbc70, addA: 0.09 },
  { t: 0.78, mul: 0xf0a060, mulA: 0.32, add: 0xff8a3a, addA: 0.14 },
  { t: 0.86, mul: 0x8a5a9a, mulA: 0.46, add: 0xd0603a, addA: 0.08 },
  { t: 0.93, mul: 0x2c3866, mulA: 0.66, add: 0x2e3f78, addA: 0.06 },
  { t: 1.00, mul: 0x1e2a55, mulA: 0.70, add: 0x24356b, addA: 0.06 },
];

function sample(t: number): Key {
  t = ((t % 1) + 1) % 1;
  for (let i = 0; i < SKY.length - 1; i++) {
    const a = SKY[i], b = SKY[i + 1];
    if (t >= a.t && t <= b.t) {
      const k = (t - a.t) / (b.t - a.t || 1);
      return {
        t,
        mul: mix(a.mul, b.mul, k), mulA: a.mulA + (b.mulA - a.mulA) * k,
        add: mix(a.add, b.add, k), addA: a.addA + (b.addA - a.addA) * k,
      };
    }
  }
  return SKY[0];
}

/** Weather modifiers applied on top of the time-of-day ambient. */
const WEATHER_MOD: Record<WeatherKind, { mul: number; mulA: number; addA: number; sat: number }> = {
  sunny: { mul: 0xffffff, mulA: 0, addA: 0, sat: 1 },
  rain: { mul: 0x6a82ad, mulA: 0.40, addA: -0.045, sat: 0.8 },
  drought: { mul: 0xffd08a, mulA: 0.18, addA: 0.08, sat: 1 },
  storm: { mul: 0x37455f, mulA: 0.68, addA: -0.05, sat: 0.7 },
};

export class Atmosphere {
  private mulQuad!: Phaser.GameObjects.Rectangle;
  private addQuad!: Phaser.GameObjects.Rectangle;
  private flashQuad!: Phaser.GameObjects.Rectangle;
  private vignette!: Phaser.GameObjects.Image;

  private rain?: Phaser.GameObjects.Particles.ParticleEmitter;
  private splash?: Phaser.GameObjects.Particles.ParticleEmitter;
  private motes?: Phaser.GameObjects.Particles.ParticleEmitter;
  private shafts: Phaser.GameObjects.Rectangle[] = [];

  private nextStrike = 0;

  /** Set by WorldScene: 0 = full daylight, 1 = deep night. Drives lamp glows. */
  public onNightness?: (n: number) => void;

  /** Normalised time of day, 0..1. Starts mid-morning: best first impression. */
  public phase = 0.34;
  /** Seconds of real time per in-game day. */
  public dayLength = 96;
  public weather: WeatherKind = 'sunny';

  constructor(private scene: Phaser.Scene, private w: number, private h: number, depth: number) {
    this.mulQuad = scene.add.rectangle(0, 0, w, h, 0xffffff)
      .setOrigin(0).setDepth(depth).setBlendMode(Phaser.BlendModes.MULTIPLY).setAlpha(0);
    this.addQuad = scene.add.rectangle(0, 0, w, h, 0xffffff)
      .setOrigin(0).setDepth(depth + 1).setBlendMode(Phaser.BlendModes.ADD).setAlpha(0);

    // Sun shafts: three wide, very faint additive bars raking across the field.
    for (let i = 0; i < 3; i++) {
      const r = scene.add.rectangle(60 + i * 150, -40, 26, h * 2.2, 0xffe9b0)
        .setOrigin(0.5, 0).setDepth(depth + 1).setBlendMode(Phaser.BlendModes.ADD)
        .setAlpha(0).setAngle(18);
      this.shafts.push(r);
    }

    this.flashQuad = scene.add.rectangle(0, 0, w, h, 0xffffff)
      .setOrigin(0).setDepth(depth + 2).setBlendMode(Phaser.BlendModes.ADD).setAlpha(0);

    this.vignette = scene.add.image(0, 0, 'fx-vignette').setOrigin(0).setDepth(depth + 3).setAlpha(0.85);

    this.buildWeatherEmitters(depth + 2);
  }

  private buildWeatherEmitters(depth: number) {
    const { scene, w, h } = this;

    this.rain = scene.add.particles(0, 0, 'fx-rain', {
      x: { min: -40, max: w + 40 }, y: -10,
      // Lifespan is tuned so a drop dies just after leaving the frame, and the
      // hard cap keeps a storm from quietly turning into 400 live sprites.
      lifespan: 700, speedY: { min: 420, max: 560 }, speedX: { min: -110, max: -70 },
      scaleY: { min: 0.8, max: 1.6 }, alpha: { min: 0.35, max: 0.8 },
      quantity: 3, frequency: 26, maxAliveParticles: 190,
      blendMode: Phaser.BlendModes.ADD,
    }).setDepth(depth).stop();

    this.splash = scene.add.particles(0, 0, 'fx-drop', {
      x: { min: 0, max: w }, y: { min: h * 0.15, max: h },
      lifespan: 260, scale: { start: 1, end: 0 }, alpha: { start: 0.7, end: 0 },
      speedY: { min: -30, max: -8 }, quantity: 1, frequency: 60,
    }).setDepth(depth - 1).stop();

    this.motes = scene.add.particles(0, 0, 'fx-mote', {
      x: { min: 0, max: w }, y: { min: 0, max: h },
      lifespan: 5200, speedX: { min: -9, max: 9 }, speedY: { min: -14, max: -3 },
      alpha: { start: 0.5, end: 0 }, quantity: 1, frequency: 320,
      scale: { min: 0.7, max: 1.2 },
    }).setDepth(depth - 1);
    this.motes.stop();
  }

  setWeather(kind: WeatherKind) {
    if (kind === this.weather) return;
    this.weather = kind;
    const wet = kind === 'rain' || kind === 'storm';
    this.rain?.[wet ? 'start' : 'stop']();
    this.splash?.[wet ? 'start' : 'stop']();
    this.motes?.[kind === 'sunny' || kind === 'drought' ? 'start' : 'stop']();
    if (this.rain) { this.rain.frequency = kind === 'storm' ? 15 : 26; this.rain.quantity = kind === 'storm' ? 4 : 3; }
    this.nextStrike = kind === 'storm' ? 1200 : Number.POSITIVE_INFINITY;
  }

  /** 0..1 — how much of the day has elapsed. Used by shadows and the HUD dial. */
  get timeOfDay() { return this.phase; }

  get isNight() { return this.phase < 0.2 || this.phase > 0.88; }

  /** Sun azimuth as a unit vector; shadows are cast along it. */
  get sunDir(): { x: number; y: number; len: number } {
    // Sun crosses from east (dawn) to west (dusk); shadows point the other way.
    const d = Phaser.Math.Clamp((this.phase - 0.2) / 0.68, 0, 1);
    const a = Math.PI * d;                       // 0 -> PI across the day
    const elevation = Math.sin(a);               // 0 at horizon, 1 at noon
    const len = 1.6 + (1 - elevation) * 5.5;     // long shadows at the ends
    return { x: -Math.cos(a), y: 0.55, len: this.isNight ? 0 : len };
  }

  update(_time: number, delta: number) {
    this.phase = (this.phase + delta / (this.dayLength * 1000)) % 1;

    const k = sample(this.phase);
    const wm = WEATHER_MOD[this.weather];

    const mulC = wm.mulA > 0 ? mix(k.mul, wm.mul, wm.mulA) : k.mul;
    const mulA = Math.min(0.82, k.mulA + wm.mulA * 0.75);
    this.mulQuad.fillColor = mulC;
    this.mulQuad.setAlpha(mulA);
    // Full-screen blended quads are pure fill-rate; drop them entirely when
    // they would contribute nothing. Noon and clear weather cost zero.
    this.mulQuad.setVisible(mulA > 0.004);

    const addA = Math.max(0, k.addA + wm.addA);
    this.addQuad.fillColor = k.add;
    this.addQuad.setAlpha(addA);
    this.addQuad.setVisible(addA > 0.004);

    // Sun shafts only when the sun is low-ish and the sky is clear.
    const shaftStrength =
      this.weather === 'rain' || this.weather === 'storm' ? 0 :
      Phaser.Math.Clamp(1 - Math.abs(this.phase - 0.74) / 0.16, 0, 1) * 0.16 +
      Phaser.Math.Clamp(1 - Math.abs(this.phase - 0.27) / 0.12, 0, 1) * 0.12;
    for (let i = 0; i < this.shafts.length; i++) {
      const s = this.shafts[i];
      s.setVisible(shaftStrength > 0.004);
      if (!s.visible) continue;
      s.setAlpha(shaftStrength * (0.7 + i * 0.15));
      s.x = 60 + i * 150 + Math.sin(_time / 4000 + i) * 6;
    }

    // Lamps come up as the light goes down.
    const nightness = Phaser.Math.Clamp((mulA - 0.28) / 0.34, 0, 1);
    if (this.onNightness) this.onNightness(nightness);

    if (this.weather === 'storm') {
      this.nextStrike -= delta;
      if (this.nextStrike <= 0) {
        this.nextStrike = 2600 + Math.random() * 5200;
        this.strike();
      }
    }
  }

  private strike() {
    const cam = this.scene.cameras.main;
    this.flashQuad.setAlpha(0.55);
    this.scene.tweens.add({
      targets: this.flashQuad, alpha: 0, duration: 90, yoyo: true, hold: 30, repeat: 1,
      onComplete: () => this.flashQuad.setAlpha(0),
    });
    cam.shake(320, 0.006);
  }

  /** Ambient tint the HUD can echo so the UI belongs to the same evening. */
  get ambient(): number {
    const k = sample(this.phase);
    return mix(P.parch3, k.mul, k.mulA * 0.8);
  }
}

/** Vignette texture — cheap, and it does more for "screenshot quality" than it should. */
export function generateVignette(scene: Phaser.Scene, w: number, h: number) {
  if (scene.textures.exists('fx-vignette')) scene.textures.remove('fx-vignette');
  const tex = scene.textures.createCanvas('fx-vignette', w, h)!;
  const ctx = tex.getContext();
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.max(w, h) * 0.72);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.66, 'rgba(20,10,24,0.05)');
  g.addColorStop(1, 'rgba(14,8,18,0.28)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  tex.refresh();
}
