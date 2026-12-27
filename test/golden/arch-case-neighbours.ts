// test/golden/arch-case-neighbours.ts
//
// The tooth-11 site's neighbours (12, 21) and antagonist on real arch-case-01,
// captured the way the app captures them: kernel `extractNeighbourRegion`
// closes each scan window into a watertight, outward-oriented solid. Shared by
// every env-gated real-case lane that runs the morph.
//
// The lanes used to cut open patches out of the arch instead. The morph rejects
// those (`NonWatertightMeshError`): signed distance to an open mesh is
// undefined, so a contact measured against one means nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Vec3 } from '@dqcad/shared-types';
import {
  buildBvh,
  closestPoint,
  extractNeighbourRegion,
  type Bvh,
  type IndexedMesh,
  type NeighbourRegionResult,
} from '@dqcad/kernel';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';

type Point = readonly [number, number, number];

/** How far along the insertion axis from a neighbour's cervical-outline
 * centroid the simulated user click aims (mm). */
const PICK_HEIGHT_MM = 3;

function vertexCentroid(points: readonly Point[]): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / points.length, y / points.length, z / points.length];
}

function referenceOutline(tooth: number): readonly Point[] {
  const path = join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', `${tooth}.reference.json`);
  return (JSON.parse(readFileSync(path, 'utf8')) as { resampledPoints: readonly Point[] }).resampledPoints;
}

export interface ArchCaseNeighbours {
  /** Tooth 12 (distal of 11). */
  readonly nb12: NeighbourRegionResult;
  /** Tooth 21 (mesial of 11). */
  readonly nb21: NeighbourRegionResult;
  /** The lower arch over the site. */
  readonly antagonist: NeighbourRegionResult;
}

/**
 * Captures 12, 21 and the antagonist for a restoration on tooth 11.
 * `marginPoints` are tooth 11's resampled margin points.
 */
export function captureTooth11Neighbours(
  upper: IndexedMesh,
  upperBvh: Bvh,
  lower: IndexedMesh,
  marginPoints: readonly Point[],
  insertionAxis: Vec3,
): ArchCaseNeighbours {
  const margin: Vec3[] = marginPoints.map((p) => [p[0], p[1], p[2]]);
  // What a user's click gives: the scan point nearest a spot on the crown.
  const capture = (tooth: number): NeighbourRegionResult => {
    const c = vertexCentroid(referenceOutline(tooth));
    const p = closestPoint(upper, upperBvh, [
      c[0] + insertionAxis[0] * PICK_HEIGHT_MM,
      c[1] + insertionAxis[1] * PICK_HEIGHT_MM,
      c[2] + insertionAxis[2] * PICK_HEIGHT_MM,
    ]).point;
    return extractNeighbourRegion(upper, upperBvh, [p[0], p[1], p[2]], margin, insertionAxis);
  };
  return {
    nb12: capture(12),
    nb21: capture(21),
    // Seeded at the margin centroid, which the op snaps onto the lower arch
    // (as engine/neighbourCapture.ts does).
    antagonist: extractNeighbourRegion(lower, buildBvh(lower), vertexCentroid(margin), margin, insertionAxis, {
      approach: 'occlusal',
    }),
  };
}
