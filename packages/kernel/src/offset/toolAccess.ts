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
// ## Limits
//
// - That the ball can travel to c from the opening is proven for `axisParallel`
//   (no ledge). For `tilting` it is not checked: a chamber behind a neck
//   narrower than the tool would read as reachable. The compensation cannot
//   build one (it moves a ball from a reachable place by less than r).
// - The skirt and the zone around the margin are not measured (ADR-028 section
//   3), but they are obstacles for the ball.
//
// @errorBound `errorBoundMm` = (largest bound of a triangle − miss at that
// triangle's centroid) + `TOOL_ACCESS_RESOLUTION_MM`. The first term covers
// every point of the surface that is not a centroid, by (2). The second covers
// Float64 rounding (< 1e-9 mm) and the ledges `shankBlocked` ignores (≤ 1 µm over
// 10 mm of wall). So the true miss never exceeds `maxMissMm + errorBoundMm`.
import type { Vec3 } from '../bvh/geometry.ts';
import type { Bvh } from '../bvh/types.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import type { ToolApproach } from './toolApproach.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import { raycast } from '../bvh/raycast.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { distanceToClosedPolyline } from './innerSurfaceOffset.ts';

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
/** A boundary vertex this close to the margin loop lies on it, mm. */
const ON_MARGIN_MM = 1e-6;

export interface ToolAccessParams {
  /** Effective tool radius in the finished crown, mm. */
  readonly radiusMm: number;
  readonly approach: ToolApproach;
  /** Points to the occlusal side; need not be a unit vector. */
  readonly insertionAxis: Vec3;
  readonly marginLoop: readonly Vec3[];
  /** Nothing within this distance of the margin is measured, mm. */
  readonly marginExclusionMm: number;
}

export interface ToolAccessMeasurement {
  /** Depth of material the tool leaves at the worst sample, mm. At least
   * `radiusMm` if some place has no position for the tool. */
  readonly maxMissMm: number;
  /** Where that is; null if the miss is 0 everywhere. */
  readonly worstPointMm: Vec3 | null;
  /** Triangles, and pieces of split ones, that were measured. */
  readonly sampleCount: number;
  /** Triangles, and pieces, in the skirt or the zone around the margin. */
  readonly excludedCount: number;
  /** `axisParallel` only: a ledge stops the shank. */
  readonly shankBlocked: boolean;
  /** The true miss is at most `maxMissMm + errorBoundMm` — see `@errorBound`. */
  readonly errorBoundMm: number;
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
const midpoint = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5);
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

interface ToolPosition {
  readonly centre: Vec3;
  /** What `missFrom` gave for it. */
  readonly miss: number;
}

/** Looks for the allowed position nearest to `x` — see the module doc. Stops
 * early once the miss is at most `goodEnough`. Null if it finds none.
 * `missFrom` gives Infinity for a position outside the cavity. */
function searchPosition(
  mesh: IndexedMesh,
  bvh: Bvh,
  radius: number,
  x: Vec3,
  start: Vec3,
  missFrom: (centre: Vec3) => number,
  goodEnough: number,
): ToolPosition | null {
  const contacts: Vec3[] = [x];
  let centre = start;
  let best: ToolPosition | null = null;
  for (let step = 0; step < MAX_SEARCH_STEPS; step++) {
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
  /** It touches the margin: only skirt triangles do. */
  readonly isSkirt: (triangle: number) => boolean;
}

function describeCavity(mesh: IndexedMesh, axis: Vec3, marginLoop: readonly Vec3[]): Cavity {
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

  const onMargin = new Uint8Array(vertexCount);
  const topology = buildHalfedge(mesh);
  for (let h = 0; h < topology.halfedgeCount; h++) {
    if (topology.twin[h]! !== -1) continue;
    const v = topology.vertex[h]!; // each boundary vertex starts one boundary halfedge
    if (distanceToClosedPolyline(vertex(v), marginLoop) <= ON_MARGIN_MM) onMargin[v] = 1;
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
    isSkirt: (t) => cornerIndices(t).some((v) => onMargin[v] === 1),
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
    throw new RangeError(`measureToolAccess: radiusMm must be finite and > 0, got ${radiusMm}`);
  }
  if (!(Number.isFinite(marginExclusionMm) && marginExclusionMm >= 0)) {
    throw new RangeError(`measureToolAccess: marginExclusionMm must be finite and >= 0, got ${marginExclusionMm}`);
  }
  const axisLength = length(insertionAxis);
  if (!(Number.isFinite(axisLength) && axisLength > 0)) {
    throw new RangeError('measureToolAccess: insertionAxis must be a finite, non-zero vector');
  }
  if (marginLoop.length < 3) {
    throw new RangeError(`measureToolAccess: marginLoop must have >= 3 points, got ${marginLoop.length}`);
  }
}

/**
 * Measures the largest depth of material a ball-end tool leaves on a finished
 * intaglio — see the module doc. Deterministic: triangles are visited in a fixed
 * order, spreading from the lowest index, and a neighbour's tool position is
 * tried before a new search.
 *
 * With no triangle outside the excluded zone, `sampleCount` is 0 and the other
 * values mean nothing; the caller must not read that as a pass.
 *
 * @errorBound see the module doc; returned as `errorBoundMm`.
 */
export function measureToolAccess(inner: IndexedMesh, params: ToolAccessParams): ToolAccessMeasurement {
  validateParams(params);
  const { radiusMm: radius, approach, marginLoop, marginExclusionMm } = params;
  const axis = normalize(params.insertionAxis);
  const cavity = describeCavity(inner, axis, marginLoop);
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
  const positionOf: (Vec3 | undefined)[] = new Array<Vec3 | undefined>(cavity.triangleCount);

  /** Only a piece with a new largest bound counts: the others were accepted
   * without a search, so their miss may read higher than it is. */
  const record = (miss: number, bound: number, x: Vec3): void => {
    if (!(bound > largestBound || unreachable)) return;
    largestBound = bound;
    maxMissMm = miss;
    worstPointMm = x;
  };

  const measureTriangle = (triangle: number): void => {
    const normal = cavity.normals[triangle]!;
    const smooth = cavity.smoothNormal(triangle);
    const known = [...new Set(cavity.around(triangle).flatMap((t) => (positionOf[t] ? [positionOf[t]] : [])))];

    const measurePiece = (a: Vec3, b: Vec3, c: Vec3): void => {
      const x = scale(add(add(a, b), c), 1 / 3);
      const size = Math.max(distance(a, x), distance(b, x), distance(c, x));
      // Only a piece that lies in the zone as a whole is left out.
      if (nearMargin(x, marginExclusionMm - size)) {
        excludedCount++;
        return;
      }
      const goodEnough = Math.max(largestBound, TOOL_ACCESS_RESOLUTION_MM);

      const boundFrom = (centre: Vec3): number =>
        Math.max(distance(a, centre), distance(b, centre), distance(c, centre)) - radius;
      /** Infinity if the position is outside the cavity: seen from there, the
       * first surface on the way to x shows its other side. */
      const missFrom = (centre: Vec3): number => {
        const hit = raycast(inner, bvh, centre, subtract(x, centre));
        const inside = hit !== null && dot(subtract(centre, x), cavity.normals[hit.triangleIndex]!) > 0;
        return inside ? boundFrom(centre) : Infinity;
      };

      let best: ToolPosition | null = null;
      const offer = (candidate: ToolPosition | null): void => {
        if (candidate && candidate.miss < (best?.miss ?? Infinity)) best = candidate;
      };
      const settled = (): boolean => best !== null && best.miss <= goodEnough;
      // A neighbour's position is known to be allowed and inside the cavity.
      for (const centre of known) offer({ centre, miss: boundFrom(centre) });
      if (!settled() && !unreachable) {
        const starts = [smooth, normal].map((n) => add(x, scale(n, radius + SEARCH_CLEARANCE_MM)));
        if (best) starts.unshift((best as ToolPosition).centre);
        for (const start of starts) {
          offer(searchPosition(inner, bvh, radius, x, start, missFrom, goodEnough));
          if (settled()) break;
        }
      }
      const found = best as ToolPosition | null;
      if (found) {
        if (!known.includes(found.centre)) known.push(found.centre);
        positionOf[triangle] ??= found.centre;
      }
      if (!settled() && !unreachable && size > radius * SMALLEST_PIECE_FRACTION) {
        const [ab, bc, ca] = [midpoint(a, b), midpoint(b, c), midpoint(c, a)];
        measurePiece(a, ab, ca);
        measurePiece(ab, b, bc);
        measurePiece(ca, bc, c);
        measurePiece(ab, bc, ca);
        return;
      }
      sampleCount++;
      if (approach === 'axisParallel' && dot(normal, axis) > LEDGE_SINE) shankBlocked = true;
      if (unreachable) return;
      if (found) {
        record(distance(x, found.centre) - radius, found.miss, x);
      } else {
        unreachable = true;
        record(radius, Math.max(radius, largestBound), x);
      }
    };

    const [a, b, c] = cavity.corners(triangle);
    measurePiece(a, b, c);
  };

  const queued = new Uint8Array(cavity.triangleCount);
  for (let seed = 0; seed < cavity.triangleCount; seed++) {
    if (queued[seed]) continue;
    queued[seed] = 1;
    const queue = [seed];
    for (let next = 0; next < queue.length; next++) {
      const triangle = queue[next]!;
      if (cavity.isSkirt(triangle)) {
        excludedCount++;
        continue;
      }
      measureTriangle(triangle);
      if (!positionOf[triangle]) continue; // nothing to hand on
      for (const t of cavity.around(triangle)) {
        if (queued[t]) continue;
        queued[t] = 1;
        queue.push(t);
      }
    }
  }

  return {
    maxMissMm,
    worstPointMm,
    sampleCount,
    excludedCount,
    shankBlocked,
    errorBoundMm: largestBound - maxMissMm + TOOL_ACCESS_RESOLUTION_MM,
  };
}
