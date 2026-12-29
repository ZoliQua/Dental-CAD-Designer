// test/golden/inner-surface-acceptance.test.ts
//
// Phase 4 Task 4 ACCEPTANCE on the REAL fixture: arch-case-01 tooth 11, the
// dentist's hand-traced reference margin (test-fixtures/margins/arch-case-01/
// 11.reference.json) on the prep scan (arch-case-01-upperjaw.stl, the mesh the
// margin was traced ON — coordinates align, no ICP). Measures the MARGIN FIT
// (the ≤10 µm phase acceptance criterion) of the constructed inner surface
// against the confirmed margin's dense `resampledPoints`, plus the blockout's
// facing/draft residual. Env-gated (RUN_INNER_SURFACE_ACCEPTANCE=1) — heavy
// (dense SDF field over the tooth-11 prep ROI on a ~250k-triangle arch) — but
// it MUST run and produce the reported acceptance number.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detHypot,
  analyzeMesh,
  buildBvh,
  buildHalfedge,
  buildInnerSurface,
  destinationVertex,
  distanceToClosedPolyline,
  extractMarginRegion,
  extractPrepDie,
  findBoundaryLoops,
  findSelfIntersections,
  suggestInsertionAxis,
  AXIS_DEFAULT_ROI_RADIUS_MM,
  type IndexedMesh,
  type Vec3,
} from '@dqcad/kernel';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';
import { loadUpperjawMesh } from './upperjaw-mesh.ts';

const RUN = process.env['RUN_INNER_SURFACE_ACCEPTANCE'] === '1';

interface Reference {
  anchors: readonly { triangleIndex: number; barycentric: readonly [number, number, number] }[];
  resampledPoints: readonly [number, number, number][];
  closed: boolean;
}

function loadReference(tooth: number): Reference {
  return JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', `${tooth}.reference.json`), 'utf8')) as Reference;
}

function boundaryLoopsPos(mesh: IndexedMesh): Vec3[][] {
  const hm = buildHalfedge(mesh);
  return findBoundaryLoops(hm).map((loop) =>
    loop.map((he) => {
      const v = destinationVertex(hm, he);
      return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!] as Vec3;
    }),
  );
}

function marginFit(mesh: IndexedMesh, poly: readonly Vec3[]): { max: number; loopCount: number; otherLoopMm: number } {
  const loops = boundaryLoopsPos(mesh);
  if (loops.length === 0) return { max: Number.POSITIVE_INFINITY, loopCount: 0, otherLoopMm: 0 };
  const loopToMargin = loops.map((loop) => loop.reduce((m, p) => Math.max(m, distanceToClosedPolyline(p, poly)), 0));
  let mi = 0;
  for (let i = 1; i < loops.length; i++) if (loopToMargin[i]! < loopToMargin[mi]!) mi = i;
  const marginLoop = loops[mi]!;
  let mToB = 0;
  for (const p of poly) mToB = Math.max(mToB, distanceToClosedPolyline(p, marginLoop));
  let otherLoopMm = 0;
  for (let i = 0; i < loops.length; i++) if (i !== mi) otherLoopMm = Math.max(otherLoopMm, loopToMargin[i]!);
  return { max: Math.max(loopToMargin[mi]!, mToB), loopCount: loops.length, otherLoopMm };
}

describe.skipIf(!RUN)('buildInnerSurface — ACCEPTANCE: arch-case-01 tooth 11 (real hand-traced margin) [RUN_INNER_SURFACE_ACCEPTANCE=1]', () => {
  it('margin fit <= 10 µm against the confirmed margin resampledPoints; reports numbers', { timeout: 900_000 }, async () => {
    const mesh = loadUpperjawMesh();
    const ref = loadReference(11);
    const marginLoop: Vec3[] = ref.resampledPoints.map((p) => [p[0], p[1], p[2]]);

    // Insertion axis: the kernel's deterministic auto-suggestion over the
    // margin ROI (the same primitive Phase 3's axis tool uses) — margin fit is
    // axis-INDEPENDENT (skirt-driven), but a real axis exercises the blockout.
    const hm = buildHalfedge(mesh);
    const seeds = ref.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const region = extractMarginRegion(mesh, hm, seeds, AXIS_DEFAULT_ROI_RADIUS_MM);
    const bvh = buildBvh(mesh);
    const axis = suggestInsertionAxis(mesh, bvh, region).best.direction;

    // The die is the app's own (`extractPrepDie`). Until kernel 0.47.0 this lane capped a
    // ball-shaped cut of the scan with fans; that die had 1194 self-intersecting face
    // pairs, so its inside was not defined, and the intaglio is now refused on it.
    const prep = extractPrepDie(mesh, marginLoop, axis).mesh;
    expect(findSelfIntersections(prep).intersectingPairCount).toBe(0);
    const prepStats = analyzeMesh(prep);
    console.log(`[INNER-SURFACE-SOLID REAL arch-case-01 #11] prep die: ${prep.indices.length / 3} tris, watertight=${prepStats.watertight}, boundaryEdges=${prepStats.boundaryEdgeCount}`);
    expect(prepStats.watertight).toBe(true);

    const GAP = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
    const pitchMm = 0.12; // coarse: margin fit is pitch-independent; keeps the real-arch run tractable
    const started = performance.now();
    const res = await buildInnerSurface(prep, { ...GAP, pitchMm, marginLoop, insertionAxis: axis });
    const elapsedMs = performance.now() - started;

    const fit = marginFit(res.mesh, marginLoop);

    // Facing/draft residual on the blocked patch.
    const pos = res.mesh.positions;
    const idx = res.mesh.indices;
    let facing = 0;
    for (let t = 0; t < res.patchTriangleCount; t++) {
      const a = idx[t * 3]! * 3, b = idx[t * 3 + 1]! * 3, c = idx[t * 3 + 2]! * 3;
      const nx = (pos[b + 1]! - pos[a + 1]!) * (pos[c + 2]! - pos[a + 2]!) - (pos[b + 2]! - pos[a + 2]!) * (pos[c + 1]! - pos[a + 1]!);
      const ny = (pos[b + 2]! - pos[a + 2]!) * (pos[c]! - pos[a]!) - (pos[b]! - pos[a]!) * (pos[c + 2]! - pos[a + 2]!);
      const nz = (pos[b]! - pos[a]!) * (pos[c + 1]! - pos[a + 1]!) - (pos[b + 1]! - pos[a + 1]!) * (pos[c]! - pos[a]!);
      const len = detHypot(nx, ny, nz);
      if (len > 0 && (nx * axis[0] + ny * axis[1] + nz * axis[2]) / len < -1e-6) facing++;
    }

    console.log(
      `[INNER-SURFACE-SOLID REAL arch-case-01 #11] axis=[${axis.map((x) => x.toFixed(3)).join(',')}] | pitch ${pitchMm} mm | ` +
        `${res.mesh.indices.length / 3} tris (patch ${res.patchTriangleCount} + skirt ${res.skirtTriangleCount}) | ${(elapsedMs / 1000).toFixed(1)} s`,
    );
    console.log(
      `[INNER-SURFACE-SOLID REAL arch-case-01 #11] MARGIN FIT (margin loop) = ${(fit.max * 1000).toFixed(3)} µm (gate 10 µm) | ` +
        `total boundary loops = ${fit.loopCount} (nearest non-margin opening ${(fit.otherLoopMm * 1000).toFixed(0)} µm away — occlusal/incisal, capped by the shell) | ` +
        `blocked-patch facing residual = ${facing}/${res.patchTriangleCount}`,
    );

    expect(fit.loopCount).toBeGreaterThanOrEqual(1);
    expect(fit.max).toBeLessThanOrEqual(0.010);
  });
});

// On tooth 21 two pieces of the offset surface end in the groove at the margin;
// on tooth 12 the ring and the margin turn a corner at different places. Both
// once gave a skirt that crossed itself. `buildInnerSurface` does not look for
// self-intersections, so this lane does.
describe.skipIf(!RUN)('buildInnerSurface — the cut along real wavy margins, arch-case-01 [RUN_INNER_SURFACE_ACCEPTANCE=1]', () => {
  it.each([11, 12, 21])('tooth %i: one clean loop on the margin, and no self-intersection', { timeout: 900_000 }, async (tooth) => {
    const mesh = loadUpperjawMesh();
    const ref = loadReference(tooth);
    const marginLoop: Vec3[] = ref.resampledPoints.map((p) => [p[0], p[1], p[2]]);
    const seeds = ref.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const region = extractMarginRegion(mesh, buildHalfedge(mesh), seeds, AXIS_DEFAULT_ROI_RADIUS_MM);
    const insertionAxis = suggestInsertionAxis(mesh, buildBvh(mesh), region).best.direction;
    const die = extractPrepDie(mesh, marginLoop, insertionAxis).mesh;

    const result = await buildInnerSurface(die, {
      marginalGapMm: 0.02,
      cementGapMm: 0.05,
      spacerStartMm: 0.8,
      blendWidthMm: 0.3,
      pitchMm: 0.05,
      marginLoop,
      insertionAxis,
    });

    const { intersectingPairCount } = findSelfIntersections(result.mesh);
    const fit = marginFit(result.mesh, marginLoop);
    console.log(`[INNER-SURFACE-SOLID REAL arch-case-01 #${tooth}] skirt ${result.skirtTriangleCount} tris | margin fit ${(fit.max * 1000).toFixed(3)} µm | self-intersections ${intersectingPairCount}`);
    expect(result.stats.manifoldEdges).toBe(true);
    expect(result.stats.componentCount).toBe(1);
    expect(fit.loopCount).toBe(1);
    expect(fit.max).toBeLessThanOrEqual(0.010);
    expect(intersectingPairCount).toBe(0);
  });
});
