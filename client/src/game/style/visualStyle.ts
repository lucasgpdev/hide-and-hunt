import * as THREE from 'three';
import { settingsStore } from '../../settings/settings';

/**
 * Estilo visual "blocos": bonecos montados com peças e cenário de plástico
 * colorido, com céu azul e luz de dia clara. O estilo "realista" mantém os
 * personagens com esqueleto, texturas PBR e o pós-processamento completo.
 */
export function isBlockStyle(): boolean {
  return settingsStore.get().visualStyle === 'blocks';
}

/**
 * Paleta de plástico: cores vivas e neutros limpos. As cores do cenário são
 * puxadas para a mais próxima, o que dá o visual de peças de brinquedo.
 */
const PALETTE = [
  // neutros
  '#f1f1ee', '#e5e4df', '#cdcdcd', '#a3a2a5', '#7c7c7c', '#5b5d69', '#3f3f46', '#27272b', '#111114',
  // tons de madeira, areia e pele
  '#f3e2c0', '#e3c99a', '#d7b98a', '#c7a06b', '#b0814b', '#9b6a3c', '#7c5233', '#5e3d28', '#46301f',
  // vermelhos, laranjas e amarelos
  '#ff5a5f', '#e0393e', '#b3262b', '#ff8a3d', '#ff6f1e', '#ffc93c', '#f5d547', '#fff1a6',
  // verdes
  '#b6e388', '#7fcf5b', '#4caf50', '#2f8f46', '#2c6b3a', '#7a9a52', '#55705a',
  // azuis e roxos
  '#a7d8ff', '#6ec1ff', '#3a9bff', '#1f6fd1', '#1e4f9c', '#2a3a6b', '#7fd6d0', '#2fb5ad', '#b39ddb', '#8a63d2', '#5b3fa8',
  // rosas
  '#ffb3c7', '#ff7aa8', '#d94f8a',
].map((hex) => new THREE.Color(hex));

const hsl = { h: 0, s: 0, l: 0 };

/** Deixa a cor mais viva e puxa para a peça de plástico mais parecida. */
export function toyColor(input: THREE.Color): THREE.Color {
  const color = input.clone();
  color.getHSL(hsl);
  // Mais saturação e um pouco mais de luz (o plástico é limpo e claro).
  // Tons de madeira/terra ganham menos saturação (senão viram laranja).
  const earthy = hsl.h > 0.04 && hsl.h < 0.14 && hsl.l < 0.5;
  const boost = earthy ? 1.1 : 1.3;
  const s = hsl.s < 0.08 ? hsl.s : Math.min(1, hsl.s * boost + 0.04);
  const l = Math.min(0.84, hsl.l * 0.88 + 0.06);
  color.setHSL(hsl.h, s, l);
  let best = PALETTE[0]!;
  let bestDistance = Infinity;
  for (const candidate of PALETTE) {
    // Distância "redmean" (aproxima a percepção de cor sem conversões caras).
    const r = (color.r + candidate.r) / 2;
    const dr = color.r - candidate.r;
    const dg = color.g - candidate.g;
    const db = color.b - candidate.b;
    const distance = (2 + r) * dr * dr + 4 * dg * dg + (3 - r) * db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  // Mistura leve com a cor original: a cena não fica só com 40 cores idênticas.
  return best.clone().lerp(color, 0.25);
}

/** Cor média de uma textura (amostra reduzida num canvas). Guarda o resultado. */
const averageCache = new WeakMap<object, THREE.Color | null>();
function averageColor(texture: THREE.Texture): THREE.Color | null {
  const image = texture.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (!image) return null;
  const key = image as object;
  if (averageCache.has(key)) return averageCache.get(key) ?? null;
  let result: THREE.Color | null = null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128) continue;
      r += data[i]!;
      g += data[i + 1]!;
      b += data[i + 2]!;
      n++;
    }
    if (n > 0) result = new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);
  } catch {
    result = null;
  }
  averageCache.set(key, result);
  return result;
}

/** Plástico liso compartilhado por cor (poucas trocas de material ao desenhar). */
const plasticCache = new Map<string, THREE.MeshStandardMaterial>();
export function plastic(color: THREE.ColorRepresentation, roughness = 0.5): THREE.MeshStandardMaterial {
  const c = new THREE.Color(color);
  const key = `${c.getHexString()}:${roughness}`;
  let material = plasticCache.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color: c, roughness, metalness: 0, envMapIntensity: 0.7 });
    material.name = `plastic-${key}`;
    material.userData.shared = true;
    plasticCache.set(key, material);
  }
  return material;
}

const styled = new WeakMap<THREE.Material, THREE.Material>();

/** Versão "peça de plástico" de um material (sem texturas, cor viva). */
export function toyMaterial(original: THREE.Material): THREE.Material {
  const cached = styled.get(original);
  if (cached) return cached;
  const source = original as THREE.MeshStandardMaterial;
  // Materiais especiais (grama com vento, sprites, linhas, shaders) ficam como estão.
  if (!source.isMeshStandardMaterial || source.userData.toy || original.userData.keepStyle) {
    styled.set(original, original);
    return original;
  }
  let base = source.color.clone();
  if (source.map) {
    const average = averageColor(source.map);
    if (average) base = average.multiply(source.color);
  }
  const toy = toyColor(base);
  const cutout = source.alphaTest > 0 || (source.transparent && source.map !== null && source.opacity >= 0.99);
  const glass = source.transparent && source.opacity < 0.99;
  // Folhas e recortes precisam da textura para o contorno: mantêm o mapa, tingido pelo tom de plástico.
  const keepMap = cutout && !source.alphaMap && source.map !== null;
  const material = new THREE.MeshStandardMaterial({
    name: `${source.name}-toy`,
    // A textura das folhas é escura: o tom de plástico é clareado para compensar.
    color: keepMap ? toy.clone().multiplyScalar(2.2) : toy,
    map: keepMap ? source.map : null,
    alphaMap: cutout ? source.alphaMap : null,
    roughness: glass ? 0.05 : 0.5,
    metalness: 0,
    envMapIntensity: glass ? 1 : 0.7,
    transparent: source.transparent,
    opacity: glass ? Math.min(source.opacity, 0.35) : source.opacity,
    depthWrite: source.depthWrite,
    side: source.side,
    alphaTest: source.alphaTest,
    vertexColors: source.vertexColors,
  });
  if (source.emissive && source.emissive.getHex() !== 0) {
    material.emissive = source.emissive.clone();
    material.emissiveIntensity = source.emissiveIntensity;
    material.emissiveMap = source.emissiveMap;
  }
  material.userData = { ...source.userData, toy: true };
  // Gramado e folhagem ganham mais variação de tom; o resto, só um "grão" leve de material.
  const hsl2 = { h: 0, s: 0, l: 0 };
  toy.getHSL(hsl2);
  const green = hsl2.h > 0.2 && hsl2.h < 0.45 && hsl2.s > 0.25;
  if (!glass) addSurfaceDetail(material, green ? 0.26 : 0.1);
  styled.set(original, material);
  return material;
}

const NOISE_GLSL = /* glsl */ `
varying vec3 vHHWorld;
float hhHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float hhNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hhHash(i), hhHash(i + vec3(1, 0, 0)), f.x), mix(hhHash(i + vec3(0, 1, 0)), hhHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hhHash(i + vec3(0, 0, 1)), hhHash(i + vec3(1, 0, 1)), f.x), mix(hhHash(i + vec3(0, 1, 1)), hhHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}`;

/**
 * Acabamento de material: variação suave de tom e de brilho calculada pela
 * posição no mundo (não depende das coordenadas de textura dos modelos).
 * Manchas grandes + grão fino, como plástico/tinta de verdade.
 */
export function addSurfaceDetail(material: THREE.Material, amount: number): void {
  if (material.userData.surfaceDetail) return;
  material.userData.surfaceDetail = amount;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHHWorld;').replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      {
        vec4 hhWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          hhWorld = instanceMatrix * hhWorld;
        #endif
        vHHWorld = (modelMatrix * hhWorld).xyz;
      }`,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${NOISE_GLSL}`).replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      float hhN = hhNoise(vHHWorld * 0.45) * 0.55 + hhNoise(vHHWorld * 2.7) * 0.3 + hhNoise(vHHWorld * 11.0) * 0.15;
      diffuseColor.rgb *= 1.0 + (hhN - 0.5) * ${amount.toFixed(3)} * 2.0;`,
    ).replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor + (hhN - 0.5) * 0.25, 0.04, 1.0);`,
    );
  };
  const previousKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${previousKey()}|detail${amount}`;
  material.needsUpdate = true;
}

/**
 * Troca os materiais de tudo abaixo de `root` pela versão de plástico.
 * Galhos marcados com `userData.skipStyle` (grama animada, efeitos) são ignorados.
 */
export function stylizeObject(root: THREE.Object3D): void {
  const visit = (object: THREE.Object3D) => {
    if (object.userData.skipStyle) return;
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh && mesh.material) {
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(toyMaterial) : toyMaterial(mesh.material);
    }
    for (const child of object.children) visit(child);
  };
  visit(root);
}

/** Céu de dia: degradê azul e nuvens fofas (textura equirretangular gerada no canvas). */
let skyTexture: THREE.CanvasTexture | null = null;
export function blockSky(): THREE.CanvasTexture {
  if (skyTexture) return skyTexture;
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#2f7fe0');
  gradient.addColorStop(0.32, '#5aa8f2');
  gradient.addColorStop(0.5, '#bfe2ff');
  gradient.addColorStop(0.52, '#d9ecd0');
  gradient.addColorStop(0.6, '#8fbf6a');
  gradient.addColorStop(1, '#5f8f45');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  // Nuvens: grupos de círculos brancos com a base levemente sombreada.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // Nuvens baixas (de 5° a 35° acima do horizonte): aparecem sem precisar olhar para cima.
  for (let i = 0; i < 34; i++) {
    const cx = rnd() * width;
    const elevation = 0.06 + rnd() * 0.33;
    const cy = height * (0.5 - elevation * 0.5);
    const size = 10 + rnd() * 18 * (0.6 + elevation);
    const puffs = 5 + Math.floor(rnd() * 5);
    for (const shade of ['rgba(210,225,240,0.95)', 'rgba(255,255,255,0.98)']) {
      for (let p = 0; p < puffs; p++) {
        const px = cx + (p - puffs / 2) * size * 0.7 + (rnd() - 0.5) * size * 0.3;
        const py = cy - Math.sin((p / (puffs - 1)) * Math.PI) * size * 0.45 + (shade.startsWith('rgba(210') ? size * 0.12 : 0);
        const r = size * (0.55 + rnd() * 0.35);
        ctx.fillStyle = shade;
        for (const dx of [0, width, -width]) {
          ctx.beginPath();
          ctx.ellipse(px + dx, py, r * 1.2, r * 0.8, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  skyTexture = new THREE.CanvasTexture(canvas);
  skyTexture.mapping = THREE.EquirectangularReflectionMapping;
  skyTexture.colorSpace = THREE.SRGBColorSpace;
  return skyTexture;
}
