// packages/kernel/src/offset/toolEntry.ts
//
// Can the ball get from the opening to each of its positions? The second half
// of toolAccess.ts, which finds the positions.
//
// The opening is the margin side. A position is entered if the ball can leave
// the cavity from it: straight down, against the insertion axis, until it is
// below the whole mesh, or first along other positions that are entered. The
// positions form a graph; `connect` adds an edge only for a way that was proven
// free. So a missing edge can only make the check fail.
//
// A way is a chain of straight sweeps. `isSweepFree` checks each one exactly
// against all triangles near it, not at samples. The sweeps use a ball smaller
// than the tool by `SWEEP_TOLERANCE_MM`: the ball touches the surface, and a
// straight step between two contacts dips below a convex one (by 0.1 µm for a
// step of 0.02 mm at r = 0.4 mm). A neck that is narrower than the tool by less
// than that in radius therefore counts as passable.
import type { Vec3 } from '../bvh/geometry.ts';
import type { Bvh } from '../bvh/types.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { closestPointOnTriangle, distanceSquared } from '../bvh/geometry.ts';

/** How much the tool may press into the surface on its way, mm. */
export const SWEEP_TOLERANCE_MM = 0.001;
/** How often a step that is not free is halved around the obstacle: at first,
 * and for positions that are still not entered at the end. */
const [QUICK_DETOUR_DEPTH, FULL_DETOUR_DEPTH] = [1, 5];
/** Length of the pieces a sweep is checked in, as a fraction of r. Only speed
 * depends on it. */
const SWEEP_PIECE_FRACTION = 1 / 8;
/** So many positions of a group, evenly spread, try to leave the cavity. */
const MAX_LEAVE_TRIES = 256;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/** a + s (b − a) */
const between = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])];
const clamp01 = (s: number): number => Math.min(1, Math.max(0, s));

/** Squared distance between the segments p–q and a–b. */
function segmentDistanceSquared(p: Vec3, q: Vec3, a: Vec3, b: Vec3): number {
  const [u, v, w] = [subtract(q, p), subtract(b, a), subtract(p, a)];
  const [uu, uv, vv, uw, vw, ww] = [dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w), dot(w, w)];
  /** Between the points at s on p–q and at t on a–b. Convex, so its minimum is
   * inside the square or on one of its four sides. */
  const at = (s: number, t: number): number => s * (s * uu - 2 * t * uv + 2 * uw) + t * (t * vv - 2 * vw) + ww;
  const sides = Math.min(
    at(0, clamp01(vw / (vv || 1))),
    at(1, clamp01((vw + uv) / (vv || 1))),
    at(clamp01(-uw / (uu || 1)), 0),
    at(clamp01((uv - uw) / (uu || 1)), 1),
  );
  const determinant = uu * vv - uv * uv;
  if (!(determinant > 0)) return sides;
  return Math.min(sides, at(clamp01((uv * vw - vv * uw) / determinant), clamp01((uu * vw - uv * uw) / determinant)));
}

/** Is every point of the triangle at least √`limitSquared` from the segment? */
function triangleIsClear(p: Vec3, q: Vec3, a: Vec3, b: Vec3, c: Vec3, limitSquared: number): boolean {
  // The nearest pair lies at an end of the segment, on an edge of the triangle,
  // or where the segment pierces the triangle.
  const near = (x: Vec3): boolean => distanceSquared(x, closestPointOnTriangle(x, a, b, c).point) < limitSquared;
  if (near(p) || near(q)) return false;
  if (segmentDistanceSquared(p, q, a, b) < limitSquared) return false;
  if (segmentDistanceSquared(p, q, b, c) < limitSquared) return false;
  if (segmentDistanceSquared(p, q, c, a) < limitSquared) return false;
  const [e, f] = [subtract(b, a), subtract(c, a)];
  const normal: Vec3 = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
  const [sideP, sideQ] = [dot(normal, subtract(p, a)), dot(normal, subtract(q, a))];
  return sideP * sideQ >= 0 || !near(between(p, q, sideP / (sideP - sideQ)));
}

/** `isSweepFree` for one short piece. A triangle that is further than
 * radius + half the piece's length from its middle is clear of all of it; only
 * the few others need the exact test. */
function isPieceFree(mesh: IndexedMesh, bvh: Bvh, p: Vec3, q: Vec3, radius: number): boolean {
  const limitSquared = radius * radius;
  const middle = between(p, q, 0.5);
  const reach = radius + Math.sqrt(distanceSquared(p, q)) / 2;
  const reachSquared = reach * reach;
  const { nodeBoundsMin: low, nodeBoundsMax: high } = bvh;
  const vertex = (corner: number): Vec3 => {
    const v = mesh.indices[corner]! * 3;
    return [mesh.positions[v]!, mesh.positions[v + 1]!, mesh.positions[v + 2]!];
  };
  const pending = [bvh.rootNode];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    let apart = 0; // squared distance from the middle to the node's box
    for (let k = 0; k < 3; k++) {
      const gap = Math.max(0, low[node * 3 + k]! - middle[k]!, middle[k]! - high[node * 3 + k]!);
      apart += gap * gap;
    }
    if (apart >= reachSquared) continue;
    const left = bvh.nodeLeft[node]!;
    if (left !== -1) {
      pending.push(left, bvh.nodeRight[node]!);
      continue;
    }
    const start = bvh.nodeLeafStart[node]!;
    for (let i = start; i < start + bvh.nodeLeafCount[node]!; i++) {
      const corner = bvh.triangleIndices[i]! * 3;
      const [a, b, c] = [vertex(corner), vertex(corner + 1), vertex(corner + 2)];
      if (distanceSquared(middle, closestPointOnTriangle(middle, a, b, c).point) >= reachSquared) continue;
      if (!triangleIsClear(p, q, a, b, c, limitSquared)) return false;
    }
  }
  return true;
}

/** Can a ball of radius `radius` move straight from p to q without touching the
 * mesh? Exact up to Float64 rounding. */
export function isSweepFree(mesh: IndexedMesh, bvh: Bvh, p: Vec3, q: Vec3, radius: number, spend?: () => void): boolean {
  const pieces = Math.max(1, Math.ceil(Math.sqrt(distanceSquared(p, q)) / (radius * SWEEP_PIECE_FRACTION)));
  for (let i = 0; i < pieces; i++) {
    spend?.();
    if (!isPieceFree(mesh, bvh, between(p, q, i / pieces), between(p, q, (i + 1) / pieces), radius)) return false;
  }
  return true;
}

export interface ToolEntry {
  /** Adds a position of the ball; returns its number. */
  readonly add: (centre: Vec3) => number;
  readonly centreOf: (position: number) => Vec3;
  /** Is it shown that the ball gets from the opening to this position? */
  readonly isEntered: (position: number) => boolean;
  /** Looks for a free way between two positions; `thorough` tries harder. */
  readonly connect: (a: number, b: number, thorough: boolean) => void;
  /** Looks for a free way straight out of the cavity for every group of
   * connected positions. Call it once they are connected, and run it to its end:
   * it yields between two tries, where the caller may pause. */
  readonly leave: () => Generator<void, void, void>;
}

/** `freeNear` gives a free position close to a point, or null. `spend` is called
 * before each piece of a sweep is checked; it may throw to stop. */
export function toolEntry(
  mesh: IndexedMesh,
  bvh: Bvh,
  radiusMm: number,
  axis: Vec3,
  freeNear: (p: Vec3) => Vec3 | null,
  spend?: () => void,
): ToolEntry {
  const sweepRadius = radiusMm - Math.min(SWEEP_TOLERANCE_MM, radiusMm / 100);
  const free = (a: Vec3, b: Vec3): boolean => isSweepFree(mesh, bvh, a, b, sweepRadius, spend);
  let bottom = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    bottom = Math.min(bottom, dot([mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!], axis));
  }

  const centres: Vec3[] = [];
  const parent: number[] = [];
  /** Of the group's root: the group can leave the cavity. */
  const entered: boolean[] = [];
  const rootOf = (position: number): number => {
    let root = position;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]!]!;
      root = parent[root]!;
    }
    return root;
  };

  /** Pairs without a free way between them, so that none is tried twice. */
  const apart = new Set<string>();
  const way = (a: Vec3, b: Vec3, depth: number): boolean => {
    if (free(a, b)) return true;
    if (depth === 0) return false;
    const detour = freeNear(between(a, b, 0.5));
    return detour !== null && way(a, detour, depth - 1) && way(detour, b, depth - 1);
  };

  const leaves = (centre: Vec3): boolean => {
    const down = Math.max(0, dot(centre, axis) - bottom + radiusMm);
    return free(centre, [centre[0] - down * axis[0], centre[1] - down * axis[1], centre[2] - down * axis[2]]);
  };

  return {
    add: (centre) => {
      parent.push(centres.length);
      entered.push(false);
      return centres.push(centre) - 1;
    },
    centreOf: (position) => centres[position]!,
    isEntered: (position) => entered[rootOf(position)]!,
    connect: (a, b, thorough) => {
      const [rootA, rootB] = [rootOf(a), rootOf(b)];
      if (rootA === rootB) return;
      const pair = `${Math.min(a, b)},${Math.max(a, b)},${thorough}`;
      if (apart.has(pair)) return;
      if (!way(centres[a]!, centres[b]!, thorough ? FULL_DETOUR_DEPTH : QUICK_DETOUR_DEPTH)) {
        apart.add(pair);
        return;
      }
      entered[rootA] = entered[rootA]! || entered[rootB]!;
      parent[rootB] = rootA;
    },
    *leave() {
      const groups = new Map<number, number[]>();
      centres.forEach((_, position) => {
        const root = rootOf(position);
        const group = groups.get(root);
        if (group) group.push(position);
        else groups.set(root, [position]);
      });
      for (const [root, group] of groups) {
        const stride = Math.ceil(group.length / MAX_LEAVE_TRIES);
        for (let i = 0; i < group.length && !entered[root]; i += stride) {
          entered[root] = leaves(centres[group[i]!]!);
          yield;
        }
      }
    },
  };
}
