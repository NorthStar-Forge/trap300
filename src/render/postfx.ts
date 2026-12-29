// F1 Broadcast Post-Processing Pipeline + Adaptive Hardware Quality Manager + WebGL Context Recovery.
// Uses Three.js r188 AgX filmic tone mapping, UnrealBloomPass, and a custom CinematicSpeedShader
// (radial speed motion blur, subtle chromatic aberration, raindrop lens streaks, filmic vignette).

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityPreset {
  tier: QualityTier;
  maxDpr: number;
  shadowSize: number;
  shadowsEnabled: boolean;
  postEnabled: boolean;
  bloomEnabled: boolean;
  treeMultiplier: number;
}

export const QUALITY_PRESETS: Record<QualityTier, QualityPreset> = {
  low: {
    tier: 'low',
    maxDpr: 1.0,
    shadowSize: 1024,
    shadowsEnabled: false,
    postEnabled: false,
    bloomEnabled: false,
    treeMultiplier: 0.35,
  },
  medium: {
    tier: 'medium',
    maxDpr: 1.5,
    shadowSize: 1024,
    shadowsEnabled: true,
    postEnabled: true,
    bloomEnabled: false,
    treeMultiplier: 0.65,
  },
  high: {
    tier: 'high',
    maxDpr: 2.0,
    shadowSize: 2048,
    shadowsEnabled: true,
    postEnabled: true,
    bloomEnabled: true,
    treeMultiplier: 1.0,
  },
  ultra: {
    tier: 'ultra',
    maxDpr: 2.0,
    shadowSize: 4096,
    shadowsEnabled: true,
    postEnabled: true,
    bloomEnabled: true,
    treeMultiplier: 1.35,
  },
};

export function detectDefaultQuality(): QualityTier {
  if (typeof navigator === 'undefined') return 'high';
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('t300_quality') : null;
  if (saved === 'low' || saved === 'medium' || saved === 'high' || saved === 'ultra') return saved;
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (isMobile || mem <= 2 || cores <= 2) return 'medium';
  if (cores >= 8 && mem >= 8) return 'high';
  return 'high';
}

const CinematicSpeedShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSpeedBlur: { value: 0.0 },
    uChromatic: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
    uTime: { value: 0.0 },
    uVignette: { value: 0.28 },
    uDamageFlash: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSpeedBlur;
    uniform float uChromatic;
    uniform float uRainIntensity;
    uniform float uTime;
    uniform float uVignette;
    uniform float uDamageFlash;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 uv = vUv;
      vec2 center = vec2(0.5, 0.46);
      vec2 dir = uv - center;
      float dist = length(dir);

      // Subtle rain streak lens refraction on wet BC / storm biomes
      if (uRainIntensity > 0.05) {
        vec2 grid = vec2(uv.x * 26.0, uv.y * 12.0 - uTime * (1.8 + uSpeedBlur * 9.0));
        vec2 cell = floor(grid);
        vec2 f = fract(grid) - 0.5;
        float r = hash(cell);
        if (r > 0.84) {
          float drop = smoothstep(0.24, 0.02, length(vec2(f.x * 1.9, f.y * 0.7)));
          uv += normalize(dir + vec2(0.001)) * drop * 0.008 * uRainIntensity;
        }
      }

      // Radial edge velocity motion blur (zero blur at center so car stays crisp, fierce streak on trees/road!)
      vec3 col = vec3(0.0);
      float blurAmt = uSpeedBlur * smoothstep(0.14, 0.75, dist) * 0.028;
      if (blurAmt > 0.0004) {
        vec2 stepVec = dir * blurAmt;
        col += texture2D(tDiffuse, uv).rgb * 0.28;
        col += texture2D(tDiffuse, uv - stepVec * 0.35).rgb * 0.24;
        col += texture2D(tDiffuse, uv - stepVec * 0.7).rgb * 0.20;
        col += texture2D(tDiffuse, uv - stepVec * 1.1).rgb * 0.16;
        col += texture2D(tDiffuse, uv - stepVec * 1.55).rgb * 0.12;
      } else {
        col = texture2D(tDiffuse, uv).rgb;
      }

      // Subtle chromatic aberration at extreme speed (300-600 km/h) or crash
      float ca = (uChromatic * smoothstep(0.2, 0.85, dist) + uDamageFlash * 0.012) * 0.006;
      if (ca > 0.0002) {
        float rCh = texture2D(tDiffuse, uv + dir * ca).r;
        float bCh = texture2D(tDiffuse, uv - dir * ca).b;
        col.r = mix(col.r, rCh, 0.75);
        col.b = mix(col.b, bCh, 0.75);
      }

      // Subtle broadcast contrast + vignette
      float vig = smoothstep(0.95, 0.36, dist);
      col *= mix(1.0 - uVignette, 1.0, vig);

      // Impact red adrenaline flash
      if (uDamageFlash > 0.001) {
        col = mix(col, vec3(0.95, 0.16, 0.12), uDamageFlash * 0.26 * (1.0 - vig * 0.6));
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class BroadcastRenderPipeline {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  readonly bloomPass: UnrealBloomPass;
  readonly speedPass: ShaderPass;
  preset: QualityPreset;
  contextLost = false;
  readonly hasWebGPUHardware: boolean;

  constructor(canvas: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.PerspectiveCamera, tier: QualityTier) {
    this.hasWebGPUHardware = typeof navigator !== 'undefined' && 'gpu' in navigator;
    this.preset = QUALITY_PRESETS[tier];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 0.76;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.preset.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    // High HDR threshold (1.95) so ONLY emissive brake lights & molten rotors bloom — zero sky/car washout!
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.16, 0.24, 1.95);
    this.bloomPass.enabled = this.preset.bloomEnabled;
    this.composer.addPass(this.bloomPass);

    this.speedPass = new ShaderPass(CinematicSpeedShader);
    this.composer.addPass(this.speedPass);
    this.composer.addPass(new OutputPass());

    this.resize(window.innerWidth, window.innerHeight, camera);
  }

  setQuality(tier: QualityTier, camera: THREE.PerspectiveCamera, sun?: THREE.DirectionalLight) {
    this.preset = QUALITY_PRESETS[tier];
    if (typeof localStorage !== 'undefined') localStorage.setItem('t300_quality', tier);
    this.renderer.shadowMap.enabled = this.preset.shadowsEnabled;
    this.bloomPass.enabled = this.preset.bloomEnabled;
    if (sun) {
      sun.castShadow = this.preset.shadowsEnabled;
      sun.shadow.mapSize.set(this.preset.shadowSize, this.preset.shadowSize);
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
    }
    this.resize(window.innerWidth, window.innerHeight, camera);
  }

  resize(width: number, height: number, camera: THREE.PerspectiveCamera) {
    const dpr = Math.min(window.devicePixelRatio || 1, this.preset.maxDpr);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
    camera.aspect = Math.max(0.2, width / Math.max(1, height));
    camera.updateProjectionMatrix();
  }

  updateFX(speedKmh: number, rainIntensity: number, damageFlash: number, timeS: number) {
    const speedNorm = Math.max(0, Math.min(1.25, (speedKmh - 95) / 290));
    this.speedPass.uniforms.uSpeedBlur.value = speedNorm * speedNorm * 1.15;
    this.speedPass.uniforms.uChromatic.value = Math.max(0, (speedKmh - 220) / 320);
    this.speedPass.uniforms.uRainIntensity.value = rainIntensity;
    this.speedPass.uniforms.uTime.value = timeS;
    this.speedPass.uniforms.uDamageFlash.value = damageFlash;
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    if (this.contextLost) return;
    if (this.preset.postEnabled) {
      this.composer.render();
    } else {
      this.renderer.render(scene, camera);
    }
  }
}
