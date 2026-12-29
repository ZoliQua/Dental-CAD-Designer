// test/golden/anatomy-height-floor.test.ts
//
// Phase 15 Task 10b (ADR-027 Decision 2, the reachable-point clause) — the
// crown-height floor on REAL teeth: arch-case-01 teeth 11 and 12, library
// incisors, at two intaglio pitches (env-gated RUN_ANATOMY_PLACEMENT_REAL=1).
//
// Counting every intaglio point, the floor was a scale of 314.8 / 7.4 on
// tooth 11 (0.06 / 0.05 mm) and 129.5 / 107.5 on tooth 12: a point a hair
// inside the template's outline asks for a crown of any height. Counting only
// the points height can cover, the floor is the same at both pitches. The
// fitted template then covers the whole intaglio, margin vertices included,
// because its ring lies outside the margin.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '@dqcad/shared-types';
import {
  AXIS_DEFAULT_ROI_RADIUS_MM,
  buildBvh,
  buildHalfedge,
  buildInnerSurface,
  buildPlacementTransform,
  cervicalEmergenceOffsetMm,
  closestPoint,
  extractMarginRegion,
  extractNeighbourRegion,
  extractPrepDie,
  fitCervicalRing,
  measureIntaglioCoverage,
  placeMesh,
  solveAnatomyPlacement,
  suggestInsertionAxis,
  type NeighbourRegionResult,
} from '@dqcad/kernel';
import { loadToothAssetInProcess } from '@dqcad/tooth-library';
import { CERVICAL_FIT_MAX_RESIDUAL_MM, CERVICAL_RING_SPLIT_TOLERANCE_MM, STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';
import { loadUpperjawMesh } from './upperjaw-mesh.ts';

const RUN_REAL = process.env['RUN_ANATOMY_PLACEMENT_REAL'] === '1';
const PITCHES_MM = [0.06, 0.05];
/** The O-G scale of the floor, measured 2026-12-29. */
const EXPECTED_FLOOR_SCALE = { 11: 0.817, 12: 1.071 } as const;
const FLOOR_TOLERANCE = 0.001;

interface Reference {
  resampledPoints: readonly [number, number, number][];
  anchors: readonly { triangleIndex: number; barycentric: readonly [number, number, number] }[];
}
const readReference = (fdi: number): Reference =>
  JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', `${fdi}.reference.json`), 'utf8')) as Reference;
const loopOf = (fdi: number): Vec3[] => readReference(fdi).resampledPoints.map((p): Vec3 => [p[0], p[1], p[2]]);
const centroid = (points: readonly Vec3[]): Vec3 =>
  points.reduce<Vec3>((a, p) => [a[0] + p[0] / points.length, a[1] + p[1] / points.length, a[2] + p[2] / points.length], [0, 0, 0]);

const windowOf = (n: NeighbourRegionResult) => ({
  seedMm: n.seedOnSurface,
  radiusMm: n.radiusMm,
  windowBoundaryBandMm: n.windowBoundaryBandMm,
  // The closure duplicates every captured vertex behind it.
  realVertexCount: n.mesh.positions.length / 6,
});

describe.skipIf(!RUN_REAL)('the crown-height floor on real teeth [RUN_ANATOMY_PLACEMENT_REAL=1]', () => {
  it.each([11, 12] as const)('tooth %i: a clinical height, the same at both pitches, and the fitted template covers the intaglio', async (fdi) => {
    const rp = STANDARD_ZIRCONIA_PROFILE.restorationParams;
    const upper = loadUpperjawMesh();
    const bvh = buildBvh(upper);
    const marginLoop = loopOf(fdi);
    const seeds = readReference(fdi).anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const insertionAxis = suggestInsertionAxis(upper, bvh, extractMarginRegion(upper, buildHalfedge(upper), seeds, AXIS_DEFAULT_ROI_RADIUS_MM)).best.direction;
    const c11 = centroid(loopOf(11));
    const c12 = centroid(loopOf(12));
    // 13 has no reference margin: its pick is extrapolated from 11 and 12.
    const c13: Vec3 = [2 * c12[0] - c11[0], 2 * c12[1] - c11[1], 2 * c12[2] - c11[2]];
    const neighbours = fdi === 11 ? [centroid(loopOf(21)), c12] : [c11, c13];
    const [mesial, distal] = neighbours.map((c) =>
      extractNeighbourRegion(
        upper,
        bvh,
        closestPoint(upper, bvh, [c[0] + insertionAxis[0] * 3, c[1] + insertionAxis[1] * 3, c[2] + insertionAxis[2] * 3]).point,
        marginLoop,
        insertionAxis,
      ),
    ) as [NeighbourRegionResult, NeighbourRegionResult];
    const die = extractPrepDie(upper, marginLoop, insertionAxis).mesh;
    const tooth = loadToothAssetInProcess(fdi);
    const { origin, occlusoGingival: og } = tooth.canonicalFrame;
    let nativeTop = -Infinity;
    for (let i = 0; i < tooth.mesh.positions.length; i += 3) {
      const p = tooth.mesh.positions;
      nativeTop = Math.max(nativeTop, (p[i]! - origin[0]) * og[0] + (p[i + 1]! - origin[1]) * og[1] + (p[i + 2]! - origin[2]) * og[2]);
    }

    const scales: number[] = [];
    for (const pitchMm of PITCHES_MM) {
      const inner = await buildInnerSurface(die, {
        pitchMm,
        marginalGapMm: rp.marginalGapMm,
        cementGapMm: rp.cementGapMm,
        spacerStartMm: rp.spacerStartMm,
        blendWidthMm: 0.3,
        marginLoop,
        insertionAxis,
      });
      const intaglioPositions = inner.mesh.positions;
      const { frame, measurements } = solveAnatomyPlacement({
        canonicalFrame: tooth.canonicalFrame,
        libraryMesh: tooth.mesh,
        marginLoop,
        insertionAxis,
        mesialNeighborPositions: mesial.mesh.positions,
        distalNeighborPositions: distal.mesh.positions,
        antagonistPositions: null,
        neighbourOcclusalDatum: {
          mesial: windowOf(mesial),
          distal: windowOf(distal),
          intaglioPositions,
          occlusalMinWallThicknessMm: STANDARD_ZIRCONIA_PROFILE.occlusalMinWallThicknessMm,
        },
      });
      const datum = measurements.occlusoGingivalDatum;
      expect(datum.source).toBe('neighbours');
      const scale = datum.floorHeightMm! / nativeTop;
      scales.push(scale);

      const fit = fitCervicalRing({
        mesh: placeMesh(tooth.mesh, buildPlacementTransform(frame, tooth.canonicalFrame)),
        cervicalRing: tooth.metadata.cervicalRing!,
        marginLoop,
        insertionAxis,
        emergenceOffsetMm: cervicalEmergenceOffsetMm(rp),
        maxResidualMm: CERVICAL_FIT_MAX_RESIDUAL_MM,
        ringSplitToleranceMm: CERVICAL_RING_SPLIT_TOLERANCE_MM,
      });
      const coverage = measureIntaglioCoverage({ outer: fit.mesh, intaglioPositions, insertionAxis, origin: fit.marginCentroid });
      console.log(`[HEIGHT-FLOOR #${fdi}] pitch ${pitchMm} mm: floor scale ${scale.toFixed(6)}, height ${datum.floorHeightMm!.toFixed(6)} mm, uncovered ${coverage.uncoveredVertexCount}`);
      expect(Math.abs(scale - EXPECTED_FLOOR_SCALE[fdi])).toBeLessThanOrEqual(FLOOR_TOLERANCE);
      expect(coverage.uncoveredVertexCount).toBe(0);
    }
    expect(Math.abs(scales[0]! - scales[1]!)).toBeLessThanOrEqual(FLOOR_TOLERANCE);
  }, 600_000);
});
