// packages/kernel/src/offset/toolRelief.ts
//
// Milling-tool compensation of the crown intaglio (ADR-028, sections 1-3): finds
// where a ball-end tool of radius r cannot reach the wall of the draft-closed
// cavity C, and opens C there by the smallest ball that covers the spot.
//
// ## Conventions
//
// The field is `buildInnerSurface`'s: x-fastest samples in the frame where the
// insertion axis is +Z, negative inside C, `+Infinity` = "no data" (outside the
// footprint, and every slice below `zCutIndex`, the crop plane).
//
// ## Construction
//
//  1. S = marching cubes of the field at 0. All distances are taken to S, never
//     to samples: a sample-based distance is off by up to a pitch and would
//     find false residuals on flat walls.
//  2. P = the reachable centres, the points of C at least r from S, extracted
//     as marching cubes of (r - depth).
//  3. For each vertex q of S: p = its nearest centre, s = |p - q| - r. It is a
//     residual if s > pitch / 2 (the dead band).
//  4. Relief of q = the capsule of radius r from c = q + r(p - q)/|p - q| to p.
//  5. New field = min(field, distance to the nearest capsule axis - r).
//
// ### Below the crop plane
//
// "The cavity counts as open downwards" needs a shape for what lies below the
// plane. A wall that flares towards the margin (every chamfer) is touched by a
// ball whose centre is up to r BELOW the wall point, so centres at or above the
// plane alone would report such a wall as unreachable. A fully open half-space
// is wrong too: it would let the ball in from under the crown's own rim. The
// walls are therefore continued below the plane along their own slope, by
// extrapolating the lowest two slices. This is used for distances only; nothing
// below the plane is written. `ToolCannotEnterError` still requires a centre at
// or above the plane.
//
// ### The nearest centre
//
// Marching cubes cuts the sharp corners off P (its corners are sharp wherever
// C's are tighter than r) by up to 2p/sqrt(3) = 1.15 pitch, and shortens P by
// more than that in a narrow wedge. That error would go straight into the
// overcut. So P's mesh only supplies the starting centre; `nearestCentre` then
// solves "closest point to q that is at least r from S" on S itself.
//
// ### Cost
//
// Grids have tens of millions of samples. Distances are 1-Lipschitz, so one
// query at a block's centre decides the whole block unless the level set of
// interest passes nearby (`visitBlocks`); only blocks near it are subdivided.
// Reliefs are written the same way, against a BVH of the capsule axes. Samples
// deeper than 2 pitches inside C keep their value: they cannot be an endpoint
// of a grid edge that crosses the new surface, so the surface is the same.
//
// @errorBound `errorBoundMm` = offsetErrorBoundMm + (L - 1) p / 2 + 2 p² / r,
// where p = pitch, L = `fieldLipschitz`, and `offsetErrorBoundMm` is p/2 plus
// the Float32 storage and marching-cubes clamp terms. It bounds, relative to
// the cavity that S encloses (S against the exact field is the intaglio's own,
// separately reported bound), both one-sided errors of the relief surface:
//
//  * Too little (material the ball cannot remove stays): max(p/2, 3p²/2r) +
//    p²/2r. p/2 is the dead band. 3p²/2r covers S between its vertices: the
//    distance to P is convex where P is, so on a triangle it is largest at a
//    vertex q; that vertex's ball leaves at most |δ|²/2r of any other point,
//    |δ| <= sqrt(3) p. p²/2r is the chord sag of marching cubes on a ball.
//  * Too much: L p/2 + 2p²/r. L p/2 is the marching-cubes chord bound where two
//    balls, or a ball and the old wall, meet in a crease. 2p²/r is the
//    linearisation error of `nearestCentre` beside a convex bulge of material.
//
// The two have opposite signs, so they do not add up. The sum above is at least
// each of them for p <= r; `applyToolRelief` requires 2p <= r.
//
// Two limits of this bound. (1) "Too little" assumes P is locally convex, which
// holds at the inner corners that cause residuals. Where a vertex and its
// neighbour are served by separate parts of P, a point between them can be
// missed by up to a pitch. The `toolAccess` gate measures the finished surface
// independently and does not rely on this. (2) A cavity that is wider than the
// tool by less than a pitch can hold centres that no grid sample sees. It is
// refused, or relieved more than needed, never less.
import type { Bvh } from '../bvh/types.ts';
import type { Vec3 } from '../bvh/geometry.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { weldVertices } from '../intake/weld.ts';
import { detHypot } from '../math/detMath.ts';
import { marchingCubesSlab, muClampEpsilon, type MarchingCubesSoup, type ScalarGrid } from './marchingCubes.ts';
import { offsetErrorBoundMm } from './offsetMesh.ts';

/** How the machine presents the tool — ADR-028 section 1. */
export type ToolApproach = 'tilting' | 'axisParallel';

export interface MillingToolParams {
  /** Diameter of the smallest ball-end tool that finishes the intaglio, mm. */
  readonly toolDiameterMm: number;
  /** Added to the diameter, for wear and run-out, mm. */
  readonly allowanceMm: number;
  /** LINEAR scale at which the blank is milled; 1 = milled at final size. */
  readonly enlargementFactor: number;
  readonly approach: ToolApproach;
}

export interface ToolReliefInput {
  /** Draft-closed cavity field, axis = +Z, negative inside. Never mutated. */
  readonly field: ScalarGrid;
  /** Lipschitz constant of `field`: `1 + blendZoneLipschitz(gaps)`. */
  readonly fieldLipschitz: number;
  /** First slice at or above the crop plane. */
  readonly zCutIndex: number;
  /** Closed margin polyline, in the field's frame. */
  readonly marginLoop: readonly Vec3[];
  /** No sample within this distance of the margin loop changes, mm. */
  readonly protectMm: number;
  /** Effective tool radius (`effectiveToolRadiusMm`), at least two pitches. */
  readonly radiusMm: number;
  readonly approach: ToolApproach;
}

export interface ToolReliefResult {
  /** The compensated field — the INPUT OBJECT itself when nothing changed.
   * May cover a larger box than the input, by whole pitches. */
  readonly field: ScalarGrid;
  /** Largest distance from the new surface to the old one, mm. */
  readonly maxOvercutMm: number;
  /** Volume added to the cavity, mm³ (sampled; for reporting). */
  readonly addedVolumeMm3: number;
  /** Surface vertices the tool could not reach. */
  readonly residualCount: number;
  /** True if a relief would have reached the protected zone. */
  readonly marginReliefClipped: boolean;
  /** See this module's `@errorBound`, mm. */
  readonly errorBoundMm: number;
}

/** The preparation is narrower than the tool at `pointMm`: the ball would have
 * to move by more than its own radius to reach it. The worst such point. */
export class ToolReliefTooLargeError extends Error {
  readonly pointMm: Vec3;
  readonly shiftMm: number;
  readonly radiusMm: number;
  constructor(pointMm: Vec3, shiftMm: number, radiusMm: number) {
    super(
      `toolRelief: a tool of effective radius ${radiusMm} mm would have to cut ${shiftMm} mm beyond its reach at ` +
        `[${pointMm.join(', ')}] — the preparation is narrower than the tool there`,
    );
    this.name = 'ToolReliefTooLargeError';
    this.pointMm = pointMm;
    this.shiftMm = shiftMm;
    this.radiusMm = radiusMm;
  }
}

/** The ball fits nowhere in the cavity above the crop plane. */
export class ToolCannotEnterError extends Error {
  readonly radiusMm: number;
  constructor(radiusMm: number) {
    super(`toolRelief: a tool of effective radius ${radiusMm} mm does not fit into the cavity`);
    this.name = 'ToolCannotEnterError';
    this.radiusMm = radiusMm;
  }
}

/** `(toolDiameterMm + allowanceMm) / 2 / enlargementFactor`: the tool's radius
 * in the finished, sintered crown. */
export function effectiveToolRadiusMm(tool: MillingToolParams): number {
  const { toolDiameterMm, allowanceMm, enlargementFactor } = tool;
  if (!(Number.isFinite(toolDiameterMm) && toolDiameterMm > 0)) {
    throw new RangeError(`effectiveToolRadiusMm: toolDiameterMm must be finite and > 0, got ${toolDiameterMm}`);
  }
  if (!(Number.isFinite(allowanceMm) && allowanceMm >= 0)) {
    throw new RangeError(`effectiveToolRadiusMm: allowanceMm must be finite and >= 0, got ${allowanceMm}`);
  }
  if (!(Number.isFinite(enlargementFactor) && enlargementFactor >= 1)) {
    throw new RangeError(`effectiveToolRadiusMm: enlargementFactor must be finite and >= 1, got ${enlargementFactor}`);
  }
  return (toolDiameterMm + allowanceMm) / 2 / enlargementFactor;
}

/** Edge length, in samples, of the blocks the hierarchical passes start from.
 * Affects speed only. */
const BLOCK = 16;
const SQRT3 = Math.sqrt(3);
/** Reliefs are written this far beyond their surface, in pitches: more than the
 * cell diagonal, so no cell that crosses the new surface has a no-data corner. */
const WRITE_MARGIN_PITCHES = 2;
/** `nearestCentre` stops once the depth is within this many pitches of r. */
const CENTRE_TOLERANCE_PITCHES = 1e-3;
const MAX_CENTRE_ITERATIONS = 32;

interface Surface {
  readonly mesh: IndexedMesh;
  readonly bvh: Bvh;
}

function validateInput(input: ToolReliefInput): void {
  const { field, fieldLipschitz, zCutIndex, marginLoop, protectMm, radiusMm } = input;
  if (!(Number.isFinite(radiusMm) && radiusMm >= 2 * field.pitchMm)) {
    throw new RangeError(`toolRelief: radiusMm must be finite and at least two pitches, got ${radiusMm}`);
  }
  if (!(Number.isFinite(protectMm) && protectMm >= 0)) {
    throw new RangeError(`toolRelief: protectMm must be finite and >= 0, got ${protectMm}`);
  }
  if (!(Number.isFinite(fieldLipschitz) && fieldLipschitz >= 1)) {
    throw new RangeError(`toolRelief: fieldLipschitz must be finite and >= 1, got ${fieldLipschitz}`);
  }
  if (!(Number.isInteger(zCutIndex) && zCutIndex >= 0 && zCutIndex <= field.dims[2] - 2)) {
    throw new RangeError(`toolRelief: zCutIndex must be an integer in [0, ${field.dims[2] - 2}], got ${zCutIndex}`);
  }
  if (marginLoop.length < 3) {
    throw new RangeError(`toolRelief: marginLoop must have >= 3 points, got ${marginLoop.length}`);
  }
}

function vertexAt(mesh: IndexedMesh, i: number): Vec3 {
  return [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
}

function distance(a: Vec3, b: Vec3): number {
  return detHypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function weldSoups(soups: readonly MarchingCubesSoup[]): Surface {
  let triangleCount = 0;
  for (const soup of soups) triangleCount += soup.triangleCount;
  const positions = new Float64Array(triangleCount * 9);
  let offset = 0;
  for (const soup of soups) {
    positions.set(soup.positions, offset);
    offset += soup.positions.length;
  }
  const mesh = weldVertices({ positions, normals: null, triangleCount });
  return { mesh, bvh: buildBvh(mesh) };
}

/** Line segments as a queryable surface: each is a degenerate triangle
 * (a, b, b), which `closestPointOnTriangle` handles exactly. */
function segmentSurface(endpoints: Float64Array): Surface {
  const count = endpoints.length / 6;
  const indices = new Uint32Array(count * 3);
  for (let i = 0; i < count; i++) {
    indices[i * 3] = 2 * i;
    indices[i * 3 + 1] = 2 * i + 1;
    indices[i * 3 + 2] = 2 * i + 1;
  }
  const mesh: IndexedMesh = { positions: endpoints, indices };
  return { mesh, bvh: buildBvh(mesh) };
}

type Index3 = readonly [number, number, number];

/** Visits the samples `lo <= index < hi` as a hierarchy of blocks. `visit` gets
 * a block, one of its samples near the middle, and the distance (in samples)
 * from that sample to the block's farthest one; returning true subdivides the
 * block. A single sample has reach 0 and is never subdivided. */
function visitBlocks(
  lo: Index3,
  hi: Index3,
  visit: (lo: Index3, hi: Index3, middle: Index3, reach: number) => boolean,
): void {
  const recurse = (blockLo: Index3, size: number): void => {
    const blockHi: Index3 = [
      Math.min(blockLo[0] + size, hi[0]),
      Math.min(blockLo[1] + size, hi[1]),
      Math.min(blockLo[2] + size, hi[2]),
    ];
    if (blockLo[0] >= blockHi[0] || blockLo[1] >= blockHi[1] || blockLo[2] >= blockHi[2]) return;
    const middle: Index3 = [
      (blockLo[0] + blockHi[0]) >> 1,
      (blockLo[1] + blockHi[1]) >> 1,
      (blockLo[2] + blockHi[2]) >> 1,
    ];
    const reach = detHypot(middle[0] - blockLo[0], middle[1] - blockLo[1], middle[2] - blockLo[2]);
    if (!visit(blockLo, blockHi, middle, reach) || size === 1) return;
    const half = size >> 1;
    for (let dz = 0; dz < size; dz += half) {
      for (let dy = 0; dy < size; dy += half) {
        for (let dx = 0; dx < size; dx += half) recurse([blockLo[0] + dx, blockLo[1] + dy, blockLo[2] + dz], half);
      }
    }
  };
  for (let z = lo[2]; z < hi[2]; z += BLOCK) {
    for (let y = lo[1]; y < hi[1]; y += BLOCK) {
      for (let x = lo[0]; x < hi[0]; x += BLOCK) recurse([x, y, z], BLOCK);
    }
  }
}

/** The cavity with its walls continued below the crop plane (module doc). */
interface OpenCavity {
  readonly field: ScalarGrid;
  readonly zCutIndex: number;
  /** Continued slices: grid z indices from `zCutIndex - belowCount`. */
  readonly belowCount: number;
}

function cavityValue(cavity: OpenCavity, ix: number, iy: number, iz: number): number {
  const { grid, dims } = cavity.field;
  const slice = dims[0] * dims[1];
  const column = iy * dims[0] + ix;
  if (iz >= cavity.zCutIndex) return grid[iz * slice + column]!;
  const lowest = grid[cavity.zCutIndex * slice + column]!;
  const next = grid[(cavity.zCutIndex + 1) * slice + column]!;
  if (!Number.isFinite(lowest) || !Number.isFinite(next)) return lowest;
  // Draft-closed, so `next >= lowest`: the continuation is draft-closed too.
  return lowest - (cavity.zCutIndex - iz) * (next - lowest);
}

function samplePosition(field: ScalarGrid, ix: number, iy: number, iz: number): Vec3 {
  return [
    field.origin[0] + ix * field.pitchMm,
    field.origin[1] + iy * field.pitchMm,
    field.origin[2] + iz * field.pitchMm,
  ];
}

/** S, and how many of its vertices (the first ones) lie on the cavity proper
 * rather than on the continuation. */
function extractCavitySurface(cavity: OpenCavity): Surface & { readonly ownVertexCount: number } {
  const { field, zCutIndex, belowCount } = cavity;
  const [nx, ny, nz] = field.dims;
  const soups: MarchingCubesSoup[] = [];
  let ownTriangleCount = 0;
  for (let z = zCutIndex; z <= nz - 2; z++) {
    const soup = marchingCubesSlab(field, 0, z);
    soups.push(soup);
    ownTriangleCount += soup.triangleCount;
  }
  const below = new Float64Array(nx * ny * (belowCount + 1));
  let flat = 0;
  for (let k = 0; k <= belowCount; k++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) below[flat++] = cavityValue(cavity, ix, iy, zCutIndex - belowCount + k);
    }
  }
  const belowGrid: ScalarGrid = {
    grid: below,
    dims: [nx, ny, belowCount + 1],
    origin: samplePosition(field, 0, 0, zCutIndex - belowCount),
    pitchMm: field.pitchMm,
  };
  for (let k = 0; k < belowCount; k++) soups.push(marchingCubesSlab(belowGrid, 0, k));
  const surface = weldSoups(soups);
  // Welding numbers vertices by first occurrence, and the cavity came first.
  let ownVertexCount = 0;
  for (let i = 0; i < ownTriangleCount * 3; i++) {
    ownVertexCount = Math.max(ownVertexCount, surface.mesh.indices[i]! + 1);
  }
  return { ...surface, ownVertexCount };
}

/** P: marching cubes of (r - depth) at 0. Only samples next to the surface get
 * their real value; the others get ±1 by side, which gives the same mesh. */
function extractReachableCentres(cavity: OpenCavity, wall: Surface, radiusMm: number, lipschitz: number): Surface {
  const { field, zCutIndex, belowCount } = cavity;
  const { pitchMm } = field;
  const [nx, ny, nz] = field.dims;
  const zStart = zCutIndex - belowCount;
  const soups: MarchingCubesSoup[] = [];
  let entered = false;

  // One block layer at a time, overlapping by a slice, to keep memory flat.
  for (let zLow = zStart; zLow < nz - 1; zLow += BLOCK) {
    const zHigh = Math.min(zLow + BLOCK + 1, nz);
    const layer = new Float64Array(nx * ny * (zHigh - zLow));
    const indexOf = (ix: number, iy: number, iz: number): number => ((iz - zLow) * ny + iy) * nx + ix;
    visitBlocks([0, 0, zLow], [nx, ny, zHigh], (lo, hi, middle, reachSamples) => {
      const reach = reachSamples * pitchMm;
      const value = cavityValue(cavity, middle[0], middle[1], middle[2]);
      let uniform: 1 | -1 | null = null;
      if (value !== Infinity && value >= lipschitz * reach) uniform = 1; // all outside C
      else if (-value >= lipschitz * (radiusMm + reach + (1 + SQRT3) * pitchMm)) uniform = -1; // all deep enough
      else {
        const depth = closestPoint(wall.mesh, wall.bvh, samplePosition(field, middle[0], middle[1], middle[2])).distance;
        if (reach === 0) {
          layer[indexOf(middle[0], middle[1], middle[2])] = value < 0 ? radiusMm - depth : 1;
          if (value < 0 && depth > radiusMm && middle[2] >= zCutIndex) entered = true;
          return false;
        }
        if (depth + reach < radiusMm - pitchMm) uniform = 1; // all too shallow, or outside
        else if (depth - reach <= radiusMm + pitchMm) return true;
      }
      for (let iz = lo[2]; iz < hi[2]; iz++) {
        for (let iy = lo[1]; iy < hi[1]; iy++) {
          for (let ix = lo[0]; ix < hi[0]; ix++) {
            const side = uniform ?? (cavityValue(cavity, ix, iy, iz) < 0 ? -1 : 1);
            layer[indexOf(ix, iy, iz)] = side;
            if (side < 0 && iz >= zCutIndex) entered = true;
          }
        }
      }
      return false;
    });
    const layerGrid: ScalarGrid = {
      grid: layer,
      dims: [nx, ny, zHigh - zLow],
      origin: samplePosition(field, 0, 0, zLow),
      pitchMm,
    };
    for (let k = 0; k < zHigh - zLow - 1; k++) soups.push(marchingCubesSlab(layerGrid, 0, k));
  }
  if (!entered) throw new ToolCannotEnterError(radiusMm);
  return weldSoups(soups);
}

/** The half-space `x · normal >= offset`. */
interface HalfSpace {
  readonly normal: Vec3;
  readonly offset: number;
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Solves the symmetric system of 1-3 plane multipliers by Cramer's rule;
 * null if the planes are parallel. */
function solveMultipliers(planes: readonly HalfSpace[], shortfall: readonly number[]): number[] | null {
  const g = (i: number, j: number): number => dot(planes[i]!.normal, planes[j]!.normal);
  if (planes.length === 1) return [shortfall[0]!];
  if (planes.length === 2) {
    const c = g(0, 1);
    const det = 1 - c * c;
    if (!(det > 1e-10)) return null;
    return [(shortfall[0]! - c * shortfall[1]!) / det, (shortfall[1]! - c * shortfall[0]!) / det];
  }
  const a = g(0, 1);
  const b = g(0, 2);
  const c = g(1, 2);
  const det = 1 + 2 * a * b * c - a * a - b * b - c * c;
  if (!(det > 1e-10)) return null;
  const [u, v, w] = [shortfall[0]!, shortfall[1]!, shortfall[2]!];
  return [
    (u * (1 - c * c) + v * (b * c - a) + w * (a * c - b)) / det,
    (u * (b * c - a) + v * (1 - b * b) + w * (a * b - c)) / det,
    (u * (a * c - b) + v * (a * b - c) + w * (1 - a * a)) / det,
  ];
}

const PLANE_SUBSETS: readonly (readonly number[])[] = [
  [0], [1], [2], [3],
  [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3],
  [0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3],
];

/** Nearest point to `q` in the intersection of at most 4 half-spaces, with the
 * planes it rests on. `q` itself violates at least one of them. */
function projectToHalfSpaces(
  q: Vec3,
  planes: readonly HalfSpace[],
  toleranceMm: number,
): { point: Vec3; active: HalfSpace[] } | null {
  let best: { point: Vec3; active: HalfSpace[] } | null = null;
  let bestDistance = Infinity;
  for (const subset of PLANE_SUBSETS) {
    if (subset[subset.length - 1]! >= planes.length) continue;
    const active = subset.map((i) => planes[i]!);
    const multipliers = solveMultipliers(active, active.map((plane) => plane.offset - dot(q, plane.normal)));
    if (multipliers === null) continue;
    let x = q[0];
    let y = q[1];
    let z = q[2];
    active.forEach((plane, i) => {
      x += multipliers[i]! * plane.normal[0];
      y += multipliers[i]! * plane.normal[1];
      z += multipliers[i]! * plane.normal[2];
    });
    const point: Vec3 = [x, y, z];
    const d = distance(point, q);
    if (d < bestDistance && planes.every((plane) => dot(point, plane.normal) >= plane.offset - toleranceMm)) {
      best = { point, active };
      bestDistance = d;
    }
  }
  return best;
}

/** The point nearest to `q` that is at least r from the wall, from a start near
 * it (P's mesh, see module doc). Each step projects q onto the tangent planes of
 * the wall points found so far; the walls that hold the ball are the active
 * ones. Exact for flat and hollow walls, conservative beside a bulge. Iterates
 * stay within r of a point with full clearance, hence inside the cavity. */
function nearestCentre(q: Vec3, start: Vec3, wall: Surface, radiusMm: number, pitchMm: number): Vec3 {
  const tolerance = CENTRE_TOLERANCE_PITCHES * pitchMm;
  const maxStep = 0.9 * radiusMm;
  const tangentAt = (point: Vec3, wallPoint: Vec3, d: number): HalfSpace => {
    const normal: Vec3 = [(point[0] - wallPoint[0]) / d, (point[1] - wallPoint[1]) / d, (point[2] - wallPoint[2]) / d];
    return { normal, offset: dot(wallPoint, normal) + radiusMm };
  };
  let feasible = start;
  const first = closestPoint(wall.mesh, wall.bvh, start);
  let planes = [tangentAt(start, first.point, first.distance)];
  for (let i = 0; i < MAX_CENTRE_ITERATIONS; i++) {
    const projected = projectToHalfSpaces(q, planes, tolerance / 2);
    if (projected === null) break;
    let candidate = projected.point;
    const step = distance(candidate, feasible);
    const shortened = step > maxStep;
    if (shortened) {
      const t = maxStep / step;
      candidate = [
        feasible[0] + t * (candidate[0] - feasible[0]),
        feasible[1] + t * (candidate[1] - feasible[1]),
        feasible[2] + t * (candidate[2] - feasible[2]),
      ];
    }
    const hit = closestPoint(wall.mesh, wall.bvh, candidate);
    if (hit.distance >= radiusMm - tolerance) {
      feasible = candidate;
      if (!shortened) break;
    } else {
      planes = [...projected.active, tangentAt(candidate, hit.point, hit.distance)];
    }
  }
  return distance(feasible, q) < distance(start, q) ? feasible : start;
}

/** The capsule axes (c, p) of every residual vertex, flat xyz pairs. */
function findReliefAxes(
  wall: Surface & { readonly ownVertexCount: number },
  centres: Surface,
  radiusMm: number,
  pitchMm: number,
): Float64Array {
  const deadBand = pitchMm / 2;
  const axes: number[] = [];
  let worst: { point: Vec3; shift: number } | null = null;
  for (let v = 0; v < wall.ownVertexCount; v++) {
    const q = vertexAt(wall.mesh, v);
    const start = closestPoint(centres.mesh, centres.bvh, q);
    if (start.distance - radiusMm <= deadBand) continue;
    const p = nearestCentre(q, start.point, wall, radiusMm, pitchMm);
    const d = distance(p, q);
    const shift = d - radiusMm;
    if (shift <= deadBand) continue;
    if (shift > radiusMm) {
      if (worst === null || shift > worst.shift) worst = { point: q, shift };
      continue;
    }
    const t = radiusMm / d;
    axes.push(q[0] + t * (p[0] - q[0]), q[1] + t * (p[1] - q[1]), q[2] + t * (p[2] - q[2]), p[0], p[1], p[2]);
  }
  if (worst !== null) throw new ToolReliefTooLargeError(worst.point, worst.shift, radiusMm);
  return Float64Array.from(axes);
}

/** A copy of `field`, grown by whole pitches (never downwards) until `marginMm`
 * around every axis fits. `shift` = index of the old origin in the new grid. */
function growField(field: ScalarGrid, axes: Float64Array, marginMm: number): { field: ScalarGrid; shift: Index3 } {
  const before = [0, 0, 0];
  const after = [0, 0, 0];
  for (let i = 0; i < axes.length; i++) {
    const a = i % 3;
    const index = (axes[i]! - field.origin[a]!) / field.pitchMm;
    const margin = marginMm / field.pitchMm;
    if (a !== 2) before[a] = Math.max(before[a]!, Math.ceil(margin - index));
    after[a] = Math.max(after[a]!, Math.ceil(index + margin) - (field.dims[a]! - 1));
  }
  const shift: Index3 = [before[0]!, before[1]!, 0];
  const [nx, ny, nz] = field.dims;
  const mx = nx + shift[0] + after[0]!;
  const my = ny + shift[1] + after[1]!;
  const mz = nz + after[2]!;
  if (mx === nx && my === ny && mz === nz) return { field: { ...field, grid: field.grid.slice() }, shift };
  const grid = field.grid instanceof Float32Array ? new Float32Array(mx * my * mz) : new Float64Array(mx * my * mz);
  grid.fill(Number.POSITIVE_INFINITY);
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      const from = (iz * ny + iy) * nx;
      grid.set(field.grid.subarray(from, from + nx), (iz * my + iy + shift[1]) * mx + shift[0]);
    }
  }
  const origin = samplePosition(field, -shift[0], -shift[1], 0);
  return { field: { grid, dims: [mx, my, mz], origin, pitchMm: field.pitchMm }, shift };
}

/** Lowers `field` in place (the caller's own copy, from `growField`) to the
 * union with the reliefs. `touched` marks the columns that changed. */
function writeReliefs(
  field: ScalarGrid,
  axes: Float64Array,
  input: ToolReliefInput,
): { touched: Uint8Array; clipped: boolean } {
  const { zCutIndex, radiusMm, protectMm, fieldLipschitz, approach, marginLoop } = input;
  const { grid, dims, pitchMm } = field;
  const [nx, ny, nz] = dims;
  const slice = nx * ny;
  const margin = WRITE_MARGIN_PITCHES * pitchMm;
  const touched = new Uint8Array(slice);
  let clipped = false;

  const loop = segmentSurface(
    Float64Array.from(marginLoop.flatMap((p, i) => [...p, ...marginLoop[(i + 1) % marginLoop.length]!])),
  );
  let loopTop = -Infinity;
  for (const p of marginLoop) loopTop = Math.max(loopTop, p[2]);
  const isProtected = (ix: number, iy: number, iz: number): boolean => {
    if (iz <= zCutIndex + 1) return true;
    const position = samplePosition(field, ix, iy, iz);
    // The loop lies below the cavity: its height alone clears most samples.
    if (position[2] - loopTop > protectMm) return false;
    return closestPoint(loop.mesh, loop.bvh, position).distance <= protectMm;
  };

  /** The one place that writes: applies `value` unless the sample is protected. */
  const lower = (ix: number, iy: number, iz: number, value: number): void => {
    const flat = iz * slice + iy * nx + ix;
    const old = grid[flat]!;
    if (!(value < old)) return;
    if (isProtected(ix, iy, iz)) {
      // A no-data sample next to the relief would leave a hole: also a clip.
      if (value < (old === Infinity ? SQRT3 * pitchMm : 0) && old >= 0) clipped = true;
      return;
    }
    grid[flat] = value;
    touched[iy * nx + ix] = 1;
  };

  const capsules = segmentSurface(axes);
  visitBlocks([0, 0, zCutIndex], [nx, ny, nz], (_lo, _hi, middle, reachSamples) => {
    const [ix, iy, iz] = middle;
    const reach = reachSamples * pitchMm;
    if (-grid[iz * slice + iy * nx + ix]! >= fieldLipschitz * (reach + margin)) return false; // deep inside C
    const d = closestPoint(capsules.mesh, capsules.bvh, samplePosition(field, ix, iy, iz)).distance;
    if (d - reach > radiusMm + margin) return false;
    if (reach === 0) lower(ix, iy, iz, d - radiusMm);
    return true;
  });

  if (approach === 'axisParallel') {
    // The shank's path: the stage's running minimum, on the columns a relief
    // touched. The others are draft-closed already.
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const column = iy * nx + ix;
        if (touched[column] === 0) continue;
        for (let iz = nz - 2; iz >= zCutIndex; iz--) lower(ix, iy, iz, grid[(iz + 1) * slice + column]!);
      }
    }
  }
  return { touched, clipped };
}

/** The share of a sample's voxel that is inside, for a locally flat surface. */
function coverage(value: number, pitchMm: number): number {
  return Math.min(1, Math.max(0, 0.5 - value / pitchMm));
}

/** Largest distance from the new surface to the old one, and the volume between
 * them, over the columns a relief touched. */
function measureRelief(
  before: ScalarGrid,
  after: ScalarGrid,
  shift: Index3,
  touched: Uint8Array,
  zCutIndex: number,
  wall: Surface,
): { maxOvercutMm: number; addedVolumeMm3: number } {
  const [nx, ny, nz] = after.dims;
  const [ox, oy, oz] = before.dims;
  const { grid, pitchMm } = after;
  const muEps = muClampEpsilon(pitchMm);
  const oldValue = (ix: number, iy: number, iz: number): number => {
    const x = ix - shift[0];
    const y = iy - shift[1];
    return x < 0 || y < 0 || x >= ox || y >= oy || iz >= oz ? Infinity : before.grid[(iz * oy + y) * ox + x]!;
  };
  let maxOvercutMm = 0;
  let voxels = 0;
  /** The new surface's vertex, if any, on the edge from a changed sample to a
   * neighbour, placed as marching cubes places it. */
  const measureEdge = (ix: number, iy: number, iz: number, value: number, axis: 0 | 1 | 2, sign: 1 | -1): void => {
    const next = [ix, iy, iz];
    next[axis]! += sign;
    if (next[axis]! < (axis === 2 ? zCutIndex : 0) || next[axis]! >= after.dims[axis]) return;
    const other = grid[(next[2]! * ny + next[1]!) * nx + next[0]!]!;
    if (value < 0 === other < 0 || other === Infinity) return;
    const mu = Math.min(1 - muEps, Math.max(muEps, value / (value - other)));
    const position = [...samplePosition(after, ix, iy, iz)] as [number, number, number];
    position[axis] += sign * mu * pitchMm;
    maxOvercutMm = Math.max(maxOvercutMm, closestPoint(wall.mesh, wall.bvh, position).distance);
  };
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (touched[iy * nx + ix] === 0) continue;
      for (let iz = zCutIndex; iz < nz; iz++) {
        const value = grid[(iz * ny + iy) * nx + ix]!;
        const old = oldValue(ix, iy, iz);
        if (value === old) continue;
        voxels += coverage(value, pitchMm) - coverage(old, pitchMm);
        for (const axis of [0, 1, 2] as const) {
          measureEdge(ix, iy, iz, value, axis, 1);
          measureEdge(ix, iy, iz, value, axis, -1);
        }
      }
    }
  }
  return { maxOvercutMm, addedVolumeMm3: voxels * pitchMm * pitchMm * pitchMm };
}

/**
 * Opens a draft-closed cavity field where a ball of `radiusMm` cannot reach its
 * wall — see this module's doc for the construction and `@errorBound`.
 *
 * Deterministic: same input, same bytes. The input field is never mutated. A
 * sample's value never rises. Samples within `protectMm` of the margin loop,
 * and those at or below slice `zCutIndex + 1`, are never changed.
 *
 * @throws {RangeError} for an invalid radius, slice, loop or constant.
 * @throws {ToolCannotEnterError} if the ball fits nowhere above the crop plane.
 * @throws {ToolReliefTooLargeError} if a wall point needs a relief deeper than
 * the tool's radius.
 */
export function applyToolRelief(input: ToolReliefInput): ToolReliefResult {
  validateInput(input);
  const { field, fieldLipschitz, zCutIndex, radiusMm } = input;
  const { pitchMm } = field;

  let maxAbsCoordMm = 0;
  for (const corner of [field.origin, samplePosition(field, ...field.dims)]) {
    for (const c of corner) maxAbsCoordMm = Math.max(maxAbsCoordMm, Math.abs(c));
  }
  const errorBoundMm =
    offsetErrorBoundMm(pitchMm, maxAbsCoordMm) +
    ((fieldLipschitz - 1) * pitchMm) / 2 +
    (2 * pitchMm * pitchMm) / radiusMm;

  const cavity: OpenCavity = { field, zCutIndex, belowCount: Math.ceil(radiusMm / pitchMm) + 2 };
  const wall = extractCavitySurface(cavity);
  if (wall.ownVertexCount === 0) throw new ToolCannotEnterError(radiusMm);
  const centres = extractReachableCentres(cavity, wall, radiusMm, fieldLipschitz);
  const axes = findReliefAxes(wall, centres, radiusMm, pitchMm);
  const residualCount = axes.length / 6;
  const unchanged = { field, maxOvercutMm: 0, addedVolumeMm3: 0, residualCount, errorBoundMm };
  if (residualCount === 0) return { ...unchanged, marginReliefClipped: false };

  const grown = growField(field, axes, radiusMm + WRITE_MARGIN_PITCHES * pitchMm);
  const { touched, clipped } = writeReliefs(grown.field, axes, input);
  if (!touched.includes(1)) return { ...unchanged, marginReliefClipped: clipped };
  return {
    field: grown.field,
    ...measureRelief(field, grown.field, grown.shift, touched, zCutIndex, wall),
    residualCount,
    marginReliefClipped: clipped,
    errorBoundMm,
  };
}
