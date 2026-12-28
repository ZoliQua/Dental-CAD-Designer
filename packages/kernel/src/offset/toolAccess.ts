// packages/kernel/src/offset/toolAccess.ts
//
// ADR-028 section 4: can a ball-end tool of radius r reach the finished
// intaglio, and how much material does it leave where it cannot?
//
// ## Independent of the construction
//
// This works from the intaglio's triangles and r only. It must never import
// toolRelief.ts: an error in the compensation would then hide itself here.
//
// ## What is measured
//
// A tool position c is allowed iff it lies in the cavity and no point of the mesh
// is nearer to it than r, so the ball gouges nothing. At a point x of the surface
// the tool then leaves at most |x − c| − r: whatever lies between c and x is no
// deeper than that. The miss at x is the smallest such value the search finds.
//
// c lies in the cavity iff the first surface on the straight line from c to x is
// met from the cavity's side. Without that test a ball outside the crown would
// touch any wall. (A line that leaves the cavity again just before x is accepted:
// it can only do so within the miss, since the ball itself is free. Real scans
// have such folds, a few µm deep.)
//
// A gouge is therefore never traded against material left: a position that
// gouges is no position. In a sharp 90° edge that trade would read 0.29 r for
// material that is 0.41 r deep.
//
// ## Why the result is an upper bound for the whole surface
//
// 1. The clearance of c is checked with an exact closest-point query. So every
//    accepted position is real, and one that is not the best only reads higher.
// 2. For a fixed c, |x − c| is convex in x. Over a triangle it is largest at a
//    corner. One position c therefore bounds the miss of ALL points of a
//    triangle by max |corner − c| − r; nothing is left between the samples.
//
// A triangle whose bound is above the largest one so far is searched, and split
// while that may lower it. The rest is accepted without a search, which cannot
// change the maximum.
//
// ## The search
//
// Minimize |c − x| subject to |c − y| ≥ r for all mesh points y. The contacts y
// are collected one closest-point query at a time. Each constraint is replaced
// by the half-space tangent to its ball as seen from the current c. That
// half-space lies inside the allowed set, so a feasible c stays feasible for the
// known contacts, and the distance falls from step to step. The nearest point of
// the half-spaces' intersection is solved exactly. (Stepping away from the
// nearest contact, one at a time, stalls where three walls meet: it read
// 0.017 mm where 0.005 mm were left.)
//
// ## The shank (`axisParallel`)
//
// The tool enters along the insertion axis from the margin side, so its shank
// lies below the ball. If the ball is free, the shank can only be blocked by a
// surface that faces the occlusal side: a ledge. Any such triangle in the
// measured region sets `shankBlocked`.
//
// ## The way in
//
// A position counts only if the ball can get to it from the opening; else a
// chamber behind a narrow neck would read as millable. toolEntry.ts looks for
// free ways between the positions and out of the cavity. If it does not find one
// for some position, `noEntryAtMm` names the place. That is not a proof that
// there is none, so a caller must treat it as a failure, never as a pass. The
// ways are checked with a ball 1 µm smaller than the tool (`SWEEP_TOLERANCE_MM`),
// so a neck that is narrower than the tool by less than 1 µm in radius passes.
//
// ## The work limit
//
// Where the cavity is about as narrow as the tool, nearly every way is blocked
// and each is searched to the full depth, so the time has no useful bound. The
// server measures meshes it was sent, hence a limit. It counts work (one
// closest-point query or ray of a search, one piece of a sweep), never time:
// client and server then stop at the same step and their reports stay equal.
// A measurement that stopped proves nothing, so the gate fails on it.
//
// ## Scope
//
// Everything further than `marginExclusionMm` from the margin loop is measured,
// the upper part of the skirt too: on a wavy margin the skirt is as tall as the
// margin's drop. The zone itself is not measured (ADR-028 section 3), but it is
// an obstacle for the ball, also on its way in.
//
// The shank of a `tilting` tool is not checked.
//
// @errorBound `errorBoundMm` = (largest bound of a triangle − miss at that
// triangle's centroid) + `TOOL_ACCESS_RESOLUTION_MM`. The first term covers
// every point of the surface that is not a centroid, by (2). The second covers
// Float64 rounding (< 1e-9 mm) and the ledges `shankBlocked` ignores (≤ 1 µm over
// 10 mm of wall). So the true miss never exceeds `maxMissMm + errorBoundMm`.
// The bound does not cover the way in: there a neck narrower than the tool by
// less than 1 µm in radius counts as passable.
import type { Vec3 } from '../bvh/geometry.ts';
import type { Bvh } from '../bvh/types.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import type { ToolApproach } from './toolApproach.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { raycast } from '../bvh/raycast.ts';
import { distanceToClosedPolyline } from './innerSurfaceOffset.ts';
import { runSteps, runStepsCooperatively, type StepHooks, type Steps } from './steps.ts';
import { toolEntry } from './toolEntry.ts';

/** Misses below this are not searched further; part of the error bound, mm. */
export const TOOL_ACCESS_RESOLUTION_MM = 0.001;

/** Closest-point queries per search. */
const MAX_SEARCH_STEPS = 64;
/** The search aims this far beyond r, so it ends at a free position instead of
 * creeping towards one. Costs up to a few times this in the miss, mm. */
const SEARCH_CLEARANCE_MM = 1e-4;
/** The search ends when a step gains less than this, mm. */
const SEARCH_GAIN_MM = 2e-5;
/** Triangles are not split below this fraction of r (6 µm at r = 0.4 mm, where
 * the ball's curvature over the piece is 0.05 µm). */
const SMALLEST_PIECE_FRACTION = 1 / 64;
/** Sine of the slope from which a surface facing the occlusal side is a ledge:
 * it steps out by 1 µm over 10 mm of wall. */
const LEDGE_SINE = 1e-4;
/** The work after which the measurement gives up; see "The work limit". Measured
 * at r = 0.4 mm: real teeth at most 0.7 million (also with 497 000 triangles),
 * dies and wavy margins at most 1.4, chambers behind a neck of about the tool's
 * width at most 3.1. A million takes 5 to 10 s. */
export const TOOL_ACCESS_WORK_LIMIT = 10_000_000;
/** Work between two pauses: some 30 ms. */
const WORK_PER_PAUSE = 4096;
/** Share of the progress the triangles take; the ways in take the rest. */
const MEASURE_SHARE = 0.9;
/** Per triangle, so many pairs of a position without a way in and one with it are
 * tried, the closest first. */
const MAX_ENTRY_TRIES = 32;

/** The parameters describe no tool, axis or margin. */
export class ToolAccessInputError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'ToolAccessInputError';
  }
}

/** Thrown and caught in this file only. */
class WorkLimitReached extends Error {}

export interface ToolAccessParams {
  /** Effective tool radius in the finished crown, mm. */
  readonly radiusMm: number;
  readonly approach: ToolApproach;
  /** Points to the occlusal side; need not be a unit vector. */
  readonly insertionAxis: Vec3;
  readonly marginLoop: readonly Vec3[];
  /** Nothing within this distance of the margin is measured, mm. */
  readonly marginExclusionMm: number;
  /** Default `TOOL_ACCESS_WORK_LIMIT`; see "The work limit". */
  readonly workLimit?: number;
}

export interface ToolAccessMeasurement {
  /** Depth of material the tool leaves at the worst sample, mm. At least
   * `radiusMm` if some place has no position for the tool. */
  readonly maxMissMm: number;
  /** Where that is; null if the miss is 0 everywhere. */
  readonly worstPointMm: Vec3 | null;
  /** Triangles, and pieces of split ones, that were measured. */
  readonly sampleCount: number;
  /** Triangles, and pieces, in the zone around the margin. */
  readonly excludedCount: number;
  /** A place whose tool position could not be shown to be reachable from the
   * opening; null if every one was. The miss counts only if this is null. */
  readonly noEntryAtMm: Vec3 | null;
  /** `axisParallel` only: a ledge stops the shank. */
  readonly shankBlocked: boolean;
  /** The true miss is at most `maxMissMm + errorBoundMm` — see `@errorBound`. */
  readonly errorBoundMm: number;
  /** Units of work done — see "The work limit". */
  readonly workCount: number;
  /** The measurement stopped at the limit. The other values then describe only
   * a part of the surface and prove nothing. */
  readonly workLimitReached: boolean;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3): number => Math.sqrt(dot(a, a));
const distance = (a: Vec3, b: Vec3): number => length(subtract(a, b));
/** Cut across the longest edge, so that slivers get better shaped. */
function halves(a: Vec3, b: Vec3, c: Vec3): [Vec3, Vec3, Vec3][] {
  const [ab, bc, ca] = [distance(a, b), distance(b, c), distance(c, a)];
  if (bc >= ab && bc >= ca) return halvesAt(b, c, a);
  return ca >= ab ? halvesAt(c, a, b) : halvesAt(a, b, c);
}
const midpoint = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5);
/** Cut from the middle of a–b to c. */
const halvesAt = (a: Vec3, b: Vec3, c: Vec3): [Vec3, Vec3, Vec3][] => [[a, midpoint(a, b), c], [midpoint(a, b), b, c]];
/** The zero vector stays zero. */
const normalize = (a: Vec3): Vec3 => scale(a, 1 / (length(a) || 1));

/** The points p with `normal · p ≥ offset`. */
interface HalfSpace {
  readonly normal: Vec3;
  readonly offset: number;
}

/** The point nearest to the origin in the intersection of the half-spaces, or
 * null if that is empty. Exact: the nearest point lies on at most three of the
 * planes, so all sets of one, two and three are tried. */
function nearestToOrigin(halfSpaces: readonly HalfSpace[]): Vec3 | null {
  let best: Vec3 | null = null;
  let bestSquared = Infinity;
  const consider = (p: Vec3): void => {
    const squared = dot(p, p);
    if (squared < bestSquared && halfSpaces.every((h) => dot(h.normal, p) >= h.offset - 1e-9)) {
      best = p;
      bestSquared = squared;
    }
  };
  // A nearest point on fewer planes is nearer than any on more, so each round
  // that finds one ends the search.
  consider([0, 0, 0]);
  if (best) return best;
  for (const h of halfSpaces) consider(scale(h.normal, h.offset));
  if (best) return best;
  const n = halfSpaces.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const [a, b] = [halfSpaces[i]!, halfSpaces[j]!];
      const cosine = dot(a.normal, b.normal);
      const determinant = 1 - cosine * cosine;
      if (determinant < 1e-14) continue; // parallel
      const weightA = (a.offset - cosine * b.offset) / determinant;
      const weightB = (b.offset - cosine * a.offset) / determinant;
      if (weightA >= 0 && weightB >= 0) consider(add(scale(a.normal, weightA), scale(b.normal, weightB)));
    }
  }
  if (best) return best;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const [a, b] = [halfSpaces[i]!, halfSpaces[j]!];
      const ab = cross(a.normal, b.normal);
      for (let k = j + 1; k < n; k++) {
        const c = halfSpaces[k]!;
        const determinant = dot(ab, c.normal);
        if (Math.abs(determinant) < 1e-12) continue;
        const sum = add(
          add(scale(cross(b.normal, c.normal), a.offset), scale(cross(c.normal, a.normal), b.offset)),
          scale(ab, c.offset),
        );
        consider(scale(sum, 1 / determinant));
      }
    }
  }
  return best;
}

interface Candidate {
  readonly centre: Vec3;
  /** What `missFrom` gave for it. */
  readonly miss: number;
}

/** Looks for the allowed position nearest to `x` — see the module doc. Stops
 * early once the miss is at most `goodEnough`. Null if it finds none.
 * `missFrom` gives Infinity for a position outside the cavity. `contacts` are
 * the mesh points known to matter; x itself, if it lies on the surface. */
function searchPosition(
  mesh: IndexedMesh,
  bvh: Bvh,
  radius: number,
  x: Vec3,
  start: Vec3,
  missFrom: (centre: Vec3) => number,
  goodEnough: number,
  spend: () => void,
  contacts: Vec3[] = [x],
): Candidate | null {
  let centre = start;
  let best: Candidate | null = null;
  for (let step = 0; step < MAX_SEARCH_STEPS; step++) {
    spend();
    const nearest = closestPoint(mesh, bvh, centre);
    if (nearest.distance >= radius) {
      const miss = missFrom(centre);
      const gain = (best?.miss ?? Infinity) - miss;
      if (gain > 0) best = { centre, miss };
      if (miss <= goodEnough || !(gain >= SEARCH_GAIN_MM)) break;
    }
    if (nearest.distance < radius + 2 * SEARCH_CLEARANCE_MM) contacts.push(nearest.point);
    // In coordinates relative to x.
    const halfSpaces: HalfSpace[] = [];
    for (const contact of contacts) {
      const away = subtract(centre, contact);
      if (!(length(away) > 1e-9)) return best; // no direction to leave in
      const normal = normalize(away);
      halfSpaces.push({ normal, offset: radius + SEARCH_CLEARANCE_MM + dot(normal, subtract(contact, x)) });
    }
    const offset = nearestToOrigin(halfSpaces);
    if (!offset) break;
    centre = add(x, offset);
  }
  return best;
}

/** The mesh as the measurement needs it: normals point into the cavity. */
interface Cavity {
  readonly triangleCount: number;
  readonly corners: (triangle: number) => readonly [Vec3, Vec3, Vec3];
  readonly normals: readonly Vec3[];
  /** Mean of the normals around the triangle, by area. */
  readonly smoothNormal: (triangle: number) => Vec3;
  /** Triangles that share a vertex with it, itself included. */
  readonly around: (triangle: number) => number[];
}

function describeCavity(mesh: IndexedMesh, axis: Vec3): Cavity {
  const { positions, indices } = mesh;
  const triangleCount = indices.length / 3;
  const vertexCount = positions.length / 3;
  const vertex = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  const cornerIndices = (t: number): [number, number, number] => [indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!];
  const corners = (t: number): [Vec3, Vec3, Vec3] => {
    const [a, b, c] = cornerIndices(t);
    return [vertex(a), vertex(b), vertex(c)];
  };

  const areaVectors: Vec3[] = [];
  let total: Vec3 = [0, 0, 0];
  for (let t = 0; t < triangleCount; t++) {
    const [a, b, c] = corners(t);
    areaVectors.push(cross(subtract(b, a), subtract(c, a)));
    total = add(total, areaVectors[t]!);
  }
  // The sum depends on the boundary only. The cavity is a cup that opens away
  // from the axis, so its normals point into the cavity iff the sum does.
  const sign = dot(total, axis) > 0 ? -1 : 1;

  const trianglesAt: number[][] = Array.from({ length: vertexCount }, () => []);
  const vertexNormals: Vec3[] = Array.from({ length: vertexCount }, () => [0, 0, 0]);
  for (let t = 0; t < triangleCount; t++) {
    areaVectors[t] = scale(areaVectors[t]!, sign);
    for (const v of cornerIndices(t)) {
      trianglesAt[v]!.push(t);
      vertexNormals[v] = add(vertexNormals[v]!, areaVectors[t]!);
    }
  }

  return {
    triangleCount,
    corners,
    normals: areaVectors.map(normalize),
    smoothNormal: (t) => {
      const [a, b, c] = cornerIndices(t);
      return normalize(add(add(vertexNormals[a]!, vertexNormals[b]!), vertexNormals[c]!));
    },
    around: (t) => cornerIndices(t).flatMap((v) => trianglesAt[v]!),
  };
}

/** `distanceToClosedPolyline(p, loop) < limit`, without the loop where the
 * height along the axis already decides it. */
function marginZoneTest(loop: readonly Vec3[], axis: Vec3): (p: Vec3, limit: number) => boolean {
  let low = Infinity;
  let high = -Infinity;
  for (const p of loop) {
    low = Math.min(low, dot(p, axis));
    high = Math.max(high, dot(p, axis));
  }
  return (p, limit) => {
    const height = dot(p, axis);
    if (height - high >= limit || low - height >= limit) return false;
    return distanceToClosedPolyline(p, loop) < limit;
  };
}

function validateParams({ radiusMm, insertionAxis, marginLoop, marginExclusionMm }: ToolAccessParams): void {
  if (!(Number.isFinite(radiusMm) && radiusMm > 0)) {
    throw new ToolAccessInputError(`measureToolAccess: radiusMm must be finite and > 0, got ${radiusMm}`);
  }
  if (!(Number.isFinite(marginExclusionMm) && marginExclusionMm >= 0)) {
    throw new ToolAccessInputError(`measureToolAccess: marginExclusionMm must be finite and >= 0, got ${marginExclusionMm}`);
  }
  const axisLength = length(insertionAxis);
  if (!(Number.isFinite(axisLength) && axisLength > 0)) {
    throw new ToolAccessInputError('measureToolAccess: insertionAxis must be a finite, non-zero vector');
  }
  if (marginLoop.length < 3) {
    throw new ToolAccessInputError(`measureToolAccess: marginLoop must have >= 3 points, got ${marginLoop.length}`);
  }
}

function* accessSteps(inner: IndexedMesh, params: ToolAccessParams): Steps<ToolAccessMeasurement> {
  validateParams(params);
  const { radiusMm: radius, approach, marginLoop, marginExclusionMm, workLimit = TOOL_ACCESS_WORK_LIMIT } = params;
  const axis = normalize(params.insertionAxis);
  const cavity = describeCavity(inner, axis);
  const nearMargin = marginZoneTest(marginLoop, axis);
  const bvh = buildBvh(inner);

  let maxMissMm = 0;
  let worstPointMm: Vec3 | null = null;
  /** Largest bound of a triangle or piece so far. */
  let largestBound = 0;
  let sampleCount = 0;
  let excludedCount = 0;
  let shankBlocked = false;
  /** Some place has no tool position. The gate fails, so searching stops. */
  let unreachable = false;
  let workCount = 0;
  const spend = (): void => {
    if (workCount >= workLimit) throw new WorkLimitReached();
    workCount++;
  };
  let pausedAt = 0;
  const pauseIsDue = (): boolean => {
    if (workCount - pausedAt < WORK_PER_PAUSE) return false;
    pausedAt = workCount;
    return true;
  };
  const freeNear = (p: Vec3): Vec3 | null => searchPosition(inner, bvh, radius, p, p, () => 0, 0, spend, [])?.centre ?? null;
  const entry = toolEntry(inner, bvh, radius, axis, freeNear, spend);
  /** Per triangle, the numbers of the positions that serve it. */
  const positionsOf: number[][] = Array.from({ length: cavity.triangleCount }, () => []);

  /** Only a piece with a new largest bound counts: the others were accepted
   * without a search, so their miss may read higher than it is. */
  const record = (miss: number, bound: number, x: Vec3): void => {
    if (!(bound > largestBound || unreachable)) return;
    largestBound = bound;
    maxMissMm = miss;
    worstPointMm = x;
  };

  let doneCount = 0; // triangles
  /** Pauses between the pieces of a triangle. */
  function* measureTriangle(triangle: number): Steps<void> {
    const normal = cavity.normals[triangle]!;
    const smooth = cavity.smoothNormal(triangle);
    const isLedge = approach === 'axisParallel' && dot(normal, axis) > LEDGE_SINE;
    const known = [...new Set(cavity.around(triangle).flatMap((t) => positionsOf[t]!.slice(0, 1)))];

    // Pieces still to do, the next one last.
    const pieces: (readonly [Vec3, Vec3, Vec3])[] = [cavity.corners(triangle)];
    for (let piece = pieces.pop(); piece !== undefined; piece = pieces.pop()) {
      if (pauseIsDue()) yield (MEASURE_SHARE * doneCount) / cavity.triangleCount;
      const [a, b, c] = piece;
      const x = scale(add(add(a, b), c), 1 / 3);
      const size = Math.max(distance(a, x), distance(b, x), distance(c, x));
      // Only a piece that lies in the zone as a whole is left out.
      if (nearMargin(x, marginExclusionMm - size)) {
        excludedCount++;
        continue;
      }
      const goodEnough = Math.max(largestBound, TOOL_ACCESS_RESOLUTION_MM);

      const boundFrom = (centre: Vec3): number =>
        Math.max(distance(a, centre), distance(b, centre), distance(c, centre)) - radius;
      /** Infinity if the position is outside the cavity: seen from there, the
       * first surface on the way to x shows its other side. */
      const missFrom = (centre: Vec3): number => {
        spend();
        const hit = raycast(inner, bvh, centre, subtract(x, centre));
        const inside = hit !== null && dot(subtract(centre, x), cavity.normals[hit.triangleIndex]!) > 0;
        return inside ? boundFrom(centre) : Infinity;
      };

      let best: Candidate | null = null;
      /** Its number, if it is not a new position. */
      let bestKnown: number | null = null;
      const settled = (): boolean => best !== null && best.miss <= goodEnough;
      // A neighbour's position is known to be allowed and inside the cavity.
      for (const position of known) {
        const centre = entry.centreOf(position);
        const miss = boundFrom(centre);
        if (miss < (best?.miss ?? Infinity)) [best, bestKnown] = [{ centre, miss }, position];
      }
      if (!settled() && !unreachable) {
        const starts = [smooth, normal].map((n) => add(x, scale(n, radius + SEARCH_CLEARANCE_MM)));
        if (best) starts.unshift((best as Candidate).centre);
        for (const start of starts) {
          const candidate = searchPosition(inner, bvh, radius, x, start, missFrom, goodEnough, spend);
          if (candidate && candidate.miss < ((best as Candidate | null)?.miss ?? Infinity)) [best, bestKnown] = [candidate, null];
          if (settled()) break;
        }
      }
      const found = best as Candidate | null;
      if (found) {
        const position = bestKnown ?? entry.add(found.centre);
        if (bestKnown === null) {
          // Nearest first: that way is the likeliest to be free.
          const byDistance = known
            .map((k) => ({ k, away: distance(entry.centreOf(k), found.centre) }))
            .sort((p, q) => p.away - q.away);
          for (const { k } of byDistance) entry.connect(position, k, false);
          known.push(position);
        }
        if (!positionsOf[triangle]!.includes(position)) positionsOf[triangle]!.push(position);
      }
      // A piece on the zone's border counts as a ledge only if it must.
      const splitForZone = isLedge && nearMargin(x, marginExclusionMm + size);
      if (((!settled() && !unreachable) || splitForZone) && size > radius * SMALLEST_PIECE_FRACTION) {
        pieces.push(...halves(a, b, c).reverse());
        continue;
      }
      sampleCount++;
      if (isLedge) shankBlocked = true;
      if (unreachable) continue;
      if (found) {
        record(distance(x, found.centre) - radius, found.miss, x);
      } else {
        unreachable = true;
        record(radius, Math.max(radius, largestBound), x);
      }
    }
  }

  let noEntryAtMm: Vec3 | null = null;
  let workLimitReached = false;
  try {
    const queued = new Uint8Array(cavity.triangleCount);
    for (let seed = 0; seed < cavity.triangleCount; seed++) {
      if (queued[seed]) continue;
      queued[seed] = 1;
      const queue = [seed];
      for (let next = 0; next < queue.length; next++) {
        const triangle = queue[next]!;
        yield* measureTriangle(triangle);
        doneCount++;
        if (positionsOf[triangle]!.length === 0) continue; // nothing to hand on
        for (const t of cavity.around(triangle)) {
          if (queued[t]) continue;
          queued[t] = 1;
          queue.push(t);
        }
      }
    }

    const leaving = entry.leave();
    while (!leaving.next().done) if (pauseIsDue()) yield MEASURE_SHARE;
    // A position found before its neighbours' may be entered through them.
    const waiting = (t: number): number[] => positionsOf[t]!.filter((position) => !entry.isEntered(position));
    let open = positionsOf.flatMap((_, t) => (waiting(t).length > 0 ? [t] : []));
    for (let before = Infinity; open.length > 0 && open.length < before; ) {
      before = open.length;
      for (const t of open) {
        const entered = [...new Set(cavity.around(t).flatMap((n) => positionsOf[n]!))].filter(entry.isEntered);
        const pairs = waiting(t).flatMap((position) =>
          entered.map((other) => ({ position, other, away: distance(entry.centreOf(position), entry.centreOf(other)) })),
        );
        pairs.sort((p, q) => p.away - q.away);
        for (const { position, other } of pairs.slice(0, MAX_ENTRY_TRIES)) {
          entry.connect(other, position, true);
          if (pauseIsDue()) yield MEASURE_SHARE;
        }
      }
      open = open.filter((t) => waiting(t).length > 0);
    }
    const [noEntry] = open;
    if (noEntry !== undefined) noEntryAtMm = scale(cavity.corners(noEntry).reduce(add), 1 / 3);
  } catch (error) {
    if (!(error instanceof WorkLimitReached)) throw error;
    workLimitReached = true;
  }

  return {
    maxMissMm,
    worstPointMm,
    sampleCount,
    excludedCount,
    noEntryAtMm,
    shankBlocked,
    errorBoundMm: largestBound - maxMissMm + TOOL_ACCESS_RESOLUTION_MM,
    workCount,
    workLimitReached,
  };
}

/**
 * Measures the largest depth of material a ball-end tool leaves on a finished
 * intaglio — see the module doc. Deterministic: triangles are visited in a fixed
 * order, spreading from the lowest index, and a neighbour's tool position is
 * tried before a new search.
 *
 * With no triangle outside the excluded zone, `sampleCount` is 0 and the other
 * values mean nothing; the caller must not read that as a pass. The same holds
 * for `workLimitReached`.
 *
 * @errorBound see the module doc; returned as `errorBoundMm`.
 *
 * @throws {ToolAccessInputError} for an invalid radius, exclusion, axis or margin loop.
 */
export function measureToolAccess(inner: IndexedMesh, params: ToolAccessParams): ToolAccessMeasurement {
  return runSteps(accessSteps(inner, params));
}

/** `measureToolAccess` with progress and cancellation; the same result, to the
 * last bit. */
export function measureToolAccessCooperatively(
  inner: IndexedMesh,
  params: ToolAccessParams,
  hooks?: StepHooks,
): Promise<ToolAccessMeasurement> {
  return runStepsCooperatively(accessSteps(inner, params), hooks);
}
