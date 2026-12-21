/**
 * Sky Courier — Neon Skies (TypeScript source of truth)
 *
 * A complete, original, offline flight game. This file is the typed source;
 * `game/game.js` is the dependency-free static build that runs as-is in any
 * desktop browser (open game/index.html — no server, no network needed).
 *
 * Build check:  npx tsc --noEmit   (Node 22.18+)
 * Play:         open game/index.html, or `npm start` for a local server.
 */

type GameState = "menu" | "playing" | "paused" | "gameover";
type ObstacleKind = "rock" | "storm";
type PickupKind = "coin" | "shield";

interface InputState {
  left: boolean; right: boolean; up: boolean; down: boolean;
  boost: boolean; pointer: { x: number; y: number } | null;
}
interface Particle {
  x: number; y: number; vx: number; vy: number;
  life: number; maxLife: number; size: number;
  color: string; gravity: number; drag: number;
}
interface CloudPuff { dx: number; dy: number; r: number }
interface Cloud { x: number; y: number; s: number; puffs: CloudPuff[] }
interface RidgePoint { x: number; y: number }
interface Star { x: number; y: number; r: number; tw: number }
interface CityWindow { x: number; y: number; on: boolean }

/* ============================================================================
   Sky Courier — Neon Skies
   A complete, original, offline flight game in one dependency-free file.
   Dodge storm rocks and thunderheads, chase coin arcs, manage your boost,
   and see how far into the sunset you can courier the mail.

   Controls: Arrows / WASD fly · Space boost · P pause · M mute · drag steer
   ========================================================================== */

const W = 1280;
const H = 720;
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

/** Deterministic RNG so screenshots and replays are reproducible. */
class RNG {
  state: number;
  constructor(seed: number) { this.state = seed >>> 0; }
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number): number { return lo + this.next() * (hi - lo); }
  pick<T>(list: T[]): T { return list[Math.floor(this.next() * list.length)]; }
}

/** Tiny synthesized sound engine — no audio files, everything is WebAudio. */
class SoundEngine {
  ctx: AudioContext | null;
  muted: boolean;
  constructor() { this.ctx = null; this.muted = false; }
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume();
  }
  tone(freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number): void {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    amp.gain.setValueAtTime(gain, t);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(amp).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur);
  }
  coin(combo: number): void { this.tone(880 + Math.min(combo, 12) * 45, 0.14, "sine", 0.08, 1560); }
  shield() { this.tone(520, 0.25, "triangle", 0.09, 1040); }
  hit() { this.tone(160, 0.35, "sawtooth", 0.12, 55); }
  thunder() { this.tone(90, 0.5, "square", 0.05, 40); }
  gameOver() {
    [392, 330, 262, 196].forEach((f, i) =>
      setTimeout(() => this.tone(f, 0.32, "triangle", 0.09), i * 170));
  }
}

/** Pooled particle system: exhaust, coin bursts, debris, speed lines. */
class Particles {
  pool: Particle[];
  constructor() { this.pool = []; }
  spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: string, gravity = 0, drag = 0.98): void {
    this.pool.push({ x, y, vx, vy, life, maxLife: life, size, color, gravity, drag });
  }
  burst(x: number, y: number, count: number, colors: string[], speed: number, rng: RNG): void {
    for (let i = 0; i < count; i++) {
      const a = rng.next() * TAU;
      const s = rng.range(speed * 0.25, speed);
      this.spawn(x, y, Math.cos(a) * s, Math.sin(a) * s,
        rng.range(0.35, 0.9), rng.range(2, 5), rng.pick(colors), 260);
    }
  }
  update(dt) {
    for (const p of this.pool) {
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.vx *= p.drag; p.vy *= p.drag;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    this.pool = this.pool.filter((p) => p.life > 0);
  }
  draw(ctx) {
    for (const p of this.pool) {
      ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/** Layered sunset parallax: gradient sky, sun, ridges, clouds, sea, city. */
class Background {
  rng: RNG;
  stars: Star[];
  cloudsFar: Cloud[];
  cloudsNear: Cloud[];
  ridgeFar: RidgePoint[];
  ridgeNear: RidgePoint[];
  windows: CityWindow[];
  scroll: number;
  constructor(rng: RNG) {
    this.rng = rng;
    this.stars = Array.from({ length: 110 }, () => ({
      x: rng.next() * W, y: rng.next() * H * 0.45,
      r: rng.range(0.6, 1.9), tw: rng.next() * TAU,
    }));
    this.cloudsFar = this.makeClouds(9, 40, 190, 0.35);
    this.cloudsNear = this.makeClouds(7, 300, 620, 0.8);
    this.ridgeFar = this.makeRidge(430, 90, 0.9);
    this.ridgeNear = this.makeRidge(545, 70, 1.7);
    this.windows = Array.from({ length: 130 }, () => ({
      x: rng.next() * W, y: rng.range(618, 692), on: rng.next() > 0.35,
    }));
    this.scroll = 0;
  }
  makeClouds(n: number, yLo: number, yHi: number, scale: number): Cloud[] {
    return Array.from({ length: n }, () => ({
      x: this.rng.next() * (W + 420) - 210,
      y: this.rng.range(yLo, yHi),
      s: this.rng.range(0.7, 1.5) * scale,
      puffs: Array.from({ length: 5 }, () => ({
        dx: this.rng.range(-70, 70), dy: this.rng.range(-16, 16),
        r: this.rng.range(26, 52),
      })),
    }));
  }
  makeRidge(baseY: number, amp: number, seedScale: number): RidgePoint[] {
    const pts: RidgePoint[] = [];
    for (let x = 0; x <= W + 160; x += 80) {
      pts.push({ x, y: baseY - Math.abs(Math.sin(x * 0.004 * seedScale)) * amp
        - this.rng.range(0, amp * 0.35) });
    }
    return pts;
  }
  update(dt: number, speed: number): void {
    this.scroll += speed * dt;
    for (const c of this.cloudsFar) { c.x -= speed * 0.12 * dt; this.wrapCloud(c); }
    for (const c of this.cloudsNear) { c.x -= speed * 0.38 * dt; this.wrapCloud(c); }
  }
  wrapCloud(c: Cloud): void { if (c.x < -320) { c.x = W + 260; c.y = this.rng.range(50, 620); } }
  draw(ctx: CanvasRenderingContext2D, time: number): void {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#141a4d");
    sky.addColorStop(0.38, "#4b2a7d");
    sky.addColorStop(0.66, "#b83a6e");
    sky.addColorStop(0.86, "#ff7e5f");
    sky.addColorStop(1, "#feb47b");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    for (const s of this.stars) {
      ctx.globalAlpha = 0.35 + 0.4 * Math.abs(Math.sin(time * 1.4 + s.tw));
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Sun with halo, low on the horizon.
    const sunX = W * 0.74, sunY = H * 0.60;
    const halo = ctx.createRadialGradient(sunX, sunY, 10, sunX, sunY, 330);
    halo.addColorStop(0, "rgba(255,214,150,0.85)");
    halo.addColorStop(0.35, "rgba(255,150,110,0.35)");
    halo.addColorStop(1, "rgba(255,120,110,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(sunX - 330, sunY - 330, 660, 660);
    ctx.fillStyle = "#ffe3ae";
    ctx.beginPath(); ctx.arc(sunX, sunY, 62, 0, TAU); ctx.fill();
    ctx.fillStyle = "rgba(255,126,95,0.55)";
    ctx.fillRect(sunX - 62, sunY + 16, 124, 7);
    ctx.fillRect(sunX - 62, sunY + 34, 124, 10);

    this.drawClouds(ctx, this.cloudsFar, "rgba(255,183,197,0.34)");
    this.drawRidge(ctx, this.ridgeFar, "#4a2b6e", this.scroll * 0.08);
    this.drawRidge(ctx, this.ridgeNear, "#2c1c4e", this.scroll * 0.18);
    this.drawSea(ctx, time);
    this.drawClouds(ctx, this.cloudsNear, "rgba(255,205,190,0.5)");
  }
  drawClouds(ctx: CanvasRenderingContext2D, clouds: Cloud[], color: string): void {
    ctx.fillStyle = color;
    for (const c of clouds) {
      for (const p of c.puffs) {
        ctx.beginPath();
        ctx.ellipse(c.x + p.dx * c.s, c.y + p.dy * c.s,
          p.r * c.s * 1.18, p.r * c.s * 0.78, 0, 0, TAU);
        ctx.fill();
      }
    }
  }
  drawRidge(ctx: CanvasRenderingContext2D, pts: RidgePoint[], color: string, offset: number): void {
    const shift = -(offset % 160);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-160, H);
    for (const p of pts) ctx.lineTo(p.x + shift, p.y);
    ctx.lineTo(W + 160, H);
    ctx.closePath();
    ctx.fill();
  }
  drawSea(ctx: CanvasRenderingContext2D, time: number): void {
    const sea = ctx.createLinearGradient(0, 600, 0, H);
    sea.addColorStop(0, "#3a2560");
    sea.addColorStop(1, "#171233");
    ctx.fillStyle = sea;
    ctx.fillRect(0, 600, W, H - 600);
    // Sun glitter path.
    ctx.fillStyle = "rgba(255,190,130,0.5)";
    for (let i = 0; i < 26; i++) {
      const y = 606 + i * 4.4;
      const wob = Math.sin(time * 2.2 + i * 1.7) * 14;
      const w = 26 + i * 5.5;
      ctx.globalAlpha = 0.34 - i * 0.009;
      ctx.fillRect(W * 0.74 - w / 2 + wob, y, w, 2.2);
    }
    ctx.globalAlpha = 1;
    // Distant shoreline city lights.
    for (const win of this.windows) {
      if (!win.on) continue;
      const x = ((win.x - this.scroll * 0.3) % W + W) % W;
      ctx.fillStyle = "rgba(255,214,150,0.85)";
      ctx.fillRect(x, win.y, 3, 4);
    }
  }
}

/** The courier plane: vector-drawn, tilts with vertical velocity. */
class Player {
  x = 0; y = 0; vx = 0; vy = 0; tilt = 0;
  radius = 30; invulnerable = 0; shield = false; propAngle = 0;
  constructor() { this.reset(); }
  reset() {
    this.x = 240; this.y = H / 2;
    this.vx = 0; this.vy = 0;
    this.tilt = 0;
    this.radius = 30;
    this.invulnerable = 0;
    this.shield = false;
    this.propAngle = 0;
  }
  update(dt: number, input: InputState, particles: Particles, rng: RNG, boosting: boolean): void {
    const accel = 2600;
    if (input.left) this.vx -= accel * dt;
    if (input.right) this.vx += accel * dt;
    if (input.up) this.vy -= accel * dt;
    if (input.down) this.vy += accel * dt;
    if (input.pointer) {
      this.vx += (input.pointer.x - this.x) * 9 * dt;
      this.vy += (input.pointer.y - this.y) * 11 * dt;
    }
    this.vx *= Math.pow(0.12, dt);
    this.vy *= Math.pow(0.12, dt);
    this.x = clamp(this.x + this.vx * dt, 70, W - 180);
    this.y = clamp(this.y + this.vy * dt, 118, H - 110);
    this.tilt = lerp(this.tilt, clamp(this.vy * 0.00085, -0.42, 0.42), 1 - Math.pow(0.001, dt));
    this.propAngle += dt * (boosting ? 95 : 55);
    if (this.invulnerable > 0) this.invulnerable -= dt;
    // Exhaust trail.
    const tailX = this.x - 52 * Math.cos(this.tilt);
    const tailY = this.y - 52 * Math.sin(this.tilt) + 6;
    particles.spawn(tailX, tailY,
      -260 - rng.range(0, 90), rng.range(-26, 26) + this.vy * 0.25,
      rng.range(0.3, boosting ? 0.85 : 0.55),
      rng.range(2.5, boosting ? 7 : 4.5),
      boosting ? rng.pick(["#ffd166", "#ff9e5f", "#fff3d6"])
               : rng.pick(["rgba(255,220,200,0.9)", "rgba(200,190,255,0.8)"]),
      -40, 0.94);
  }
  draw(ctx: CanvasRenderingContext2D, time: number): void {
    if (this.invulnerable > 0 && Math.floor(time * 14) % 2 === 0) {
      ctx.globalAlpha = 0.35;
    }
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.tilt);

    // Tail fin + rear wing.
    ctx.fillStyle = "#e6455a";
    ctx.beginPath();
    ctx.moveTo(-38, -4); ctx.lineTo(-62, -34); ctx.lineTo(-46, -36);
    ctx.lineTo(-26, -12); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#c9334b";
    ctx.beginPath();
    ctx.ellipse(-44, 8, 22, 7, -0.25, 0, TAU); ctx.fill();

    // Fuselage.
    const body = ctx.createLinearGradient(0, -20, 0, 22);
    body.addColorStop(0, "#fff4e0");
    body.addColorStop(0.55, "#ffd9a8");
    body.addColorStop(1, "#f2a65a");
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-56, 2);
    ctx.quadraticCurveTo(-30, -20, 18, -18);
    ctx.quadraticCurveTo(58, -14, 66, 0);
    ctx.quadraticCurveTo(58, 16, 14, 20);
    ctx.quadraticCurveTo(-34, 22, -56, 2);
    ctx.fill();
    // Racing stripe.
    ctx.fillStyle = "#e6455a";
    ctx.beginPath();
    ctx.moveTo(-52, 8);
    ctx.quadraticCurveTo(0, 18, 60, 6);
    ctx.quadraticCurveTo(30, 20, -20, 20);
    ctx.quadraticCurveTo(-44, 18, -52, 8);
    ctx.fill();

    // Main wing (near side).
    const wing = ctx.createLinearGradient(0, 0, 0, 46);
    wing.addColorStop(0, "#2ec4b6");
    wing.addColorStop(1, "#17877d");
    ctx.fillStyle = wing;
    ctx.beginPath();
    ctx.moveTo(-6, 6);
    ctx.quadraticCurveTo(26, 2, 40, 14);
    ctx.quadraticCurveTo(18, 44, -14, 46);
    ctx.quadraticCurveTo(-22, 24, -6, 6);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.beginPath();
    ctx.ellipse(10, 16, 20, 5, 0.5, 0, TAU); ctx.fill();

    // Cockpit + pilot silhouette.
    ctx.fillStyle = "#23304f";
    ctx.beginPath();
    ctx.ellipse(16, -14, 19, 11, -0.08, Math.PI, TAU);
    ctx.fill();
    ctx.fillStyle = "#8fd8ff";
    ctx.beginPath();
    ctx.ellipse(20, -17, 12, 6, -0.15, Math.PI, TAU);
    ctx.fill();
    ctx.fillStyle = "#f4c08a";
    ctx.beginPath(); ctx.arc(10, -15, 6.5, 0, TAU); ctx.fill();
    ctx.fillStyle = "#e6455a"; // scarf
    ctx.beginPath();
    ctx.moveTo(4, -12);
    ctx.quadraticCurveTo(-22, -16 + Math.sin(time * 9) * 4, -38, -6 + Math.sin(time * 9 + 1) * 5);
    ctx.quadraticCurveTo(-20, -4, 2, -6);
    ctx.closePath(); ctx.fill();

    // Nose + spinning propeller (motion-blur ellipse + blades).
    ctx.fillStyle = "#37415e";
    ctx.beginPath(); ctx.ellipse(64, 0, 9, 11, 0, 0, TAU); ctx.fill();
    ctx.save();
    ctx.translate(72, 0);
    ctx.fillStyle = "rgba(230,238,255,0.28)";
    ctx.beginPath(); ctx.ellipse(0, 0, 5, 40, 0, 0, TAU); ctx.fill();
    ctx.rotate(this.propAngle);
    ctx.fillStyle = "rgba(52,58,84,0.9)";
    ctx.beginPath(); ctx.ellipse(0, -24, 4.5, 24, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 24, 4.5, 24, 0, 0, TAU); ctx.fill();
    ctx.restore();

    ctx.restore();
    ctx.globalAlpha = 1;

    if (this.shield) {
      ctx.save();
      ctx.strokeStyle = "rgba(120,220,255,0.85)";
      ctx.lineWidth = 3;
      ctx.setLineDash([14, 10]);
      ctx.lineDashOffset = -time * 60;
      ctx.beginPath(); ctx.arc(this.x, this.y, 62, 0, TAU); ctx.stroke();
      ctx.fillStyle = "rgba(120,220,255,0.10)";
      ctx.fill();
      ctx.restore();
    }
  }
}

/** Obstacles: floating storm rocks and thunderheads. */
class Obstacle {
  kind: ObstacleKind; x: number; y: number; r: number; vx: number;
  bobPhase: number; baseY: number; spin: number; angle: number;
  flash = 0; passed = false; dead = false; jags: number[];
  constructor(rng: RNG, speed: number) {
    this.kind = rng.next() < 0.55 ? "rock" : "storm";
    this.x = W + 140;
    this.y = rng.range(110, H - 190);
    this.r = this.kind === "rock" ? rng.range(42, 74) : rng.range(52, 84);
    this.vx = -(speed + rng.range(0, 60));
    this.bobPhase = rng.next() * TAU;
    this.baseY = this.y;
    this.spin = rng.range(-0.25, 0.25);
    this.angle = rng.next() * TAU;
    this.jags = Array.from({ length: 9 }, () => rng.range(0.68, 1.12));
  }
  update(dt: number, time: number, speedScale: number): void {
    this.x += this.vx * speedScale * dt;
    this.y = this.baseY + Math.sin(time * 1.3 + this.bobPhase) * 14;
    this.angle += this.spin * dt;
    if (this.flash > 0) this.flash -= dt;
  }
  draw(ctx: CanvasRenderingContext2D, time: number): void {
    if (this.kind === "rock") this.drawRock(ctx);
    else this.drawStorm(ctx, time);
  }
  drawRock(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.angle);
    const rock = ctx.createLinearGradient(0, -this.r, 0, this.r);
    rock.addColorStop(0, "#6b5b8e");
    rock.addColorStop(0.6, "#463a66");
    rock.addColorStop(1, "#2b2145");
    ctx.fillStyle = rock;
    ctx.beginPath();
    this.jags.forEach((j, i) => {
      const a = (i / this.jags.length) * TAU;
      const px = Math.cos(a) * this.r * j;
      const py = Math.sin(a) * this.r * j * 0.88;
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    // Crystal cluster glowing in the rock.
    ctx.fillStyle = "#7df0ff";
    for (const [dx, dy, s] of [[-14, -10, 15], [8, -20, 20], [20, 2, 12]]) {
      ctx.beginPath();
      ctx.moveTo(dx, dy - s);
      ctx.lineTo(dx + s * 0.45, dy + s * 0.6);
      ctx.lineTo(dx - s * 0.45, dy + s * 0.6);
      ctx.closePath();
      ctx.globalAlpha = 0.9;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(255,190,170,0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, this.r * 0.92, Math.PI * 1.05, Math.PI * 1.55);
    ctx.stroke();
    ctx.restore();
  }
  drawStorm(ctx: CanvasRenderingContext2D, time: number): void {
    ctx.save();
    ctx.translate(this.x, this.y);
    const puffs = [[-46, 8, 40], [-14, -14, 50], [24, -8, 46], [52, 12, 34], [0, 16, 44]];
    for (const [dx, dy, r] of puffs) {
      const g = ctx.createRadialGradient(dx - 8, dy - 12, 6, dx, dy, r);
      g.addColorStop(0, "#5a5f8f");
      g.addColorStop(1, "#2e3054");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(dx * this.r / 62, dy * this.r / 62, r * this.r / 62, 0, TAU); ctx.fill();
    }
    // Lightning bolt, flickers on a timer.
    const lit = Math.sin(time * 7 + this.bobPhase * 3) > 0.72 || this.flash > 0;
    ctx.fillStyle = lit ? "#ffe95f" : "rgba(255,233,95,0.35)";
    ctx.beginPath();
    ctx.moveTo(6, 26); ctx.lineTo(-12, 66); ctx.lineTo(2, 66);
    ctx.lineTo(-8, 104); ctx.lineTo(24, 56); ctx.lineTo(8, 56);
    ctx.lineTo(22, 26);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

/** Collectibles: spinning star coins and the occasional shield orb. */
class Pickup {
  x: number; y: number; kind: PickupKind; r: number;
  phase: number; taken = false;
  constructor(x: number, y: number, kind: PickupKind = "coin") {
    this.x = x; this.y = y; this.kind = kind;
    this.r = kind === "coin" ? 17 : 21;
    this.phase = Math.random() * TAU;
  }
  update(dt: number, speed: number): void {
    this.x -= speed * dt;
    this.phase += dt * 5;
  }
  draw(ctx: CanvasRenderingContext2D, time: number): void {
    const bob = Math.sin(time * 3 + this.phase) * 4;
    ctx.save();
    ctx.translate(this.x, this.y + bob);
    if (this.kind === "shield") {
      const g = ctx.createRadialGradient(-5, -6, 3, 0, 0, 22);
      g.addColorStop(0, "#d8f6ff");
      g.addColorStop(1, "#2a9fd8");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 20, 0, TAU); ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, -11); ctx.lineTo(9, -5); ctx.lineTo(9, 4);
      ctx.quadraticCurveTo(9, 12, 0, 15);
      ctx.quadraticCurveTo(-9, 12, -9, 4);
      ctx.lineTo(-9, -5); ctx.closePath(); ctx.stroke();
    } else {
      const squish = Math.abs(Math.cos(this.phase)) * 0.75 + 0.25;
      ctx.scale(squish, 1);
      const g = ctx.createRadialGradient(-5, -6, 3, 0, 0, 19);
      g.addColorStop(0, "#fff3b0");
      g.addColorStop(0.6, "#ffd166");
      g.addColorStop(1, "#e08a1e");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 17, 0, TAU); ctx.fill();
      ctx.strokeStyle = "#b96a12";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, 12.5, 0, TAU); ctx.stroke();
      ctx.fillStyle = "#fff8dc";
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU - Math.PI / 2;
        const rad = i % 2 === 0 ? 8.5 : 3.8;
        const px = Math.cos(a) * rad, py = Math.sin(a) * rad;
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
}

/** Game orchestration: states, spawning, scoring, HUD, screens. */
class Game {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  rng: RNG; bg: Background; particles: Particles;
  player: Player; sound: SoundEngine; input: InputState;
  state: GameState; time: number; shake: number; best: number;
  obstacles: Obstacle[] = []; pickups: Pickup[] = [];
  score = 0; coins = 0; combo = 0; comboTimer = 0; lives = 3;
  distance = 0; elapsed = 0; boostEnergy = 100;
  spawnTimer = 0; coinTimer = 0; shieldTimer = 0; newBest = false;
  constructor(canvas: HTMLCanvasElement, seed = 20261221) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    this.rng = new RNG(seed);
    this.bg = new Background(new RNG(seed ^ 0x9e3779b9));
    this.particles = new Particles();
    this.player = new Player();
    this.sound = new SoundEngine();
    this.input = { left: false, right: false, up: false, down: false, boost: false, pointer: null };
    this.state = "menu"; // menu | playing | paused | gameover
    this.time = 0;
    this.shake = 0;
    this.best = Number(localStorage.getItem("sky-courier-best") || 0);
    this.resetRun();
    this.bindInput();
  }
  resetRun() {
    this.player.reset();
    this.obstacles = [];
    this.pickups = [];
    this.score = 0;
    this.coins = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.lives = 3;
    this.distance = 0;
    this.elapsed = 0;
    this.boostEnergy = 100;
    this.spawnTimer = 0.6;
    this.coinTimer = 1.1;
    this.shieldTimer = 14;
    this.newBest = false;
  }
  get speed() { return 330 + Math.min(this.elapsed * 7.5, 330); }
  get level() { return 1 + Math.floor(this.elapsed / 18); }

  bindInput() {
    const key = (down) => (e) => {
      const k = e.key.toLowerCase();
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
      if (k === "arrowleft" || k === "a") this.input.left = down;
      if (k === "arrowright" || k === "d") this.input.right = down;
      if (k === "arrowup" || k === "w") this.input.up = down;
      if (k === "arrowdown" || k === "s") this.input.down = down;
      if (k === " ") this.input.boost = down;
      if (!down) return;
      this.sound.unlock();
      if (k === "enter") this.primaryAction();
      if (k === "p" && (this.state === "playing" || this.state === "paused")) {
        this.state = this.state === "playing" ? "paused" : "playing";
      }
      if (k === "m") this.sound.muted = !this.sound.muted;
    };
    window.addEventListener("keydown", key(true));
    window.addEventListener("keyup", key(false));
    const toGame = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) / rect.width * W,
        y: (e.clientY - rect.top) / rect.height * H,
      };
    };
    this.canvas.addEventListener("pointerdown", (e) => {
      this.sound.unlock();
      if (this.state !== "playing") { this.primaryAction(); return; }
      this.input.pointer = toGame(e);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (this.input.pointer) this.input.pointer = toGame(e);
    });
    window.addEventListener("pointerup", () => { this.input.pointer = null; });
  }
  primaryAction() {
    if (this.state === "menu" || this.state === "gameover") {
      this.resetRun();
      this.state = "playing";
    } else if (this.state === "paused") {
      this.state = "playing";
    }
  }

  spawnObstacle() {
    this.obstacles.push(new Obstacle(this.rng, this.speed));
    const interval = clamp(1.55 - this.elapsed * 0.016, 0.72, 1.55);
    this.spawnTimer = interval * this.rng.range(0.8, 1.25);
  }
  spawnCoinPattern() {
    const pattern = this.rng.pick(["arc", "line", "wave", "ring"]);
    const cx = W + 120;
    const cy = this.rng.range(150, H - 260);
    const n = pattern === "ring" ? 10 : 7;
    for (let i = 0; i < n; i++) {
      let x = cx + i * 52, y = cy;
      if (pattern === "arc") y = cy - Math.sin((i / (n - 1)) * Math.PI) * 95;
      if (pattern === "wave") y = cy + Math.sin(i * 0.95) * 58;
      if (pattern === "ring") {
        const a = (i / n) * TAU;
        x = cx + 120 + Math.cos(a) * 86;
        y = cy + Math.sin(a) * 86;
      }
      this.pickups.push(new Pickup(x, clamp(y, 80, H - 150)));
    }
    this.coinTimer = this.rng.range(2.4, 4.2);
  }

  update(dt) {
    this.time += dt;
    const boosting = this.state === "playing" && this.input.boost && this.boostEnergy > 1;
    const worldSpeed = this.state === "playing"
      ? this.speed * (boosting ? 1.65 : 1)
      : 150;
    this.bg.update(dt, worldSpeed);
    this.particles.update(dt);
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 26);

    if (this.state === "menu") {
      this.player.y = H / 2 + Math.sin(this.time * 1.6) * 26;
      this.player.tilt = Math.cos(this.time * 1.6) * 0.08;
      this.player.propAngle += dt * 55;
      return;
    }
    if (this.state !== "playing") return;

    this.elapsed += dt;
    this.distance += worldSpeed * dt / 14;
    this.score += dt * (boosting ? 26 : 12);
    if (boosting) this.boostEnergy = Math.max(0, this.boostEnergy - dt * 34);
    else this.boostEnergy = Math.min(100, this.boostEnergy + dt * 13);
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.combo = 0;
    }

    this.player.update(dt, this.input, this.particles, this.rng, boosting);
    if (boosting && this.rng.next() < 0.7) {
      this.particles.spawn(W + 20, this.rng.range(30, H - 60),
        -worldSpeed * 2.4, 0, 0.32, 2, "rgba(255,255,255,0.75)", 0, 1);
    }

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) this.spawnObstacle();
    this.coinTimer -= dt;
    if (this.coinTimer <= 0) this.spawnCoinPattern();
    this.shieldTimer -= dt;
    if (this.shieldTimer <= 0) {
      this.pickups.push(new Pickup(W + 90, this.rng.range(140, H - 240), "shield"));
      this.shieldTimer = this.rng.range(16, 26);
    }

    const speedScale = worldSpeed / this.speed;
    for (const o of this.obstacles) {
      o.update(dt, this.time, speedScale);
      if (!o.passed && o.x < this.player.x - o.r) {
        o.passed = true;
        this.score += 25;
      }
      const dx = o.x - this.player.x, dy = o.y - this.player.y;
      const hitDist = o.r * 0.78 + this.player.radius * 0.72;
      if (dx * dx + dy * dy < hitDist * hitDist) this.onHit(o);
    }
    this.obstacles = this.obstacles.filter((o) => o.x > -220 && !o.dead);

    for (const p of this.pickups) {
      p.update(dt, worldSpeed);
      const dx = p.x - this.player.x, dy = p.y - this.player.y;
      // Gentle magnet so near-misses still feel generous.
      if (dx * dx + dy * dy < 130 * 130) {
        p.x -= dx * dt * 4.5;
        p.y -= dy * dt * 4.5;
      }
      if (dx * dx + dy * dy < (p.r + 38) ** 2) this.onPickup(p);
    }
    this.pickups = this.pickups.filter((p) => p.x > -80 && !p.taken);
  }

  onPickup(p: Pickup): void {
    p.taken = true;
    if (p.kind === "shield") {
      this.player.shield = true;
      this.sound.shield();
      this.particles.burst(p.x, p.y, 26, ["#7df0ff", "#d8f6ff", "#2a9fd8"], 240, this.rng);
      return;
    }
    this.coins += 1;
    this.combo += 1;
    this.comboTimer = 2.6;
    this.score += 50 + Math.min(this.combo, 20) * 5;
    this.sound.coin(this.combo);
    this.particles.burst(p.x, p.y, 14, ["#ffd166", "#fff3b0", "#ff9e5f"], 200, this.rng);
  }

  onHit(obstacle: Obstacle): void {
    if (this.player.invulnerable > 0) return;
    obstacle.dead = true;
    this.shake = 13;
    this.particles.burst(this.player.x, this.player.y, 34,
      ["#ff6b5e", "#ffd166", "#8a7bb8", "#fff3d6"], 330, this.rng);
    if (this.player.shield) {
      this.player.shield = false;
      this.player.invulnerable = 1.6;
      this.sound.thunder();
      return;
    }
    this.lives -= 1;
    this.combo = 0;
    this.player.invulnerable = 1.8;
    this.sound.hit();
    if (this.lives <= 0) {
      this.state = "gameover";
      this.sound.gameOver();
      const final = Math.floor(this.score);
      if (final > this.best) {
        this.best = final;
        this.newBest = true;
        localStorage.setItem("sky-courier-best", String(final));
      }
    }
  }

  /** Simple autopilot used only for deterministic demo/screenshot scenes. */
  autopilot() {
    const p = this.player;
    let targetY = H / 2 + Math.sin(this.time * 0.9) * 110;
    let bestCoin: Pickup | null = null;
    let bestDx = 1e9;
    for (const c of this.pickups) {
      const dx = c.x - p.x;
      if (dx > -20 && dx < bestDx) { bestDx = dx; bestCoin = c; }
    }
    if (bestCoin) targetY = bestCoin.y;
    for (const o of this.obstacles) {
      const dx = o.x - p.x;
      if (dx > 0 && dx < 330 && Math.abs(o.y - p.y) < o.r + 95) {
        targetY = o.y > H / 2 ? o.y - o.r - 150 : o.y + o.r + 150;
      }
    }
    targetY = clamp(targetY, 175, 505);
    this.input.up = targetY < p.y - 14;
    this.input.down = targetY > p.y + 14;
    this.input.boost = this.boostEnergy > 55 && bestDx > 420;
  }

  draw() {
    const ctx = this.ctx;
    ctx.save();
    if (this.shake > 0) {
      ctx.translate(this.rng.range(-this.shake, this.shake),
                    this.rng.range(-this.shake, this.shake));
    }
    this.bg.draw(ctx, this.time);
    for (const p of this.pickups) p.draw(ctx, this.time);
    for (const o of this.obstacles) o.draw(ctx, this.time);
    this.particles.draw(ctx);
    if (this.state !== "gameover" || this.lives > 0) this.player.draw(ctx, this.time);
    ctx.restore();

    if (this.state === "playing" || this.state === "paused") this.drawHUD(ctx);
    if (this.state === "menu") this.drawMenu(ctx);
    if (this.state === "paused") this.drawCenterCard(ctx, "PAUSED", "Press P or Enter to keep flying");
    if (this.state === "gameover") this.drawGameOver(ctx);
  }

  drawHUD(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.fillStyle = "rgba(16,14,44,0.42)";
    ctx.beginPath();
    ctx.roundRect(18, 16, W - 36, 62, 16);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 30px 'Segoe UI', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(`SCORE ${Math.floor(this.score).toLocaleString()}`, 38, 48);
    ctx.font = "600 22px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#ffd166";
    ctx.fillText(`★ ${this.coins}`, 400, 48);
    if (this.combo >= 3) {
      ctx.fillStyle = "#ff9e5f";
      ctx.fillText(`COMBO ×${this.combo}`, 505, 48);
    }
    ctx.fillStyle = "#cfd3ff";
    ctx.fillText(`${Math.floor(this.distance)} m · LV ${this.level}`, 720, 48);
    // Lives as hearts.
    ctx.font = "26px 'Segoe UI', sans-serif";
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i < this.lives ? "#ff5e7a" : "rgba(255,255,255,0.22)";
      ctx.fillText("♥", 1010 + i * 38, 48);
    }
    // Boost meter.
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.beginPath(); ctx.roundRect(1132, 34, 112, 14, 7); ctx.fill();
    const grad = ctx.createLinearGradient(1132, 0, 1244, 0);
    grad.addColorStop(0, "#2ec4b6");
    grad.addColorStop(1, "#ffd166");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(1132, 34, 112 * this.boostEnergy / 100, 14, 7);
    ctx.fill();
    ctx.font = "600 12px 'Segoe UI', sans-serif";
    ctx.fillStyle = "#cfd3ff";
    ctx.fillText("BOOST", 1132, 62);
    ctx.restore();
  }

  drawMenu(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.textAlign = "center";
    ctx.shadowColor = "rgba(20,10,50,0.55)";
    ctx.shadowBlur = 18;
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 96px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("SKY COURIER", W / 2, 196);
    ctx.shadowBlur = 0;
    ctx.font = "600 30px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#ffe3ae";
    ctx.fillText("— NEON SKIES —", W / 2, 248);
    ctx.font = "500 24px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fillText("Dodge the storm rocks. Chase the coin arcs. Deliver the mail by sunset.", W / 2, 306);

    const pulse = 1 + Math.sin(this.time * 3.2) * 0.025;
    ctx.save();
    ctx.translate(W / 2, 512);
    ctx.scale(pulse, pulse);
    const btn = ctx.createLinearGradient(-170, 0, 170, 0);
    btn.addColorStop(0, "#e6455a");
    btn.addColorStop(1, "#ff9e5f");
    ctx.fillStyle = btn;
    ctx.beginPath(); ctx.roundRect(-170, -36, 340, 72, 36); ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 30px 'Segoe UI', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText("▶  TAKE OFF", 0, 2);
    ctx.restore();

    ctx.font = "500 20px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillText("Arrows / WASD fly · Space boost · P pause · M mute", W / 2, 592);
    if (this.best > 0) {
      ctx.fillStyle = "#ffd166";
      ctx.fillText(`Best score: ${this.best.toLocaleString()}`, W / 2, 630);
    }
    ctx.restore();
  }

  drawCenterCard(ctx: CanvasRenderingContext2D, title: string, subtitle: string): void {
    ctx.save();
    ctx.fillStyle = "rgba(12,10,36,0.55)";
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 64px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(title, W / 2, H / 2 - 16);
    ctx.font = "500 24px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#cfd3ff";
    ctx.fillText(subtitle, W / 2, H / 2 + 40);
    ctx.restore();
  }

  drawGameOver(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.fillStyle = "rgba(12,10,36,0.48)";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(22,18,58,0.92)";
    ctx.beginPath(); ctx.roundRect(W / 2 - 300, 150, 600, 420, 28); ctx.fill();
    ctx.strokeStyle = "rgba(255,158,95,0.6)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 58px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("FLIGHT OVER", W / 2, 238);
    if (this.newBest) {
      ctx.fillStyle = "#ffd166";
      ctx.font = "800 26px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("★ NEW BEST! ★", W / 2, 282);
    }
    ctx.font = "600 28px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#cfd3ff";
    const rows = [
      ["Score", Math.floor(this.score).toLocaleString()],
      ["Coins collected", String(this.coins)],
      ["Distance", `${Math.floor(this.distance)} m`],
      ["Best score", this.best.toLocaleString()],
    ];
    rows.forEach(([label, value], i) => {
      const y = 340 + i * 46;
      ctx.textAlign = "left";
      ctx.fillText(label, W / 2 - 210, y);
      ctx.textAlign = "right";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(value, W / 2 + 210, y);
      ctx.fillStyle = "#cfd3ff";
    });
    ctx.textAlign = "center";
    ctx.font = "700 24px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#ffe3ae";
    ctx.fillText("Press Enter or click to fly again", W / 2, 528);
    ctx.restore();
  }

  run() {
    let last = performance.now();
    const frame = (now) => {
      const dt = clamp((now - last) / 1000, 0, 1 / 30);
      last = now;
      if (this.state !== "paused") this.update(dt);
      this.draw();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

/* Boot. URL params (?scene=menu|play|boost|gameover&seed=N) render one
   deterministic frame — used for the README screenshots, harmless in play. */
(function boot() {
  const canvas = document.getElementById("game") as HTMLCanvasElement;
  const params = new URLSearchParams(location.search);
  const seed = Number(params.get("seed") || 20261221);
  const game = new Game(canvas, seed);
  const scene = params.get("scene");
  if (!scene) { game.run(); return; }

  const step = (seconds: number, autopilot = false): void => {
    const dt = 1 / 60;
    for (let t = 0; t < seconds; t += dt) {
      if (autopilot) game.autopilot();
      game.update(dt);
    }
  };
  if (scene === "menu") {
    step(2.4);
  } else if (scene === "play" || scene === "boost" || scene === "gameover") {
    game.state = "playing";
    step(scene === "boost" ? 16 : 11, true);
    if (scene === "boost") {
      game.input.boost = true;
      game.boostEnergy = 78;
      step(0.55, true);
    }
    if (scene === "gameover") {
      game.lives = 1;
      game.player.shield = false;
      game.player.invulnerable = 0;
      const rock = new Obstacle(game.rng, game.speed);
      rock.x = game.player.x; rock.y = game.player.y; rock.baseY = rock.y;
      game.onHit(rock);
      step(0.4);
    }
  }
  game.draw();
})();
