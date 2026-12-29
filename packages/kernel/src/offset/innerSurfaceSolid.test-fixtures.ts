// packages/kernel/src/offset/innerSurfaceSolid.test-fixtures.ts
//
// TEST-ONLY: the dies the intaglio is tested on, and the intaglio as kernel 0.46.0
// built it. Shared by innerSurfaceSolid.follow.test.ts, which pins the old surface
// by its golden hash, and cementGapDeviation.test.ts. Not exported from the package.
import type { Vec3 } from '../bvh/geometry.ts';
import { buildBvh } from '../bvh/build.ts';
import { orientNormalsConsistently } from '../intake/orient.ts';
import { weldVertices } from '../intake/weld.ts';
import type { WavyDieMeshOptions } from '../margin/marginRidge.test-fixtures.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { sdfGridDims } from '../sdf/grid.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { computeTwoZoneSdfGridSlice, distanceToClosedPolyline, offsetGridSpec } from './index.ts';
import { applyR, applyRT, axisFrame, dedupLoop, flipOutwardIfNeeded, MARGIN_DEDUP_EPSILON_MM, rotateMesh, skirtToMargin } from './innerSurfaceSolid.ts';
import { marchingCubes } from './marchingCubes.ts';

export const GAP = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
export const UP: Vec3 = [0, 0, 1];

export interface Die {
  readonly mesh: IndexedMesh;
  readonly marginLoop: readonly Vec3[];
}

export function vertexOf(mesh: IndexedMesh, v: number): Vec3 {
  return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
}

/** The dies of ADR-029's acceptance. */
export const WAVY_DIES: { name: string; options: WavyDieMeshOptions }[] = [
  ...[0, 0.5, 1.5].map((marginDropMm) => ({ name: `chamfer, drop ${marginDropMm}`, options: { marginDropMm } })),
  ...[0.5, 1.5].flatMap((marginDropMm) => [
    { name: `sharp edges, drop ${marginDropMm}`, options: { marginDropMm, edgeRadiusMm: 0 } },
    { name: `flat shoulder, drop ${marginDropMm}`, options: { marginDropMm, foot: 'shoulder' as const } },
    { name: `undercut groove, drop ${marginDropMm}`, options: { marginDropMm, foot: 'groove' as const } },
  ]),
];

/** The surface as kernel 0.46.0 built it, for an axis of +Z and a die no wider
 * than its margin: the whole field, cut by one plane three pitches above the
 * highest margin point. */
export function planeCutSurface(world: Die, pitchMm: number): IndexedMesh {
  const frame = axisFrame(UP); // turns about +Z
  const die: Die = { mesh: rotateMesh(world.mesh, frame), marginLoop: world.marginLoop.map((p) => applyR(frame, p)) };
  const { marginLoop } = die;
  const meanHeight = marginLoop.reduce((sum, p) => sum + p[2], 0) / marginLoop.length;
  const region = [...marginLoop, ...Array.from({ length: die.mesh.positions.length / 3 }, (_, v) => vertexOf(die.mesh, v)).filter((p) => p[2] >= meanHeight)];
  const [roiMin, roiMax] = [Math.min, Math.max].map((pick) => [0, 1, 2].map((k) => region.map((p) => p[k]!).reduce((a, b) => pick(a, b)))) as unknown as [Vec3, Vec3];
  const spec = offsetGridSpec({ min: roiMin, max: roiMax }, GAP.cementGapMm, pitchMm);
  const { dims, origin } = sdfGridDims({ bboxMm: spec.bboxMm, pitchMm, padding: spec.padding });
  const slice = dims[0] * dims[1];
  const band = GAP.cementGapMm + 3 * pitchMm;
  const flat = marginLoop.map(([x, y]): Vec3 => [x, y, 0]);
  const mask = Uint8Array.from({ length: slice }, (_, i) => {
    const p: Vec3 = [origin[0] + (i % dims[0]) * pitchMm, origin[1] + Math.floor(i / dims[0]) * pitchMm, 0];
    let inside = false;
    flat.forEach((a, k) => {
      const b = flat[(k + flat.length - 1) % flat.length]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    });
    return inside || distanceToClosedPolyline(p, flat) <= band ? 1 : 0;
  });
  const cutHeight = Math.max(...marginLoop.map((p) => p[2])) + 3 * pitchMm;
  const grid = new Float32Array(slice * dims[2]).fill(Infinity);
  const [bvh, pseudonormals] = [buildBvh(die.mesh), computePseudonormals(die.mesh)];
  for (let z = dims[2] - 1; z >= 0 && origin[2] + z * pitchMm >= cutHeight; z--) {
    const at: Vec3 = [origin[0], origin[1], origin[2] + z * pitchMm];
    const values = computeTwoZoneSdfGridSlice(die.mesh, bvh, pseudonormals, [dims[0], dims[1], 1], at, pitchMm, 0, mask, GAP, marginLoop);
    grid.set(values.map((value, i) => Math.min(value, z === dims[2] - 1 ? Infinity : grid[(z + 1) * slice + i]!)), z * slice);
  }
  const soup = marchingCubes({ grid, dims, origin, pitchMm }, 0);
  const patch = weldVertices({ positions: soup.positions, normals: null, triangleCount: soup.triangleCount });
  const positions = Float64Array.from(Array.from({ length: patch.positions.length / 3 }, (_, v) => applyRT(frame, vertexOf(patch, v))).flat());
  const { mesh } = skirtToMargin({ positions, indices: patch.indices }, dedupLoop(world.marginLoop, MARGIN_DEDUP_EPSILON_MM), UP);
  return flipOutwardIfNeeded(orientNormalsConsistently(mesh).mesh, UP);
}
