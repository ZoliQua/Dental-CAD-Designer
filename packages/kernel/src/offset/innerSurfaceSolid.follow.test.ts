// packages/kernel/src/offset/innerSurfaceSolid.follow.test.ts
//
// The intaglio on a wavy margin (ADR-029): `buildInnerSurface` on dies whose
// margin drops by 0 to 1.5 mm, with different feet. marginCut.test.ts covers the
// cut and the skirt on their own; here the finished surface is checked against
// the die and the intended gap, both computed from their definitions and not
// from the construction's field.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import type { Bvh } from '../bvh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { prepDieInnerSurfaceNeeds } from '../die/extractPrepDie.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { destinationVertex, findBoundaryLoops } from '../halfedge/iterate.ts';
import { analyzeMesh } from '../intake/analyze.ts';
import { orientNormalsConsistently } from '../intake/orient.ts';
import { weldVertices } from '../intake/weld.ts';
import { findSelfIntersections } from '../intersect/selfIntersect.ts';
import { shoulderPrepMesh, wavyDieMesh, type WavyDieMeshOptions } from '../margin/marginRidge.test-fixtures.ts';
import { detCos, detSin } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { sdfGridDims } from '../sdf/grid.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import { undercutScan } from '../undercut/undercutScan.ts';
import { BELOW_MARGIN_PITCHES, columnStopDepthMm } from './cavityField.ts';
import {
  buildInnerSurface,
  computeTwoZoneSdfGridSlice,
  distanceToClosedPolyline,
  MarginCutError,
  measureToolAccess,
  offsetGridSpec,
  type InnerSurfaceSolidParams,
  type InnerSurfaceSolidResult,
  type ToolApproach,
} from './index.ts';
import {
  applyR,
  applyRT,
  axisFrame,
  buildInnerSurfaceStoppingAt,
  dedupLoop,
  flipOutwardIfNeeded,
  MARGIN_DEDUP_EPSILON_MM,
  rotateMesh,
  skirtToMargin,
} from './innerSurfaceSolid.ts';
import { marchingCubes } from './marchingCubes.ts';

/** Lets the worker report between long tests. */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** ADR-029's acceptance at the clinical pitch, minutes per die. */
const RUN_ACCEPTANCE = process.env['RUN_INNER_SURFACE_ACCEPTANCE'] === '1';

const GAP = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
const UP: Vec3 = [0, 0, 1];
const TOLERANCE_MM = 0.025;

interface Die {
  readonly mesh: IndexedMesh;
  readonly marginLoop: readonly Vec3[];
}

function build(die: Die, pitchMm: number, extra: Partial<InnerSurfaceSolidParams> = {}): Promise<InnerSurfaceSolidResult> {
  return buildInnerSurface(die.mesh, { ...GAP, pitchMm, marginLoop: die.marginLoop, insertionAxis: UP, ...extra });
}

/** 1.0 mm ball, enlargement 1.25: r = 0.40 mm. */
function milling(approach: ToolApproach): NonNullable<InnerSurfaceSolidParams['milling']> {
  return { tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach }, marginExclusionMm: 0.2 };
}

function vertexOf(mesh: IndexedMesh, v: number): Vec3 {
  return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
}

function hashMesh({ positions, indices }: IndexedMesh): string {
  return createHash('sha256')
    .update(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength))
    .update(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength))
    .digest('hex');
}

/** One clean piece whose only edge is the margin, point for point. */
function expectCleanOnMargin(result: InnerSurfaceSolidResult, marginLoop: readonly Vec3[]): void {
  const { mesh, stats } = result;
  expect(stats).toMatchObject({ manifoldEdges: true, componentCount: 1, degenerateCount: 0 });
  const topology = buildHalfedge(mesh);
  const loops = findBoundaryLoops(topology).map((loop) => loop.map((halfedge) => vertexOf(mesh, destinationVertex(topology, halfedge)).join()));
  expect(loops).toHaveLength(1);
  const [loop] = loops;
  const margin = dedupLoop(marginLoop, MARGIN_DEDUP_EPSILON_MM).map((p) => p.join());
  expect(result.marginVertexCount).toBe(margin.length);
  if (loop![(loop!.indexOf(margin[0]!) + 1) % loop!.length] !== margin[1]) loop!.reverse();
  const start = loop!.indexOf(margin[0]!);
  expect([...loop!.slice(start), ...loop!.slice(0, start)]).toEqual(margin);
  expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
}

class DieDistance {
  private readonly bvh: Bvh;
  private readonly pseudonormals: ReturnType<typeof computePseudonormals>;
  private readonly top: number;
  private readonly die: Die;
  constructor(die: Die) {
    this.die = die;
    this.bvh = buildBvh(die.mesh);
    this.pseudonormals = computePseudonormals(die.mesh);
    this.top = analyzeMesh(die.mesh).bbox.max[2] + 0.2;
  }

  /** Signed distance to the die. */
  at(p: Vec3): number {
    return signedClosestPoint(this.die.mesh, this.bvh, this.pseudonormals, p).signedDistance;
  }

  /** Signed distance less the gap intended at the nearest die point. */
  private beyondGap(p: Vec3): number {
    const { signedDistance, point } = signedClosestPoint(this.die.mesh, this.bvh, this.pseudonormals, p);
    const t = (distanceToClosedPolyline(point, this.die.marginLoop) - (GAP.spacerStartMm - GAP.blendWidthMm / 2)) / GAP.blendWidthMm;
    const s = Math.min(1, Math.max(0, t));
    return signedDistance - GAP.marginalGapMm - (GAP.cementGapMm - GAP.marginalGapMm) * s * s * (3 - 2 * s);
  }

  /** The same, least along the axis from `p` up: 0 on the draft-closed target.
   * Samples are left out only where the distance leaves no room for less. */
  toTarget([x, y, z]: Vec3): number {
    let least = Infinity;
    for (let height = z; height < this.top; ) {
      const value = this.beyondGap([x, y, height]);
      least = Math.min(least, value);
      const room = value - least - (GAP.cementGapMm - GAP.marginalGapMm);
      height += Math.max(room, 0.002);
    }
    return least;
  }
}

/** Points spread over the triangles `from` to `to`, at most `stepMm` apart. */
function* pointsOn({ positions, indices }: IndexedMesh, from: number, to: number, stepMm: number): Generator<Vec3> {
  for (let t = from; t < to; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => vertexOf({ positions, indices }, indices[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
    const longest = Math.max(...([[a, b], [b, c], [c, a]] as const).map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    const n = Math.max(1, Math.ceil(longest / stepMm));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; i + j <= n; j++) {
        const [u, v] = [i / n, j / n];
        yield [0, 1, 2].map((k) => a[k]! + u * (b[k]! - a[k]!) + v * (c[k]! - a[k]!)) as unknown as Vec3;
      }
    }
  }
}

/** Triangles that are undercut along +Z, but for facing ones that hide a strip
 * narrower than 0.1 µm: slivers, where the cut splits an edge near its end. */
function undercutTriangles(mesh: IndexedMesh): number {
  const { undercut } = undercutScan(mesh, buildBvh(mesh), UP);
  let count = 0;
  for (let t = 0; t < undercut.length; t++) {
    if (undercut[t] !== 1) continue;
    const [a, b, c] = [0, 1, 2].map((k) => vertexOf(mesh, mesh.indices[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
    const seenArea = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    const longest = Math.max(...([[a, b], [b, c], [c, a]] as const).map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1])));
    const isSliver = seenArea < 0 && -seenArea / longest < 1e-4;
    if (!isSliver) count++;
  }
  return count;
}

function rangeOf(values: Iterable<number>): { min: number; max: number } {
  let [min, max] = [Infinity, -Infinity];
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return { min, max };
}

const DIES: { name: string; options: WavyDieMeshOptions }[] = [
  ...[0, 0.5, 1.5].map((marginDropMm) => ({ name: `chamfer, drop ${marginDropMm}`, options: { marginDropMm } })),
  ...[0.5, 1.5].flatMap((marginDropMm) => [
    { name: `sharp edges, drop ${marginDropMm}`, options: { marginDropMm, edgeRadiusMm: 0 } },
    { name: `flat shoulder, drop ${marginDropMm}`, options: { marginDropMm, foot: 'shoulder' as const } },
    { name: `undercut groove, drop ${marginDropMm}`, options: { marginDropMm, foot: 'groove' as const } },
  ]),
];

async function expectFollows(options: WavyDieMeshOptions, pitchMm: number, everyNth: number): Promise<void> {
  const die = wavyDieMesh(options);
  const result = await build(die, pitchMm);
  expectCleanOnMargin(result, die.marginLoop);

  const distance = new DieDistance(die);
  const { mesh, patchTriangleCount } = result;
  const triangleCount = mesh.indices.length / 3;
  const skirt = rangeOf([...pointsOn(mesh, patchTriangleCount, triangleCount, 0.02)].map((p) => distance.at(p)));
  const patchVertices = [...new Set(mesh.indices.subarray(0, patchTriangleCount * 3))].filter((_, i) => i % everyNth === 0);
  const patch = rangeOf(patchVertices.map((v) => distance.toTarget(vertexOf(mesh, v))));
  const undercut = undercutTriangles(mesh);
  console.log(
    `[FOLLOW ${JSON.stringify(options)} @ ${pitchMm}] skirt to die ${(skirt.min * 1000).toFixed(2)}..${(skirt.max * 1000).toFixed(2)} µm | ` +
      `patch to target ${(patch.min * 1000).toFixed(2)}..${(patch.max * 1000).toFixed(2)} µm | undercut ${undercut}`,
  );
  // The margin's own points lie on the die up to rounding.
  expect(skirt.min).toBeGreaterThan(-1e-6);
  expect(skirt.max).toBeLessThanOrEqual(TOLERANCE_MM);
  expect(patch.min).toBeGreaterThanOrEqual(-TOLERANCE_MM);
  expect(patch.max).toBeLessThanOrEqual(TOLERANCE_MM);
  expect(undercut).toBe(0);
}

describe('buildInnerSurface on a wavy margin', () => {
  it.each(DIES)('$name: clean, on the margin, at the intended gap', { timeout: 180_000 }, async ({ options }) => {
    await expectFollows(options, 0.05, 19);
  });

  it.skipIf(!RUN_ACCEPTANCE).each(DIES)('$name at 0.02 mm pitch [RUN_INNER_SURFACE_ACCEPTANCE=1]', { timeout: 1_800_000 }, async ({ options }) => {
    await expectFollows(options, 0.02, 97);
  });

  it.each([0.1, 0.15])('pitch %s: still one clean loop on the margin', { timeout: 60_000 }, async (pitchMm) => {
    for (const options of [{}, { edgeRadiusMm: 0 }]) {
      const die = wavyDieMesh(options);
      expectCleanOnMargin(await build(die, pitchMm), die.marginLoop);
    }
  });

  it('a tilted axis gives the surface of the rotated die within the error bound', { timeout: 120_000 }, async () => {
    const die = wavyDieMesh({ marginDropMm: 1 });
    const [s, c] = [detSin(Math.PI / 9), detCos(Math.PI / 9)];
    const tilt = ([x, y, z]: Vec3): Vec3 => [c * x + s * z, y, -s * x + c * z];
    const tilted: Die = {
      mesh: { positions: Float64Array.from(Array.from({ length: die.mesh.positions.length / 3 }, (_, v) => tilt(vertexOf(die.mesh, v))).flat()), indices: die.mesh.indices },
      marginLoop: die.marginLoop.map(tilt),
    };
    const upright = await build(die, 0.05);
    const result = await build(tilted, 0.05, { insertionAxis: tilt(UP) });
    expectCleanOnMargin(result, tilted.marginLoop);
    const back: IndexedMesh = {
      positions: Float64Array.from(Array.from({ length: result.mesh.positions.length / 3 }, (_, v) => {
        const [x, y, z] = vertexOf(result.mesh, v);
        return [c * x - s * z, y, s * x + c * z];
      }).flat()),
      indices: result.mesh.indices,
    };
    expect(furthest(back, upright.mesh)).toBeLessThanOrEqual(result.errorBoundMm);
    expect(furthest(upright.mesh, back)).toBeLessThanOrEqual(result.errorBoundMm);
  });

  it('a wall that swells past the footprint is refused, at its place in the input frame', { timeout: 60_000 }, async () => {
    const die = wavyDieMesh({ marginDropMm: 0.5, foot: 'bulge', chamferWidthMm: 0.2, bulgeFraction: 0.4 });
    const turn = ([x, y, z]: Vec3): Vec3 => [z + 10, x, y]; // the axis becomes +X
    const mesh = { positions: Float64Array.from(Array.from({ length: die.mesh.positions.length / 3 }, (_, v) => turn(vertexOf(die.mesh, v))).flat()), indices: die.mesh.indices };
    const error = await buildInnerSurface(mesh, { ...GAP, pitchMm: 0.05, marginLoop: die.marginLoop.map(turn), insertionAxis: [1, 0, 0] })
      .then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(MarginCutError);
    const { reason, pointMm, message } = error as MarginCutError;
    expect(reason).toBe('notAtTheCut');
    expect(closestPoint(mesh, buildBvh(mesh), pointMm).distance).toBeLessThan(0.1);
    expect(pointMm[1]).toBeGreaterThan(1); // the swollen side, +x of the die
    expect(message).toContain(pointMm.map((mm) => mm.toFixed(3)).join(', '));
  });
});

/** Largest distance of `from`'s vertices, those `keep` admits, to `to`. */
function furthest(from: IndexedMesh, to: IndexedMesh, keep: (p: Vec3) => boolean = () => true): number {
  const bvh = buildBvh(to);
  let max = 0;
  for (let v = 0; v < from.positions.length / 3; v++) {
    const p = vertexOf(from, v);
    if (keep(p)) max = Math.max(max, closestPoint(to, bvh, p).distance);
  }
  return max;
}

/** The surface as kernel 0.46.0 built it, for an axis of +Z and a die no wider
 * than its margin: the whole field, cut by one plane three pitches above the
 * highest margin point. */
function planeCutSurface(world: Die, pitchMm: number): IndexedMesh {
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

describe('buildInnerSurface on a planar margin, against kernel 0.46.0', () => {
  it('the reference below is that kernel, bit for bit', { timeout: 60_000 }, () => {
    // Its golden hash, pinned in innerSurfaceSolid.analytic.test.ts until 0.46.0.
    const { mesh } = shoulderPrepMesh({ gingivalRadiusMm: 1.5, marginRadiusMm: 1.2, topRadiusMm: 0.8, marginHeightMm: 0.5, totalHeightMm: 2, segments: 96 });
    const marginLoop = Array.from({ length: 240 }, (_, i): Vec3 => {
      const a = (2 * Math.PI * i) / 240;
      return [1.2 * detCos(a), 1.2 * detSin(a), 0.5];
    });
    const old = planeCutSurface({ mesh, marginLoop }, 0.06);
    expect(hashMesh(old)).toBe('f616f1e6367b3c47c7cda295c106bb1d848ac85164c86c58e0097e7ee396a852');
  });

  it.each([{}, { edgeRadiusMm: 0 }, { foot: 'shoulder' as const }])('%o: the same surface, but for 0.2 mm above the margin', { timeout: 60_000 }, async (options) => {
    const die = wavyDieMesh({ ...options, marginDropMm: 0 });
    const old = planeCutSurface(die, 0.05);
    const { mesh } = await build(die, 0.05);
    const above = (p: Vec3): boolean => p[2] > 0.2;
    expect(Math.max(furthest(mesh, old, above), furthest(old, mesh, above))).toBeLessThanOrEqual(1e-3);
    // Below, the old skirt cut corners: it went 3 µm into the rounded chamfer die,
    // and passed 57 µm above the target on the flat shoulder. Where the two are
    // more than 20 µm apart, the new one is nearer to the target.
    expect(furthest(old, mesh)).toBeLessThanOrEqual(0.02);
    const distance = new DieDistance(die);
    const bvh = buildBvh(old);
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const p = vertexOf(mesh, v);
      const there = closestPoint(old, bvh, p);
      if (there.distance <= 0.02) continue;
      const offMm = Math.abs(distance.toTarget(p));
      expect(offMm).toBeLessThan(Math.abs(distance.toTarget(there.point)));
      expect(offMm).toBeLessThanOrEqual(TOLERANCE_MM);
    }
  });
});

describe('the columns of the field stop early', () => {
  const never: typeof columnStopDepthMm = () => Infinity;

  it.each([
    { options: {}, tool: undefined },
    { options: { foot: 'groove' as const }, tool: undefined },
    { options: { edgeRadiusMm: 0 }, tool: milling('tilting') },
    { options: { edgeRadiusMm: 0, foot: 'groove' as const }, tool: milling('axisParallel') },
  ])('and nothing changes: $options, tool $tool.tool.approach', { timeout: 300_000 }, async ({ options, tool }) => {
    const die = wavyDieMesh({ marginDropMm: 0.5, ...options });
    const params: InnerSurfaceSolidParams = { ...GAP, pitchMm: 0.05, marginLoop: die.marginLoop, insertionAxis: UP, ...(tool ? { milling: tool } : {}) };
    const early = await buildInnerSurface(die.mesh, params);
    const full = await buildInnerSurfaceStoppingAt(die.mesh, params, never);
    expect(hashMesh(early.mesh)).toBe(hashMesh(full.mesh));
    expect(early.toolRelief).toEqual(full.toolRelief);
    if (tool) expect(early.toolRelief!.maxOvercutMm).toBeGreaterThan(0.05);
  });

  it('at a depth that covers a cell, and with a tool its writing margin too', () => {
    // sqrt(3) p + the gap step; 2 p (1 + L) with L = 1.5 * 0.03 / 0.3. Plus p / 10.
    expect(columnStopDepthMm(GAP, 0.05, false)).toBeCloseTo(Math.sqrt(3) * 0.05 + 0.03 + 0.005, 12);
    expect(columnStopDepthMm(GAP, 0.05, true)).toBeCloseTo(Math.max(Math.sqrt(3) * 0.05 + 0.03, 2 * 0.05 * 1.15) + 0.005, 12);
    expect(columnStopDepthMm({ ...GAP, cementGapMm: 0.02 }, 0.05, true)).toBeCloseTo(0.105, 12);
    expect(BELOW_MARGIN_PITCHES).toBe(4);
  });
});

describe('the synthetic floor of a prep die', () => {
  it('does not reach the intaglio at the clearance that prepDieInnerSurfaceNeeds asks for', { timeout: 60_000 }, async () => {
    const pitchMm = 0.05;
    const die = wavyDieMesh({ marginDropMm: 0 });
    // The die's block below the margin has upright walls: pressed to `depthMm`.
    const withFloorAt = (depthMm: number): Die => {
      const positions = die.mesh.positions.map((c, i) => (i % 3 === 2 && c < 0 ? c * depthMm : c));
      return { mesh: { positions, indices: die.mesh.indices }, marginLoop: die.marginLoop };
    };
    const { requiredClearanceMm } = prepDieInnerSurfaceNeeds(GAP, pitchMm);
    const deep = (await build(withFloorAt(3), pitchMm)).mesh;
    const near = (await build(withFloorAt(requiredClearanceMm), pitchMm)).mesh;
    expect(near.indices).toEqual(deep.indices);
    expect(rangeOf(near.positions.map((c, i) => Math.abs(c - deep.positions[i]!))).max).toBeLessThan(1e-6);
  });
});

describe('the tool on a wavy margin', () => {
  const sharp = (): Die => wavyDieMesh({ edgeRadiusMm: 0 });

  async function reach(approach: ToolApproach, pitchMm: number): Promise<{ result: InnerSurfaceSolidResult; access: ReturnType<typeof measureToolAccess> }> {
    const die = sharp();
    const result = await build(die, pitchMm, { milling: milling(approach) });
    expectCleanOnMargin(result, die.marginLoop);
    const access = measureToolAccess(result.mesh, {
      radiusMm: result.toolRelief!.radiusMm, approach, insertionAxis: UP, marginLoop: die.marginLoop, marginExclusionMm: 0.2,
    });
    console.log(
      `[FOLLOW TOOL ${approach} @ ${pitchMm}] miss ${(access.maxMissMm * 1000).toFixed(2)} + ${(access.errorBoundMm * 1000).toFixed(2)} µm | ` +
        `shank blocked ${access.shankBlocked} | clipped ${result.toolRelief!.marginReliefClipped} | overcut ${(result.toolRelief!.maxOvercutMm * 1000).toFixed(1)} µm`,
    );
    return { result, access };
  }

  it.each(['tilting', 'axisParallel'] as const)('%s: reaches everything on the sharp die with a 1.5 mm drop', { timeout: 300_000 }, async (approach) => {
    const { result, access } = await reach(approach, 0.05);
    expect(result.toolRelief!.marginReliefClipped).toBe(false);
    expect(access.shankBlocked).toBe(false);
    expect(access.maxMissMm).toBeLessThanOrEqual(result.toolRelief!.errorBoundMm + access.errorBoundMm);
    // The skirt and the margin have not moved.
    const { overcutMm } = result.toolRelief!;
    expect(overcutMm).toHaveLength(result.mesh.positions.length / 3);
    const skirt = new Set(result.mesh.indices.subarray(result.patchTriangleCount * 3));
    expect([...skirt].filter((v) => overcutMm[v] !== 0)).toEqual([]);
  });

  it.skipIf(!RUN_ACCEPTANCE).each(['tilting', 'axisParallel'] as const)('%s: within the gate at 0.02 mm pitch [RUN_INNER_SURFACE_ACCEPTANCE=1]', { timeout: 3_600_000 }, async (approach) => {
    const { result, access } = await reach(approach, 0.02);
    expect(result.toolRelief!.marginReliefClipped).toBe(false);
    expect(access.shankBlocked).toBe(false);
    expect(access.maxMissMm + access.errorBoundMm).toBeLessThanOrEqual(0.025);
  });
});
