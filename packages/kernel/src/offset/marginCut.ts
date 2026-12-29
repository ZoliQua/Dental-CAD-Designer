// packages/kernel/src/offset/marginCut.ts
//
// The lower end of the crown intaglio (ADR-029): cuts the extracted cement-gap
// surface a short, constant way from the margin, and joins the cut edge to the
// exact margin with a skirt as tall as that way. Replaces the plane cut above
// the highest margin point, whose skirt was as tall as the margin is wavy.
//
// ## Conventions
//
// Everything is in the axis frame: +Z is the insertion axis, "above" is +Z, the
// outline is the margin's projection along Z. Lengths are mm. `arc` is a
// position along the margin: 3D arc length from the loop's first point over the
// loop's length, in [0, 1). Ties go to the lowest index.
//
// Winding: `clipAtMargin` keeps the surface's. The skirt continues the winding
// of the patch it is given, so a consistently wound patch gives a consistently
// wound result, facing whichever way the patch faced. Pointing the whole
// surface outward stays the caller's job (`orientNormalsConsistently`,
// `flipOutwardIfNeeded`).
//
// ## The cut
//
// The cut value of a point is hypot(max(s, 0), max(t, 0)), with s the distance
// inside the outline and t the height above the nearest margin point: the
// distance from the margin line where the surface is inside it, the height
// alone where a wall bulges out past it. The surface is kept where the value is
// at least the cut length.
//
// The value is interpolated linearly on mesh edges, and a crossing edge is
// split where it reaches the cut length. An edge is split once, from its lower
// vertex index to its higher, so both its triangles use the same vertex.
//
// A crossing within `SNAP_MM` of an edge's end would create triangles too small
// to have an area. It is moved onto that end: the vertex counts as lying ON the
// cut, for all its triangles at once, and no edge at it is split. So every new
// vertex is more than `SNAP_MM` from both ends of its edge. Two parts that
// then meet in nothing but such a vertex get a copy each, since a mesh pinched
// to a point has no well-defined boundary ring.
//
// The surface must reach the cut all round. Where it ends above it, or has a
// hole above it, its own edge would become part of the ring and the skirt would
// span the missing piece. `clipAtMargin` refuses that (`notAtTheCut`): every
// boundary edge it returns has both ends on the cut.
//
// ## The skirt
//
// The skirt is a strip: every edge of the ring and of the margin makes one
// triangle with a vertex of the other, both walked forwards once round. Many
// strips do that. The one taken has the least total length of the edges that
// join ring and margin (`shortestStrip`; it begins at the shortest edge of all).
//
// Pairing each ring vertex with its nearest margin point does not work. Near the
// bisector of a margin corner a vertex is almost equally near both sides, and a
// micrometre decides between points up to 2c/tan(A/2) apart. A ring that runs
// forward through the tip then seems to jump back (0.25 mm at 45°), or to jump
// ahead so far that the triangles beside the jump cross. The total length has no
// such jump: a micrometre changes it by micrometres, and joining a vertex to the
// far side costs length at all its neighbours.
//
// A strip cannot run back, so a fold of the ring has to be looked for. It is
// judged by the ring's own motion: each ring edge's component along the margin,
// whose direction there is the chord over one cut length around the point the
// strip joins the edge to. The sum of these is the way made along the margin,
// and it may never fall more than `MAX_BACKWARD_MM` below its highest value so
// far, the round before included.
// Across the tip of a corner the direction changes from one side to the other, so
// part of a fold there counts as sideways: a ring that runs back by up to about
// 0.12 mm over the tip can pass, although the limit is 0.05 mm.
//
// ### What a ring may look like
//
// `skirtAlongMargin` checks the ring it is given, since a ring away from the cut
// makes a tall or wide skirt. The limits follow from how a cut surface arises:
// its triangles come from grid cells, so no edge is longer than a cell's
// diagonal, sqrt(3) pitches, and the cut is at least 1.4 pitches long. Hence
// every edge is at most e = sqrt(3)/1.4 = 1.24 cut lengths c.
//  * Cut value. A new vertex p splits an edge from a (value below c) to b at the
//    fraction t. Along the edge, the distance inside the outline changes by no
//    more than the way moved; so does the height above the margin, plus h, the
//    difference between the margin's heights at the two nearest points. So
//    f(p) <= f(a) + te + h and f(p) <= f(b) + (1 - t)e + h. Weighted by 1 - t and
//    t, that gives f(p) <= c + 2t(1 - t)e + h <= c + e/2 + h. With d the
//    horizontal distance from p to the margin, the nearest point of either end
//    lies within d + 2e of p, so h is at most the margin's highest point within
//    that distance less its height at p's own nearest point. On a level margin
//    the limit is 1.62 c. On a steep one it is wider: a ring that is too high by
//    less than h passes here.
//  * Neighbours on the ring share a triangle, so they are at most e apart. That
//    refuses a ring that leaves out a stretch of the margin.
//  * Around a corner of the margin, of angle A, one ring edge can rightly pass
//    over a stretch of margin that is too near both sides for the surface to go
//    there. For a ring vertex at the horizontal distance d from both sides that
//    stretch is 2d/tan(A/2). It grows without limit as A shrinks, so the limit
//    here is not derived but required: no edge may pass over more than
//    `MAX_SPAN_MM` = 1 mm of the margin. Which corners that admits depends on the
//    cut length. On a level margin d is at most 1.62 c, so all corners pass from
//    26° up for a cut of 0.07 mm, and from 49° up for 0.14 mm (a 0.1 mm pitch).
//    With d = c the angles are 16° and 31°; between the two it depends on how
//    the grid lies.
//
// ### Intermediate rings
//
// The plain skirt is straight. Where the die bulges between the margin and the
// cut, it goes through the die. Two extra rings at 1/3 and 2/3 of its height can
// follow the bulge. They are not free: on a die that does not bulge they only
// add triangles, some of them undercut. So the rule is: they are added if, and
// only if, the plain skirt is inside the die (signed distance < 0) somewhere on
// the two curves they would replace, sampled at most a third of the cut length
// apart. The threshold is 0 and not a tolerance above it because a skirt from
// the margin (distance 0) to a ring at the marginal gap g runs at g/3 and 2g/3
// on a die that is flat there: with g = 0.02 mm a clean die is several
// micrometres from triggering it. Points nearer the margin do not count for the
// rule. The skirt ends on the margin's own chords, which lie within their sag of
// the die on either side, and no intermediate ring can change that.
//
// Ring points nearer the die than their clearance are pushed out to it, along the
// direction from the nearest die point; the others stay on the plain skirt. In a
// valley of the die that direction jumps from one side to the other, so two close
// points can be pushed past each other. A point that would run back that way
// shares the vertex of the one before it; otherwise the skirt would cross itself.
//  * Upper ring: 2g/3, what the plain skirt has there on a flat die. Not g: that
//    is the level of the patch itself, and in a narrow groove a ring pushed to
//    the patch's level passes through it (seen on one real tooth).
//  * Lower ring: g/2, more than the g/3 of a flat die, because the lowest strip
//    needs it. Let l be the height of a strip (a third of the cut length) and R
//    the radius of a round bulge. Measured from the chord between the die points
//    under the strip's two ends, at x from the margin the strip is at gx/2l and
//    the die at x(l - x)/2R. The strip is clear all the way, the margin being the
//    tightest place, if R >= l²/g: 0.027 mm for the default cut and a 0.02 mm
//    gap. The two strips above have at least g/2 at either end and need less.
// A push can fall short: in a hollow, where moving off one part of the die moves
// towards another, or where the direction is undefined. The result is measured,
// not assumed; see `lowestSampleMm`.
//
// @errorBound
//  * Boundary: none. The last vertices of the result are the margin points,
//    with their bits.
//  * Cut edge: new vertices have an INTERPOLATED value equal to the cut length up
//    to rounding (< 1e-9 mm); vertices moved onto the cut lie within `SNAP_MM` =
//    1e-5 mm of that crossing. The true value is not linear along a mesh edge.
//    Where the margin is smooth the cut edge is off the exact curve by the order
//    of the pitch squared; at the margin's corners by the order of the pitch
//    (0.34 pitches measured at a right angle, 17 µm at 0.05 mm). A new vertex's
//    true value exceeds the cut length by no more than the limit derived above.
//    That moves where the skirt starts, not the surface: the cut edge lies on the
//    extracted mesh.
//  * Skirt against the die: NOT bounded a priori. Between the margin and the cut
//    the surface is ruled, not the cement-gap surface. On a flat die its distance
//    rises from 0 to the marginal gap; over a hollow or an undercut it is
//    larger, over a bulge smaller, and it can be negative. `lowestSampleMm` is
//    the lowest distance sampled on the finished skirt, at most a third of the
//    cut length apart (0.023 mm for the default cut). Sampling misses what fits
//    between the samples: a bead of up to about half that spacing in radius
//    (12 µm) can pass through the skirt unseen, by the rule and by this value.
//    A larger one is seen, but may be deeper than the value says.
import type { Vec3 } from '../bvh/geometry.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { destinationVertex, findBoundaryLoops } from '../halfedge/iterate.ts';
import { detHypot } from '../math/detMath.ts';
import { assertSafeVertexCountForEdgeKey, edgeKey } from '../mesh/edgeKey.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { dedupLoop, MARGIN_DEDUP_EPSILON_MM } from './marginLoop.ts';

/** Distance from the margin at which the intaglio is cut, mm. Algorithmic, not
 * clinical: short enough that the skirt follows any preparation, long enough
 * that the cut edge does not fold on a margin's own ripples (ADR-029). */
export const MARGIN_CUT_LENGTH_MM = 0.07;
/** Below this many pitches the extracted mesh is too coarse to cut cleanly. */
const MARGIN_CUT_PITCHES = 1.4;

/** The cut length for a surface extracted at `pitchMm`. */
export function marginCutLengthMm(pitchMm: number): number {
  assertLength('marginCutLengthMm', 'pitchMm', pitchMm);
  return Math.max(MARGIN_CUT_LENGTH_MM, MARGIN_CUT_PITCHES * pitchMm);
}

function assertLength(caller: string, name: string, value: number): void {
  if (!(Number.isFinite(value) && value > 0)) {
    throw new RangeError(`${caller}: ${name} must be finite and > 0, got ${value}`);
  }
}

export type MarginCutErrorReason = 'ringRunsBackwards' | 'notOneRing' | 'emptyPatch' | 'notAtTheCut';

/** The surface cannot be joined to the margin. */
export class MarginCutError extends Error {
  readonly reason: MarginCutErrorReason;
  /** Where, in the frame of the input:
   * - `ringRunsBackwards`: the cut edge's vertex that lies farthest back;
   * - `notOneRing`: a vertex of the shortest ring, or of the only one, which
   *   does not go round the margin; without any ring, the first margin point;
   * - `emptyPatch`: the surface's highest vertex; without any, the first margin
   *   point;
   * - `notAtTheCut`: the vertex of the surface's own edge, or of the ring, with
   *   the highest cut value; where the ring leaves out part of the margin, its
   *   last vertex before that. */
  readonly pointMm: Vec3;
  /** The message without the reason and the place. */
  readonly detail: string;
  constructor(reason: MarginCutErrorReason, pointMm: Vec3, detail: string) {
    super(`marginCut: ${detail} (${reason}) at [${pointMm.map((c) => c.toFixed(3)).join(', ')}] mm`);
    this.name = 'MarginCutError';
    this.reason = reason;
    this.pointMm = pointMm;
    this.detail = detail;
  }
}

// ── The margin outline ─────────────────────────────────────────────────────

export interface MarginFoot {
  /** Horizontal distance to the outline, mm; > 0 inside it. */
  readonly insideMm: number;
  /** Height of the nearest margin point, mm. */
  readonly heightMm: number;
  /** Its position along the margin, in [0, 1). */
  readonly arc: number;
  readonly point: Vec3;
}

export interface MarginOutline {
  /** The margin points without repeats, counter-clockwise seen from above. */
  readonly loop: readonly Vec3[];
  /** The margin point nearest to (x, y), measured horizontally.
   * @throws {RangeError} if x or y is not finite. */
  foot(x: number, y: number): MarginFoot;
  /** The margin point at `arc`, which may lie outside [0, 1): it wraps. */
  pointAt(arc: number): Vec3;
}

/** Cells of the nearest-segment index along the longer side. Speed only. */
const OUTLINE_CELLS = 128;
/** Rows of the inside test's index. Speed only. */
const OUTLINE_ROWS = 256;

/** Length of the loop up to each point, and in total: `loop.length + 1` values. */
function lengthsAlong(loop: readonly Vec3[]): Float64Array {
  const along = new Float64Array(loop.length + 1);
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    along[i + 1] = along[i]! + detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  });
  return along;
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
}

/**
 * Indexes the margin for `foot`, which is called for every column of the field
 * and every vertex of the surface.
 *
 * Both indices give the bits of a full scan:
 *  * Nearest segment. A square grid over the loop's surroundings; each cell
 *    lists, on first use, the segments that can be nearest to any point in it.
 *    With c its centre, h its half diagonal and m the distance from c to the
 *    nearest segment, a segment nearest to a point of the cell is at most
 *    m + 2h from c. The list keeps the loop's order, so ties fall the same way.
 *    Points beyond the grid are scanned in full.
 *  * Inside or outside. An edge takes part in the even-odd rule only if it
 *    spans the point's y. Edges are listed by the rows they span; the row
 *    number grows monotonically with y, so none is missed.
 *
 * @throws {TypeError} if the loop has a non-finite point or encloses no area.
 */
export function marginOutline(loop: readonly Vec3[]): MarginOutline {
  if (loop.length < 3 || !loop.every((p) => p.every(Number.isFinite))) {
    throw new TypeError('marginOutline: the margin must be a loop of at least 3 finite points');
  }
  const [x0, y0] = loop[0]!; // near the loop, so large coordinates do not cancel
  let twiceArea = 0;
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    twiceArea += (a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0);
  });
  if (twiceArea === 0) throw new TypeError('marginOutline: the margin encloses no area seen along the axis');
  const points = dedupLoop(twiceArea > 0 ? loop : [...loop].reverse(), MARGIN_DEDUP_EPSILON_MM);
  const count = points.length;
  if (count < 3) throw new TypeError('marginOutline: the margin has fewer than 3 distinct points');

  const xs = Float64Array.from(points, (p) => p[0]);
  const ys = Float64Array.from(points, (p) => p[1]);
  const along = lengthsAlong(points);
  const lengthMm = along[count]!;

  const minX = xs.reduce((a, b) => Math.min(a, b));
  const maxX = xs.reduce((a, b) => Math.max(a, b));
  const minY = ys.reduce((a, b) => Math.min(a, b));
  const maxY = ys.reduce((a, b) => Math.max(a, b));

  // The scan both paths share. Leaves its result in these three variables.
  let segment = 0;
  let segmentT = 0;
  let squared = Infinity;
  const visit = (i: number, x: number, y: number): void => {
    const next = i + 1 === count ? 0 : i + 1;
    const ax = xs[i]!;
    const ay = ys[i]!;
    const dx = xs[next]! - ax;
    const dy = ys[next]! - ay;
    const square = dx * dx + dy * dy;
    let t = square > 0 ? ((x - ax) * dx + (y - ay) * dy) / square : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const ex = ax + t * dx - x;
    const ey = ay + t * dy - y;
    const d = ex * ex + ey * ey;
    if (d < squared) {
      squared = d;
      segment = i;
      segmentT = t;
    }
  };
  const startScan = (): void => {
    squared = Infinity;
    segment = 0;
    segmentT = 0;
  };
  const scanAll = (x: number, y: number): void => {
    startScan();
    for (let i = 0; i < count; i++) visit(i, x, y);
  };

  const padMm = Math.max(maxX - minX, maxY - minY) / 2;
  const cellMm = (4 * padMm) / OUTLINE_CELLS;
  const gridX = (minX + maxX) / 2 - 2 * padMm;
  const gridY = (minY + maxY) / 2 - 2 * padMm;
  const cells: (Int32Array | undefined)[] = new Array<undefined>(OUTLINE_CELLS * OUTLINE_CELLS).fill(undefined);
  const candidatesOf = (cx: number, cy: number): Int32Array => {
    const cell = cy * OUTLINE_CELLS + cx;
    const known = cells[cell];
    if (known) return known;
    const x = gridX + (cx + 0.5) * cellMm;
    const y = gridY + (cy + 0.5) * cellMm;
    scanAll(x, y);
    // 2h = the cell's diagonal; the slack covers rounding, here and in `foot`.
    const reach = (Math.sqrt(squared) + Math.SQRT2 * cellMm) * (1 + 1e-9) + 1e-9;
    const near: number[] = [];
    for (let i = 0; i < count; i++) {
      squared = Infinity;
      visit(i, x, y);
      if (squared <= reach * reach) near.push(i);
    }
    const list = Int32Array.from(near);
    cells[cell] = list;
    return list;
  };

  const rowsPerMm = OUTLINE_ROWS / (maxY - minY);
  const rowOf = (y: number): number => Math.min(OUTLINE_ROWS - 1, Math.floor((y - minY) * rowsPerMm));
  const rows: number[][] = Array.from({ length: OUTLINE_ROWS }, () => []);
  for (let i = 0; i < count; i++) {
    const before = ys[i === 0 ? count - 1 : i - 1]!;
    const last = rowOf(Math.max(before, ys[i]!));
    for (let row = rowOf(Math.min(before, ys[i]!)); row <= last; row++) rows[row]!.push(i);
  }
  /** `pointInPolygon2d`, edge i running from point i - 1 to point i. */
  const isInside = (x: number, y: number): boolean => {
    if (!(y >= minY && y <= maxY)) return false;
    let inside = false;
    for (const i of rows[rowOf(y)]!) {
      const j = i === 0 ? count - 1 : i - 1;
      const yi = ys[i]!;
      const yj = ys[j]!;
      if (yi > y !== yj > y && x < ((xs[j]! - xs[i]!) * (y - yi)) / (yj - yi) + xs[i]!) inside = !inside;
    }
    return inside;
  };

  return {
    loop: points,
    foot(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new RangeError(`marginOutline.foot: the point must be finite, got (${x}, ${y})`);
      }
      const cx = Math.floor((x - gridX) / cellMm);
      const cy = Math.floor((y - gridY) / cellMm);
      if (cx >= 0 && cy >= 0 && cx < OUTLINE_CELLS && cy < OUTLINE_CELLS) {
        const candidates = candidatesOf(cx, cy);
        startScan();
        for (let k = 0; k < candidates.length; k++) visit(candidates[k]!, x, y);
      } else {
        scanAll(x, y);
      }
      const a = points[segment]!;
      const b = points[(segment + 1) % count]!;
      const point = segmentT === 1 ? b : lerp(a, b, segmentT);
      const arc = (along[segment]! + segmentT * (along[segment + 1]! - along[segment]!)) / lengthMm;
      const distanceMm = Math.sqrt(squared);
      return {
        insideMm: distanceMm === 0 || isInside(x, y) ? distanceMm : -distanceMm,
        heightMm: point[2],
        arc: arc < 1 ? arc : 0,
        point,
      };
    },
    pointAt(arc) {
      const at = (arc - Math.floor(arc)) * lengthMm;
      let low = 0;
      let high = count;
      while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (along[middle]! <= at) low = middle;
        else high = middle;
      }
      const t = (at - along[low]!) / (along[low + 1]! - along[low]!);
      return lerp(points[low]!, points[(low + 1) % count]!, Math.min(1, t));
    },
  };
}

/** How far `p` lies from the margin in the sense of the cut, mm: see this
 * module's doc. */
export function marginCutValue(outline: MarginOutline, p: Vec3): number {
  const { insideMm, heightMm } = outline.foot(p[0], p[1]);
  return detHypot(Math.max(insideMm, 0), Math.max(p[2] - heightMm, 0));
}

// ── The cut ────────────────────────────────────────────────────────────────

/** A crossing this near to a surface vertex is moved onto it, mm. Ten nanometres:
 * far below any tolerance of the crown, and large enough that the smallest corner
 * a cut can take off a triangle (two sides of `SNAP_MM`) is not degenerate,
 * unless the triangle's own angle there is under 0.6°. */
const SNAP_MM = 1e-5;

const DROPPED = -1;
const ON_CUT = 0;
const KEPT = 1;

function vertexOf(mesh: IndexedMesh, v: number): Vec3 {
  return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
}

/** Disjoint sets over 0..size-1; the root is always the set's lowest member. */
function disjointSets(size: number): { find(i: number): number; join(i: number, j: number): void } {
  const parent = Int32Array.from({ length: size }, (_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]!]!;
      root = parent[root]!;
    }
    return root;
  };
  return {
    find,
    join(i, j) {
      const a = find(i);
      const b = find(j);
      if (a < b) parent[b] = a;
      else parent[a] = b;
    },
  };
}

/** Gives every group of triangles that meets the others only in one of
 * `vertices` its own copy of that vertex. Changes `positions` and `triangles`. */
function separatePinches(positions: number[], triangles: number[], isCandidate: (v: number) => boolean): void {
  const cornersAt = new Map<number, number[]>();
  triangles.forEach((v, corner) => {
    if (!isCandidate(v)) return;
    const corners = cornersAt.get(v);
    if (corners) corners.push(corner);
    else cornersAt.set(v, [corner]);
  });
  const splits: { v: number; corners: number[] }[] = [];
  for (const [v, corners] of cornersAt) {
    // Triangles at v belong together if they share another vertex too.
    const groups = disjointSets(corners.length);
    const firstWith = new Map<number, number>();
    corners.forEach((corner, k) => {
      const base = corner - (corner % 3);
      for (let c = base; c < base + 3; c++) {
        if (c === corner) continue;
        const first = firstWith.get(triangles[c]!);
        if (first === undefined) firstWith.set(triangles[c]!, k);
        else groups.join(first, k);
      }
    });
    const others = new Map<number, number[]>();
    corners.forEach((corner, k) => {
      const group = groups.find(k);
      if (group === 0) return;
      const members = others.get(group);
      if (members) members.push(corner);
      else others.set(group, [corner]);
    });
    for (const members of others.values()) splits.push({ v, corners: members });
  }
  for (const { v, corners } of splits) {
    const copy = positions.length / 3;
    positions.push(positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!);
    for (const corner of corners) triangles[corner] = copy;
  }
}

/**
 * The part of `surface` whose cut value is at least `cutMm`, and of it only the
 * component that holds the highest vertex. Kept vertices keep their order, new
 * ones follow. See this module's doc for the construction and its bound.
 *
 * @throws {MarginCutError} `emptyPatch` if nothing remains; `notAtTheCut` if the
 * surface has an edge of its own above the cut.
 * @throws {RangeError} if `cutMm` is not a positive length or a vertex is not
 * finite.
 */
export function clipAtMargin(surface: IndexedMesh, outline: MarginOutline, cutMm: number): IndexedMesh {
  assertLength('clipAtMargin', 'cutMm', cutMm);
  const { indices } = surface;
  const vertexCount = surface.positions.length / 3;
  assertSafeVertexCountForEdgeKey(vertexCount, 'clipAtMargin');

  const value = new Float64Array(vertexCount);
  const side = new Int8Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    const p = vertexOf(surface, v);
    if (!p.every(Number.isFinite)) throw new RangeError(`clipAtMargin: vertex ${v} is not finite: ${p.join(', ')}`);
    value[v] = marginCutValue(outline, p);
    side[v] = value[v]! >= cutMm ? KEPT : DROPPED;
  }

  // Where each crossing edge reaches the cut, as a fraction from its lower
  // vertex; and the vertices that a crossing falls on.
  const crossings = new Map<number, number>();
  const snapped = new Set<number>();
  for (let corner = 0; corner < indices.length; corner++) {
    const i = indices[corner]!;
    const j = indices[corner % 3 === 2 ? corner - 2 : corner + 1]!;
    if (side[i] === side[j]) continue;
    const low = Math.min(i, j);
    const high = Math.max(i, j);
    const key = edgeKey(low, high, vertexCount);
    if (crossings.has(key)) continue;
    const t = (cutMm - value[low]!) / (value[high]! - value[low]!);
    crossings.set(key, t);
    const [a, b] = [vertexOf(surface, low), vertexOf(surface, high)];
    const edgeMm = detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (t * edgeMm <= SNAP_MM) snapped.add(low);
    if ((1 - t) * edgeMm <= SNAP_MM) snapped.add(high);
  }
  for (const v of snapped) side[v] = ON_CUT;

  const positions = Array.from(surface.positions);
  const triangles: number[] = [];
  const newVertices = new Map<number, number>();
  const splitVertex = (i: number, j: number): number => {
    const low = Math.min(i, j);
    const high = Math.max(i, j);
    const key = edgeKey(low, high, vertexCount);
    let v = newVertices.get(key);
    if (v === undefined) {
      v = positions.length / 3;
      const p = lerp(vertexOf(surface, low), vertexOf(surface, high), crossings.get(key)!);
      positions.push(p[0], p[1], p[2]);
      newVertices.set(key, v);
    }
    return v;
  };
  const polygon: number[] = [];
  for (let base = 0; base < indices.length; base += 3) {
    const corners = [indices[base]!, indices[base + 1]!, indices[base + 2]!];
    if (corners.every((v) => side[v] === ON_CUT)) {
      // All three on the cut: a side is chosen by the value in the middle.
      if (value[corners[0]!]! + value[corners[1]!]! + value[corners[2]!]! < 3 * cutMm) continue;
    }
    polygon.length = 0;
    for (let k = 0; k < 3; k++) {
      const i = corners[k]!;
      const j = corners[(k + 1) % 3]!;
      if (side[i] !== DROPPED) polygon.push(i);
      if (side[i]! * side[j]! < 0) polygon.push(splitVertex(i, j));
    }
    for (let k = 1; k + 1 < polygon.length; k++) triangles.push(polygon[0]!, polygon[k]!, polygon[k + 1]!);
  }
  separatePinches(positions, triangles, (v) => v < vertexCount && side[v] === ON_CUT);

  if (triangles.length === 0) {
    let top = 0;
    for (let v = 1; v < vertexCount; v++) if (surface.positions[v * 3 + 2]! > surface.positions[top * 3 + 2]!) top = v;
    const pointMm = vertexCount > 0 ? vertexOf(surface, top) : outline.loop[0]!;
    throw new MarginCutError('emptyPatch', pointMm, `nothing of the surface lies ${cutMm} mm or more from the margin`);
  }
  const { mesh: patch, sources } = componentOfHighestVertex(positions, triangles);

  let highest = -1;
  const halfedges = buildHalfedge(patch);
  for (let he = 0; he < halfedges.halfedgeCount; he++) {
    if (halfedges.twin[he] !== -1) continue;
    for (const v of [halfedges.vertex[he]!, destinationVertex(halfedges, he)]) {
      const source = sources[v]!;
      if (source >= vertexCount || side[source] === ON_CUT) continue;
      if (highest === -1 || value[source]! > value[highest]!) highest = source;
    }
  }
  if (highest !== -1) {
    const detail = `the surface ends ${value[highest]!.toFixed(3)} mm from the margin, above the cut at ${cutMm} mm`;
    throw new MarginCutError('notAtTheCut', vertexOf(surface, highest), detail);
  }
  return patch;
}

/** That component, and for each of its vertices the index it had. */
function componentOfHighestVertex(
  positions: readonly number[],
  triangles: readonly number[],
): { mesh: IndexedMesh; sources: number[] } {
  const vertexCount = positions.length / 3;
  const components = disjointSets(vertexCount);
  let top = triangles[0]!;
  for (let base = 0; base < triangles.length; base += 3) {
    components.join(triangles[base]!, triangles[base + 1]!);
    components.join(triangles[base]!, triangles[base + 2]!);
    for (let k = 0; k < 3; k++) {
      const v = triangles[base + k]!;
      const higher = positions[v * 3 + 2]! - positions[top * 3 + 2]!;
      if (higher > 0 || (higher === 0 && v < top)) top = v;
    }
  }
  const wanted = components.find(top);
  const kept = triangles.filter((v) => components.find(v) === wanted);

  const newIndex = new Int32Array(vertexCount).fill(-1);
  for (const v of kept) newIndex[v] = 0;
  const keptPositions: number[] = [];
  const sources: number[] = [];
  for (let v = 0; v < vertexCount; v++) {
    if (newIndex[v] === -1) continue;
    newIndex[v] = sources.push(v) - 1;
    keptPositions.push(positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!);
  }
  const indices = Uint32Array.from(kept, (v) => newIndex[v]!);
  return { mesh: { positions: Float64Array.from(keptPositions), indices }, sources };
}

// ── The skirt ──────────────────────────────────────────────────────────────

export interface MarginSkirtOptions {
  /** The length `patch` was cut at, mm: at least `marginCutLengthMm` of the
   * surface's pitch, or a sound ring can be refused as `notAtTheCut`. Also sets
   * how densely the skirt is sampled. */
  readonly cutMm: number;
  /** Distance to the die, > 0 outside it, and the nearest point on it. */
  readonly signedDistance: (p: Vec3) => { distanceMm: number; foot: Vec3 };
  readonly marginalGapMm: number;
}

export interface MarginSkirtResult {
  /** The patch, its vertices and triangles first and unchanged; then the
   * intermediate rings; then the margin points, in the outline's order. */
  readonly mesh: IndexedMesh;
  /** The last triangles of `mesh`. */
  readonly skirtTriangleCount: number;
  readonly intermediateRings: 0 | 2;
  /** The lowest signed distance to the die found on the finished skirt, mm,
   * sampled inside its triangles (not on the margin line) at most a third of
   * the cut length apart. Negative: the skirt enters the die. */
  readonly lowestSampleMm: number;
}

/** Longest edge of a surface that was extracted on a grid, in cut lengths: a
 * cell's diagonal, against the least cut length for that grid. */
const LONGEST_EDGE_CUTS = Math.sqrt(3) / MARGIN_CUT_PITCHES;
/** No skirt triangle may span more of the margin than this, mm (ADR-029's plan,
 * Task 9). */
const MAX_SPAN_MM = 1;

/** A cut edge may run back along the margin by this much, mm. Steps of this
 * size are ripples of the extracted mesh, seen on one real tooth; the strip
 * joins them to a standing margin point, which is harmless. A longer way back is a fold. */
const MAX_BACKWARD_MM = 0.05;

/** The intermediate rings, from the cut down: height in the skirt, and least
 * distance from the die in marginal gaps. Derived in this module's doc. */
const INTERMEDIATE_RINGS = [
  { height: 2 / 3, clearance: 2 / 3 },
  { height: 1 / 3, clearance: 1 / 2 },
] as const;
/** One push is exact on a flat or convex die; in a hollow another part of it
 * can then be nearer, so the push is repeated. */
const MAX_PUSHES = 4;
/** A push stops within this of its target; and below this distance the
 * direction from the nearest die point is rounding noise. */
const PUSH_TOLERANCE_MM = 1e-6;

/** One triangle of a strip between two rings: an edge of the upper ring starting
 * at `upper` with the lower ring's vertex `lower`, or the reverse. */
interface StripStep {
  readonly onUpper: boolean;
  readonly upper: number;
  readonly lower: number;
}

/** Vertices of the patch's one boundary ring, each edge in the direction its
 * triangle has it. */
function boundaryRing(patch: IndexedMesh, outline: MarginOutline): number[] {
  const halfedges = buildHalfedge(patch);
  const rings = findBoundaryLoops(halfedges).map((loop) => loop.map((he) => halfedges.vertex[he]!));
  if (rings.length === 1) return rings[0]!;
  let where = outline.loop[0]!;
  let shortest = Infinity;
  for (const ring of rings) {
    const lengthMm = lengthsAlong(ring.map((v) => vertexOf(patch, v)))[ring.length]!;
    if (lengthMm < shortest) {
      shortest = lengthMm;
      where = vertexOf(patch, ring[0]!);
    }
  }
  throw new MarginCutError('notOneRing', where, `the cut surface has ${rings.length} boundary rings instead of 1`);
}

/** Refuses a ring vertex farther above the cut than the interpolation on a mesh
 * edge can put it. The limit is derived in this module's doc. */
function assertAtTheCut(points: readonly Vec3[], outline: MarginOutline, cutMm: number): void {
  const edgeMm = LONGEST_EDGE_CUTS * cutMm;
  const margin = outline.loop;
  let worst = 0;
  let worstAt: Vec3 | undefined;
  for (const p of points) {
    const valueMm = marginCutValue(outline, p);
    if (valueMm <= cutMm + edgeMm / 2 || valueMm <= worst) continue;
    // Only now, for the few vertices in question, look round the margin.
    const { insideMm, heightMm } = outline.foot(p[0], p[1]);
    const reachMm = Math.abs(insideMm) + 2 * edgeMm;
    let highestMm = heightMm;
    margin.forEach((a, i) => {
      const b = margin[(i + 1) % margin.length]!;
      if (Math.max(a[2], b[2]) > highestMm && nearestOnSegment2d(p, a, b).distanceMm <= reachMm) highestMm = Math.max(a[2], b[2]);
    });
    if (valueMm > cutMm + edgeMm / 2 + (highestMm - heightMm)) {
      worst = valueMm;
      worstAt = p;
    }
  }
  if (worstAt) {
    throw new MarginCutError('notAtTheCut', worstAt, `the cut edge is ${worst.toFixed(3)} mm from the margin instead of ${cutMm} mm`);
  }
}

/** The point of a-b nearest to `p`, seen from above, as a fraction from a. */
function nearestOnSegment2d(p: Vec3, a: Vec3, b: Vec3): { t: number; distanceMm: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const square = dx * dx + dy * dy;
  const t = square > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / square)) : 0;
  return { t, distanceMm: detHypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) };
}

/**
 * The strip of triangles between a ring and the margin, both counter-clockwise,
 * whose edges from one to the other have the least total length. Every edge of
 * either is used once, forwards. See this module's doc.
 *
 * The strip starts with the shortest such edge there is, and is found from there
 * by dynamic programming: `least[j]` is the least total over all strips that
 * have used i ring edges and j margin edges. Ties take the ring's edge.
 */
function shortestStrip(ring: readonly Vec3[], margin: readonly Vec3[]): StripStep[] {
  const M = ring.length;
  const N = margin.length;
  const lengthMm = (i: number, j: number): number => {
    const [a, b] = [ring[i % M]!, margin[j % N]!];
    return detHypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  };
  let firstUpper = 0;
  let firstLower = 0;
  let shortest = Infinity;
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < N; j++) {
      const d = lengthMm(i, j);
      if (d < shortest) [shortest, firstUpper, firstLower] = [d, i, j];
    }
  }

  const width = N + 1;
  /** Whether the last step to (i, j) used a ring edge. */
  const cameOnRing = new Uint8Array((M + 1) * width);
  const least = new Float64Array(width).fill(Infinity);
  for (let i = 0; i <= M; i++) {
    for (let j = 0; j <= N; j++) {
      const byRing = i > 0 ? least[j]! : Infinity;
      const byMargin = j > 0 ? least[j - 1]! : Infinity;
      if (i > 0 && byRing <= byMargin) cameOnRing[i * width + j] = 1;
      least[j] = (i + j === 0 ? 0 : Math.min(byRing, byMargin)) + lengthMm(firstUpper + i, firstLower + j);
    }
  }
  const steps: StripStep[] = [];
  let i = M;
  let j = N;
  while (i > 0 || j > 0) {
    const onUpper = cameOnRing[i * width + j] === 1;
    if (onUpper) i--;
    else j--;
    steps.push({ onUpper, upper: (firstUpper + i) % M, lower: (firstLower + j) % N });
  }
  return steps.reverse();
}

/** Position along the margin, in mm, of the point nearest to `p` (horizontally)
 * on the two margin edges that meet at vertex `j`, and how near it is. */
function footBeside(p: Vec3, j: number, margin: readonly Vec3[], along: Float64Array): { atMm: number; distanceMm: number } {
  const N = margin.length;
  let atMm = 0;
  let distanceMm = Infinity;
  for (const edge of [(j + N - 1) % N, j]) {
    const near = nearestOnSegment2d(p, margin[edge]!, margin[(edge + 1) % N]!);
    if (near.distanceMm < distanceMm) {
      distanceMm = near.distanceMm;
      atMm = along[edge]! + near.t * (along[edge + 1]! - along[edge]!);
    }
  }
  return { atMm, distanceMm };
}

/** Refuses a ring that moves back along the margin by more than
 * `MAX_BACKWARD_MM`: its own way, measured along the direction the margin has
 * where the strip joins them. See this module's doc. */
function assertRunsForward(
  steps: readonly StripStep[],
  ring: readonly Vec3[],
  outline: MarginOutline,
  along: Float64Array,
  cutMm: number,
): void {
  const margin = outline.loop;
  const lengthMm = along[margin.length]!;
  const progress = [0];
  const vertices: number[] = [];
  for (const { onUpper, upper, lower } of steps) {
    if (!onUpper) continue;
    const next = (upper + 1) % ring.length;
    const [p, q] = [ring[upper]!, ring[next]!];
    const { atMm } = footBeside(lerp(p, q, 0.5), lower, margin, along);
    const a = outline.pointAt((atMm - cutMm / 2) / lengthMm);
    const b = outline.pointAt((atMm + cutMm / 2) / lengthMm);
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const chordMm = detHypot(dx, dy, dz);
    const forwardMm = chordMm > 0 ? ((q[0] - p[0]) * dx + (q[1] - p[1]) * dy + (q[2] - p[2]) * dz) / chordMm : 0;
    progress.push(progress[progress.length - 1]! + forwardMm);
    vertices.push(next);
  }
  // The ring is closed: the round before counts as well.
  let farthest = progress.reduce((a, b) => Math.max(a, b)) - progress[progress.length - 1]!;
  let worst = 0;
  let worstAt = 0;
  vertices.forEach((v, k) => {
    farthest = Math.max(farthest, progress[k + 1]!);
    if (farthest - progress[k + 1]! > worst) {
      worst = farthest - progress[k + 1]!;
      worstAt = v;
    }
  });
  if (worst > MAX_BACKWARD_MM) {
    throw new MarginCutError('ringRunsBackwards', ring[worstAt]!, `the cut edge runs back along the margin by ${worst.toFixed(3)} mm`);
  }
}

/** Refuses a ring that leaves out a stretch of the margin. */
function assertNoStretchSkipped(
  steps: readonly StripStep[],
  ring: readonly Vec3[],
  margin: readonly Vec3[],
  along: Float64Array,
  cutMm: number,
): void {
  // The margin point each ring vertex stands over, among those it is joined to.
  const at = new Float64Array(ring.length);
  const nearest = new Float64Array(ring.length).fill(Infinity);
  for (const { upper, lower } of steps) {
    const { atMm, distanceMm } = footBeside(ring[upper]!, lower, margin, along);
    if (distanceMm < nearest[upper]!) {
      nearest[upper] = distanceMm;
      at[upper] = atMm;
    }
  }
  const lengthMm = along[margin.length]!;
  ring.forEach((p, i) => {
    const next = (i + 1) % ring.length;
    const q = ring[next]!;
    const edgeMm = detHypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    const wayMm = Math.abs(at[next]! - at[i]!);
    const spanMm = Math.min(wayMm, lengthMm - wayMm);
    if (edgeMm <= LONGEST_EDGE_CUTS * cutMm + SNAP_MM && spanMm <= MAX_SPAN_MM) return;
    const detail = `an edge of the cut, ${edgeMm.toFixed(3)} mm long, passes over ${spanMm.toFixed(3)} mm of the margin`;
    throw new MarginCutError('notAtTheCut', p, detail);
  });
}

/** Does the plain skirt enter the die where intermediate rings would run? */
function plainSkirtEntersDie(
  steps: readonly StripStep[],
  ring: readonly Vec3[],
  margin: readonly Vec3[],
  options: MarginSkirtOptions,
): boolean {
  const spacingMm = options.cutMm / 3;
  return INTERMEDIATE_RINGS.some(({ height }) => {
    // Consecutive steps share an edge from the ring to the margin; the curve at
    // this height runs straight from each such edge to the next.
    const curve = steps.map(({ upper, lower }) => lerp(margin[lower]!, ring[upper]!, height));
    return curve.some((a, k) => {
      const b = curve[(k + 1) % curve.length]!;
      const samples = Math.max(1, Math.ceil(detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / spacingMm));
      for (let s = 0; s < samples; s++) {
        if (options.signedDistance(lerp(a, b, s / samples)).distanceMm < 0) return true;
      }
      return false;
    });
  });
}

/** Lowest signed distance at the centres of the parts of each triangle, when it
 * is divided until no part is longer than `spacingMm`. */
function lowestDistance(
  positions: readonly number[],
  triangles: readonly number[],
  spacingMm: number,
  signedDistance: MarginSkirtOptions['signedDistance'],
): number {
  const at = (v: number): Vec3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
  let lowest = Infinity;
  for (let base = 0; base < triangles.length; base += 3) {
    const [a, b, c] = [at(triangles[base]!), at(triangles[base + 1]!), at(triangles[base + 2]!)];
    const longest = Math.max(
      detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
      detHypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]),
      detHypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]),
    );
    const parts = Math.max(1, Math.ceil(longest / spacingMm));
    // The centres lie at thirds of a part: at 1/3 in upright parts, at 2/3 in
    // the inverted ones between them.
    for (let i = 0; i < parts; i++) {
      for (let j = 0; i + j < parts; j++) {
        for (const third of i + j + 1 < parts ? [1 / 3, 2 / 3] : [1 / 3]) {
          const u = (i + third) / parts;
          const v = (j + third) / parts;
          const p: Vec3 = [
            a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]),
            a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]),
            a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]),
          ];
          lowest = Math.min(lowest, signedDistance(p).distanceMm);
        }
      }
    }
  }
  return lowest;
}

/** `p` moved away from the die until it is `clearanceMm` from it; unchanged if
 * it is that far already, and possibly short of it in a hollow. `above` is the
 * cut's vertex over `p`. */
function pushedOff(p: Vec3, above: Vec3, clearanceMm: number, signedDistance: MarginSkirtOptions['signedDistance']): Vec3 {
  let at = p;
  for (let push = 0; push < MAX_PUSHES; push++) {
    const { distanceMm, foot } = signedDistance(at);
    const missingMm = clearanceMm - distanceMm;
    if (missingMm <= PUSH_TOLERANCE_MM) break;
    // On the die itself there is no direction: take the one over it, at the cut.
    const onDie = Math.abs(distanceMm) <= PUSH_TOLERANCE_MM;
    const from = onDie ? signedDistance(above) : { distanceMm, foot };
    const tip = onDie ? above : at;
    if (Math.abs(from.distanceMm) <= PUSH_TOLERANCE_MM) break;
    const [dx, dy, dz] = [tip[0] - from.foot[0], tip[1] - from.foot[1], tip[2] - from.foot[2]];
    const scale = (Math.sign(from.distanceMm) * missingMm) / detHypot(dx, dy, dz);
    at = [at[0] + scale * dx, at[1] + scale * dy, at[2] + scale * dz];
  }
  return at;
}

/**
 * For each point of a closed ring, the index of the point that stands for it: its
 * own, or that of an earlier one if the push made it run back from there against
 * the way of the points before the push. See "Intermediate rings" in this
 * module's doc.
 */
function withoutWayBack(before: readonly Vec3[], pushed: readonly Vec3[]): number[] {
  const count = before.length;
  // Start behind the longest step, which a push does not turn round.
  let start = 0;
  let longest = -1;
  before.forEach((p, k) => {
    const q = before[(k + count - 1) % count]!;
    const stepMm = detHypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (stepMm > longest) [longest, start] = [stepMm, k];
  });
  const standsFor = new Array<number>(count);
  let kept = start;
  for (let i = 0; i < count; i++) {
    const k = (start + i) % count;
    const [a, b, c, d] = [before[kept]!, before[k]!, pushed[kept]!, pushed[k]!];
    const onward = (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) + (b[2] - a[2]) * (d[2] - c[2]);
    if (onward > 0) kept = k;
    standsFor[k] = kept;
  }
  return standsFor;
}

/**
 * Joins the patch's one boundary ring to the margin. See this module's doc for
 * the pairing, the winding, and when intermediate rings are added.
 *
 * @throws {MarginCutError} `emptyPatch`; `notOneRing` if the patch has no or
 * several boundary rings, or one that does not go once round the margin;
 * `ringRunsBackwards` if the ring folds back along the margin by more than
 * 0.05 mm; `notAtTheCut` if it lies away from the cut or leaves out a stretch
 * of the margin.
 * @throws {RangeError} for an invalid cut length or gap.
 */
export function skirtAlongMargin(patch: IndexedMesh, outline: MarginOutline, options: MarginSkirtOptions): MarginSkirtResult {
  const { cutMm, signedDistance, marginalGapMm } = options;
  assertLength('skirtAlongMargin', 'cutMm', cutMm);
  if (!(Number.isFinite(marginalGapMm) && marginalGapMm >= 0)) {
    throw new RangeError(`skirtAlongMargin: marginalGapMm must be finite and >= 0, got ${marginalGapMm}`);
  }
  const margin = outline.loop;
  if (patch.indices.length === 0) throw new MarginCutError('emptyPatch', margin[0]!, 'the cut surface is empty');

  let ring = boundaryRing(patch, outline);
  const arcs = ring.map((v) => outline.foot(patch.positions[v * 3]!, patch.positions[v * 3 + 1]!).arc);
  /** Signed way from one arc to another, the short way round. */
  const way = (from: number, to: number): number => to - from - Math.round(to - from);
  const rounds = Math.round(arcs.reduce((sum, arc, i) => sum + way(arc, arcs[(i + 1) % arcs.length]!), 0));
  if (Math.abs(rounds) !== 1) {
    throw new MarginCutError('notOneRing', vertexOf(patch, ring[0]!), `the cut edge goes round the margin ${rounds} times instead of once`);
  }
  // Seen from above, the ring of a patch that faces up runs counter-clockwise.
  const facesDown = rounds === -1;
  if (facesDown) ring = [...ring].reverse();

  const along = lengthsAlong(margin);
  const ringPoints = ring.map((v) => vertexOf(patch, v));
  assertAtTheCut(ringPoints, outline, cutMm);
  const steps = shortestStrip(ringPoints, margin);
  assertRunsForward(steps, ringPoints, outline, along, cutMm);
  assertNoStretchSkipped(steps, ringPoints, margin, along, cutMm);

  const positions = Array.from(patch.positions);
  const skirt: number[] = [];
  const addTriangle = (a: number, b: number, c: number): void => {
    if (facesDown) skirt.push(a, c, b);
    else skirt.push(a, b, c);
  };

  // One vertex of each intermediate ring on every edge from the ring to the margin,
  // but for those that share one.
  const intermediateRings = plainSkirtEntersDie(steps, ringPoints, margin, options) ? 2 : 0;
  const between = (intermediateRings === 2 ? INTERMEDIATE_RINGS : []).map(({ height, clearance }) => {
    const straight = steps.map(({ upper, lower }) => lerp(margin[lower]!, ringPoints[upper]!, height));
    const pushed = steps.map(({ upper }, k) => pushedOff(straight[k]!, ringPoints[upper]!, clearance * marginalGapMm, signedDistance));
    const standsFor = withoutWayBack(straight, pushed);
    const vertices = pushed.map((p, k) => (standsFor[k] === k ? positions.push(p[0], p[1], p[2]) / 3 - 1 : -1));
    return standsFor.map((k) => vertices[k]!);
  });

  const firstMargin = positions.length / 3;
  for (const p of margin) positions.push(p[0], p[1], p[2]);
  steps.forEach(({ onUpper, upper, lower }, k) => {
    // Down this edge and the next one; they share their upper or lower end.
    const next = (k + 1) % steps.length;
    const here = [ring[upper]!, ...between.map((row) => row[k]!), firstMargin + lower];
    const there = [
      onUpper ? ring[(upper + 1) % ring.length]! : ring[upper]!,
      ...between.map((row) => row[next]!),
      onUpper ? firstMargin + lower : firstMargin + ((lower + 1) % margin.length),
    ];
    for (let level = 0; level + 1 < here.length; level++) {
      if (there[level] !== here[level]) addTriangle(there[level]!, here[level]!, here[level + 1]!);
      if (there[level + 1] !== here[level + 1]) addTriangle(there[level]!, here[level + 1]!, there[level + 1]!);
    }
  });

  const indices = new Uint32Array(patch.indices.length + skirt.length);
  indices.set(patch.indices, 0);
  indices.set(skirt, patch.indices.length);
  return {
    mesh: { positions: Float64Array.from(positions), indices },
    skirtTriangleCount: skirt.length / 3,
    intermediateRings,
    lowestSampleMm: lowestDistance(positions, skirt, cutMm / 3, signedDistance),
  };
}
