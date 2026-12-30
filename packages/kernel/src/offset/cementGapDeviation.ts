// packages/kernel/src/offset/cementGapDeviation.ts
//
// ADR-029, the cementGap gate: how far does the finished intaglio lie from the
// surface that was asked for?
//
// ## What is measured
//
// With d the insertion axis, the value at a point x of the intaglio is
//
//     v(x) = min over u >= 0 of  F(x + u d),   F = signed distance to the die - gap
//
// The gap is the two-zone gap intended at the nearest point of the die. v is 0 on
// the target: the cement-gap surface, draft-closed along the axis. Space over an
// undercut, which a crown must leave open to seat, therefore reads 0. Positive is
// too wide, negative too tight. (Outside the marginal and blend zones the gap is
// constant, and v is then a distance. Elsewhere it differs from one by the slope
// of the gap, 15 % at the usual gaps.)
//
// ## Independent of the construction
//
// Everything here follows from the die, the gaps, the axis and the margin. This
// file must never import innerSurfaceSolid.ts, marginCut.ts or toolRelief.ts, nor
// anything that does: an error there would then hide itself here. What it shares
// with them is the definition of the gap (`twoZoneGapField`) and the exact
// signed distance.
//
// ## The samples
//
// Triangles that reach farther than `MAX_REACH_MM` from their centroid are cut in
// halves first. Space is divided into cubes of `CELL_MM`, and in each the first
// centroid is a sample; the others would cost time and tell little. Everything
// whose centroid is nearer to the margin loop than `marginExclusionMm` is left out.
// So every point of a measured triangle lies within `sampleSpacingMm` of a sample,
// which is at most 0.1 mm.
//
// THIS PROVES NOTHING ABOUT THE POINTS IN BETWEEN. The values there were not
// computed, and the two ends are those of the samples. A bump or a pit between
// the samples is not seen, nor one in a triangle that the margin zone took in by
// its centroid.
//
// ## The minimum along the axis
//
// The signed distance s changes by at most the length moved, so at a distance w
// from a computed point y the value of F is at least s(y) - w - (largest gap that
// can apply there). The nearest die points of two places w apart are at most
// 2 |s| + 2 w apart, which limits the gap's change. The interval above x is halved
// until the bound shows that the rest cannot matter. It cannot matter
//
//  * if it is not lower than the least value found, or
//  * if that value already lies between the two ends found so far, and the rest is
//    not below the lower one.
//
// Near the blend between the two gaps that bound is loose, by up to about 2 L |s|,
// L being the blend's slope (0.15 at the usual gaps). F(y) - (1 + L) w is used
// where it is higher. It holds if the nearest die point moves no farther than w.
//
// @errorBound For each of the two ends over the samples, the larger of
// `CEMENT_GAP_RESOLUTION_MM` and (1 + L) `SHORTEST_HALF_MM`: 1.15 µm at the usual
// gaps. They read at most that much too high. Never too low, but for Float64
// rounding. One step is not proven: the second bound. Where the nearest die point
// jumps near the blend, an end can read higher than that, by at most the
// difference between the two gaps.
//
// ## The work limit
//
// One unit is one signed-distance query, or one triangle or piece of one. Work is
// counted and not time, so that client and server stop at the same place and their
// reports stay equal. A measurement that stopped proves nothing, so the gate fails
// on it. Getting that far would take some 5 to 12 minutes of CPU.
//
// The die must be a closed solid: the sign comes from its winding.
import type { Vec3 } from '../bvh/geometry.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import { blendZoneLipschitz, distanceToClosedPolyline, twoZoneGapField, type InnerSurfaceGapParams } from './innerSurfaceOffset.ts';
import { runStepsCooperatively, type StepHooks, type Steps } from './steps.ts';

/** The rest of a column that could lower an end by no more than this is not looked
 * at, mm; see `@errorBound`. */
export const CEMENT_GAP_RESOLUTION_MM = 0.001;
/** Triangles that reach farther from their centroid are cut, mm. */
const MAX_REACH_MM = 0.03;
/** Edge of the cubes that hold one sample each, mm. With the reach: 0.1 mm. */
const CELL_MM = 0.04;
/** Pieces of a column whose half is no longer than this are not halved, mm. */
const SHORTEST_HALF_MM = 0.001;
/** See "The work limit". The crowns measured so far need 0.7 to 9 million;
 * tall upright walls need the most. */
export const CEMENT_GAP_WORK_LIMIT = 50_000_000;
/** Work between two pauses, about 0.5 s of CPU on the teeth measured and 1 s on a
 * die with a groove. A cancel waits that long. Not less: at each pause the worker
 * asks the page whether to go on. At 4096 units, 1340 pauses, a QC run in the
 * browser had not ended after 240 s; at this value it took 58 s. */
const WORK_PER_PAUSE = 65_536;

/** The parameters describe no gap, axis or margin. */
export class CementGapInputError extends RangeError {
  constructor(message: string) {
    super(`measureCementGapDeviation: ${message}`);
    this.name = 'CementGapInputError';
  }
}

export interface CementGapDeviationParams extends InnerSurfaceGapParams {
  /** Points to the occlusal side; need not be a unit vector. */
  readonly insertionAxis: Vec3;
  readonly marginLoop: readonly Vec3[];
  /** Nothing within this distance of the margin is measured, mm. */
  readonly marginExclusionMm: number;
  /** Default `CEMENT_GAP_WORK_LIMIT`; see "The work limit". */
  readonly workLimit?: number;
}

export interface CementGapDeviation {
  /** The tightest sample, mm; negative = nearer to the die than intended. NaN
   * without a sample. */
  readonly minMm: number;
  /** The widest sample, mm; positive = farther than intended. NaN without one. */
  readonly maxMm: number;
  readonly tightestAtMm: Vec3 | null;
  readonly widestAtMm: Vec3 | null;
  readonly sampleCount: number;
  /** No point of a measured triangle is farther from a sample, mm. */
  readonly sampleSpacingMm: number;
  /** Units of work done. */
  readonly workCount: number;
  /** The measurement stopped at the limit. The other values then describe only a
   * part of the surface and prove nothing. */
  readonly workLimitReached: boolean;
}

/** Thrown and caught in this file only. */
class WorkLimitReached extends Error {}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (p: Vec3, axis: Vec3, u: number): Vec3 => [p[0] + u * axis[0], p[1] + u * axis[1], p[2] + u * axis[2]];
const midpoint = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const distance = (a: Vec3, b: Vec3): number => {
  const [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  return Math.sqrt(x * x + y * y + z * z);
};

type Triangle = readonly [Vec3, Vec3, Vec3];

/** Cut across the longest edge. */
function halves([a, b, c]: Triangle): [Triangle, Triangle] {
  const [ab, bc, ca] = [distance(a, b), distance(b, c), distance(c, a)];
  if (ab >= bc && ab >= ca) return [[a, midpoint(a, b), c], [midpoint(a, b), b, c]];
  if (bc >= ca) return [[b, midpoint(b, c), a], [midpoint(b, c), c, a]];
  return [[c, midpoint(c, a), b], [midpoint(c, a), a, b]];
}

function validate(p: CementGapDeviationParams): void {
  const refuseUnless = (ok: boolean, what: string): void => {
    if (!ok) throw new CementGapInputError(what);
  };
  for (const name of ['marginalGapMm', 'cementGapMm', 'marginExclusionMm'] as const) {
    refuseUnless(Number.isFinite(p[name]) && p[name] >= 0, `${name} must be finite and >= 0, got ${p[name]}`);
  }
  for (const name of ['spacerStartMm', 'blendWidthMm'] as const) {
    refuseUnless(Number.isFinite(p[name]) && p[name] > 0, `${name} must be finite and > 0, got ${p[name]}`);
  }
  const axisSquared = dot(p.insertionAxis, p.insertionAxis);
  refuseUnless(Number.isFinite(axisSquared) && axisSquared > 0, 'insertionAxis must be a finite, non-zero vector');
  refuseUnless(p.marginLoop.length >= 3, `marginLoop must have >= 3 points, got ${p.marginLoop.length}`);
  refuseUnless(p.workLimit === undefined || p.workLimit > 0, `workLimit must be > 0, got ${p.workLimit}`);
}

/** What is known at one point of a column. */
interface Probe {
  readonly signedDistanceMm: number;
  /** The nearest die point's distance from the margin; Infinity if it is
   * certainly above the blend, where the gap is constant. */
  readonly footHeightMm: number;
}

/** A piece of a column: its middle and half its length, and a lower bound of F. */
interface Piece {
  readonly atMm: number;
  readonly halfMm: number;
  readonly atLeastMm: number;
}

function* deviationSteps(inner: IndexedMesh, die: IndexedMesh, params: CementGapDeviationParams): Steps<CementGapDeviation> {
  validate(params);
  const { marginLoop, marginExclusionMm, workLimit = CEMENT_GAP_WORK_LIMIT } = params;
  const { marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm } = params;
  const gaps: InnerSurfaceGapParams = { marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm };
  const largestGapMm = Math.max(marginalGapMm, cementGapMm);
  const axisLength = Math.sqrt(dot(params.insertionAxis, params.insertionAxis));
  const axis = along([0, 0, 0], params.insertionAxis, 1 / axisLength);
  const slope = blendZoneLipschitz(gaps);
  const bvh = buildBvh(die);
  const pseudonormals = computePseudonormals(die);

  let dieTop = -Infinity;
  for (let i = 0; i < die.positions.length; i += 3) {
    dieTop = Math.max(dieTop, dot([die.positions[i]!, die.positions[i + 1]!, die.positions[i + 2]!], axis));
  }
  const loopHeights = marginLoop.map((p) => dot(p, axis));
  const [loopBottom, loopTop] = loopHeights.reduce(([low, high], h) => [Math.min(low, h), Math.max(high, h)], [Infinity, -Infinity]);

  let workCount = 0;
  const spend = (): void => {
    if (workCount >= workLimit) throw new WorkLimitReached();
    workCount++;
  };
  const probe = (p: Vec3): Probe => {
    spend();
    const { signedDistance, point } = signedClosestPoint(die, bvh, pseudonormals, p);
    const aboveBlend = dot(point, axis) - loopTop >= spacerStartMm + blendWidthMm / 2;
    return { signedDistanceMm: signedDistance, footHeightMm: aboveBlend ? Infinity : distanceToClosedPolyline(point, marginLoop) };
  };
  const valueOf = ({ signedDistanceMm, footHeightMm }: Probe): number => signedDistanceMm - twoZoneGapField(footHeightMm, gaps);
  /** F is at least this within `reachMm` of the probed point: "The minimum along
   * the axis". */
  const leastWithin = ({ signedDistanceMm, footHeightMm }: Probe, reachMm: number): number => {
    const shift = 2 * (Math.abs(signedDistanceMm) + reachMm);
    // The gap is monotone in the height, so its largest value is at an end. Of a
    // height above the blend only that is known: nearby, any gap may apply.
    const gap =
      footHeightMm === Infinity
        ? largestGapMm
        : Math.max(twoZoneGapField(footHeightMm - shift, gaps), twoZoneGapField(footHeightMm + shift, gaps));
    const proven = signedDistanceMm - reachMm - gap;
    return Math.max(proven, valueOf({ signedDistanceMm, footHeightMm }) - (1 + slope) * reachMm);
  };

  let minMm = Infinity;
  let maxMm = -Infinity;
  let tightestAtMm: Vec3 | null = null;
  let widestAtMm: Vec3 | null = null;

  /** v(x) where it moves one of the two ends; else some value between them. */
  const deviationAt = (x: Vec3): number => {
    let least = valueOf(probe(x));
    /** Nothing at or above this matters. */
    const enough = (): number => (least >= minMm && least <= maxMm ? minMm : least) - CEMENT_GAP_RESOLUTION_MM;
    // Higher than this above the die, F is above its value at x.
    const lengthMm = dieTop - dot(x, axis) + largestGapMm + least;
    if (!(lengthMm > 0)) return least;
    const pieces: Piece[] = [];
    const look = (atMm: number, halfMm: number): Piece => {
      const probed = probe(along(x, axis, atMm));
      least = Math.min(least, valueOf(probed));
      return { atMm, halfMm, atLeastMm: leastWithin(probed, halfMm) };
    };
    pieces.push(look(lengthMm / 2, lengthMm / 2));
    for (let piece = pieces.pop(); piece !== undefined; piece = pieces.pop()) {
      if (piece.atLeastMm >= enough() || piece.halfMm <= SHORTEST_HALF_MM) continue;
      const halfMm = piece.halfMm / 2;
      const lower = look(piece.atMm - halfMm, halfMm);
      const upper = look(piece.atMm + halfMm, halfMm);
      // The more promising half next.
      if (lower.atLeastMm <= upper.atLeastMm) pieces.push(upper, lower);
      else pieces.push(lower, upper);
    }
    return least;
  };

  const inMarginZone = (p: Vec3): boolean => {
    const height = dot(p, axis);
    if (height - loopTop >= marginExclusionMm || loopBottom - height >= marginExclusionMm) return false;
    return distanceToClosedPolyline(p, marginLoop) < marginExclusionMm;
  };
  const vertex = (i: number): Vec3 => [inner.positions[i * 3]!, inner.positions[i * 3 + 1]!, inner.positions[i * 3 + 2]!];

  const triangleCount = inner.indices.length / 3;
  let sampleCount = 0;
  let sampleSpacingMm = 0;
  let workLimitReached = false;
  let pausedAt = 0;
  /** The sample of every cell that has one. */
  const samples = new Map<string, Vec3>();
  try {
    for (let t = 0; t < triangleCount; t++) {
      const [i, j, k] = [inner.indices[t * 3]!, inner.indices[t * 3 + 1]!, inner.indices[t * 3 + 2]!];
      // Pieces still to do, the next one last.
      const triangles: Triangle[] = [[vertex(i), vertex(j), vertex(k)]];
      for (let triangle = triangles.pop(); triangle !== undefined; triangle = triangles.pop()) {
        const [a, b, c] = triangle;
        const x: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        const reachMm = Math.max(distance(a, x), distance(b, x), distance(c, x));
        spend();
        if (workCount - pausedAt >= WORK_PER_PAUSE) {
          pausedAt = workCount;
          yield t / triangleCount;
        }
        if (reachMm > MAX_REACH_MM) {
          triangles.push(...halves(triangle).reverse());
          continue;
        }
        if (inMarginZone(x)) continue;
        const cell = x.map((c) => Math.floor(c / CELL_MM)).join();
        const sample = samples.get(cell);
        sampleSpacingMm = Math.max(sampleSpacingMm, reachMm + (sample ? distance(sample, x) : 0));
        if (sample) continue;
        const value = deviationAt(x);
        samples.set(cell, x);
        sampleCount++;
        if (value < minMm) [minMm, tightestAtMm] = [value, x];
        if (value > maxMm) [maxMm, widestAtMm] = [value, x];
      }
    }
  } catch (error) {
    if (!(error instanceof WorkLimitReached)) throw error;
    workLimitReached = true;
  }

  return {
    minMm: sampleCount > 0 ? minMm : NaN,
    maxMm: sampleCount > 0 ? maxMm : NaN,
    tightestAtMm,
    widestAtMm,
    sampleCount,
    sampleSpacingMm,
    workCount,
    workLimitReached,
  };
}

/**
 * Measures how far the intaglio `inner` lies from the draft-closed cement-gap
 * surface around the closed solid `die`: see the module doc, which also says what
 * the samples do not prove. Deterministic: triangles are visited in index order,
 * and of equal values the first counts. The hooks change no value.
 *
 * With `sampleCount` 0, or with `workLimitReached`, nothing is proven and the
 * caller must not read the result as a pass.
 *
 * @errorBound see the module doc.
 *
 * @throws {CementGapInputError} for invalid gaps, exclusion, axis or margin loop.
 * @throws {NonWatertightMeshError} if `die` is open.
 */
export async function measureCementGapDeviation(
  inner: IndexedMesh,
  die: IndexedMesh,
  params: CementGapDeviationParams,
  hooks?: StepHooks,
): Promise<CementGapDeviation> {
  return runStepsCooperatively(deviationSteps(inner, die, params), hooks);
}
