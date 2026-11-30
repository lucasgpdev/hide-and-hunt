import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapScene } from '@hh/shared';
import { addWind } from '../effects/nature';
import { addSurfaceDetail } from './visualStyle';

/**
 * Vegetação do estilo blocos: árvores e arbustos low-poly (facetados, copas
 * cheias e coloridas) no lugar dos modelos realistas do quintal. Tudo é
 * juntado em poucas malhas (uma por material) para ficar leve.
 */

const YARD = /\/models\/yard\/(tree_a|tree_b|shrub_[a-d])(_far)?\.glb$/;

export function isToyYardScene(scene: MapScene): boolean {
  return YARD.test(scene.url);
}

type Piece = { geometry: THREE.BufferGeometry; color: THREE.Color; matrix: THREE.Matrix4 };

const LEAF_GREENS = ['#5cbf4c', '#4fae45', '#6fcf5a', '#43a047', '#7ccf63'];
const PINE_GREENS = ['#2f8f55', '#2a7f4c', '#37995d'];
const TRUNK = ['#8a5a36', '#7a4e2e', '#94643c'];
const FLOWERS = ['#ff7aa8', '#ffd54a', '#ffffff', '#b39ddb'];

/** Malhas facetadas (normais por face) e só com posição, normal e cor. */
function prepared(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  geometry.dispose();
  for (const name of Object.keys(g.attributes)) if (name !== 'position') g.deleteAttribute(name);
  g.computeVertexNormals();
  return g;
}

/** Deforma um pouco os vértices (copa "fofa", não uma bola perfeita). */
function lumpy(geometry: THREE.BufferGeometry, amount: number, rnd: () => number): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position');
  const cache = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let k = cache.get(key);
    if (k === undefined) {
      k = 1 + (rnd() - 0.5) * amount;
      cache.set(key, k);
    }
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k, pos.getZ(i) * k);
  }
  return geometry;
}

export function buildToyYard(scenes: MapScene[], castShadow: boolean): { group: THREE.Group; dispose(): void } {
  const near: Piece[] = [];
  const far: Piece[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  for (const scene of scenes) {
    const match = YARD.exec(scene.url);
    if (!match) continue;
    const kind = match[1]!;
    const isFar = Boolean(match[2]);
    const list = isFar ? far : near;
    // Semente estável pela posição (o mesmo mapa sempre tem as mesmas árvores).
    let seed = Math.abs(Math.round(scene.offset[0] * 97 + scene.offset[2] * 131)) + 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const pick = <T>(items: T[]) => items[Math.floor(rnd() * items.length)]!;
    q.setFromAxisAngle(up, scene.rotationY ?? 0);
    const base = new THREE.Matrix4().compose(new THREE.Vector3(...scene.offset), q, new THREE.Vector3().setScalar(scene.scale ?? 1));
    const add = (geometry: THREE.BufferGeometry, color: string | THREE.Color, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rotY = 0) => {
      m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, rotY), new THREE.Vector3(sx, sy, sz));
      list.push({ geometry: prepared(geometry), color: new THREE.Color(color), matrix: base.clone().multiply(m) });
    };
    // Variação leve de tom em cada bloco da copa.
    const tint = (hex: string) => new THREE.Color(hex).offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.08);

    if (kind === 'tree_a') {
      // Árvore de copa redonda: tronco facetado, dois galhos e 5-7 "nuvens" de folhas.
      const h = 2.3 + rnd() * 0.6;
      add(new THREE.CylinderGeometry(0.17, 0.27, h, 7), pick(TRUNK), 0, h / 2, 0);
      for (const side of [-1, 1]) {
        const branch = new THREE.CylinderGeometry(0.07, 0.11, 1.1, 6);
        branch.rotateZ(side * 0.75);
        add(branch, pick(TRUNK), side * 0.38, h - 0.25, 0, 1, 1, 1, rnd() * 3);
      }
      const leaf = pick(LEAF_GREENS);
      const blobs = 5 + Math.floor(rnd() * 3);
      for (let i = 0; i < blobs; i++) {
        const a = (i / blobs) * Math.PI * 2 + rnd();
        const r = i === 0 ? 0 : 0.75 + rnd() * 0.45;
        const size = i === 0 ? 1.45 : 0.85 + rnd() * 0.45;
        add(lumpy(new THREE.IcosahedronGeometry(size, 1), 0.22, rnd), tint(leaf), Math.cos(a) * r, h + 0.9 + (i === 0 ? 0.35 : rnd() * 0.7), Math.sin(a) * r, 1, 0.85, 1);
      }
    } else if (kind === 'tree_b') {
      // Pinheiro: tronco curto e três cones empilhados.
      const h = 1.2 + rnd() * 0.4;
      add(new THREE.CylinderGeometry(0.16, 0.24, h, 7), pick(TRUNK), 0, h / 2, 0);
      const green = pick(PINE_GREENS);
      let y = h - 0.1;
      for (let i = 0; i < 3; i++) {
        const radius = 1.75 - i * 0.42;
        const height = 1.9 - i * 0.25;
        add(new THREE.ConeGeometry(radius, height, 8), tint(green), 0, y + height / 2, 0, 1, 1, 1, rnd());
        y += height * 0.55;
      }
    } else {
      // Arbusto: 2-4 bolas de folhas; o tipo "d" tem flores.
      const green = pick(LEAF_GREENS);
      const blobs = 2 + Math.floor(rnd() * 3);
      for (let i = 0; i < blobs; i++) {
        const a = rnd() * Math.PI * 2;
        const r = i === 0 ? 0 : 0.35 + rnd() * 0.25;
        const size = 0.42 + rnd() * 0.25;
        add(lumpy(new THREE.IcosahedronGeometry(size, 1), 0.2, rnd), tint(green), Math.cos(a) * r, size * 0.75, Math.sin(a) * r, 1, 0.8, 1);
      }
      if (kind === 'shrub_d' || kind === 'shrub_b') {
        const flower = pick(FLOWERS);
        for (let i = 0; i < 9; i++) {
          const a = rnd() * Math.PI * 2;
          const r = rnd() * 0.55;
          add(new THREE.BoxGeometry(0.09, 0.09, 0.09), flower, Math.cos(a) * r, 0.55 + rnd() * 0.3, Math.sin(a) * r, 1, 1, 1, rnd() * 3);
        }
      }
    }
  }

  const material = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.75, metalness: 0, envMapIntensity: 0.6 });
  material.userData.keepStyle = true;
  addSurfaceDetail(material, 0.14);
  addWind(material, 0.55);
  const group = new THREE.Group();
  group.name = 'toy-yard';
  const geometries: THREE.BufferGeometry[] = [];
  for (const [pieces, shadows] of [
    [near, castShadow],
    [far, false],
  ] as const) {
    if (!pieces.length) continue;
    const parts = pieces.map(({ geometry, color, matrix }) => {
      geometry.applyMatrix4(matrix);
      const colors = new Float32Array(geometry.getAttribute('position').count * 3);
      for (let i = 0; i < colors.length; i += 3) {
        colors[i] = color.r;
        colors[i + 1] = color.g;
        colors[i + 2] = color.b;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      return geometry;
    });
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) continue;
    geometries.push(merged);
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    mesh.raycast = () => {};
    group.add(mesh);
  }
  return {
    group,
    dispose: () => {
      for (const g of geometries) g.dispose();
      material.dispose();
    },
  };
}
