// packages/kernel/src/offset/innerSurfaceSolid.milling.test.ts
//
// Milling-tool compensation inside `buildInnerSurface` (ADR-028, sections 1-3),
// on real meshes: a box-shaped preparation whose edges are sharp or rounded,
// with and without a chamfer. toolRelief.test.ts covers the relief itself on
// closed-form fields.
import { createHash } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { destinationVertex, findBoundaryLoops } from '../halfedge/iterate.ts';
import { shoulderPrepMesh, taperedBoxPrepMesh, type TaperedBoxPrepMeshOptions } from '../margin/marginRidge.test-fixtures.ts';
import { detCos, detSin } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import {
  buildInnerSurface,
  distanceToClosedPolyline,
  ToolCannotEnterError,
  ToolReliefTooLargeError,
  type InnerSurfaceSolidParams,
  type InnerSurfaceSolidResult,
  type ToolApproach,
} from './index.ts';

/** The relief is synchronous. Without a turn of the event loop between tests, a
 * loaded machine keeps Vitest's worker from reporting for over a minute, which
 * it counts as an error. */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const GAP = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
const PITCH_MM = 0.05;
const RADIUS_MM = 0.4;
const MARGIN_EXCLUSION_MM = 0.2;

/** 1.0 mm ball, enlargement 1.25: r = 0.40 mm. */
function milling(approach: ToolApproach, toolDiameterMm = 1): NonNullable<InnerSurfaceSolidParams['milling']> {
  return {
    tool: { toolDiameterMm, allowanceMm: 0, enlargementFactor: 1.25, approach },
    marginExclusionMm: MARGIN_EXCLUSION_MM,
  };
}

function hashMesh(mesh: IndexedMesh): string {
  return createHash('sha256')
    .update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength))
    .update(Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength))
    .digest('hex');
}

/** Small, to keep the dense field cheap; tall enough for the full cement gap
 * at the occlusal edges. */
const BOX: TaperedBoxPrepMeshOptions = { widthMm: 2, depthMm: 2, heightMm: 2, chamferWidthMm: 0.6 };

async function buildOnBox(
  options: TaperedBoxPrepMeshOptions,
  tool?: InnerSurfaceSolidParams['milling'],
): Promise<InnerSurfaceSolidResult> {
  const { mesh, marginLoop } = taperedBoxPrepMesh({ ...BOX, ...options });
  return buildInnerSurface(mesh, {
    ...GAP,
    pitchMm: PITCH_MM,
    marginLoop,
    insertionAxis: [0, 0, 1],
    ...(tool ? { milling: tool } : {}),
  });
}

const plainSurfaces = new Map<string, Promise<InnerSurfaceSolidResult>>();
/** The uncompensated surface, built once per die. */
function buildPlainOnBox(options: TaperedBoxPrepMeshOptions): Promise<InnerSurfaceSolidResult> {
  const key = JSON.stringify(options);
  const surface = plainSurfaces.get(key) ?? buildOnBox(options);
  plainSurfaces.set(key, surface);
  return surface;
}

/** The skirt's triangles as coordinates: the patch's boundary ring, the margin
 * loop, and how they are joined. */
function skirtCoordinates(result: InnerSurfaceSolidResult): number[] {
  const { positions, indices } = result.mesh;
  return Array.from(indices.subarray(result.patchTriangleCount * 3)).flatMap((v) =>
    Array.from(positions.subarray(v * 3, v * 3 + 3)),
  );
}

/** One boundary loop, equal to the margin; manifold; in one piece. */
function expectUsableSurface(result: InnerSurfaceSolidResult, marginLoop: readonly Vec3[]): void {
  const { mesh, stats } = result;
  const topology = buildHalfedge(mesh);
  const loops = findBoundaryLoops(topology);
  expect(loops).toHaveLength(1);
  expect(loops[0]).toHaveLength(result.marginVertexCount);
  for (const halfedge of loops[0]!) {
    const v = destinationVertex(topology, halfedge) * 3;
    const point: Vec3 = [mesh.positions[v]!, mesh.positions[v + 1]!, mesh.positions[v + 2]!];
    expect(distanceToClosedPolyline(point, marginLoop)).toBeLessThan(1e-9);
  }
  expect(stats).toMatchObject({ manifoldEdges: true, componentCount: 1, degenerateCount: 0 });
}

function smallestSignedDistance(mesh: IndexedMesh, die: IndexedMesh): number {
  const bvh = buildBvh(die);
  const pseudonormals = computePseudonormals(die);
  let smallest = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const point: Vec3 = [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!];
    smallest = Math.min(smallest, signedClosestPoint(die, bvh, pseudonormals, point).signedDistance);
  }
  return smallest;
}

/** Overcut beyond each face at a corner of two walls, tapered by `taperDeg`,
 * and the flat top. With n the faces' normals and c the vector that solves
 * n·c = 1 for all of them, the ball moves (r - g)(|c| - 1) along c. ADR-028's
 * 0.423 (r - g) is the untapered case. */
function cornerOvercutMm(taperDeg: number): number {
  const angle = (taperDeg * Math.PI) / 180;
  const lateral = (1 - Math.sin(angle)) / Math.cos(angle);
  return (RADIUS_MM - GAP.cementGapMm) * (1 - 1 / Math.sqrt(1 + 2 * lateral * lateral));
}

/** `overcutMm`, checked against the uncompensated surface built on its own. */
function expectOvercutPerVertex(milled: InnerSurfaceSolidResult, plain: InnerSurfaceSolidResult): void {
  const { overcutMm, maxOvercutMm } = milled.toolRelief!;
  const { positions } = milled.mesh;
  const vertexCount = positions.length / 3;
  expect(overcutMm).toBeInstanceOf(Float64Array);
  expect(overcutMm).toHaveLength(vertexCount);
  const key = (p: Float64Array, v: number): string => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
  const plainPositions = plain.mesh.positions;
  const unchanged = new Set(Array.from({ length: plainPositions.length / 3 }, (_, v) => key(plainPositions, v)));
  const bvh = buildBvh(plain.mesh);
  let max = 0;
  let worstError = 0;
  for (let v = 0; v < vertexCount; v++) {
    max = Math.max(max, overcutMm[v]!);
    if (unchanged.has(key(positions, v))) {
      if (overcutMm[v] !== 0) throw new Error(`vertex ${v} did not move, but reads ${overcutMm[v]}`);
      continue;
    }
    const point: Vec3 = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    worstError = Math.max(worstError, Math.abs(overcutMm[v]! - closestPoint(plain.mesh, bvh, point).distance));
  }
  expect(worstError).toBeLessThan(1e-9);
  expect(max).toBeCloseTo(maxOvercutMm, 9);
  // The margin vertices come last.
  expect(overcutMm.subarray(vertexCount - milled.marginVertexCount).every((mm) => mm === 0)).toBe(true);
}

describe('buildInnerSurface without milling', () => {
  // The analytic test's fixtures; the first one is that file's
  // GOLDEN_COMPACT_DIE_HASH. Re-pinned at 0.47.0 (ADR-029: the cut follows the
  // margin). Old hashes, in order: f616f1e6367b3c47c7cda295c106bb1d848ac85164c86c58e0097e7ee396a852,
  // 19b3a8bf10f71c07079ae0e35d21e67c8ca8f1748f63f6020206e8a45ab9a74a,
  // 6d9e8708bbd2b4b4bc08bfaebec373080bbb1a8e0e68ea43c69ca90d6d7e3570. The last one
  // had a tilt of 0.5, which is refused now (that file has the test).
  it.each([
    [0.06, 240, 0, 'b8135ef9121f8ca0c15b069550cdac3a143ac320bb9511d79af334c47b6fd90c'],
    [0.08, 180, 0, '8b4c6b6e12421670cbfc91d5c73e0fb80b4204db0464829e1fc906e86f7533e7'],
    [0.06, 240, 0.2, '3fe74909249dd674cf88b103320ca3c01ea5fcb787ff6754ad07dd622153b5cc'],
    [0.06, 240, 0.3, '6a097f3db635e4c2c0f4277540ede11d0eb8a43c196a286be283e89b76ad0db9'],
  ])('pitch %s, %s margin points, axis tilted by %s: the hash has not moved', { timeout: 60_000 }, async (pitchMm, points, tilt, hash) => {
    const { mesh } = shoulderPrepMesh({
      gingivalRadiusMm: 1.5, marginRadiusMm: 1.2, topRadiusMm: 0.8, marginHeightMm: 0.5, totalHeightMm: 2, segments: 96,
    });
    const marginLoop = Array.from({ length: points }, (_, i): Vec3 => {
      const angle = (2 * Math.PI * i) / points;
      return [1.2 * detCos(angle), 1.2 * detSin(angle), 0.5];
    });
    const result = await buildInnerSurface(mesh, { ...GAP, pitchMm, marginLoop, insertionAxis: [detSin(tilt), 0, detCos(tilt)] });
    expect(hashMesh(result.mesh)).toBe(hash);
    expect('toolRelief' in result).toBe(false);
  });
});

describe('buildInnerSurface with milling — rounded die', () => {
  it.each(['tilting', 'axisParallel'] as const)('%s: byte-identical to the uncompensated surface', { timeout: 120_000 }, async (approach) => {
    const plain = await buildPlainOnBox({ edgeRadiusMm: 0.45 });
    const milled = await buildOnBox({ edgeRadiusMm: 0.45 }, milling(approach));
    expect(hashMesh(milled.mesh)).toBe(hashMesh(plain.mesh));
    expect(milled.toolRelief).toMatchObject({ maxOvercutMm: 0, addedVolumeMm3: 0, marginReliefClipped: false });
    expect(milled.toolRelief!.radiusMm).toBeCloseTo(RADIUS_MM, 12);
    expect(milled.toolRelief!.overcutMm).toEqual(new Float64Array(milled.mesh.positions.length / 3));
  });
});

describe('buildInnerSurface with milling — sharp die with a chamfer', () => {
  it.each([
    ['tilting', 0, 0.148],
    ['tilting', 6, 0.134],
    ['axisParallel', 0, 0.148],
    ['axisParallel', 6, 0.134],
  ] as const)('%s, %s° taper: overcut %s mm, margin untouched, never inside the die', { timeout: 120_000 }, async (approach, taperDeg, expected) => {
    const die = taperedBoxPrepMesh({ ...BOX, taperDeg });
    const plain = await buildPlainOnBox({ taperDeg });
    const milled = await buildOnBox({ taperDeg }, milling(approach));
    const relief = milled.toolRelief!;
    expect(cornerOvercutMm(taperDeg)).toBeCloseTo(expected, 3);
    expect(Math.abs(relief.maxOvercutMm - cornerOvercutMm(taperDeg))).toBeLessThanOrEqual(relief.errorBoundMm);
    expect(relief.addedVolumeMm3).toBeGreaterThan(0);
    expect(relief.marginReliefClipped).toBe(false);
    expectOvercutPerVertex(milled, plain);

    expect(skirtCoordinates(milled)).toEqual(skirtCoordinates(plain));
    expectUsableSurface(milled, die.marginLoop);
    // Reported apart: the offset's own bounds stay what they were.
    expect(milled.errorBoundMm).toBe(plain.errorBoundMm);
    expect(milled.flatZoneErrorBoundMm).toBe(plain.flatZoneErrorBoundMm);
    // Only float noise below the margin points, which lie on the die.
    expect(smallestSignedDistance(milled.mesh, die.mesh)).toBeGreaterThanOrEqual(-1e-9);
  });
});

describe('buildInnerSurface with milling — shoulderless die', () => {
  it.each([
    ['tilting', 0],
    ['tilting', 6],
    ['axisParallel', 0],
    ['axisParallel', 6],
  ] as const)('%s, %s° taper: clipped and reported, still one closed cup on the same margin', { timeout: 120_000 }, async (approach, taperDeg) => {
    const options = { chamferWidthMm: 0, taperDeg };
    const plain = await buildPlainOnBox(options);
    const milled = await buildOnBox(options, milling(approach));
    expect(milled.toolRelief!.marginReliefClipped).toBe(true);
    expect(milled.toolRelief!.maxOvercutMm).toBeGreaterThan(0.05);
    expectUsableSurface(milled, taperedBoxPrepMesh({ ...BOX, ...options }).marginLoop);
    expect(skirtCoordinates(milled)).toEqual(skirtCoordinates(plain));
  });

  it('a relief cut off by the protected zone leaves no bubble inside the crown', { timeout: 60_000 }, async () => {
    // Found by a sweep over tools, tapers and zones: a part of the relief beyond
    // the protected tube was not connected to the cavity (3 components).
    const { mesh, marginLoop } = taperedBoxPrepMesh({ widthMm: 2, depthMm: 2, heightMm: 1.6, chamferWidthMm: 0, taperDeg: 3 });
    const result = await buildInnerSurface(mesh, {
      ...GAP,
      pitchMm: 0.04,
      marginLoop,
      insertionAxis: [0, 0, 1],
      milling: { ...milling('tilting', 1.5), marginExclusionMm: 0.3 },
    });
    expect(result.toolRelief!.marginReliefClipped).toBe(true);
    expectUsableSurface(result, marginLoop);
  });
});

describe('buildInnerSurface with milling — refusals', () => {
  it('an incisal edge 0.3 mm wide: ToolReliefTooLargeError at the edge, in the world frame', { timeout: 120_000 }, async () => {
    const options = { widthMm: 0.3, depthMm: 2, taperDeg: 10, chamferWidthMm: 0.6, heightMm: 2.5 };
    const die = taperedBoxPrepMesh(options);
    // Tilted about y and moved, so the axis frame is not the world frame.
    const [s, c] = [detSin(0.7), detCos(0.7)];
    const toWorld = ([x, y, z]: Vec3): Vec3 => [c * x + s * z + 20, y - 7, -s * x + c * z + 4];
    const positions = new Float64Array(die.mesh.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      positions.set(toWorld([die.mesh.positions[i]!, die.mesh.positions[i + 1]!, die.mesh.positions[i + 2]!]), i);
    }
    const error = await buildInnerSurface(
      { positions, indices: die.mesh.indices },
      { ...GAP, pitchMm: PITCH_MM, marginLoop: die.marginLoop.map(toWorld), insertionAxis: [s, 0, c], milling: milling('tilting') },
    ).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolReliefTooLargeError);
    const { pointMm, shiftMm, radiusMm, message } = error as ToolReliefTooLargeError;
    expect(shiftMm).toBeGreaterThan(radiusMm);
    expect(message).toContain(pointMm.join(', '));
    // On the edge: within gap plus pitch of the 0.3 × 2 mm table's rim.
    const table = ([[0.15, 1], [-0.15, 1], [-0.15, -1], [0.15, -1]] as const).map(([x, y]) => toWorld([x, y, 2.5]));
    expect(distanceToClosedPolyline(pointMm, table)).toBeLessThanOrEqual(GAP.cementGapMm + PITCH_MM);
  });

  it('a tool wider than the preparation: ToolCannotEnterError', { timeout: 120_000 }, async () => {
    await expect(buildOnBox({ chamferWidthMm: 0, taperDeg: 0 }, milling('tilting', 6))).rejects.toThrow(ToolCannotEnterError);
  });

  it.each([
    ['tool', { ...milling('tilting', 0) }],
    ['marginExclusionMm', { ...milling('tilting'), marginExclusionMm: -1 }],
    ['marginExclusionMm', { ...milling('tilting'), marginExclusionMm: Number.NaN }],
  ])('rejects an invalid %s before any heavy work', async (_name, tool) => {
    let slices = 0;
    const { mesh, marginLoop } = taperedBoxPrepMesh(BOX);
    await expect(
      buildInnerSurface(
        mesh,
        { ...GAP, pitchMm: PITCH_MM, marginLoop, insertionAxis: [0, 0, 1], milling: tool },
        { onProgress: () => slices++ },
      ),
    ).rejects.toThrow(RangeError);
    expect(slices).toBe(0);
  });
});

describe('buildInnerSurface with milling — determinism', () => {
  let first: InnerSurfaceSolidResult;
  beforeAll(async () => {
    first = await buildOnBox({}, milling('axisParallel'));
  }, 120_000);

  it('a second run is byte-identical, hooks or not', { timeout: 120_000 }, async () => {
    const { mesh, marginLoop } = taperedBoxPrepMesh(BOX);
    const fractions: number[] = [];
    const second = await buildInnerSurface(
      mesh,
      { ...GAP, pitchMm: PITCH_MM, marginLoop, insertionAxis: [0, 0, 1], milling: milling('axisParallel') },
      { onProgress: (fraction) => fractions.push(fraction), checkCancel: async () => {} },
    );
    expect(hashMesh(second.mesh)).toBe(hashMesh(first.mesh));
    expect(second.toolRelief).toEqual(first.toolRelief);
    expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
  });
});
