import * as THREE from 'three';
import type { VehicleSpec } from '../sim/vehicles.ts';

export interface VehicleMesh {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  wheelBase: THREE.Vector3[];
}

const box = (w: number, h: number, d: number, color: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color }));
  m.castShadow = true;
  return m;
};

// Grey-box vehicle meshes in chassis-local space (x forward, y up, z right).
export function buildVehicleMesh(spec: VehicleSpec): VehicleMesh {
  const root = new THREE.Group();
  const { length: L, width: W, height: H } = spec;
  const glass = 0x1d2a33;

  if (spec.style === 'semi') {
    const cab = box(2.6, H * 0.95, W, spec.color);
    cab.position.set(L / 2 - 1.3, 0.05, 0);
    const windshield = box(0.05, 0.9, W * 0.9, glass);
    windshield.position.set(L / 2 + 0.01, 0.6, 0);
    const trailer = box(L - 3.2, H * 1.15, W, 0x6b4a2b); // lumber load
    trailer.position.set(-1.6, 0.35, 0);
    root.add(cab, windshield, trailer);
  } else if (spec.style === 'hypercar') {
    const body = box(L, H * 0.6, W, spec.color);
    body.position.y = -H * 0.15;
    const cabin = box(L * 0.38, H * 0.5, W * 0.7, glass);
    cabin.position.set(-L * 0.05, H * 0.35, 0);
    const wing = box(0.4, 0.06, W * 0.95, 0x111111);
    wing.position.set(-L / 2 + 0.25, H * 0.55, 0);
    root.add(body, cabin, wing);
  } else {
    const body = box(L, H * 0.6, W, spec.color);
    body.position.y = -H * 0.15;
    const cabin = box(L * 0.5, H * 0.55, W * 0.88, glass);
    cabin.position.set(-L * 0.05, H * 0.42, 0);
    root.add(body, cabin);
  }

  const wheels: THREE.Object3D[] = [];
  const wheelBase: THREE.Vector3[] = [];
  const tyreGeo = new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelRadius * 0.7, 16);
  tyreGeo.rotateX(Math.PI / 2);
  const tyreMat = new THREE.MeshLambertMaterial({ color: 0x151515 });
  const hubGeo = new THREE.BoxGeometry(spec.wheelRadius * 1.2, spec.wheelRadius * 0.3, spec.wheelRadius * 0.72);
  const hubMat = new THREE.MeshLambertMaterial({ color: 0x9a9a9a });
  const wheelY = -H / 2 + spec.wheelRadius * 0.8;
  for (const ax of spec.axles) {
    for (const side of [-1, 1]) {
      const w = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.castShadow = true;
      w.add(tyre, new THREE.Mesh(hubGeo, hubMat));
      const base = new THREE.Vector3(ax, wheelY, side * (W / 2 - 0.15));
      w.position.copy(base);
      root.add(w);
      wheels.push(w);
      wheelBase.push(base);
    }
  }
  return { root, wheels, wheelBase };
}
