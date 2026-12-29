// packages/kernel/src/anatomy/intaglioCoverage.ts
//
// ADR-027 Decision 2 (amended in Phase 15): whether a library template, after
// its cervical fit, covers the crown's inner surface (the intaglio). The
// crown-height floor (`placement.ts`, `intaglioFloorScale`) drops the points
// that height cannot cover: those too near the template's outline, or outside
// it. The fit widens the cervix and usually covers them. Where it does not,
// the preparation would stick out of the crown at every height, because the
// template is too narrow. The engine then refuses the template.
//
// Every vertex counts, those ON the margin too, without a tolerance. The
// template does not meet the intaglio there: the fit puts the cervical ring
// `cervicalEmergenceOffsetMm` (gap + minimum wall + the gate's sampling
// margin) OUTSIDE the margin, so a margin vertex lies well under the crown
// (measured: at least 1.2 mm of cover on every accepted lane).
import type { Vec3 } from '../bvh/geometry.ts';
import { buildBvh } from '../bvh/build.ts';
import { raycast } from '../bvh/raycast.ts';
import { detHypot } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';

export interface IntaglioCoverageInput {
  /** The crown's closed outer surface: the fitted template. Not mutated. */
  readonly outer: IndexedMesh;
  /** Flat xyz positions of the intaglio. */
  readonly intaglioPositions: Float64Array;
  /** Points occlusally; normalized here. */
  readonly insertionAxis: Vec3;
  /** Heights are measured from here along the axis (the margin centroid). */
  readonly origin: Vec3;
}

export interface IntaglioCoverage {
  /** Intaglio vertices with no outer surface above them along the axis: the
   * topmost surface over the vertex is missing, or at or below it. */
  readonly uncoveredVertexCount: number;
  /** The highest such vertex's height above `origin` (mm), and where it is;
   * `null` when every vertex is covered. Ties: the lowest vertex index. */
  readonly highestUncoveredMm: number | null;
  readonly highestUncoveredPoint: Vec3 | null;
}

/**
 * Counts the intaglio vertices the outer surface does not cover along the
 * insertion axis — see this file's module doc.
 *
 * @errorBound EXACT per vertex (Float64 ray–triangle intersection). Only the
 * vertices are tested: an intaglio face between covered vertices could still
 * hold an uncovered point. That point lies within e/√3 of a covered vertex, e
 * being the face's longest edge (Euclidean distance, at most one pitch on a
 * marching-cubes face). Its height above the outer surface, measured along the
 * axis, has no such bound: it can be larger where that surface is steep. The
 * self-intersection gate checks the finished shell for that.
 * @throws {RangeError} on an empty or non-finite intaglio, or a zero axis.
 */
export function measureIntaglioCoverage(input: IntaglioCoverageInput): IntaglioCoverage {
  const { outer, intaglioPositions, insertionAxis, origin } = input;
  if (intaglioPositions.length === 0 || intaglioPositions.length % 3 !== 0 || !intaglioPositions.every(Number.isFinite)) {
    throw new RangeError('anatomy/intaglioCoverage: intaglioPositions must be a non-empty, finite xyz array');
  }
  const length = detHypot(insertionAxis[0], insertionAxis[1], insertionAxis[2]);
  if (!(length > 0 && Number.isFinite(length))) {
    throw new RangeError('anatomy/intaglioCoverage: insertionAxis must be finite and non-zero');
  }
  const up: Vec3 = [insertionAxis[0] / length, insertionAxis[1] / length, insertionAxis[2] / length];
  const down: Vec3 = [-up[0], -up[1], -up[2]];
  const heightOf = (x: number, y: number, z: number): number =>
    (x - origin[0]) * up[0] + (y - origin[1]) * up[1] + (z - origin[2]) * up[2];

  // Cast from above everything, so that the first hit is the topmost surface.
  let start = -Infinity;
  for (const p of [outer.positions, intaglioPositions]) {
    for (let i = 0; i < p.length; i += 3) start = Math.max(start, heightOf(p[i]!, p[i + 1]!, p[i + 2]!));
  }
  start += 1;

  const bvh = buildBvh(outer);
  let uncoveredVertexCount = 0;
  let highestUncoveredMm: number | null = null;
  let highestUncoveredPoint: Vec3 | null = null;
  for (let i = 0; i < intaglioPositions.length; i += 3) {
    const q: Vec3 = [intaglioPositions[i]!, intaglioPositions[i + 1]!, intaglioPositions[i + 2]!];
    const h = heightOf(q[0], q[1], q[2]);
    const lift = start - h;
    const hit = raycast(outer, bvh, [q[0] + lift * up[0], q[1] + lift * up[1], q[2] + lift * up[2]], down);
    if (hit !== null && heightOf(hit.point[0], hit.point[1], hit.point[2]) > h) continue;
    uncoveredVertexCount++;
    if (highestUncoveredMm === null || h > highestUncoveredMm) {
      highestUncoveredMm = h;
      highestUncoveredPoint = q;
    }
  }
  return { uncoveredVertexCount, highestUncoveredMm, highestUncoveredPoint };
}
