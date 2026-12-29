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
// footprint, and below the margin outside its outline). The crown ends at the
// margin: the wall is the finished uncompensated surface, cut near the margin and
// joined to it by the skirt (marginCut.ts). "Height" below means the height above
// the nearest margin point, seen along the axis.
//
// ## Construction
//
//  1. S = the wall, a mesh the caller supplies: marching cubes of the field at 0,
//     cut and skirted. All distances are taken to S, never to samples: a
//     sample-based distance is off by up to a pitch and would find false residuals
//     on flat walls. The skirt counts for the distances, but is not relieved.
//  2. P = the reachable centres, the points of C at least r from S, extracted
//     as marching cubes of (r - depth).
//  3. For each vertex q of S above the cut: p = its nearest centre, s = |p - q| - r. It is a
//     residual if s > pitch / 2 (the dead band).
//     Points between vertices are added where neighbours are served from
//     different parts of P (`findReliefAxes`).
//  4. Relief of q = the capsule of radius r from c = q + r(p - q)/|p - q| to p.
//  5. New field = min(field, distance to the nearest capsule axis - r).
//     Protected samples keep their value: the relief is clipped there, and what
//     that would leave open is closed again (`closeClippedReliefs`).
//
// ### Below the cut
//
// A wall that flares towards the margin (every chamfer) is touched by a ball
// whose centre is up to r BELOW the wall point, so centres above the margin alone
// would report such a wall as unreachable. A fully open half-space is wrong too:
// it would let the ball in from under the crown's own rim. So below the cut a
// point counts as inside the cavity if, and only if, it lies inside the margin's
// outline (`cavityValue`). That is known down to any depth; P reaches r below the
// lowest margin point. `ToolCannotEnterError` still requires a centre at or above
// the margin's height.
//
// ### The protected zone
//
// No sample changes that lies within `protectMm` of the margin line, or whose cut
// value (marginCut.ts) is at most the cut length plus two pitches. The second
// part keeps the cut edge, and so the skirt, where they are: a cell that the
// exact cut crosses has its corners within sqrt(3) pitches of it. At a corner of
// the margin the cut edge is off the exact cut (marginCut.ts), and a corner of
// its cell can lie a little beyond the two pitches: 2.17 at most on 297 upright
// and leaning polygonal walls with flat and wavy margins. There a relief can move
// the cut edge within its cell. The skirt is then built from the moved edge, so
// the surface stays closed. The tube around the margin line is widened to the
// same length.
//
// A relief is `clipped` where the protected zone keeps it from opening a sample
// above the margin's height. Below it a protected sample has nothing to open: the
// crown ends. It is also `clipped` where `closeClippedReliefs` takes an opened
// sample back, at any height: a sample below the margin's height that is not
// protected lies more than the cut length plus two pitches INSIDE the outline,
// where the crown has a wall.
// Not flagged: a protected sample that a relief would lower without changing its
// sign. It holds the wall back too, but by less than a pitch along the grid edge,
// because the wall still crosses the same edge.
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
// @errorBound `errorBoundMm` = offsetErrorBoundMm + (L - 1) p / 2 + p / 4 +
// 3 p² / r, where p = pitch, L = `fieldLipschitz`, and `offsetErrorBoundMm` is
// p/2 plus the Float32 storage and marching-cubes clamp terms. It is relative to
// the cavity that S encloses; S against the exact field is the intaglio's own,
// separately reported bound. S includes the skirt, so near the margin the ball is
// checked against the surface that is really built there. Two things are left out
// there: the wall in the protected zone is not relieved (`marginReliefClipped`
// says if the tool needed it, except for less than a pitch), and what the ball leaves on the skirt itself is not
// looked for. `measureToolAccess` measures both on the finished surface.
//
// TOO LITTLE: material the ball cannot remove stays. Bounded by `errorBoundMm`
// wherever no relief was clipped, whatever the shape of P. In a cell with a
// protected corner up to a pitch along the grid edge comes on top, unflagged (see
// "The protected zone"). The bound's terms:
//  * p/2: the dead band.
//  * p/4 + 3p²/2r: S between its vertices. Vertex q_i has a ball at distance
//    r + s_i in direction d_i (s_i = 0 if relieved, else at most the dead band).
//    For a point x of the triangle and any vector m, some vertex has
//    (x - q_i)·m >= 0. Then x is outside that ball by at most
//    s_i + |d_i - m| |x - q_i| + |x - q_i|²/2r. With m = the mean direction the
//    middle term is `spread * size`; `findReliefAxes` splits the triangle until
//    it is at most p/4. |x - q_i| <= sqrt(3) p gives the last term.
//  * p²/2r: chord sag of marching cubes on the relief's balls. The same again
//    for P's mesh, whose facets can lie that much too close to a bulge. The
//    remaining p²/2r covers the running minimum's whole-pitch steps (p²/8r).
//  * (L - 1) p/2: marching cubes between a field value and a ball's distance.
//
// TOO MUCH: the relief is larger than the smallest one. The marching-cubes chord
// adds at most L p/2, where two balls, or a ball and the old wall, meet in a
// crease. Where `nearestCentre` reaches the nearest centre, the total is within
// `errorBoundMm`. It need not reach it, and then there is NO bound on the excess:
//  * parts of P compete within P's own mesh error, or P is thinner than a pitch
//    (a cavity barely wider than the tool): the start is in the wrong part;
//  * in a tight niche (a post near a wall) the search can end early, at its step
//    limit or on tangent planes that contradict each other. It then returns the
//    best centre found so far, at worst its start on P's mesh.
// Then the relief comes from a farther centre, or a cavity that could have been
// relieved is refused. This never leaves more material, and `maxOvercutMm`
// reports the result as it is.
// Smallest is meant per wall point: the ball that needs the least shift. Where a
// sharp upright edge runs out at the margin, that ball can stand below the margin
// and reach out farther beside the point than one straight across (0.25 instead of
// 0.16 mm for r = 0.6 mm on a right-angled edge without a chamfer).
import type { Bvh } from '../bvh/types.ts';
import type { Vec3 } from '../bvh/geometry.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { weldVertices } from '../intake/weld.ts';
import { detHypot } from '../math/detMath.ts';
import { marchingCubesSlab, muClampEpsilon, type MarchingCubesSoup, type ScalarGrid } from './marchingCubes.ts';
import { RELIEF_WRITE_MARGIN_PITCHES } from './cavityField.ts';
import type { MarginOutline } from './marginCut.ts';
import { offsetErrorBoundMm } from './offsetMesh.ts';
import { runSteps, runStepsCooperatively, within, type StepHooks, type Steps } from './steps.ts';
import type { ToolApproach } from './toolApproach.ts';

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
  /** How the uncompensated surface ends at the margin, in the field's frame. */
  readonly follow: {
    /** The finished uncompensated surface: the patch cut from marching cubes of
     * `field` at 0, then its skirt down to the margin. */
    readonly wall: IndexedMesh;
    /** The patch's vertices and triangles; they come first in `wall`. */
    readonly ownVertexCount: number;
    readonly ownTriangleCount: number;
    /** The cut length (`marginCutLengthMm`). */
    readonly cutMm: number;
    readonly outline: MarginOutline;
  };
  /** Closed margin polyline, in the field's frame. */
  readonly marginLoop: readonly Vec3[];
  /** No sample within this distance of the margin loop changes, mm. The zone is
   * never narrower than the cut needs (module doc). */
  readonly protectMm: number;
  /** Effective tool radius (`effectiveToolRadiusMm`), at least two pitches. */
  readonly radiusMm: number;
  readonly approach: ToolApproach;
}

export interface ToolReliefResult {
  /** The compensated field — the INPUT OBJECT itself when nothing changed.
   * May cover a larger box of the same lattice: same `origin`, another
   * `firstIndex`. Marching cubes then places every vertex away from the
   * reliefs exactly where it placed it on the input. */
  readonly field: ScalarGrid;
  /** Largest distance from the new surface to the old one, mm. */
  readonly maxOvercutMm: number;
  /** Volume added to the cavity, mm³ (sampled; for reporting). */
  readonly addedVolumeMm3: number;
  /** Surface points that were relieved, each counted once: vertices the tool
   * could not reach, and points added between them at a watershed. */
  readonly residualCount: number;
  /** True if a relief would have opened the protected zone above the margin, or
   * was taken back in part. Not set where the zone holds the wall back by less
   * than a pitch without a sample changing sides (module doc). */
  readonly marginReliefClipped: boolean;
  /** Upper bound on the material the ball still leaves on the relieved
   * surface, mm, where no relief was clipped. `maxOvercutMm` is measured, not
   * estimated. How far it can exceed the ideal: this module's `@errorBound`. */
  readonly errorBoundMm: number;
  /** `follow.wall`, for `overcutPerVertex`. */
  readonly uncompensated: Surface;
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

/** The ball fits nowhere in the cavity above the margin. */
export class ToolCannotEnterError extends Error {
  readonly radiusMm: number;
  constructor(radiusMm: number) {
    super(`toolRelief: a tool of effective radius ${radiusMm} mm does not fit into the cavity`);
    this.name = 'ToolCannotEnterError';
    this.radiusMm = radiusMm;
  }
}

/** The field is no distance field: a centre "at least r from the wall" lies on
 * the wall, or nearly. A die with crossing or inverted parts does this, because
 * the sign of the distance then jumps from deep inside to outside. */
export class InconsistentCavityFieldError extends Error {
  constructor() {
    super(
      'toolRelief: the cavity field jumps from deep inside to outside — the die is not a valid solid ' +
        '(crossing or inverted surfaces), so the tool cannot be checked against it',
    );
    this.name = 'InconsistentCavityFieldError';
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

/** `ToolReliefResult.errorBoundMm`: grows with the pitch, so it is known before
 * anything is built. The terms are explained in this module's `@errorBound`. */
export function toolReliefErrorBoundMm(input: {
  readonly pitchMm: number;
  readonly radiusMm: number;
  readonly fieldLipschitz: number;
  /** Largest coordinate, for the Float32 terms only. */
  readonly maxAbsCoordMm: number;
}): number {
  const { pitchMm, radiusMm, fieldLipschitz, maxAbsCoordMm } = input;
  return (
    offsetErrorBoundMm(pitchMm, maxAbsCoordMm) +
    ((fieldLipschitz - 1) * pitchMm) / 2 +
    WATERSHED_ALLOWANCE_PITCHES * pitchMm +
    (3 * pitchMm * pitchMm) / radiusMm
  );
}

/** Edge length, in samples, of the blocks the hierarchical passes start from.
 * Affects speed only. */
const BLOCK = 16;
const SQRT3 = Math.sqrt(3);
/** Reliefs are written this far beyond their surface, in pitches: more than the
 * cell diagonal, so no cell that crosses the new surface has a no-data corner. */
const WRITE_MARGIN_PITCHES = RELIEF_WRITE_MARGIN_PITCHES;
/** `nearestCentre` stops once the depth is within this many pitches of r. */
const CENTRE_TOLERANCE_PITCHES = 1e-3;
const MAX_CENTRE_ITERATIONS = 64;
/** Largest first-order gap, in pitches, left between the balls of a wall
 * triangle's corners. Part of `errorBoundMm`. */
const WATERSHED_ALLOWANCE_PITCHES = 0.25;
/** So many wall points or triangles, or columns, are worked through between two
 * pauses. */
const ITEMS_PER_PAUSE = 1024;

/** Where the phases after P start in the progress: the relief axes, writing,
 * measuring. A guess; only the display depends on it. */
const PHASE_STARTS = [0.3, 0.8, 0.95] as const;

export interface Surface {
  readonly mesh: IndexedMesh;
  readonly bvh: Bvh;
}

function validateInput(input: ToolReliefInput): void {
  const { field, fieldLipschitz, follow, marginLoop, protectMm, radiusMm } = input;
  if (!(Number.isFinite(radiusMm) && radiusMm >= 2 * field.pitchMm)) {
    throw new RangeError(`toolRelief: radiusMm must be finite and at least two pitches, got ${radiusMm}`);
  }
  if (!(Number.isFinite(protectMm) && protectMm >= 0)) {
    throw new RangeError(`toolRelief: protectMm must be finite and >= 0, got ${protectMm}`);
  }
  if (!(Number.isFinite(fieldLipschitz) && fieldLipschitz >= 1)) {
    throw new RangeError(`toolRelief: fieldLipschitz must be finite and >= 1, got ${fieldLipschitz}`);
  }
  const { wall, ownVertexCount, ownTriangleCount, cutMm } = follow;
  if (!(Number.isFinite(cutMm) && cutMm > 0)) {
    throw new RangeError(`toolRelief: cutMm must be finite and > 0, got ${cutMm}`);
  }
  for (const [name, own, all] of [
    ['ownVertexCount', ownVertexCount, wall.positions.length / 3],
    ['ownTriangleCount', ownTriangleCount, wall.indices.length / 3],
  ] as const) {
    if (!(Number.isInteger(own) && own > 0 && own <= all)) {
      throw new RangeError(`toolRelief: ${name} must be an integer in [1, ${all}], got ${own}`);
    }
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

/** The margin below every column of a grid: `MarginOutline.foot` by column. */
interface MarginColumns {
  /** > 0 inside the outline. */
  readonly insideMm: Float64Array;
  readonly heightMm: Float64Array;
}

function marginColumns(field: ScalarGrid, outline: MarginOutline): MarginColumns {
  const [nx, ny] = field.dims;
  const insideMm = new Float64Array(nx * ny);
  const heightMm = new Float64Array(nx * ny);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const [x, y] = samplePosition(field, ix, iy, 0);
      const foot = outline.foot(x, y);
      insideMm[iy * nx + ix] = foot.insideMm;
      heightMm[iy * nx + ix] = foot.heightMm;
    }
  }
  return { insideMm, heightMm };
}

/** The cavity, open downwards inside the margin's outline (module doc). */
export interface OpenCavity {
  readonly field: ScalarGrid;
  readonly columns: MarginColumns;
  readonly cutMm: number;
  /** Heights of the lowest and the highest margin point. */
  readonly marginZ: readonly [number, number];
}

export function openCavity(field: ScalarGrid, outline: MarginOutline, cutMm: number): OpenCavity {
  let low = Infinity;
  let high = -Infinity;
  for (const p of outline.loop) {
    low = Math.min(low, p[2]);
    high = Math.max(high, p[2]);
  }
  return { field, columns: marginColumns(field, outline), cutMm, marginZ: [low, high] };
}

/** The field's value, or ±1 where only the side is known: outside the outline
 * below the cut, and below the grid, where `iz` is negative. */
function cavityValue(cavity: OpenCavity, ix: number, iy: number, iz: number): number {
  const { field, columns, cutMm } = cavity;
  const column = iy * field.dims[0] + ix;
  const outside = !(columns.insideMm[column]! > 0);
  if (outside && sampleHeight(field, iz) < columns.heightMm[column]! + cutMm) return 1;
  if (iz < 0) return outside ? 1 : -1;
  return field.grid[iz * field.dims[0] * field.dims[1] + column]!;
}

function sampleHeight(field: ScalarGrid, iz: number): number {
  return field.origin[2] + ((field.firstIndex?.[2] ?? 0) + iz) * field.pitchMm;
}

function samplePosition(field: ScalarGrid, ix: number, iy: number, iz: number): Vec3 {
  const { origin, pitchMm, firstIndex = [0, 0, 0] } = field;
  return [
    origin[0] + (firstIndex[0] + ix) * pitchMm,
    origin[1] + (firstIndex[1] + iy) * pitchMm,
    origin[2] + (firstIndex[2] + iz) * pitchMm,
  ];
}

/** S, and how many of its vertices and triangles (the first ones) lie on the
 * cavity proper rather than on the skirt. */
export interface CavitySurface extends Surface {
  readonly ownVertexCount: number;
  readonly ownTriangleCount: number;
}

/** P: marching cubes of (r - depth) at 0. Only samples within a pitch of the
 * surface get their real value; the others get ±1 by side. That gives the same
 * mesh, and one that does not depend on how the blocks were divided where P ends
 * at the outline, below the cut, instead of at a depth of r.
 * Exported for tests, like the other steps below. */
export function extractReachableCentres(cavity: OpenCavity, wall: Surface, radiusMm: number, lipschitz: number): Surface {
  return runSteps(reachableCentresSteps(cavity, wall, radiusMm, lipschitz));
}

function* reachableCentresSteps(cavity: OpenCavity, wall: Surface, radiusMm: number, lipschitz: number): Steps<Surface> {
  const { field, columns, cutMm, marginZ } = cavity;
  const { pitchMm } = field;
  const [nx, ny, nz] = field.dims;
  // From r and two pitches below the lowest margin point.
  const zStart = Math.min(0, Math.floor((marginZ[0] - radiusMm - sampleHeight(field, 0)) / pitchMm) - 2);
  const soups: MarchingCubesSoup[] = [];
  let entered = false;

  // One block layer at a time, overlapping by a slice, to keep memory flat.
  for (let zLow = zStart; zLow < nz - 1; zLow += BLOCK) {
    const zHigh = Math.min(zLow + BLOCK + 1, nz);
    const layer = new Float64Array(nx * ny * (zHigh - zLow));
    const indexOf = (ix: number, iy: number, iz: number): number => ((iz - zLow) * ny + iy) * nx + ix;
    const isAboveMargin = (ix: number, iy: number, iz: number): boolean =>
      sampleHeight(field, iz) >= columns.heightMm[iy * nx + ix]!;
    visitBlocks([0, 0, zLow], [nx, ny, zHigh], (lo, hi, middle, reachSamples) => {
      const reach = reachSamples * pitchMm;
      const value = cavityValue(cavity, middle[0], middle[1], middle[2]);
      // The value bounds distances only where every sample has the field's own.
      const bounded = lo[2] >= 0 && sampleHeight(field, lo[2]) >= marginZ[1] + cutMm;
      let uniform: 1 | -1 | null = null;
      if (bounded && value !== Infinity && value >= lipschitz * reach) uniform = 1; // all outside C
      else if (bounded && -value >= lipschitz * (radiusMm + reach + (1 + SQRT3) * pitchMm)) uniform = -1; // all deep enough
      else {
        const depth = closestPoint(wall.mesh, wall.bvh, samplePosition(field, middle[0], middle[1], middle[2])).distance;
        if (reach === 0) {
          const beyond = value < 0 ? radiusMm - depth : 1;
          layer[indexOf(middle[0], middle[1], middle[2])] = Math.abs(beyond) > pitchMm ? Math.sign(beyond) : beyond;
          if (beyond < 0 && isAboveMargin(middle[0], middle[1], middle[2])) entered = true;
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
            if (side < 0 && isAboveMargin(ix, iy, iz)) entered = true;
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
    yield (zHigh - 1 - zStart) / (nz - 1 - zStart);
  }
  if (!entered) throw new ToolCannotEnterError(radiusMm);
  return weldSoups(soups);
}

/** The half-space `x · normal >= offset`, tangent to the ball of radius r
 * around the wall point `contact`. */
interface HalfSpace {
  readonly contact: Vec3;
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

/** Searches the point nearest to `q` that is at least r from the wall, from a
 * start near it (P's mesh, see module doc). Each step projects q onto the
 * tangent planes of the wall points that hold the ball. A point too close to the
 * wall adds a plane there; a point with clearance renews the planes from its own
 * contacts, which matters beside a bulge of material, where a tangent plane cuts
 * valid centres off. Ends when renewal no longer moves the point. Iterates stay
 * within r of a point with full clearance, hence inside the cavity.
 *
 * Not guaranteed to converge: in a tight niche it can stop at the step limit or
 * on contradictory planes. The result is then the nearest clear point it saw,
 * or `start`: a valid centre up to P's mesh error, but not the nearest one. */
export function nearestCentre(q: Vec3, start: Vec3, wall: Surface, radiusMm: number, pitchMm: number): Vec3 {
  const tolerance = CENTRE_TOLERANCE_PITCHES * pitchMm;
  const maxStep = 0.9 * radiusMm;
  const tangentAt = (point: Vec3): HalfSpace => {
    const { point: wallPoint, distance: d } = closestPoint(wall.mesh, wall.bvh, point);
    const normal: Vec3 = [(point[0] - wallPoint[0]) / d, (point[1] - wallPoint[1]) / d, (point[2] - wallPoint[2]) / d];
    return { contact: wallPoint, normal, offset: dot(wallPoint, normal) + radiusMm };
  };
  /** The same contact seen from `centre`: looked up from half way towards its
   * old place, where it is nearer than the ball's other contacts. */
  const renew = ({ contact }: HalfSpace, centre: Vec3): HalfSpace =>
    tangentAt([(centre[0] + contact[0]) / 2, (centre[1] + contact[1]) / 2, (centre[2] + contact[2]) / 2]);
  let best = start;
  let clear = start; // the last point with full clearance; steps leave from it
  let renewedAtClear = false;
  let planes = [tangentAt(start)];
  for (let i = 0; i < MAX_CENTRE_ITERATIONS; i++) {
    const projected = projectToHalfSpaces(q, planes, tolerance / 2);
    if (projected === null) break;
    let candidate = projected.point;
    const step = distance(candidate, clear);
    if (step > maxStep) {
      const t = maxStep / step;
      candidate = [
        clear[0] + t * (candidate[0] - clear[0]),
        clear[1] + t * (candidate[1] - clear[1]),
        clear[2] + t * (candidate[2] - clear[2]),
      ];
    }
    if (closestPoint(wall.mesh, wall.bvh, candidate).distance >= radiusMm - tolerance) {
      if (distance(candidate, q) < distance(best, q)) best = candidate;
      // A clear point can be a step back: a plane found far from the solution
      // cuts too much off until it is renewed. Only standing still after
      // a renewal is the end.
      if (renewedAtClear && distance(candidate, clear) <= tolerance) break;
      clear = candidate;
      renewedAtClear = true;
      planes = projected.active.map((plane) => renew(plane, clear));
    } else {
      planes = [...projected.active, tangentAt(candidate)];
    }
  }
  return best;
}

/** A wall point and the unit direction in which its ball lies. */
interface ServedPoint {
  readonly q: Vec3;
  readonly direction: Vec3;
}

/** The capsule axes (c, p) of every residual point, flat xyz pairs. The points
 * are S's vertices and, where the balls of a triangle's corners come from too
 * different directions to cover what lies between them (a watershed between
 * parts of P), midpoints down to the size where they do. */
export function findReliefAxes(wall: CavitySurface, centres: Surface, radiusMm: number, pitchMm: number): Float64Array {
  return runSteps(reliefAxesSteps(wall, centres, radiusMm, pitchMm));
}

function* reliefAxesSteps(wall: CavitySurface, centres: Surface, radiusMm: number, pitchMm: number): Steps<Float64Array> {
  const deadBand = pitchMm / 2;
  const axes: number[] = [];
  let worst: { point: Vec3; shift: number } | null = null;

  const serve = (q: Vec3): ServedPoint => {
    let p: Vec3 = closestPoint(centres.mesh, centres.bvh, q).point;
    let d = distance(p, q);
    // Every point of P's mesh is within a cell of a sample more than r deep.
    if (!(d > radiusMm - 2 * pitchMm)) throw new InconsistentCavityFieldError();
    if (d - radiusMm > deadBand) {
      p = nearestCentre(q, p, wall, radiusMm, pitchMm);
      d = distance(p, q);
    }
    const direction: Vec3 = [(p[0] - q[0]) / d, (p[1] - q[1]) / d, (p[2] - q[2]) / d];
    const shift = d - radiusMm;
    if (shift > radiusMm) {
      if (worst === null || shift > worst.shift) worst = { point: q, shift };
    } else if (shift > deadBand) {
      axes.push(
        q[0] + radiusMm * direction[0], q[1] + radiusMm * direction[1], q[2] + radiusMm * direction[2],
        p[0], p[1], p[2],
      );
    }
    return { q, direction };
  };

  // Two triangles share an edge, hence its midpoint: it is served once.
  const servedMidpoints = new Map<string, ServedPoint>();
  const midpoint = (s: ServedPoint, t: ServedPoint): ServedPoint => {
    const q: Vec3 = [(s.q[0] + t.q[0]) / 2, (s.q[1] + t.q[1]) / 2, (s.q[2] + t.q[2]) / 2];
    const key = q.join(',');
    let point = servedMidpoints.get(key);
    if (point === undefined) {
      point = serve(q);
      servedMidpoints.set(key, point);
    }
    return point;
  };

  const coverTriangle = (a: ServedPoint, b: ServedPoint, c: ServedPoint): void => {
    const mean: Vec3 = [
      (a.direction[0] + b.direction[0] + c.direction[0]) / 3,
      (a.direction[1] + b.direction[1] + c.direction[1]) / 3,
      (a.direction[2] + b.direction[2] + c.direction[2]) / 3,
    ];
    const spread = Math.max(distance(a.direction, mean), distance(b.direction, mean), distance(c.direction, mean));
    const size = Math.max(distance(a.q, b.q), distance(b.q, c.q), distance(c.q, a.q));
    if (spread * size <= WATERSHED_ALLOWANCE_PITCHES * pitchMm) return;
    const ab = midpoint(a, b);
    const bc = midpoint(b, c);
    const ca = midpoint(c, a);
    coverTriangle(a, ab, ca);
    coverTriangle(ab, b, bc);
    coverTriangle(ca, bc, c);
    coverTriangle(ab, bc, ca);
  };

  const directions = new Float64Array(wall.ownVertexCount * 3);
  const items = wall.ownVertexCount + wall.ownTriangleCount;
  for (let v = 0; v < wall.ownVertexCount; v++) {
    directions.set(serve(vertexAt(wall.mesh, v)).direction, v * 3);
    if ((v + 1) % ITEMS_PER_PAUSE === 0) yield (v + 1) / items;
  }
  const served = (corner: number): ServedPoint => {
    const v = wall.mesh.indices[corner]!;
    return { q: vertexAt(wall.mesh, v), direction: [directions[v * 3]!, directions[v * 3 + 1]!, directions[v * 3 + 2]!] };
  };
  // A cavity with a refused point is not relieved: no need to look between.
  for (let t = 0; worst === null && t < wall.ownTriangleCount; t++) {
    coverTriangle(served(t * 3), served(t * 3 + 1), served(t * 3 + 2));
    if ((t + 1) % ITEMS_PER_PAUSE === 0) yield (wall.ownVertexCount + t + 1) / items;
  }
  const refused = worst as { point: Vec3; shift: number } | null; // assigned in `serve`
  if (refused !== null) throw new ToolReliefTooLargeError(refused.point, refused.shift, radiusMm);
  return Float64Array.from(axes);
}

/** A copy of `field`, grown by whole pitches (never downwards) until `marginMm`
 * around every axis fits. `shift` = index of the old first sample in the new grid. */
function growField(field: ScalarGrid, axes: Float64Array, marginMm: number): { field: ScalarGrid; shift: Index3 } {
  const first = field.firstIndex ?? [0, 0, 0];
  const before = [0, 0, 0];
  const after = [0, 0, 0];
  for (let i = 0; i < axes.length; i++) {
    const a = i % 3;
    const index = (axes[i]! - field.origin[a]!) / field.pitchMm - first[a]!;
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
  const firstIndex: Index3 = [first[0] - shift[0], first[1] - shift[1], first[2]];
  return { field: { ...field, grid, dims: [mx, my, mz], firstIndex }, shift };
}

/** The value of `before` at a sample of the grown grid; no data outside it. */
function valueBefore(before: ScalarGrid, shift: Index3, ix: number, iy: number, iz: number): number {
  const [nx, ny, nz] = before.dims;
  const x = ix - shift[0];
  const y = iy - shift[1];
  return x < 0 || y < 0 || x >= nx || y >= ny || iz >= nz ? Infinity : before.grid[(iz * ny + y) * nx + x]!;
}

/** Lowers `field` in place (the caller's own copy, from `growField`) to the
 * union with the reliefs. `columns` are the field's own. `touched` marks the
 * columns that changed. */
function* writeReliefsSteps(
  field: ScalarGrid,
  columns: MarginColumns,
  axes: Float64Array,
  input: ToolReliefInput,
): Steps<{ touched: Uint8Array; clipped: boolean }> {
  const { follow, radiusMm, protectMm, fieldLipschitz, approach, marginLoop } = input;
  const { grid, dims, pitchMm } = field;
  const [nx, ny, nz] = dims;
  const slice = nx * ny;
  const margin = WRITE_MARGIN_PITCHES * pitchMm;
  const touched = new Uint8Array(slice);
  let clipped = false;

  const loop = segmentSurface(
    Float64Array.from(marginLoop.flatMap((p, i) => [...p, ...marginLoop[(i + 1) % marginLoop.length]!])),
  );
  let marginTop = -Infinity;
  for (const p of [...marginLoop, ...follow.outline.loop]) marginTop = Math.max(marginTop, p[2]);
  /** Keeps every cell that the cut edge crosses (module doc). */
  const keepCutMm = follow.cutMm + 2 * pitchMm;
  const tubeMm = Math.max(protectMm, keepCutMm);
  const isProtected = (ix: number, iy: number, iz: number): boolean => {
    const position = samplePosition(field, ix, iy, iz);
    // The margin lies below most of the cavity: height alone clears most samples.
    if (position[2] - marginTop > tubeMm) return false;
    const column = iy * nx + ix;
    const inside = Math.max(columns.insideMm[column]!, 0);
    const above = Math.max(position[2] - columns.heightMm[column]!, 0);
    if (detHypot(inside, above) <= keepCutMm) return true; // the cut value
    return closestPoint(loop.mesh, loop.bvh, position).distance <= tubeMm;
  };

  /** The one place that writes: applies `value` unless the sample is protected. */
  const lower = (ix: number, iy: number, iz: number, value: number): void => {
    const flat = iz * slice + iy * nx + ix;
    const old = grid[flat]!;
    if (!(value < old)) return;
    if (isProtected(ix, iy, iz)) {
      // A no-data sample next to the relief would leave a hole: also a clip.
      const opens = value < (old === Infinity ? SQRT3 * pitchMm : 0) && old >= 0;
      if (opens && sampleHeight(field, iz) > columns.heightMm[iy * nx + ix]!) clipped = true;
      return;
    }
    grid[flat] = value;
    touched[iy * nx + ix] = 1;
  };

  const capsules = segmentSurface(axes);
  const visit = (_lo: Index3, _hi: Index3, middle: Index3, reachSamples: number): boolean => {
    const [ix, iy, iz] = middle;
    const reach = reachSamples * pitchMm;
    if (-grid[iz * slice + iy * nx + ix]! >= fieldLipschitz * (reach + margin)) return false; // deep inside C
    const d = closestPoint(capsules.mesh, capsules.bvh, samplePosition(field, ix, iy, iz)).distance;
    if (d - reach > radiusMm + margin) return false;
    if (reach === 0) lower(ix, iy, iz, d - radiusMm);
    return true;
  };
  // One layer of blocks at a time: the same blocks as in one go.
  for (let z = 0; z < nz; z += BLOCK) {
    const zEnd = Math.min(z + BLOCK, nz);
    visitBlocks([0, 0, z], [nx, ny, zEnd], visit);
    yield zEnd / nz;
  }

  if (approach === 'axisParallel') {
    // The shank's path: the stage's running minimum, on the columns a relief
    // touched. The others are draft-closed already.
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const column = iy * nx + ix;
        if (touched[column] === 0) continue;
        for (let iz = nz - 2; iz >= 0; iz--) lower(ix, iy, iz, grid[(iz + 1) * slice + column]!);
      }
    }
  }
  return { touched, clipped };
}

/** Takes back what a clipped relief must not leave open. An opened sample goes
 * back to its old value, or just outside if it had none, when it is
 *  - next to a no-data sample. Marching cubes skips every cell with a no-data
 *    corner, and protected no-data samples (outside the footprint, near the
 *    margin) stay no-data, so the surface would have a hole there;
 *  - cut off from the cavity by the protected zone: a bubble inside the crown.
 * An unclipped relief has neither. Returns whether anything was taken back, at
 * any height: below the margin too, the crown has a wall there (module doc). */
function closeClippedReliefs(
  before: ScalarGrid,
  after: ScalarGrid,
  shift: Index3,
  touched: Uint8Array,
): boolean {
  const [nx, ny, nz] = after.dims;
  const { grid, pitchMm } = after;
  const slice = nx * ny;
  const besideNoData = (ix: number, iy: number, iz: number): boolean => {
    for (let z = Math.max(iz - 1, 0); z <= iz + 1; z++) {
      for (let y = iy - 1; y <= iy + 1; y++) {
        for (let x = ix - 1; x <= ix + 1; x++) {
          if (x < 0 || y < 0 || x >= nx || y >= ny || z >= nz || grid[z * slice + y * nx + x] === Infinity) return true;
        }
      }
    }
    return false;
  };
  let takenBack = false;
  const close = (flat: number, old: number): void => {
    grid[flat] = old === Infinity ? pitchMm : old;
    takenBack = true;
  };

  /** Opened samples not yet known to be connected to the cavity, by old value. */
  const loose = new Map<number, number>();
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (touched[iy * nx + ix] === 0) continue;
      for (let iz = 0; iz < nz; iz++) {
        const flat = iz * slice + iy * nx + ix;
        if (!(grid[flat]! < 0)) continue;
        const old = valueBefore(before, shift, ix, iy, iz);
        if (old < 0) continue;
        if (besideNoData(ix, iy, iz)) close(flat, old);
        else loose.set(flat, old);
      }
    }
  }
  // No sample beside the grid's own faces is loose, so plain offsets are safe.
  const steps = [-1, 1, -nx, nx, -slice, slice];
  const connected: number[] = [];
  for (const flat of loose.keys()) {
    if (steps.some((step) => grid[flat + step]! < 0 && !loose.has(flat + step))) connected.push(flat);
  }
  for (const flat of connected) loose.delete(flat);
  while (connected.length > 0) {
    const flat = connected.pop()!;
    for (const step of steps) if (loose.delete(flat + step)) connected.push(flat + step);
  }
  for (const [flat, old] of loose) close(flat, old);
  return takenBack;
}

/** The share of a sample's voxel that is inside, for a locally flat surface. */
function coverage(value: number, pitchMm: number): number {
  return Math.min(1, Math.max(0, 0.5 - value / pitchMm));
}

/** Largest distance from the new surface to the old one, and the volume between
 * them, over the columns a relief touched. */
function* measureReliefSteps(
  before: ScalarGrid,
  after: ScalarGrid,
  shift: Index3,
  touched: Uint8Array,
  wall: Surface,
): Steps<{ maxOvercutMm: number; addedVolumeMm3: number }> {
  const [nx, ny, nz] = after.dims;
  const { grid, pitchMm } = after;
  const muEps = muClampEpsilon(pitchMm);
  let maxOvercutMm = 0;
  let voxels = 0;
  let columns = 0;
  /** The new surface's vertex, if any, on the edge from a changed sample to a
   * neighbour, placed as marching cubes places it. */
  const measureEdge = (ix: number, iy: number, iz: number, value: number, axis: 0 | 1 | 2, sign: 1 | -1): void => {
    const next = [ix, iy, iz];
    next[axis]! += sign;
    if (next[axis]! < 0 || next[axis]! >= after.dims[axis]) return;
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
      for (let iz = 0; iz < nz; iz++) {
        const value = grid[(iz * ny + iy) * nx + ix]!;
        const old = valueBefore(before, shift, ix, iy, iz);
        if (value === old) continue;
        voxels += coverage(value, pitchMm) - coverage(old, pitchMm);
        for (const axis of [0, 1, 2] as const) {
          measureEdge(ix, iy, iz, value, axis, 1);
          measureEdge(ix, iy, iz, value, axis, -1);
        }
      }
      if (++columns % ITEMS_PER_PAUSE === 0) yield (iy + 1) / ny;
    }
  }
  return { maxOvercutMm, addedVolumeMm3: voxels * pitchMm * pitchMm * pitchMm };
}

/**
 * How far each vertex of the compensated surface lies from the uncompensated
 * one, mm: what the extra-gap heatmap shows. `positions` are the vertices of
 * the finished compensated surface in the field's frame: marching cubes of
 * `relief.field` at 0, cut and skirted as `follow.wall` was; `before` is the
 * field the relief was applied to.
 *
 * The distance is the one `maxOvercutMm` is the largest of: unsigned, to the
 * closest point of `follow.wall`. A vertex in a grid cell none of whose samples
 * the relief changed has not moved, and reads exactly 0. That covers the cut
 * edge, the skirt's own rings and the margin, which lie in the protected zone.
 *
 * @errorBound The distance between the two meshes is exact to Float64 rounding.
 * Against the exact surfaces, each mesh has its own bound: `errorBoundMm` for
 * the relief, the offset's for the uncompensated surface.
 */
export function overcutPerVertex(
  positions: Float64Array,
  before: ScalarGrid,
  relief: ToolReliefResult,
  hooks?: StepHooks,
): Promise<Float64Array> {
  return runStepsCooperatively(overcutPerVertexSteps(positions, before, relief), hooks);
}

function* overcutPerVertexSteps(positions: Float64Array, before: ScalarGrid, relief: ToolReliefResult): Steps<Float64Array> {
  const overcutMm = new Float64Array(positions.length / 3);
  const { field: after, uncompensated } = relief;
  if (after === before) return overcutMm;
  const { origin, pitchMm, dims, grid } = after;
  const first = after.firstIndex ?? [0, 0, 0];
  const firstBefore = before.firstIndex ?? [0, 0, 0];
  const shift: Index3 = [firstBefore[0] - first[0], firstBefore[1] - first[1], firstBefore[2] - first[2]];
  const isChanged = (ix: number, iy: number, iz: number): boolean => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= dims[0] || iy >= dims[1] || iz >= dims[2]) return false;
    return grid[(iz * dims[1] + iy) * dims[0] + ix]! !== valueBefore(before, shift, ix, iy, iz);
  };
  // Marching cubes keeps a vertex at least this far from both samples of its
  // lattice edge, so on the other two axes it is far closer to a sample. A vertex
  // of the cut or the skirt lies anywhere in its cell.
  const onEdge = muClampEpsilon(pitchMm) / 2;
  let measured = 0;
  for (let v = 0; v < overcutMm.length; v++) {
    const position: Vec3 = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    const low = [0, 0, 0];
    const high = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const index = (position[a]! - origin[a]!) / pitchMm - first[a]!;
      const nearest = Math.round(index);
      const between = Math.abs(index - nearest) > onEdge;
      low[a] = between ? Math.floor(index) : nearest;
      high[a] = between ? Math.floor(index) + 1 : nearest;
    }
    let moved = false;
    for (let iz = low[2]!; iz <= high[2]!; iz++) {
      for (let iy = low[1]!; iy <= high[1]!; iy++) {
        for (let ix = low[0]!; ix <= high[0]!; ix++) moved ||= isChanged(ix, iy, iz);
      }
    }
    if (!moved) continue;
    overcutMm[v] = closestPoint(uncompensated.mesh, uncompensated.bvh, position).distance;
    if (++measured % ITEMS_PER_PAUSE === 0) yield (v + 1) / overcutMm.length;
  }
  return overcutMm;
}

/**
 * Opens a draft-closed cavity field where a ball of `radiusMm` cannot reach its
 * wall — see this module's doc for the construction and `@errorBound`.
 *
 * Deterministic: same input, same bytes. The input field is never mutated. A
 * sample's value never rises. Samples in the protected zone (module doc) are never
 * changed.
 *
 * @throws {RangeError} for an invalid radius, wall, loop or constant.
 * @throws {ToolCannotEnterError} if the ball fits nowhere above the margin.
 * @throws {ToolReliefTooLargeError} if a wall point needs a relief deeper than
 * the tool's radius.
 * @throws {InconsistentCavityFieldError} if the field is no distance field.
 */
export function applyToolRelief(input: ToolReliefInput): ToolReliefResult {
  return runSteps(toolReliefSteps(input));
}

/** `applyToolRelief` with progress and cancellation; the same bytes. */
export function applyToolReliefCooperatively(input: ToolReliefInput, hooks?: StepHooks): Promise<ToolReliefResult> {
  return runStepsCooperatively(toolReliefSteps(input), hooks);
}

function* toolReliefSteps(input: ToolReliefInput): Steps<ToolReliefResult> {
  validateInput(input);
  const { field, fieldLipschitz, follow, radiusMm } = input;
  const { pitchMm } = field;

  let maxAbsCoordMm = 0;
  for (const corner of [samplePosition(field, 0, 0, 0), samplePosition(field, ...field.dims)]) {
    for (const c of corner) maxAbsCoordMm = Math.max(maxAbsCoordMm, Math.abs(c));
  }
  const errorBoundMm = toolReliefErrorBoundMm({ pitchMm, radiusMm, fieldLipschitz, maxAbsCoordMm });

  const cavity = openCavity(field, follow.outline, follow.cutMm);
  const { ownVertexCount, ownTriangleCount } = follow;
  const wall: CavitySurface = { mesh: follow.wall, bvh: buildBvh(follow.wall), ownVertexCount, ownTriangleCount };
  const [axesFrom, writeFrom, measureFrom] = PHASE_STARTS;
  const centres = yield* within(reachableCentresSteps(cavity, wall, radiusMm, fieldLipschitz), 0, axesFrom);
  const axes = yield* within(reliefAxesSteps(wall, centres, radiusMm, pitchMm), axesFrom, writeFrom);
  const residualCount = axes.length / 6;
  const unchanged = { field, maxOvercutMm: 0, addedVolumeMm3: 0, residualCount, errorBoundMm, uncompensated: wall };
  if (residualCount === 0) return { ...unchanged, marginReliefClipped: false };

  const grown = growField(field, axes, radiusMm + WRITE_MARGIN_PITCHES * pitchMm);
  const columns = marginColumns(grown.field, follow.outline);
  const { touched, clipped } = yield* within(writeReliefsSteps(grown.field, columns, axes, input), writeFrom, measureFrom);
  if (!touched.includes(1)) return { ...unchanged, marginReliefClipped: clipped };
  const takenBack = closeClippedReliefs(field, grown.field, grown.shift, touched);
  const measured = yield* within(measureReliefSteps(field, grown.field, grown.shift, touched, wall), measureFrom, 1);
  return {
    field: grown.field,
    ...measured,
    residualCount,
    marginReliefClipped: clipped || takenBack,
    errorBoundMm,
    uncompensated: wall,
  };
}
