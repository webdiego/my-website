import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { TessellateModifier } from "three/examples/jsm/modifiers/TessellateModifier.js";

// units are the svg's (dm.svg is ~1832 wide)
const DEPTH = 200;
const BEVEL_Z = 30;
const BEVEL_XY = 14;
const PUFF = 170; // how far the caps balloon out at the widest stroke
const CELL = 3; // grid step of the inflated height field: coarser ones nick the edge of the caps

export const MORPH = { puff: 0 } as const;

/**
 * Height of a membrane pinned to the outline and inflated from inside (Poisson equation), so the
 * caps are smooth everywhere and wide strokes swell more than narrow ones. Height is sqrt(u).
 */
function inflate(loops: THREE.Vector2[][], box: THREE.Box3) {
  const w = Math.ceil((box.max.x - box.min.x) / CELL) + 3;
  const h = Math.ceil((box.max.y - box.min.y) / CELL) + 3;
  const x0 = box.min.x - CELL;
  const y0 = box.min.y - CELL;

  const inside: number[] = [];
  for (let row = 1; row < h - 1; row++) {
    const y = y0 + row * CELL;
    const cuts: number[] = [];
    for (const points of loops) {
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length];
        if (a.y > y !== b.y > y) cuts.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      });
    }
    cuts.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c += 2) {
      const from = Math.ceil((cuts[c] - x0) / CELL);
      const to = Math.floor((cuts[c + 1] - x0) / CELL);
      for (let col = from; col <= to; col++) inside.push(row * w + col);
    }
  }

  // successive over-relaxation: strokes are ~60 cells wide, so this converges long before 200
  const u = new Float32Array(w * h);
  for (let pass = 0; pass < 200; pass++) {
    for (const i of inside) u[i] += 1.9 * ((u[i - 1] + u[i + 1] + u[i - w] + u[i + w] + 1) / 4 - u[i]);
  }
  let max = 0;
  for (const i of inside) max = Math.max(max, u[i]);

  // 0 on the outline, 1 at the highest point
  return (x: number, y: number) => {
    const gx = (x - x0) / CELL;
    const gy = (y - y0) / CELL;
    const i = Math.floor(gy) * w + Math.floor(gx);
    const fx = gx % 1;
    const fy = gy % 1;
    return ((u[i] * (1 - fx) + u[i + 1] * fx) * (1 - fy) + (u[i + w] * (1 - fx) + u[i + w + 1] * fx) * fy) / max;
  };
}

// computeVertexNormals weighs faces by area, so how a wall happens to be split into triangles tips its
// normals and streaks the chrome. Weighed by the angle at the vertex, the split no longer matters.
function smoothNormals(g: THREE.BufferGeometry) {
  const pos = g.attributes.position;
  const index = g.index!;
  const normals = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3);
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const [ab, ac, face, sum] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < index.count; t += 3) {
    p.forEach((v, k) => v.fromBufferAttribute(pos, index.getX(t + k)));
    for (let k = 0; k < 3; k++) {
      ab.subVectors(p[(k + 1) % 3], p[k]);
      ac.subVectors(p[(k + 2) % 3], p[k]);
      face.crossVectors(ab, ac).normalize().multiplyScalar(ab.angleTo(ac));
      const i = index.getX(t + k);
      sum.fromBufferAttribute(normals, i).add(face);
      normals.setXYZ(i, sum.x, sum.y, sum.z);
    }
  }
  g.setAttribute("normal", normals);
  g.normalizeNormals();
}

/**
 * Extrudes the DM shapes (or a visitor's name, see lettering.ts) and bakes a puff morph target: the caps inflate like a balloon.
 * Their normals come from the surface itself: averaged over uneven triangles, chrome shows streaks.
 */
export function buildDM(source: THREE.Shape[]) {
  // three only extrudes a hole right side out when it winds against its outline, and svg paths don't
  // promise that: the D's inner walls came out inverted, so they were culled
  const outlines = source.map((s) => {
    const { shape, holes } = s.extractPoints(16);
    const clockwise = THREE.ShapeUtils.isClockWise(shape);
    return { shape, holes: holes.map((h) => (THREE.ShapeUtils.isClockWise(h) === clockwise ? h.reverse() : h)) };
  });
  const shapes = outlines.map(({ shape, holes }) => {
    const s = new THREE.Shape(shape);
    s.holes = holes.map((h) => new THREE.Path(h));
    return s;
  });
  const extruded = new THREE.ExtrudeGeometry(shapes, {
    depth: DEPTH,
    bevelEnabled: true,
    bevelThickness: BEVEL_Z,
    bevelSize: BEVEL_XY,
    bevelSegments: 6,
  });
  extruded.deleteAttribute("normal");
  extruded.deleteAttribute("uv");
  // smooth first, split after: the split blends normals across each facet, so curved walls don't show steps
  const welded = mergeVertices(extruded);
  smoothNormals(welded);
  // caps are a few huge triangles: split them so they can bend
  const g = mergeVertices(new TessellateModifier(24, 12).modify(welded));
  g.computeBoundingBox();
  const box = g.boundingBox!;

  const height = inflate(
    outlines.flatMap(({ shape, holes }) => [shape, ...holes]),
    box,
  );

  const pos = g.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  const meshNormal = g.attributes.normal;
  const normal = new Float32Array(n * 3);
  const puff = new Float32Array(n * 3);
  const puffNormal = new Float32Array(n * 3);
  const midZ = (box.min.z + box.max.z) / 2;
  const v = new THREE.Vector3();

  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const side = Math.sign(z - midZ);
    // 0 on the walls, 1 on the caps, in between on the rounded bevel
    const rise = Math.min(1, Math.max(0, (Math.abs(z - midZ) - DEPTH / 2) / BEVEL_Z));
    const u = rise > 0.999 ? height(x, y) : 0;

    if (u > 1e-4) {
      const gx = (height(x + CELL, y) - height(x - CELL, y)) / (2 * CELL);
      const gy = (height(x, y + CELL) - height(x, y - CELL)) / (2 * CELL);
      normal.set([0, 0, side], i * 3);
      // slope of PUFF * sqrt(u), scaled by sqrt(u) so it stays finite near the outline
      v.set((-gx * PUFF) / 2, (-gy * PUFF) / 2, side * Math.sqrt(u)).normalize();
    } else {
      // away from the letter, in the plane of the page
      const len = Math.hypot(meshNormal.getX(i), meshNormal.getY(i)) || 1;
      const ox = meshNormal.getX(i) / len;
      const oy = meshNormal.getY(i) / len;
      const out = Math.sqrt(1 - rise * rise);
      v.set(ox * out * BEVEL_Z, oy * out * BEVEL_Z, side * rise * BEVEL_XY).normalize();
      v.toArray(normal, i * 3);
      // inflated, the bevel is just the side of the balloon
      v.set(ox, oy, side * rise * 0.3).normalize();
    }
    v.toArray(puffNormal, i * 3);
    puff.set([x, y, z + side * Math.sqrt(u) * PUFF], i * 3);
  }

  g.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  g.morphAttributes.position = [new THREE.BufferAttribute(puff, 3)];
  g.morphAttributes.normal = [new THREE.BufferAttribute(puffNormal, 3)];

  // center on the extruded box so rotations pivot in the middle
  const center = box.getCenter(new THREE.Vector3());
  return { geometry: g, center, width: box.max.x - box.min.x, height: box.max.y - box.min.y };
}

export type DM = ReturnType<typeof buildDM>;
type TypedArray = Float32Array | Uint16Array | Uint32Array;

// plain typed arrays so the worker can transfer (not copy) the result
export function packDM({ geometry: g, center, width, height }: DM) {
  const arrays = {
    index: g.index!.array as TypedArray,
    position: g.attributes.position.array as TypedArray,
    normal: g.attributes.normal.array as TypedArray,
    morphPosition: g.morphAttributes.position!.map((a) => a.array as TypedArray),
    morphNormal: g.morphAttributes.normal!.map((a) => a.array as TypedArray),
  };
  const transfer = [arrays.index, arrays.position, arrays.normal, ...arrays.morphPosition, ...arrays.morphNormal].map(
    (a) => a.buffer as ArrayBuffer,
  );
  return { data: { ...arrays, center: center.toArray(), width, height }, transfer };
}

export function unpackDM(data: ReturnType<typeof packDM>["data"]): DM {
  const g = new THREE.BufferGeometry();
  g.setIndex(new THREE.BufferAttribute(data.index, 1));
  g.setAttribute("position", new THREE.BufferAttribute(data.position, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(data.normal, 3));
  g.morphAttributes.position = data.morphPosition.map((a) => new THREE.BufferAttribute(a, 3));
  g.morphAttributes.normal = data.morphNormal.map((a) => new THREE.BufferAttribute(a, 3));
  return { geometry: g, center: new THREE.Vector3().fromArray(data.center), width: data.width, height: data.height };
}
