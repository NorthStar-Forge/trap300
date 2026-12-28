// Recursive GPU resource cleanup for Three.js objects.
// Prevents VRAM leaks & iOS Safari OOM crashes when switching vehicles or biomes.

import * as THREE from 'three';

export function disposeMaterial(mat: THREE.Material) {
  const rec = mat as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    const val = rec[key];
    if (val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture) {
      (val as THREE.Texture).dispose();
    }
  }
  mat.dispose();
}

export function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === 'function') {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) disposeMaterial(m);
      } else {
        disposeMaterial(mesh.material);
      }
    }
  });
}
