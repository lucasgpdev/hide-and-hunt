import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { getSkin, type HairLook, type SkinLook, type Team } from '@hh/shared';
import { settingsStore } from '../../settings/settings';
import { plastic } from '../style/visualStyle';
import { createAccessory } from './accessories';
import { resolveLook } from './AnimatedCharacter';

/** O que o avatar precisa de qualquer personagem (com esqueleto ou de blocos). */
export interface CharacterRig {
  readonly root: THREE.Group;
  readonly rightHand: THREE.Object3D | null;
  onStep: ((speed: number) => void) | null;
  readonly emoting: boolean;
  readonly availableEmotes: string[];
  playEmote(name: string): boolean;
  update(dt: number, speed: number, grounded: boolean): void;
  dispose(): void;
}

/*
 * Medidas do boneco (1 "peça" = 0,345 m; altura total 1,8 m):
 * pernas 1×2×1, tronco 2×2×1, braços 1×2×1 e cabeça arredondada.
 */
const U = 0.345;
const HIP_Y = 2 * U;
const SHOULDER_Y = 4 * U;
const HEAD_H = 0.4;

const geometryCache = new Map<string, THREE.BufferGeometry>();
function block(w: number, h: number, d: number, radius = 0.025): THREE.BufferGeometry {
  const key = `${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${radius}`;
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = new RoundedBoxGeometry(w, h, d, 3, radius);
    geometryCache.set(key, geometry);
  }
  return geometry;
}

const SKIN_TONES = ['#f6d2b0', '#eab98f', '#d39a6c', '#b77a4f', '#8d5a37', '#6a4128'];
const HIDER_SHIRTS = ['#3a9bff', '#ff5a5f', '#4caf50', '#ffb02e', '#8a63d2', '#2fb5ad', '#ff7aa8'];
const PANTS = ['#2a3a6b', '#3f3f46', '#5e3d28', '#1e4f9c', '#27272b'];
const HAIRS: HairLook[] = ['parted', 'buns', 'buzzed', 'long', 'beard', 'buzzed_female'];
const HAIR_TINTS = ['#3b2618', '#5a3a22', '#1d1a18', '#a3743f', '#d8b25a', '#7a2f1e'];

type Face = 'smile' | 'grin' | 'calm' | 'focused' | 'sly';
const HIDER_FACES: Face[] = ['smile', 'grin', 'calm', 'sly'];

/** Rosto pintado (transparente fora dos traços): olhos ovais, sobrancelhas e boca. */
const faceCache = new Map<string, THREE.CanvasTexture>();
function faceTexture(face: Face, eyeColor: string): THREE.CanvasTexture {
  const key = `${face}:${eyeColor}`;
  const cached = faceCache.get(key);
  if (cached) return cached;
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext('2d')!;
  ctx.lineCap = 'round';
  // Olhos: ovais com brilho branco.
  const eyeY = face === 'calm' ? 0.44 : 0.42;
  for (const x of [0.36, 0.64]) {
    ctx.fillStyle = eyeColor;
    ctx.beginPath();
    if (face === 'calm') ctx.ellipse(s * x, s * eyeY, s * 0.055, s * 0.03, 0, 0, Math.PI * 2);
    else ctx.ellipse(s * x, s * eyeY, s * 0.045, s * 0.075, 0, 0, Math.PI * 2);
    ctx.fill();
    if (face !== 'calm') {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.arc(s * (x + 0.015), s * (eyeY - 0.03), s * 0.016, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.strokeStyle = '#1b1b1f';
  // Sobrancelhas: determinadas (caçador) ou desconfiadas.
  if (face === 'focused' || face === 'sly') {
    ctx.lineWidth = s * 0.03;
    for (const [x, dir] of [
      [0.36, 1],
      [0.64, -1],
    ] as const) {
      ctx.beginPath();
      const tilt = face === 'focused' ? 0.03 : dir > 0 ? 0.02 : -0.02;
      ctx.moveTo(s * (x - 0.06), s * (0.31 - tilt * dir));
      ctx.lineTo(s * (x + 0.06), s * (0.31 + tilt * dir));
      ctx.stroke();
    }
  }
  // Boca.
  ctx.lineWidth = s * 0.03;
  ctx.beginPath();
  switch (face) {
    case 'smile':
      ctx.arc(s * 0.5, s * 0.52, s * 0.15, Math.PI * 0.18, Math.PI * 0.82);
      ctx.stroke();
      break;
    case 'grin':
      ctx.fillStyle = '#1b1b1f';
      ctx.moveTo(s * 0.34, s * 0.6);
      ctx.quadraticCurveTo(s * 0.5, s * 0.82, s * 0.66, s * 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(s * 0.38, s * 0.6, s * 0.24, s * 0.035);
      break;
    case 'calm':
      ctx.arc(s * 0.5, s * 0.55, s * 0.09, Math.PI * 0.2, Math.PI * 0.8);
      ctx.stroke();
      break;
    case 'focused':
      ctx.moveTo(s * 0.4, s * 0.66);
      ctx.lineTo(s * 0.6, s * 0.66);
      ctx.stroke();
      break;
    case 'sly':
      ctx.moveTo(s * 0.38, s * 0.66);
      ctx.quadraticCurveTo(s * 0.52, s * 0.72, s * 0.64, s * 0.6);
      ctx.stroke();
      break;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  faceCache.set(key, texture);
  return texture;
}

/** Pose de um quadro: rotações das articulações e deslocamento do corpo. */
interface Pose {
  lArmX: number;
  lArmZ: number;
  rArmX: number;
  rArmZ: number;
  lLegX: number;
  rLegX: number;
  headX: number;
  headY: number;
  upperX: number;
  upperY: number;
  rootY: number;
  rootYaw: number;
}

const zeroPose = (): Pose => ({ lArmX: 0, lArmZ: 0, rArmX: 0, rArmZ: 0, lLegX: 0, rLegX: 0, headX: 0, headY: 0, upperX: 0, upperY: 0, rootY: 0, rootYaw: 0 });

type EmoteFn = (t: number, pose: Pose) => void;
interface EmoteDef {
  duration: number;
  pose: EmoteFn;
}

/** Emotes animados por código (todos os emotes do jogo funcionam no boneco de blocos). */
const EMOTES: Record<string, EmoteDef> = {
  wave: {
    duration: 1.8,
    pose: (t, p) => {
      p.rArmZ = 2.7 + Math.sin(t * 13) * 0.35;
      p.rArmX = -0.15;
      p.headY = -0.15;
      p.headX = -0.08;
    },
  },
  dance: {
    duration: 4,
    pose: (t, p) => {
      const beat = t * 8;
      p.lArmZ = -1.4 - Math.sin(beat) * 1.1;
      p.rArmZ = 1.4 - Math.sin(beat) * 1.1;
      p.lLegX = Math.sin(beat) * 0.35;
      p.rLegX = -Math.sin(beat) * 0.35;
      p.rootY = Math.abs(Math.sin(beat)) * 0.08;
      p.rootYaw = Math.sin(t * 3) * 0.5;
      p.headX = Math.sin(beat * 2) * 0.1;
    },
  },
  yes: {
    duration: 1.2,
    pose: (t, p) => {
      p.headX = Math.max(0, Math.sin(t * 13)) * 0.4;
    },
  },
  no: {
    duration: 1.2,
    pose: (t, p) => {
      p.headY = Math.sin(t * 13) * 0.5;
      p.lArmZ = -0.15;
      p.rArmZ = 0.15;
    },
  },
  thumbs: {
    duration: 1.6,
    pose: (_t, p) => {
      p.rArmX = -1.45;
      p.rArmZ = -0.15;
      p.headX = -0.1;
      p.headY = 0.12;
    },
  },
  jump: {
    duration: 1.1,
    pose: (t, p) => {
      const hop = Math.max(0, Math.sin((t / 0.55) * Math.PI));
      p.rootY = hop * 0.55;
      p.lArmZ = -2.8 * Math.min(1, t * 6);
      p.rArmZ = 2.8 * Math.min(1, t * 6);
      p.lLegX = -hop * 0.4;
      p.rLegX = hop * 0.4;
    },
  },
  sit: {
    duration: 6,
    pose: (_t, p) => {
      p.lLegX = -Math.PI / 2;
      p.rLegX = -Math.PI / 2;
      p.rootY = -(HIP_Y - U / 2);
      p.lArmX = -0.35;
      p.rArmX = -0.35;
      p.upperX = -0.05;
    },
  },
  crouch: {
    duration: 5,
    pose: (t, p) => {
      p.rootY = -0.3;
      p.lLegX = -0.75;
      p.rLegX = -0.55;
      p.upperX = 0.55;
      p.lArmX = -0.9;
      p.rArmX = -0.7;
      p.headX = -0.45;
      p.headY = Math.sin(t * 1.5) * 0.35;
    },
  },
  punch: {
    duration: 0.9,
    pose: (t, p) => {
      const hit = Math.sin(Math.min(1, t / 0.45) * Math.PI);
      p.rArmX = -0.4 - hit * 1.2;
      p.upperY = hit * 0.45;
      p.lArmX = -0.6;
      p.lArmZ = -0.2;
    },
  },
  spell: {
    duration: 1.6,
    pose: (t, p) => {
      const charge = Math.min(1, t * 3);
      p.lArmX = -1.5 * charge;
      p.rArmX = -1.5 * charge;
      p.lArmZ = 0.25 + Math.sin(t * 30) * 0.05;
      p.rArmZ = -0.25 - Math.sin(t * 30) * 0.05;
      p.upperX = 0.1;
    },
  },
};

/**
 * Boneco de blocos (estilo jogo de construir): pernas, tronco, braços e cabeça
 * arredondada, cada parte girando na sua articulação. A animação é toda por
 * código — andar, correr, pular, cair e os emotes.
 */
export class BlockyCharacter implements CharacterRig {
  readonly root = new THREE.Group();
  /** Ponto da mão direita (a lanterna do caçador vai aqui). */
  readonly rightHand = new THREE.Object3D();
  readonly head = new THREE.Group();
  onStep: ((speed: number) => void) | null = null;
  /** Cores da camisa e da pele (a mão em 1ª pessoa usa as mesmas). */
  readonly colors: { shirt: string; accent: string; skin: string };
  private readonly body = new THREE.Group();
  private readonly upper = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private readonly owned: { dispose(): void }[] = [];
  private readonly pose = zeroPose();
  private readonly holdsTool: boolean;
  private phase = 0;
  private move = 0;
  private airborne = 0;
  private airTime = 0;
  private landDip = 0;
  private idleTime = Math.random() * 10;
  private lastSide = 1;
  private emote: { def: EmoteDef; t: number; weight: number } | null = null;

  constructor(skinId: string, team: Team | null, seed = 0) {
    const skin = getSkin(skinId);
    const look: SkinLook | null = resolveLook(skinId, team, seed);
    const hunter = team === 'HUNTERS';
    this.holdsTool = hunter;
    const pick = <T>(list: readonly T[], offset = 0): T => list[(Math.abs(seed) + offset) % list.length]!;

    // Cores: a skin manda; sem skin, cada jogador ganha uma combinação própria.
    const skinTone = look?.skinTint ?? pick(SKIN_TONES, 3);
    const custom = skinId !== 'default';
    const shirt = custom ? (look?.outfitTint ?? skin.color) : hunter ? '#2a3a6b' : pick(HIDER_SHIRTS);
    const accent = custom ? skin.accent : hunter ? '#ff8a3d' : '#f8f8f8';
    const pants = custom ? new THREE.Color(skin.color).multiplyScalar(0.55).getStyle() : hunter ? '#27272b' : pick(PANTS, 1);
    const shoes = '#1b1b1f';
    const glowEyes = look?.accessories?.includes('glow_eyes') ?? false;
    const face: Face = hunter ? 'focused' : pick(HIDER_FACES, 2);
    this.colors = { shirt, accent, skin: skinTone };

    const skinMat = plastic(skinTone, 0.55);
    const shirtMat = plastic(shirt, 0.6);
    const accentMat = plastic(accent, 0.45);
    const pantsMat = plastic(pants, 0.65);
    const shoeMat = plastic(shoes, 0.5);

    // Pernas (articulação no quadril), com sapato.
    for (const [leg, side] of [
      [this.leftLeg, -1],
      [this.rightLeg, 1],
    ] as const) {
      leg.position.set(side * U * 0.5, HIP_Y, 0);
      leg.add(part(block(U * 0.98, U * 1.7, U * 0.98), pantsMat, 0, -U * 0.85, 0));
      leg.add(part(block(U, U * 0.32, U * 1.08, 0.03), shoeMat, 0, -U * 1.84, 0.015));
      this.body.add(leg);
    }

    // Tronco, cinto e detalhe da camisa.
    const torsoY = HIP_Y + U;
    this.upper.position.y = HIP_Y;
    this.upper.add(part(block(U * 2, U * 2, U, 0.035), shirtMat, 0, torsoY - HIP_Y, 0));
    this.upper.add(part(block(U * 2.02, U * 0.16, U * 1.02, 0.02), pantsMat, 0, U * 0.1, 0));
    if (hunter) {
      // Colete com faixa refletiva e distintivo.
      this.upper.add(part(block(U * 2.04, U * 0.14, U * 1.04, 0.02), accentMat, 0, U * 1.05, 0));
      this.upper.add(part(block(U * 0.32, U * 0.38, 0.04, 0.012), plastic('#ffc93c', 0.3), -U * 0.48, U * 1.5, U * 0.52));
    } else {
      // Gola em V da camiseta.
      const collar = part(block(U * 0.5, U * 0.5, 0.03, 0.01), skinMat, 0, U * 2 - 0.02, U * 0.5);
      collar.rotation.z = Math.PI / 4;
      this.upper.add(collar);
      this.upper.add(part(block(U * 2.02, U * 0.12, U * 1.02, 0.02), accentMat, 0, U * 1.3, 0));
    }
    this.body.add(this.upper);

    // Braços (articulação no ombro): manga curta e mão de pele.
    const shoulderLocal = SHOULDER_Y - HIP_Y - U * 0.5;
    for (const [arm, side] of [
      [this.leftArm, -1],
      [this.rightArm, 1],
    ] as const) {
      arm.position.set(side * U * 1.5, shoulderLocal, 0);
      arm.add(part(block(U * 0.98, U * 0.75, U * 0.98), shirtMat, 0, U * 0.5 - U * 0.375, 0));
      arm.add(part(block(U * 0.94, U * 1.28, U * 0.94), skinMat, 0, U * 0.5 - U * 0.75 - U * 0.64, 0));
      this.upper.add(arm);
    }
    this.rightHand.position.set(0, -U * 1.45, 0);
    this.rightArm.add(this.rightHand);

    // Cabeça arredondada com rosto pintado.
    this.head.position.y = SHOULDER_Y - HIP_Y;
    const hidesHead = (look?.accessories ?? []).some((a) => a === 'rabbit_head' || a === 'pumpkin_head');
    const headMesh = part(block(U * 1.2, HEAD_H, U * 1.15, 0.09), skinMat, 0, HEAD_H / 2 + 0.01, 0);
    const faceMat = new THREE.MeshStandardMaterial({
      map: faceTexture(face, glowEyes ? (look?.glow ?? '#7cf2ff') : '#1b1b1f'),
      transparent: true,
      alphaTest: 0.4,
      roughness: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    if (glowEyes) {
      faceMat.emissive = new THREE.Color('#ffffff');
      faceMat.emissiveMap = faceMat.map;
      faceMat.emissiveIntensity = 1.4;
    }
    this.owned.push(faceMat);
    const facePlane = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), faceMat);
    this.owned.push(facePlane.geometry);
    facePlane.userData.noOutline = true;
    facePlane.position.set(0, HEAD_H / 2 + 0.01, (U * 1.15) / 2 + 0.002);
    if (!hidesHead) this.head.add(headMesh, facePlane);
    this.upper.add(this.head);

    if (!hidesHead) {
      if (hunter && !look?.accessories?.length) this.addCap(accent, shirt);
      else this.addHair(look?.hair ?? (custom ? 'none' : pick(HAIRS, 4)), look?.hairTint ?? pick(HAIR_TINTS, 5));
    }
    // Contorno escuro fino (visual de desenho animado), menos na qualidade baixa.
    if (settingsStore.get().graphics !== 'low') addOutlines(this.body);
    this.addAccessories(look);

    this.root.add(this.body);
    this.root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.outline) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    facePlane.castShadow = false;
  }

  get emoting(): boolean {
    return this.emote !== null;
  }

  get availableEmotes(): string[] {
    return Object.keys(EMOTES);
  }

  playEmote(name: string): boolean {
    const def = EMOTES[name];
    if (!def) return false;
    this.emote = { def, t: 0, weight: this.emote?.weight ?? 0 };
    return true;
  }

  update(dt: number, speed: number, grounded: boolean): void {
    if (dt <= 0) return;
    // Andar cancela emotes longos (não desliza sentado).
    if (this.emote && speed > 0.9 && this.emote.t > 0.25) this.emote.t = Math.max(this.emote.t, this.emote.def.duration - 0.2);

    // Ar e aterrissagem.
    if (!grounded) this.airTime += dt;
    else if (this.airTime > 0) {
      if (this.airTime > 0.25) this.landDip = Math.min(1, 0.4 + this.airTime * 0.6);
      this.airTime = 0;
    }
    this.airborne += ((grounded ? 0 : 1) - this.airborne) * Math.min(1, dt * (grounded ? 14 : 8));
    this.landDip = Math.max(0, this.landDip - dt * 5);

    // Passada: frequência pela velocidade, amplitude cresce até correr.
    const target = THREE.MathUtils.clamp(speed / 2.2, 0, 1);
    this.move += (target - this.move) * Math.min(1, dt * 10);
    if (grounded) this.phase += dt * (3 + speed * 1.85);
    const swing = Math.sin(this.phase) * (0.45 + Math.min(1, speed / 6) * 0.55) * this.move;
    const side = Math.sign(Math.sin(this.phase)) || this.lastSide;
    if (side !== this.lastSide && grounded && speed > 0.6) this.onStep?.(speed);
    this.lastSide = side;

    this.idleTime += dt;
    const p = this.pose;
    const idle = 1 - this.move;
    const breathe = Math.sin(this.idleTime * 1.8);
    p.lLegX = swing;
    p.rLegX = -swing;
    p.lArmX = -swing * 0.95;
    p.rArmX = swing * 0.95;
    p.lArmZ = -0.04 - breathe * 0.025 * idle;
    p.rArmZ = 0.04 + breathe * 0.025 * idle;
    p.headX = 0;
    p.headY = Math.sin(this.idleTime * 0.45) * 0.18 * idle;
    p.upperX = 0;
    p.upperY = 0;
    p.rootY = Math.abs(Math.sin(this.phase)) * 0.035 * this.move;
    p.rootYaw = 0;

    // Pulo/queda: os dois braços para cima e as pernas abertas para frente e para trás.
    const air = this.airborne;
    if (air > 0.01) {
      p.lArmX = lerp(p.lArmX, -2.95, air);
      p.rArmX = lerp(p.rArmX, -2.95, air);
      p.lArmZ = lerp(p.lArmZ, -0.12, air);
      p.rArmZ = lerp(p.rArmZ, 0.12, air);
      p.lLegX = lerp(p.lLegX, -0.35, air);
      p.rLegX = lerp(p.rLegX, 0.25, air);
    }
    // Caçador: braço direito estendido segurando a lanterna.
    if (this.holdsTool) {
      p.rArmX = -Math.PI / 2 + swing * 0.12;
      p.rArmZ = 0;
    }
    p.rootY -= Math.sin(this.landDip * Math.PI) * 0.08;

    // Emote por cima da locomoção, com entrada e saída suaves.
    if (this.emote) {
      const e = this.emote;
      e.t += dt;
      const fadeOut = e.t > e.def.duration - 0.2;
      e.weight += ((fadeOut ? 0 : 1) - e.weight) * Math.min(1, dt * 12);
      const target = zeroPose();
      e.def.pose(e.t, target);
      blendPose(p, target, e.weight);
      if (e.t >= e.def.duration && e.weight < 0.05) this.emote = null;
    }

    this.leftLeg.rotation.x = p.lLegX;
    this.rightLeg.rotation.x = p.rLegX;
    this.leftArm.rotation.set(p.lArmX, 0, p.lArmZ);
    this.rightArm.rotation.set(p.rArmX, 0, p.rArmZ);
    this.head.rotation.set(p.headX, p.headY, 0);
    this.upper.rotation.set(p.upperX, p.upperY, 0);
    this.body.position.y = p.rootY;
    this.body.rotation.y = p.rootYaw;
  }

  dispose(): void {
    for (const item of this.owned) item.dispose();
    this.owned.length = 0;
  }

  /** Boné do caçador (aba para a frente). */
  private addCap(color: string, band: string): void {
    const top = HEAD_H + 0.01;
    const capMat = plastic(color, 0.55);
    this.head.add(part(block(U * 1.26, 0.13, U * 1.21, 0.05), capMat, 0, top - 0.03, 0));
    this.head.add(part(block(U * 1.0, 0.035, 0.2, 0.015), capMat, 0, top - 0.09, U * 0.62));
    this.head.add(part(block(U * 1.27, 0.035, U * 1.22, 0.012), plastic(band, 0.5), 0, top - 0.085, 0));
  }

  /** Cabelo de blocos conforme o estilo do visual. */
  private addHair(style: HairLook, tint: string): void {
    if (style === 'none') return;
    const mat = plastic(tint, 0.7);
    const w = U * 1.26;
    const d = U * 1.21;
    const top = HEAD_H + 0.01;
    const add = (sx: number, sy: number, sz: number, x: number, y: number, z: number, r = 0.04) => this.head.add(part(block(sx, sy, sz, r), mat, x, y, z));
    switch (style) {
      case 'buzzed':
      case 'buzzed_female':
        add(w, 0.06, d, 0, top - 0.015, 0, 0.025);
        if (style === 'buzzed_female') add(w, 0.18, 0.08, 0, top - 0.1, -d / 2 + 0.03);
        break;
      case 'parted':
        add(w, 0.1, d, 0, top - 0.03, 0);
        add(w * 0.55, 0.08, 0.1, w * 0.2, top - 0.08, d / 2 - 0.03, 0.03);
        add(0.07, 0.2, d * 0.9, -w / 2 + 0.02, top - 0.12, -0.02, 0.03);
        add(0.07, 0.2, d * 0.9, w / 2 - 0.02, top - 0.12, -0.02, 0.03);
        break;
      case 'long':
        add(w, 0.1, d, 0, top - 0.03, 0);
        add(w, 0.5, 0.1, 0, top - 0.28, -d / 2 + 0.02);
        add(0.08, 0.42, d * 0.8, -w / 2 + 0.02, top - 0.24, -0.04, 0.03);
        add(0.08, 0.42, d * 0.8, w / 2 - 0.02, top - 0.24, -0.04, 0.03);
        break;
      case 'buns':
        add(w, 0.09, d, 0, top - 0.025, 0);
        add(0.16, 0.16, 0.16, -w / 2 + 0.02, top + 0.02, -0.02, 0.06);
        add(0.16, 0.16, 0.16, w / 2 - 0.02, top + 0.02, -0.02, 0.06);
        break;
      case 'beard':
        add(w, 0.07, d, 0, top - 0.02, 0, 0.03);
        add(U * 0.95, 0.12, 0.08, 0, 0.07, d / 2 - 0.01, 0.03);
        break;
    }
  }

  /** Acessórios das skins (máscaras, chapéus, capa...), presos à cabeça ou às costas. */
  private addAccessories(look: SkinLook | null): void {
    for (const kind of look?.accessories ?? []) {
      // Os acessórios são desenhados para uma cabeça de 26 cm; a capa usa o tamanho do tronco.
      const result = createAccessory(kind, kind === 'cape' ? 0.23 : HEAD_H * 0.92, look?.glow ?? '#ffd27a');
      if (!result) continue;
      if (result.onBack) {
        result.object.position.set(0, U * 2 - 0.02, -U * 0.5 - 0.02);
        this.upper.add(result.object);
      } else {
        result.object.position.set(0, HEAD_H / 2 + 0.01, 0.02);
        this.head.add(result.object);
      }
      result.object.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        this.owned.push(mesh.geometry);
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) this.owned.push(m);
      });
    }
  }
}

const outlineMaterial = new THREE.MeshBasicMaterial({ color: '#17171c', side: THREE.BackSide });
const OUTLINE = 0.018;

/** Contorno por "casca invertida": cópia um pouco maior de cada peça, só com as faces de trás. */
function addOutlines(root: THREE.Object3D): void {
  const parts: THREE.Mesh[] = [];
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && !mesh.userData.noOutline && !mesh.userData.outline) parts.push(mesh);
  });
  for (const mesh of parts) {
    const geometry = mesh.geometry;
    geometry.boundingBox ?? geometry.computeBoundingBox();
    const size = geometry.boundingBox!.getSize(new THREE.Vector3());
    // Faixas e placas finas (cinto, gola, distintivo) ficam sem contorno.
    if (Math.min(size.x, size.y, size.z) < 0.06) continue;
    const outline = new THREE.Mesh(geometry, outlineMaterial);
    outline.scale.set(1 + (2 * OUTLINE) / Math.max(size.x, 0.01), 1 + (2 * OUTLINE) / Math.max(size.y, 0.01), 1 + (2 * OUTLINE) / Math.max(size.z, 0.01));
    outline.userData.outline = true;
    outline.castShadow = false;
    outline.receiveShadow = false;
    mesh.add(outline);
  }
}

function part(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  return mesh;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function blendPose(base: Pose, target: Pose, w: number): void {
  for (const key of Object.keys(base) as (keyof Pose)[]) {
    base[key] = lerp(base[key], target[key], w);
  }
}
