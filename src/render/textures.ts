// High-resolution procedural PBR texture generators:
// - Multi-layer Canadian highway asphalt (albedo, roughness with wet puddles, micro-bump)
// - Metallic car paint flake normal map
// - Authentic Canadian TAC MUTCDC highway signage (MAXIMUM 100/110/120, Trans-Canada shield, Moose diamond)
// - Speed-tier barrier textures & Braking Zone pavement decals

import * as THREE from 'three';
import { makeRng } from '../sim/rng.ts';

export interface AsphaltPBR {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export function createAsphaltPBR(wetness: number, isSnowy: boolean): AsphaltPBR {
  const w = 512;
  const h = 1024;
  const rng = makeRng(40117);

  const albedoC = document.createElement('canvas');
  albedoC.width = w;
  albedoC.height = h;
  const ag = albedoC.getContext('2d')!;

  const roughC = document.createElement('canvas');
  roughC.width = w;
  roughC.height = h;
  const rg = roughC.getContext('2d')!;

  const bumpC = document.createElement('canvas');
  bumpC.width = w;
  bumpC.height = h;
  const bg = bumpC.getContext('2d')!;

  // Base dark asphalt (darker when wet!)
  const baseLum = isSnowy ? 82 : Math.round(56 - wetness * 24);
  ag.fillStyle = `rgb(${baseLum},${baseLum + 2},${baseLum + 5})`;
  ag.fillRect(0, 0, w, h);

  const baseRough = Math.round(218 - wetness * 145);
  rg.fillStyle = `rgb(${baseRough},${baseRough},${baseRough})`;
  rg.fillRect(0, 0, w, h);

  bg.fillStyle = '#808080';
  bg.fillRect(0, 0, w, h);

  // Subtle dark wheel-track wear lanes
  for (const trackX of [104, 174, 338, 408]) {
    const grad = ag.createLinearGradient(trackX - 28, 0, trackX + 28, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.5, `rgba(12,14,18,${0.18 + wetness * 0.12})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ag.fillStyle = grad;
    ag.fillRect(trackX - 28, 0, 56, h);

    const rGrad = rg.createLinearGradient(trackX - 28, 0, trackX + 28, 0);
    rGrad.addColorStop(0, 'rgba(0,0,0,0)');
    rGrad.addColorStop(0.5, `rgba(15,15,15,${0.35 + wetness * 0.4})`);
    rGrad.addColorStop(1, 'rgba(0,0,0,0)');
    rg.fillStyle = rGrad;
    rg.fillRect(trackX - 28, 0, 56, h);
  }

  // Asphalt mineral aggregate speckle + bump grain
  for (let i = 0; i < 18000; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const sz = 1 + rng() * 2.2;
    const delta = (rng() - 0.5) * 34;
    const l = Math.max(12, Math.min(235, Math.round(baseLum + delta)));
    ag.fillStyle = `rgb(${l},${l + 1},${l + 3})`;
    ag.fillRect(x, y, sz, sz);

    const b = Math.max(20, Math.min(240, Math.round(128 + delta * 2.1)));
    bg.fillStyle = `rgb(${b},${b},${b})`;
    bg.fillRect(x, y, sz, sz);
  }

  // Tar repair cracks (authentic Canadian freeze-thaw highway detail!)
  ag.strokeStyle = 'rgba(18, 20, 24, 0.72)';
  ag.lineWidth = 2.4;
  rg.strokeStyle = 'rgba(40, 40, 40, 0.8)';
  rg.lineWidth = 3;
  for (let c = 0; c < 6; c++) {
    let cx = 40 + rng() * (w - 80);
    let cy = rng() * h;
    ag.beginPath();
    rg.beginPath();
    ag.moveTo(cx, cy);
    rg.moveTo(cx, cy);
    for (let s = 0; s < 8; s++) {
      cx += (rng() - 0.5) * 36;
      cy += 18 + rng() * 42;
      ag.lineTo(cx, cy);
      rg.lineTo(cx, cy);
    }
    ag.stroke();
    rg.stroke();
  }

  // Wet specular puddles (mirror low-roughness islands!)
  if (wetness > 0.25) {
    const nPuddles = Math.round(8 + wetness * 18);
    for (let p = 0; p < nPuddles; p++) {
      const px = 40 + rng() * (w - 80);
      const py = rng() * h;
      const rx = 28 + rng() * 68;
      const ry = 55 + rng() * 140;
      const g = rg.createRadialGradient(px, py, 4, px, py, Math.max(rx, ry));
      g.addColorStop(0, `rgba(10,10,10,${0.75 + wetness * 0.24})`);
      g.addColorStop(0.65, `rgba(24,24,24,${0.45 * wetness})`);
      g.addColorStop(1, 'rgba(24,24,24,0)');
      rg.fillStyle = g;
      rg.save();
      rg.translate(px, py);
      rg.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
      rg.beginPath();
      rg.arc(0, 0, Math.max(rx, ry), 0, Math.PI * 2);
      rg.fill();
      rg.restore();
    }
  }

  // Snow drifts along edges in winter biomes
  if (isSnowy) {
    for (const edge of [0, w - 58]) {
      const sg = ag.createLinearGradient(edge, 0, edge + 58, 0);
      sg.addColorStop(edge === 0 ? 0 : 1, 'rgba(225,234,242,0.88)');
      sg.addColorStop(edge === 0 ? 1 : 0, 'rgba(225,234,242,0)');
      ag.fillStyle = sg;
      ag.fillRect(edge, 0, 58, h);
    }
  }

  // Milled shoulder rumble strips
  bg.fillStyle = '#303030';
  ag.fillStyle = 'rgba(15,17,20,0.45)';
  for (let y = 0; y < h; y += 22) {
    ag.fillRect(6, y, 14, 9);
    ag.fillRect(w - 20, y, 14, 9);
    bg.fillRect(6, y, 14, 9);
    bg.fillRect(w - 20, y, 14, 9);
  }

  // Authentic Canadian TAC Highway Markings:
  // Solid white outer edge lines + double/dashed Canadian yellow centerline
  ag.fillStyle = '#eceee8';
  ag.fillRect(26, 0, 10, h);
  ag.fillRect(w - 36, 0, 10, h);

  // Yellow centerline (solid left + crisp high-frequency 3m/6m passing dashes for high speed sensation!)
  ag.fillStyle = '#f5be18';
  ag.fillRect(w / 2 - 11, 0, 8, h);
  for (let y = 0; y < h; y += 512) {
    ag.fillRect(w / 2 + 4, y + 32, 9, 180);
  }

  // Painted lines have slightly higher roughness unless soaked
  rg.fillStyle = wetness > 0.7 ? '#444444' : '#cccccc';
  rg.fillRect(26, 0, 10, h);
  rg.fillRect(w - 36, 0, 10, h);

  const mkTex = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 16;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  return {
    map: mkTex(albedoC, true),
    roughnessMap: mkTex(roughC, false),
    bumpMap: mkTex(bumpC, false),
  };
}

let cachedFlakeNormal: THREE.CanvasTexture | null = null;
export function getCarFlakeNormalMap(): THREE.CanvasTexture {
  if (cachedFlakeNormal) return cachedFlakeNormal;
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const g = c.getContext('2d')!;
  const img = g.createImageData(s, s);
  const rng = makeRng(9911);
  for (let i = 0; i < s * s; i++) {
    const o = i * 4;
    img.data[o] = 128 + Math.round((rng() - 0.5) * 18);
    img.data[o + 1] = 128 + Math.round((rng() - 0.5) * 18);
    img.data[o + 2] = 250;
    img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(16, 16);
  cachedFlakeNormal = t;
  return t;
}

export function createSignTexture(
  kind: 'max' | 'transcanada' | 'moose' | 'radar' | 'warning' | 'runaway',
  primary: string,
  secondary = '',
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = kind === 'max' ? 640 : 512;
  const g = c.getContext('2d')!;

  if (kind === 'max') {
    // Authentic TAC RB-1 Canadian Speed Limit sign (NO "km/h"!)
    g.fillStyle = '#f5f7f9';
    g.fillRect(0, 0, 512, 640);
    g.strokeStyle = '#111418';
    g.lineWidth = 22;
    g.strokeRect(20, 20, 472, 600);
    g.fillStyle = '#111418';
    g.textAlign = 'center';
    g.font = '800 72px system-ui, -apple-system, sans-serif';
    g.fillText('MAXIMUM', 256, 165);
    g.font = '900 230px system-ui, -apple-system, sans-serif';
    g.fillText(primary, 256, 465);
  } else if (kind === 'transcanada') {
    // Green Trans-Canada maple-leaf shield
    g.fillStyle = '#0f5c30';
    g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#f8fafc';
    g.lineWidth = 18;
    g.strokeRect(18, 18, 476, 476);
    g.fillStyle = '#f8fafc';
    g.textAlign = 'center';
    g.font = '800 44px system-ui, sans-serif';
    g.fillText('TRANS-CANADA', 256, 98);
    // Stylized maple emblem
    g.beginPath();
    g.moveTo(256, 130);
    g.lineTo(286, 182);
    g.lineTo(352, 168);
    g.lineTo(324, 224);
    g.lineTo(372, 260);
    g.lineTo(306, 286);
    g.lineTo(318, 344);
    g.lineTo(266, 326);
    g.lineTo(266, 378);
    g.lineTo(246, 378);
    g.lineTo(246, 326);
    g.lineTo(194, 344);
    g.lineTo(206, 286);
    g.lineTo(140, 260);
    g.lineTo(188, 224);
    g.lineTo(160, 168);
    g.lineTo(226, 182);
    g.closePath();
    g.fill();
    g.fillStyle = '#0f5c30';
    g.font = '900 116px system-ui, sans-serif';
    g.fillText(primary, 256, 288);
    g.fillStyle = '#f8fafc';
    g.font = '700 42px system-ui, sans-serif';
    g.fillText(secondary || 'HIGHWAY', 256, 452);
  } else if (kind === 'moose' || kind === 'warning') {
    // Yellow Canadian diamond warning plate
    g.fillStyle = '#f5b800';
    g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#111418';
    g.lineWidth = 22;
    g.strokeRect(20, 20, 472, 472);
    g.fillStyle = '#111418';
    g.textAlign = 'center';
    if (kind === 'moose') {
      // Bold stylized moose silhouette
      g.beginPath();
      g.ellipse(256, 260, 105, 56, 0, 0, Math.PI * 2);
      g.fill();
      g.fillRect(184, 290, 24, 115);
      g.fillRect(222, 295, 22, 110);
      g.fillRect(284, 295, 22, 110);
      g.fillRect(320, 290, 24, 115);
      g.beginPath();
      g.ellipse(358, 215, 42, 26, -0.25, 0, Math.PI * 2);
      g.fill();
      // Antlers
      g.lineWidth = 14;
      g.strokeStyle = '#111418';
      g.beginPath();
      g.moveTo(336, 194);
      g.lineTo(312, 134);
      g.lineTo(278, 118);
      g.moveTo(318, 152);
      g.lineTo(348, 120);
      g.stroke();
      g.font = '900 54px system-ui, sans-serif';
      g.fillText(primary || 'WATCH FOR MOOSE', 256, 458);
    } else {
      g.font = '900 66px system-ui, sans-serif';
      g.fillText(primary, 256, 220);
      g.font = '800 56px system-ui, sans-serif';
      g.fillText(secondary, 256, 315);
    }
  } else if (kind === 'runaway') {
    g.fillStyle = '#dc2626';
    g.fillRect(0, 0, 512, 512);
    g.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i++) {
      g.fillRect(i * 128, 0, 64, 80);
      g.fillRect(i * 128 + 64, 432, 64, 80);
    }
    g.textAlign = 'center';
    g.font = '900 66px system-ui, sans-serif';
    g.fillText(primary, 256, 225);
    g.font = '800 58px system-ui, sans-serif';
    g.fillText(secondary, 256, 315);
  } else {
    g.fillStyle = '#f8fafc';
    g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#111418';
    g.lineWidth = 20;
    g.strokeRect(18, 18, 476, 476);
    g.fillStyle = '#dc2626';
    g.fillRect(38, 38, 436, 94);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.font = '900 54px system-ui, sans-serif';
    g.fillText('SPEED TRAP', 256, 102);
    g.fillStyle = '#111418';
    g.font = '900 72px system-ui, sans-serif';
    g.fillText(primary, 256, 275);
    g.font = '800 58px system-ui, sans-serif';
    g.fillText(secondary, 256, 375);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function createRadarMatrixTexture(topLabel: string, reading: string, accentHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#090b0f';
  g.fillRect(0, 0, 512, 256);

  // Subtle LED matrix grid
  g.fillStyle = 'rgba(255,255,255,0.03)';
  for (let y = 0; y < 256; y += 8) {
    for (let x = 0; x < 512; x += 8) {
      g.fillRect(x, y, 4, 4);
    }
  }
  g.strokeStyle = accentHex;
  g.lineWidth = 6;
  g.strokeRect(8, 8, 496, 240);

  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#94a3b8';
  g.font = '800 44px ui-monospace, SFMono-Regular, monospace';
  g.fillText(topLabel, 256, 62);

  g.shadowColor = accentHex;
  g.shadowBlur = 24;
  g.fillStyle = accentHex;
  g.font = '900 132px ui-monospace, SFMono-Regular, monospace';
  g.fillText(reading, 256, 174);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createBarrierTexture(material: 'timber' | 'concrete' | 'steel' | 'bunker' | 'titanium'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d')!;

  if (material === 'timber') {
    g.fillStyle = '#6b4728';
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#53351b';
    for (let y = 0; y < 256; y += 24) g.fillRect(0, y, 256, 4);
    g.fillStyle = '#f59e0b';
    g.fillRect(0, 108, 256, 40);
  } else if (material === 'concrete') {
    g.fillStyle = '#8b9298';
    g.fillRect(0, 0, 256, 256);
    // Hazard diagonal stripes
    g.fillStyle = '#eab308';
    g.beginPath();
    for (let x = -256; x < 512; x += 64) {
      g.moveTo(x, 0);
      g.lineTo(x + 32, 0);
      g.lineTo(x - 64, 256);
      g.lineTo(x - 96, 256);
    }
    g.fill();
    g.fillStyle = 'rgba(18,20,24,0.82)';
    g.fillRect(0, 0, 256, 46);
    g.fillRect(0, 210, 256, 46);
  } else if (material === 'steel') {
    g.fillStyle = '#334155';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#64748b';
    g.lineWidth = 8;
    g.strokeRect(8, 8, 240, 240);
    g.fillStyle = '#ef4444';
    g.fillRect(16, 110, 224, 36);
  } else if (material === 'bunker') {
    g.fillStyle = '#27272a';
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#f97316';
    for (let i = 0; i < 256; i += 64) g.fillRect(i, 0, 28, 28);
    g.strokeStyle = '#52525b';
    g.lineWidth = 10;
    g.strokeRect(10, 10, 236, 236);
  } else {
    // Titanium vault (Trap 600!)
    const grad = g.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#cbd5e1');
    grad.addColorStop(0.5, '#475569');
    grad.addColorStop(1, '#94a3b8');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#38bdf8';
    g.lineWidth = 10;
    g.strokeRect(14, 14, 228, 228);
  }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createBrakingApronTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(6, 78, 59, 0.72)';
  g.fillRect(0, 0, 512, 256);

  // Glowing emerald S-Rank Target Stop Box border + chevrons
  g.strokeStyle = '#10b981';
  g.lineWidth = 14;
  g.strokeRect(7, 7, 498, 242);

  g.fillStyle = 'rgba(16, 185, 129, 0.24)';
  for (let x = 32; x < 460; x += 88) {
    g.fillRect(x, 20, 44, 216);
  }

  // Checkered final stop line right at the wall edge (right side = +X toward barrier)
  const sq = 32;
  for (let y = 0; y < 256; y += sq) {
    g.fillStyle = (y / sq) % 2 === 0 ? '#ef4444' : '#f8fafc';
    g.fillRect(512 - 36, y, 36, sq);
  }

  g.save();
  g.translate(245, 128);
  g.fillStyle = '#ecfdf5';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '900 54px system-ui, -apple-system, sans-serif';
  g.fillText('S-RANK STOP ZONE', 0, 0);
  g.restore();

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createBrakeBoardTexture(meters: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 320;
  const g = c.getContext('2d')!;
  const isUrgent = meters <= 100;
  g.fillStyle = isUrgent ? '#dc2626' : '#0f172a';
  g.fillRect(0, 0, 512, 320);
  g.strokeStyle = isUrgent ? '#fef08a' : '#38bdf8';
  g.lineWidth = 18;
  g.strokeRect(12, 12, 488, 296);

  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '900 162px ui-monospace, SFMono-Regular, Menlo, monospace';
  g.fillText(`${meters}m`, 256, 152);

  g.fillStyle = isUrgent ? '#fef08a' : '#94a3b8';
  g.font = '800 40px system-ui, sans-serif';
  g.fillText('BRAKE MARKER', 256, 266);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
