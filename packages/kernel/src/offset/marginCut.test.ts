// packages/kernel/src/offset/marginCut.test.ts
//
// The margin-following cut and skirt (ADR-029) on closed-form surfaces, and on
// wavy dies with the kernel's own distance field. Axis = +Z throughout.
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import { buildBvh } from '../bvh/build.ts';
import { buildHalfedge, findNonManifoldVertices } from '../halfedge/build.ts';
import { findBoundaryLoops } from '../halfedge/iterate.ts';
import { analyzeMesh } from '../intake/analyze.ts';
import { weldVertices } from '../intake/weld.ts';
import { findSelfIntersections } from '../intersect/selfIntersect.ts';
import { wavyDieMesh, type WavyDieMeshOptions } from '../margin/marginRidge.test-fixtures.ts';
import { detCos, detHypot, detSin } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import { pointInPolygon2d } from './innerSurfaceSolid.ts';
import { marchingCubes } from './marchingCubes.ts';
import {
  clipAtMargin,
  MARGIN_CUT_LENGTH_MM,
  MarginCutError,
  marginCutLengthMm,
  marginCutValue,
  marginOutline,
  skirtAlongMargin,
  type MarginFoot,
  type MarginOutline,
  type MarginCutErrorReason,
} from './marginCut.ts';

/** A turn of the event loop between tests, so a loaded machine's Vitest worker
 * can report. */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const GAP_MM = 0.02;
const CUT_MM = MARGIN_CUT_LENGTH_MM;

type SignedDistance = (p: Vec3) => { distanceMm: number; foot: Vec3 };
type Triangle = readonly [number, number, number];

function toMesh(points: readonly Vec3[], triangles: readonly Triangle[]): IndexedMesh {
  return { positions: Float64Array.from(points.flat()), indices: Uint32Array.from(triangles.flat()) };
}

function vertexOf(mesh: IndexedMesh, v: number): Vec3 {
  return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
}

function vertexCountOf(mesh: IndexedMesh): number {
  return mesh.positions.length / 3;
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Closed loop at radius `r(a)`, height `z(a)`, counter-clockwise. */
function polarLoop(count: number, r: (a: number) => number, z: (a: number) => number): Vec3[] {
  return Array.from({ length: count }, (_, i) => {
    const a = (2 * Math.PI * i) / count;
    return [r(a) * detCos(a), r(a) * detSin(a), z(a)] as const;
  });
}

const SQUARE: readonly Vec3[] = [[-2, -2, 0], [2, -2, 1], [2, 2, 0], [-2, 2, 3]];

/** Height field over [-half, half]², wound upwards. */
function heightField(half: number, cells: number, z: (x: number, y: number) => number): IndexedMesh {
  const points: Vec3[] = [];
  const triangles: Triangle[] = [];
  const at = (i: number): number => -half + (2 * half * i) / cells;
  for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) points.push([at(i), at(j), z(at(i), at(j))]);
  const row = cells + 1;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const v = j * row + i;
      if ((i + j) % 2 === 0) triangles.push([v, v + 1, v + row + 1], [v, v + row + 1, v + row]);
      else triangles.push([v, v + 1, v + row], [v + 1, v + row + 1, v + row]);
    }
  }
  return toMesh(points, triangles);
}

function boundaryRings(mesh: IndexedMesh): number[][] {
  const halfedges = buildHalfedge(mesh);
  return findBoundaryLoops(halfedges).map((loop) => loop.map((he) => halfedges.vertex[he]!));
}

/** One component, manifold (edges and vertices), consistently wound, nothing
 * degenerate, one boundary loop. */
function expectCleanDisc(mesh: IndexedMesh): void {
  const stats = analyzeMesh(mesh);
  expect(stats.componentCount).toBe(1);
  expect(stats.manifoldEdges).toBe(true);
  expect(stats.degenerateCount).toBe(0);
  expect(findNonManifoldVertices(mesh)).toEqual([]);
  expect(boundaryRings(mesh)).toHaveLength(1);
  const directed = new Set<string>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) directed.add(`${mesh.indices[t + k]!},${mesh.indices[t + ((k + 1) % 3)]!}`);
  }
  expect(directed.size).toBe(mesh.indices.length); // no edge used twice in one direction
}

/** The boundary is the margin: its vertices are the last ones, in the loop's
 * order, with the loop's own bits. */
function expectBoundaryIsMargin(mesh: IndexedMesh, outline: MarginOutline): void {
  const count = outline.loop.length;
  const first = vertexCountOf(mesh) - count;
  for (let i = 0; i < count; i++) {
    for (let d = 0; d < 3; d++) {
      if (!Object.is(mesh.positions[(first + i) * 3 + d], outline.loop[i]![d])) throw new Error(`margin point ${i} moved`);
    }
  }
  const [ring] = boundaryRings(mesh);
  const start = ring!.indexOf(first);
  expect(start).toBeGreaterThanOrEqual(0);
  const rolled = [...ring!.slice(start), ...ring!.slice(0, start)];
  expect(rolled).toEqual(Array.from({ length: count }, (_, i) => first + i));
}

/** Longest stretch of the margin any skirt triangle spans, mm. */
function longestSkirtSpanMm(mesh: IndexedMesh, skirtTriangleCount: number, outline: MarginOutline): number {
  const lengthMm = outline.loop.reduce((sum, p, i) => sum + distance(p, outline.loop[(i + 1) % outline.loop.length]!), 0);
  let longest = 0;
  for (let t = mesh.indices.length / 3 - skirtTriangleCount; t < mesh.indices.length / 3; t++) {
    const arcs = [0, 1, 2].map((k) => {
      const p = vertexOf(mesh, mesh.indices[t * 3 + k]!);
      return outline.foot(p[0], p[1]).arc;
    });
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(arcs[k]! - arcs[(k + 1) % 3]!);
      longest = Math.max(longest, Math.min(d, 1 - d) * lengthMm);
    }
  }
  return longest;
}

function kernelDistance(die: IndexedMesh): SignedDistance {
  const [bvh, pseudonormals] = [buildBvh(die), computePseudonormals(die)];
  return (p) => {
    const nearest = signedClosestPoint(die, bvh, pseudonormals, p);
    return { distanceMm: nearest.signedDistance, foot: nearest.point };
  };
}

/** Smallest signed distance of a dense sampling of the skirt, mm. */
function lowestSkirtDistanceMm(mesh: IndexedMesh, skirtTriangleCount: number, signedDistance: SignedDistance): number {
  const steps = 6;
  let lowest = Infinity;
  for (let t = mesh.indices.length / 3 - skirtTriangleCount; t < mesh.indices.length / 3; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => vertexOf(mesh, mesh.indices[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps - i; j++) {
        const [u, v] = [i / steps, j / steps];
        const p: Vec3 = [
          a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]),
          a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]),
          a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]),
        ];
        lowest = Math.min(lowest, signedDistance(p).distanceMm);
      }
    }
  }
  return lowest;
}

/** Lowest signed distance inside the skirt's triangles, so not on the margin line:
 * at the centres of their parts, none longer than `spacingMm`. */
function lowestInsideSkirtMm(mesh: IndexedMesh, skirtTriangleCount: number, spacingMm: number, signedDistance: SignedDistance): number {
  const triangles = mesh.indices.subarray(mesh.indices.length - skirtTriangleCount * 3);
  let lowest = Infinity;
  for (let base = 0; base < triangles.length; base += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => vertexOf(mesh, triangles[base + k]!)) as [Vec3, Vec3, Vec3];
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

function caught(run: () => unknown): MarginCutError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MarginCutError);
    return error as MarginCutError;
  }
  throw new Error('expected a MarginCutError');
}

// ── A cone die: the wall falls 2 mm per mm of radius from its tip at z = 6 ──

const CONE_TIP_MM = 6;
const CONE_SLOPE = 2;
const CONE_NORMAL = Math.sqrt(1 + CONE_SLOPE * CONE_SLOPE);

const coneDistance: SignedDistance = (p) => {
  const r = Math.hypot(p[0], p[1]);
  const distanceMm = (p[2] - CONE_TIP_MM + CONE_SLOPE * r) / CONE_NORMAL;
  const scale = r > 0 ? (r - (distanceMm * CONE_SLOPE) / CONE_NORMAL) / r : 0;
  return { distanceMm, foot: [p[0] * scale, p[1] * scale, p[2] - distanceMm / CONE_NORMAL] };
};

/** The margin where the cone has radius `r(a)`: on the die, and as wavy as r. */
function coneMargin(r: (a: number) => number, count = 360): Vec3[] {
  return polarLoop(count, r, (a) => CONE_TIP_MM - CONE_SLOPE * r(a));
}

/** Two lows, two highs, `dropMm` between them. */
function wavyConeMargin(dropMm: number): Vec3[] {
  return coneMargin((a) => 2.5 + (dropMm / CONE_SLOPE) * detSin(a) * detSin(a));
}

/** The die's surface moved out by the gap, reaching past every margin. */
function coneIntaglio(cells = 130): IndexedMesh {
  return heightField(3.7, cells, (x, y) => CONE_TIP_MM + GAP_MM * CONE_NORMAL - CONE_SLOPE * Math.hypot(x, y));
}

function skirtOnCone(patch: IndexedMesh, outline: MarginOutline, cutMm = CUT_MM): ReturnType<typeof skirtAlongMargin> {
  return skirtAlongMargin(patch, outline, { cutMm, signedDistance: coneDistance, marginalGapMm: GAP_MM });
}

describe('marginCutLengthMm', () => {
  it('is 0.07 mm, or 1.4 pitches where that is more', () => {
    expect(marginCutLengthMm(0.02)).toBe(0.07);
    expect(marginCutLengthMm(0.05)).toBeCloseTo(0.07, 15);
    expect(marginCutLengthMm(0.1)).toBeCloseTo(0.14, 15);
  });

  it('refuses a pitch that is no length', () => {
    for (const pitch of [0, -1, NaN, Infinity]) expect(() => marginCutLengthMm(pitch)).toThrow(RangeError);
  });
});

describe('marginOutline', () => {
  it('measures a square exactly', () => {
    const outline = marginOutline(SQUARE);
    const lengthMm = Math.sqrt(17) + Math.sqrt(17) + Math.sqrt(25) + Math.sqrt(25);

    const inside = outline.foot(1, -1.5);
    expect(inside.insideMm).toBe(0.5);
    expect(inside.heightMm).toBe(0.75);
    expect(inside.point).toEqual([1, -2, 0.75]);
    expect(inside.arc).toBeCloseTo((0.75 * Math.sqrt(17)) / lengthMm, 15);

    expect(outline.foot(3, 0).insideMm).toBe(-1);
    const corner = outline.foot(5, 6); // 3-4-5 off the corner (2, 2)
    expect(corner.insideMm).toBe(-5);
    expect(corner.point).toEqual([2, 2, 0]);
    expect(outline.foot(-2, 0).insideMm).toBe(0);
  });

  it('measures a circle exactly, up to its polygon', () => {
    const count = 720;
    const outline = marginOutline(polarLoop(count, () => 3, (a) => detSin(a)));
    for (const [radius, k] of [[1, 10], [2.9, 333], [3.4, 555]] as const) {
      const a = (2 * Math.PI * (k + 0.5)) / count; // over the middle of side k
      const foot = outline.foot(radius * detCos(a), radius * detSin(a));
      const apothem = 3 * detCos(Math.PI / count);
      expect(foot.insideMm).toBeCloseTo(apothem - radius, 12);
      expect(foot.heightMm).toBeCloseTo(detSin(a) * detCos(Math.PI / count), 12);
      expect(distance(foot.point, outline.pointAt(foot.arc))).toBeLessThan(1e-12);
    }
  });

  it('gives a reversed loop the same orientation, to the bit', () => {
    const reversed = marginOutline([...SQUARE].reverse());
    expect(reversed.loop).toEqual(marginOutline(SQUARE).loop);
    expect(reversed.loop).toEqual(SQUARE);
  });

  it('takes the lower index where two segments are equally near', () => {
    const outline = marginOutline(SQUARE);
    expect(outline.foot(0, 0).point).toEqual([0, -2, 0.5]); // all four sides
    expect(outline.foot(1, 1).point).toEqual([2, 1, 0.25]); // sides 1 and 2
    expect(outline.foot(-3, -3).arc).toBe(0); // sides 0 and 3 meet there
  });

  it('drops repeated points and keeps arcs below 1', () => {
    const outline = marginOutline([SQUARE[0]!, SQUARE[0]!, SQUARE[1]!, SQUARE[2]!, [2, 2, 1e-8], SQUARE[3]!, SQUARE[0]!]);
    expect(outline.loop).toEqual(SQUARE);
    for (const y of [-2, -2 + 1e-15, -2 - 1e-15]) {
      const { arc } = outline.foot(-2, y);
      expect(arc).toBeGreaterThanOrEqual(0);
      expect(arc).toBeLessThan(1);
    }
  });

  it('walks the loop by arc, wrapping at both ends', () => {
    const outline = marginOutline(SQUARE);
    expect(outline.pointAt(0)).toEqual(SQUARE[0]);
    expect(outline.pointAt(1)).toEqual(SQUARE[0]);
    const quarter = outline.pointAt(0.25);
    expect(distance(outline.pointAt(-0.75), quarter)).toBeLessThan(1e-14);
    expect(distance(outline.pointAt(1.25), quarter)).toBeLessThan(1e-14);
  });

  it('refuses a loop that encloses nothing', () => {
    expect(() => marginOutline([[0, 0, 0], [1, 0, 0]])).toThrow(TypeError);
    expect(() => marginOutline([[0, 0, 0], [1, 0, 0], [2, 0, 5]])).toThrow(TypeError);
    expect(() => marginOutline([[0, 0, 0], [1, 0, 0], [0, NaN, 0]])).toThrow(TypeError);
  });

  it('refuses a point that is no point, instead of repeating its last answer', () => {
    const outline = marginOutline(SQUARE);
    for (const [x, y] of [[NaN, 0], [0, NaN], [Infinity, 0], [0, -Infinity]] as const) {
      expect(() => outline.foot(x, y)).toThrow(RangeError);
    }
    // So far off that squared distances overflow: still the same answer each time.
    outline.foot(1, 1.9);
    const far = outline.foot(1e200, 0);
    outline.foot(-1.9, 1);
    expect(outline.foot(1e200, 0)).toEqual(far);
  });

  /** The definition, without any index. */
  function footByFullScan(loop: readonly Vec3[], x: number, y: number): MarginFoot {
    const count = loop.length;
    const along = [0];
    for (let i = 0; i < count; i++) {
      const [a, b] = [loop[i]!, loop[(i + 1) % count]!];
      along.push(along[i]! + detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    let best = Infinity;
    let segment = 0;
    let at = 0;
    for (let i = 0; i < count; i++) {
      const [a, b] = [loop[i]!, loop[(i + 1) % count]!];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const square = dx * dx + dy * dy;
      const t = square > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / square)) : 0;
      const [ex, ey] = [a[0] + t * dx - x, a[1] + t * dy - y];
      if (ex * ex + ey * ey < best) [best, segment, at] = [ex * ex + ey * ey, i, t];
    }
    const [a, b] = [loop[segment]!, loop[(segment + 1) % count]!];
    const arc = (along[segment]! + at * (along[segment + 1]! - along[segment]!)) / along[count]!;
    const inside = pointInPolygon2d(x, y, loop.map((p) => [p[0], p[1]]));
    const point = at === 1 ? b : lerp(a, b, at);
    return { insideMm: (inside ? 1 : -1) * Math.sqrt(best) || 0, heightMm: point[2], arc: arc < 1 ? arc : 0, point };
  }

  it('answers with the bits of a full scan, near, far, on the line and on the medial axis', () => {
    // Deep bays, so the nearest segment changes abruptly.
    const bays = polarLoop(300, (a) => 3 + 1.2 * detSin(5 * a), (a) => detCos(2 * a));
    const shifted = bays.map((p): Vec3 => [p[0] + 41.3, p[1] - 27.9, p[2] + 12]);
    for (const loop of [SQUARE, bays, shifted]) {
      const outline = marginOutline(loop);
      const [cx, cy] = [0, 1].map((d) => loop.reduce((sum, p) => sum + p[d]!, 0) / loop.length) as [number, number];
      const check = (x: number, y: number): void => {
        const [fast, slow] = [outline.foot(x, y), footByFullScan(outline.loop, x, y)];
        const same = Object.is(fast.insideMm, slow.insideMm) && Object.is(fast.heightMm, slow.heightMm) &&
          Object.is(fast.arc, slow.arc) && fast.point.every((c, d) => Object.is(c, slow.point[d]));
        if (!same) throw new Error(`(${x}, ${y}): ${JSON.stringify(fast)} instead of ${JSON.stringify(slow)}`);
      };
      for (let j = -50; j <= 50; j++) for (let i = -50; i <= 50; i++) check(cx + i * 0.1, cy + j * 0.1);
      for (const [i, p] of loop.entries()) {
        check(p[0], p[1]);
        const middle = lerp(p, loop[(i + 1) % loop.length]!, 0.5);
        check(middle[0], middle[1]);
      }
      fc.assert(fc.property(fc.double({ min: -60, max: 60, noNaN: true }), fc.double({ min: -60, max: 60, noNaN: true }), check), { seed: 9, numRuns: 2000 });
    }
  });
});

describe('marginCutValue', () => {
  it('is the distance inside the outline combined with the height above the margin', () => {
    const outline = marginOutline([[-2, -2, 1], [2, -2, 1], [2, 2, 1], [-2, 2, 1]]);
    expect(marginCutValue(outline, [1.7, 0, 1.4])).toBeCloseTo(0.5, 14); // 0.3 inside, 0.4 above
    expect(marginCutValue(outline, [1.7, 0, 0])).toBeCloseTo(0.3, 14); // below: only the inside counts
    expect(marginCutValue(outline, [2.5, 0, 1.4])).toBeCloseTo(0.4, 14); // outside: only the height counts
    expect(marginCutValue(outline, [2.5, 0, 0.5])).toBe(0);
  });
});

describe('clipAtMargin', () => {
  const surface = coneIntaglio();
  const outline = marginOutline(wavyConeMargin(1.5));
  const patch = clipAtMargin(surface, outline, CUT_MM);

  it('leaves one clean disc above the margin', () => {
    expectCleanDisc(patch);
    expect(vertexCountOf(patch)).toBeGreaterThan(1000);
  });

  it('puts each new vertex where the cut value, interpolated on its edge, is the cut length', () => {
    const originals = new Set(Array.from({ length: vertexCountOf(surface) }, (_, v) => vertexOf(surface, v).join()));
    const crossing = new Map<string, { a: Vec3; b: Vec3; va: number; vb: number }>();
    for (let t = 0; t < surface.indices.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const [i, j] = [surface.indices[t + k]!, surface.indices[t + ((k + 1) % 3)]!];
        const [a, b] = [vertexOf(surface, Math.min(i, j)), vertexOf(surface, Math.max(i, j))];
        const [va, vb] = [marginCutValue(outline, a), marginCutValue(outline, b)];
        if (va >= CUT_MM !== vb >= CUT_MM) crossing.set(`${Math.min(i, j)},${Math.max(i, j)}`, { a, b, va, vb });
      }
    }
    const [ring] = boundaryRings(patch);
    let created = 0;
    for (const v of ring!) {
      const p = vertexOf(patch, v);
      if (originals.has(p.join())) continue; // a surface vertex the crossing fell on
      created++;
      const interpolated = [...crossing.values()].flatMap(({ a, b, va, vb }) => {
        const t = distance(a, p) / distance(a, b);
        return t <= 1 && distance(lerp(a, b, t), p) < 1e-12 ? [va + t * (vb - va)] : [];
      });
      expect(interpolated.length).toBeGreaterThan(0);
      expect(Math.min(...interpolated.map((value) => Math.abs(value - CUT_MM)))).toBeLessThan(1e-9);
    }
    expect(created).toBeGreaterThan(0.9 * ring!.length);
  });

  it('gives the same bytes twice, and keeps its input', () => {
    const before = [surface.positions.slice(), surface.indices.slice()];
    const again = clipAtMargin(surface, outline, CUT_MM);
    expect(Buffer.from(again.positions.buffer).equals(Buffer.from(patch.positions.buffer))).toBe(true);
    expect(Buffer.from(again.indices.buffer).equals(Buffer.from(patch.indices.buffer))).toBe(true);
    expect([surface.positions, surface.indices]).toEqual(before);
  });

  it('drops a second component that does not hold the highest vertex', () => {
    const offset = vertexCountOf(surface);
    const withIsland: IndexedMesh = {
      positions: Float64Array.from([...surface.positions, 9, 0, 5, 10, 0, 5, 9, 1, 5]),
      indices: Uint32Array.from([...surface.indices, offset, offset + 1, offset + 2]),
    };
    expect(marginCutValue(outline, [9, 0, 5])).toBeGreaterThan(CUT_MM);
    expect(clipAtMargin(withIsland, outline, CUT_MM)).toEqual(patch);
  });

  it('neither tears nor degenerates where surface vertices lie on the cut, or a hair off it', () => {
    // A pyramid whose vertex row 30 lies at the cut height all round, outside a
    // small planar margin, so its height alone decides.
    const small = marginOutline([[-0.1, -0.1, 0], [0.1, -0.1, 0], [0.1, 0.1, 0], [-0.1, 0.1, 0]]);
    const pyramid = heightField(1.2, 80, (x, y) => CUT_MM + 0.9 - Math.max(Math.abs(x), Math.abs(y)));
    const hairs = [0, 1e-16, -1e-16, 1e-12, -1e-12, 1e-9, -1e-9, 3e-7, -3e-7, 1e-6, -1e-6, 2e-5, -2e-5, 1e-4, -1e-4];
    for (const stride of [1, 2, 4, 7]) {
      const positions = pyramid.positions.slice();
      let touched = 0;
      for (let v = 0; v < positions.length / 3; v++) {
        if (Math.abs(positions[v * 3 + 2]! - CUT_MM) < 1e-9) positions[v * 3 + 2] = CUT_MM + hairs[(touched++ * stride) % hairs.length]!;
      }
      expect(touched).toBe(240);
      const clipped = clipAtMargin({ positions, indices: pyramid.indices }, small, CUT_MM);
      expectCleanDisc(clipped);
      for (const v of boundaryRings(clipped)[0]!) expect(Math.abs(vertexOf(clipped, v)[2] - CUT_MM)).toBeLessThan(1.1e-5);
    }
  });

  it('separates two hills that touch in one vertex on the cut', () => {
    const small = marginOutline([[-0.01, 0.9, 0], [0.01, 0.9, 0], [0, 0.92, 0]]);
    // Hills along ±x, valleys along ±y, the saddle exactly on the cut; +x is higher.
    const saddle = heightField(0.8, 16, (x, y) => CUT_MM + (0.4 - x * x) * x * x - y * y + (x > 0 ? 0.1 * x * x : 0));
    const clipped = clipAtMargin(saddle, small, CUT_MM);
    expect(findNonManifoldVertices(clipped)).toEqual([]);
    expect(analyzeMesh(clipped).componentCount).toBe(1);
    for (let v = 0; v < vertexCountOf(clipped); v++) expect(vertexOf(clipped, v)[0]).toBeGreaterThanOrEqual(0);
  });

  it('throws emptyPatch when nothing lies above the cut', () => {
    const low = heightField(3, 10, () => -1);
    const outside = marginOutline(SQUARE.map((p): Vec3 => [p[0] + 50, p[1], p[2]]));
    const error = caught(() => clipAtMargin(low, outside, CUT_MM));
    expect(error.reason).toBe('emptyPatch');
    expect(error.pointMm).toEqual([-3, -3, -1]); // the highest vertex, lowest index first
    expect(caught(() => clipAtMargin(toMesh([], []), outside, CUT_MM)).reason).toBe('emptyPatch');
  });

  /** The triangles of `mesh` whose corners all pass. */
  function part(mesh: IndexedMesh, keep: (p: Vec3) => boolean): IndexedMesh {
    const kept: Triangle[] = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const corners = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!] as const;
      if (corners.every((v) => keep(vertexOf(mesh, v)))) kept.push(corners);
    }
    return { positions: mesh.positions, indices: Uint32Array.from(kept.flat()) };
  }

  it.each([2.3, 2, 1.5])('refuses a surface that ends above the cut, at x = %d', (end) => {
    const planar = marginOutline(coneMargin(() => 2.5));
    const error = caught(() => clipAtMargin(part(surface, (p) => p[0] <= end), planar, CUT_MM));
    expect(error.reason).toBe('notAtTheCut');
    // The point is on the surface's own edge, above the cut.
    expect(error.pointMm[0]).toBeGreaterThan(end - 0.1);
    expect(marginCutValue(planar, error.pointMm)).toBeGreaterThan(CUT_MM);
  });

  it('refuses a surface with a hole above the cut', () => {
    const error = caught(() => clipAtMargin(part(surface, (p) => Math.hypot(p[0] - 1, p[1]) > 0.2), outline, CUT_MM));
    expect(error.reason).toBe('notAtTheCut');
    expect(distance(error.pointMm, [1, 0, error.pointMm[2]])).toBeLessThan(0.35);
  });

  it('accepts a surface that ends below the cut', () => {
    const planar = marginOutline(coneMargin(() => 2.5));
    expectCleanDisc(clipAtMargin(part(surface, (p) => p[0] <= 2.6), planar, CUT_MM));
  });

  it('refuses vertices that are no points', () => {
    for (const d of [0, 1, 2]) {
      const positions = surface.positions.slice();
      positions[300 + d] = d === 1 ? Infinity : NaN;
      expect(() => clipAtMargin({ positions, indices: surface.indices }, outline, CUT_MM)).toThrow(RangeError);
    }
  });

  it('refuses a cut length that is no length', () => {
    for (const cutMm of [0, -1, NaN, Infinity]) expect(() => clipAtMargin(surface, outline, cutMm)).toThrow(RangeError);
  });
});

describe('skirtAlongMargin', () => {
  it.each([0, 0.5, 1.5])('joins the cut to the exact margin on a cone, margin drop %d mm', (dropMm) => {
    const outline = marginOutline(wavyConeMargin(dropMm));
    const patch = clipAtMargin(coneIntaglio(), outline, CUT_MM);
    const { mesh, skirtTriangleCount, intermediateRings } = skirtOnCone(patch, outline);
    const lowestSampleMm = lowestInsideSkirtMm(mesh, skirtTriangleCount, CUT_MM / 3, coneDistance);

    expect(intermediateRings).toBe(0);
    expect(lowestSampleMm).toBeGreaterThan(0); // off the margin's own line, a clean die is clear
    expect(lowestSampleMm).toBeLessThan(GAP_MM / 3);
    expect(skirtTriangleCount).toBe((mesh.indices.length - patch.indices.length) / 3);
    expect(skirtTriangleCount).toBe(boundaryRings(patch)[0]!.length + outline.loop.length);
    expect(mesh.positions.subarray(0, patch.positions.length)).toEqual(patch.positions);
    expect(mesh.indices.subarray(0, patch.indices.length)).toEqual(patch.indices);
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
    expect(longestSkirtSpanMm(mesh, skirtTriangleCount, outline)).toBeLessThan(1);
    expect(lowestSkirtDistanceMm(mesh, skirtTriangleCount, coneDistance)).toBeGreaterThan(-1e-3);
  });

  it('gives the same bytes twice', () => {
    const outline = marginOutline(wavyConeMargin(1.5));
    const patch = clipAtMargin(coneIntaglio(), outline, CUT_MM);
    const [one, two] = [skirtOnCone(patch, outline).mesh, skirtOnCone(patch, outline).mesh];
    expect(Buffer.from(one.positions.buffer).equals(Buffer.from(two.positions.buffer))).toBe(true);
    expect(Buffer.from(one.indices.buffer).equals(Buffer.from(two.indices.buffer))).toBe(true);
  });

  it('follows the winding of a patch that faces down', () => {
    const outline = marginOutline(wavyConeMargin(0.5));
    const patch = clipAtMargin(coneIntaglio(), outline, CUT_MM);
    const indices = patch.indices.slice();
    for (let t = 0; t < indices.length; t += 3) [indices[t], indices[t + 1]] = [indices[t + 1]!, indices[t]!];
    const down = skirtOnCone({ positions: patch.positions, indices }, outline).mesh;
    expectCleanDisc(down);
    expect(down.positions).toEqual(skirtOnCone(patch, outline).mesh.positions);
  });

  // ── A die that bulges: a disc with a round rim, the margin under the rim ──

  const DISC_MM = 3;
  const RIM_MM = 0.3;
  const COARSE_CUT_MM = marginCutLengthMm(0.1);

  const rimDistance: SignedDistance = (p) => {
    const r = Math.hypot(p[0], p[1]);
    if (r <= DISC_MM) return { distanceMm: Math.abs(p[2]) - RIM_MM, foot: [p[0], p[1], p[2] < 0 ? -RIM_MM : RIM_MM] };
    const fromRim = Math.hypot(r - DISC_MM, p[2]);
    const footRadius = DISC_MM + (RIM_MM * (r - DISC_MM)) / fromRim;
    return { distanceMm: fromRim - RIM_MM, foot: [(p[0] / r) * footRadius, (p[1] / r) * footRadius, (RIM_MM * p[2]) / fromRim] };
  };

  /** Margin on the rim, at `degrees(a)` below its widest circle. */
  function rimMargin(degrees: (a: number) => number): Vec3[] {
    const angle = (a: number): number => (degrees(a) * Math.PI) / 180;
    return polarLoop(400, (a) => DISC_MM + RIM_MM * detCos(angle(a)), (a) => -RIM_MM * detSin(angle(a)));
  }

  /** The disc moved out by the gap and draft-closed: round above the widest
   * circle, a cylinder below it. */
  function rimIntaglio(): IndexedMesh {
    const outer = RIM_MM + GAP_MM;
    const profile: [number, number][] = [1, 2, DISC_MM].map((r) => [r, outer]);
    for (let i = 1; i <= 16; i++) {
      const a = (Math.PI / 2) * (1 - i / 16);
      profile.push([DISC_MM + outer * detCos(a), outer * detSin(a)]);
    }
    for (let i = 1; i <= 12; i++) profile.push([DISC_MM + outer, -0.05 * i]);
    const around = 300;
    const points: Vec3[] = [[0, 0, outer]];
    const triangles: Triangle[] = [];
    profile.forEach(([r, z], ring) => {
      for (let i = 0; i < around; i++) {
        const a = (2 * Math.PI * i) / around;
        points.push([r * detCos(a), r * detSin(a), z]);
        const next = (i + 1) % around;
        const [p, q] = [1 + ring * around + i, 1 + ring * around + next];
        if (ring === 0) triangles.push([0, p, q]);
        else triangles.push([p - around, p, q], [p - around, q, q - around]);
      }
    });
    return toMesh(points, triangles);
  }

  function skirtOnRim(degrees: (a: number) => number, cutMm: number, signedDistance = rimDistance): ReturnType<typeof skirtAlongMargin> & { outline: MarginOutline } {
    const outline = marginOutline(rimMargin(degrees));
    const patch = clipAtMargin(rimIntaglio(), outline, cutMm);
    const options = { cutMm, signedDistance, marginalGapMm: GAP_MM };
    return { ...skirtAlongMargin(patch, outline, options), outline };
  }

  it('moves the skirt off a die that bulges past the straight one', () => {
    // Up to 35° below the widest circle, the straight line from the margin to
    // the coarse cut goes through the rim.
    const { mesh, skirtTriangleCount, intermediateRings, outline } = skirtOnRim((a) => 20 + 15 * detCos(a), COARSE_CUT_MM);
    expect(intermediateRings).toBe(2);
    expect(lowestSkirtDistanceMm(mesh, skirtTriangleCount, rimDistance)).toBeGreaterThan(-1e-3);
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
    // Upper ring first. Both clear the die, and stay under the patch's level.
    const patchVertices = vertexCountOf(clipAtMargin(rimIntaglio(), outline, COARSE_CUT_MM));
    const ends = vertexCountOf(mesh) - outline.loop.length;
    expect(ends).toBeGreaterThan(patchVertices);
    for (let v = patchVertices; v < ends; v++) {
      const { distanceMm } = rimDistance(vertexOf(mesh, v));
      const clearance = v < (patchVertices + ends) / 2 ? 2 / 3 : 1 / 2;
      expect(distanceMm).toBeGreaterThan(clearance * GAP_MM - 1e-5);
      expect(distanceMm).toBeLessThan(0.9 * GAP_MM);
    }
  });

  it('adds no ring on the same die where the straight skirt stays off it', () => {
    const { intermediateRings, mesh, skirtTriangleCount } = skirtOnRim((a) => 5 + 5 * detCos(a), CUT_MM);
    expect(intermediateRings).toBe(0);
    expect(lowestSkirtDistanceMm(mesh, skirtTriangleCount, rimDistance)).toBeGreaterThan(-1e-3);
  });

  it('does the same with the kernel\'s distance to a mesh of that die', () => {
    const profile: [number, number][] = [[DISC_MM / 2, RIM_MM]];
    for (let i = 0; i <= 90; i++) {
      const a = Math.PI * (0.5 - i / 90);
      profile.push([DISC_MM + RIM_MM * detCos(a), RIM_MM * detSin(a)]);
    }
    profile.push([DISC_MM / 2, -RIM_MM]);
    const around = 400;
    const points: Vec3[] = [[0, 0, RIM_MM], [0, 0, -RIM_MM]];
    const triangles: Triangle[] = [];
    const at = (ring: number, i: number): number => 2 + ring * around + (i % around);
    profile.forEach(([r, z], ring) => {
      for (let i = 0; i < around; i++) {
        const a = (2 * Math.PI * i) / around;
        points.push([r * detCos(a), r * detSin(a), z]);
        if (ring === 0) triangles.push([0, at(0, i), at(0, i + 1)]);
        else triangles.push([at(ring - 1, i), at(ring, i), at(ring, i + 1)], [at(ring - 1, i), at(ring, i + 1), at(ring - 1, i + 1)]);
        if (ring === profile.length - 1) triangles.push([1, at(ring, i + 1), at(ring, i)]);
      }
    });
    const die = toMesh(points, triangles);
    expect(analyzeMesh(die).signedVolumeMm3).toBeGreaterThan(0);
    const signedDistance = kernelDistance(die);
    const { mesh, skirtTriangleCount, intermediateRings, outline } =
      skirtOnRim((a) => 20 + 15 * detCos(a), COARSE_CUT_MM, signedDistance);
    expect(intermediateRings).toBe(2);
    expect(lowestInsideSkirtMm(mesh, skirtTriangleCount, COARSE_CUT_MM / 3, signedDistance)).toBeGreaterThan(-1e-3);
    expect(lowestSkirtDistanceMm(mesh, skirtTriangleCount, signedDistance)).toBeGreaterThan(-1e-3);
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
  });

  // ── Refusals ──────────────────────────────────────────────────────────

  /** Points on the cut of a planar margin of radius 3, at these angles. */
  const RING_RADIUS_MM = 2.95;
  const RING_HEIGHT_MM = Math.sqrt(CUT_MM * CUT_MM - 0.05 * 0.05);
  const FOLD: Vec3 = [0, RING_RADIUS_MM, RING_HEIGHT_MM];
  /** A cone-shaped fan over a ring through those points. */
  function fan(angles: readonly number[]): IndexedMesh {
    const ring = angles.map((a): Vec3 => [RING_RADIUS_MM * detCos(a), RING_RADIUS_MM * detSin(a), RING_HEIGHT_MM]);
    return toMesh([...ring, [0, 0, 3]], ring.map((_, i) => [i, (i + 1) % ring.length, ring.length] as const));
  }
  const RING_STEPS = 300;
  const evenAngles = Array.from({ length: RING_STEPS }, (_, i) => (2 * Math.PI * i) / RING_STEPS);
  /** The ring runs back by `backMm` along the margin at 90°, in short steps. */
  function foldedAngles(backMm: number): number[] {
    return evenAngles.flatMap((a, i) =>
      i === RING_STEPS / 4 ? [a, ...[0.25, 0.5, 0.75, 1, 0.77, 0.52, 0.27].map((s) => a - (s * backMm) / 3)] : [a],
    );
  }
  const circle = marginOutline(polarLoop(360, () => 3, () => 0));
  const farDie: SignedDistance = (p) => ({ distanceMm: 1, foot: [p[0], p[1], p[2] - 1] });
  /** A die that touches the skirt over `circle` only with a thin round bead,
   * centred at angle `a` or all round, `height` of the way up the skirt. */
  function bead(height: number, radiusMm: number, a?: number): SignedDistance {
    const [r, z] = [3 - height * 0.05, height * RING_HEIGHT_MM];
    return (p) => {
      const at = a ?? Math.atan2(p[1], p[0]);
      const centre: Vec3 = [r * Math.cos(at), r * Math.sin(at), z];
      const d = distance(p, centre);
      const foot = d > 0 ? lerp(centre, p, radiusMm / d) : ([centre[0], centre[1], z + radiusMm] as const);
      return { distanceMm: d - radiusMm, foot };
    };
  }
  function skirtOnCircle(angles: readonly number[], signedDistance = farDie): ReturnType<typeof skirtAlongMargin> {
    return skirtAlongMargin(fan(angles), circle, { cutMm: CUT_MM, signedDistance, marginalGapMm: GAP_MM });
  }

  it('refuses a ring folded back by 0.3 mm, and says where', () => {
    const error = caught(() => skirtOnCircle(foldedAngles(0.3)));
    expect(error.name).toBe('MarginCutError');
    expect(error.reason).toBe('ringRunsBackwards');
    expect(distance(error.pointMm, FOLD)).toBeLessThan(0.31);
  });

  it('finds the fold wherever the ring starts', () => {
    const angles = foldedAngles(0.3);
    for (const shift of [70, 77, 79, 82, 90]) {
      const error = caught(() => skirtOnCircle([...angles.slice(shift), ...angles.slice(0, shift)]));
      expect(error.reason).toBe('ringRunsBackwards');
      expect(distance(error.pointMm, FOLD)).toBeLessThan(0.31);
    }
  });

  it('finds a single backward step at the edge that closes the ring', () => {
    // From 90° once round and 0.3 mm on: only the closing edge runs back.
    const angles = [...evenAngles.map((a) => a + Math.PI / 2), ...[0, 1, 2, 3, 4].map((k) => 2.5 * Math.PI + k * 0.025)];
    const error = caught(() => skirtOnCircle(angles));
    expect(error.reason).toBe('ringRunsBackwards');
    expect(distance(error.pointMm, FOLD)).toBeLessThan(0.31);
  });

  it('adds up a fold on both sides of where the strip starts', () => {
    // 0.07 mm backwards. The vertex halfway is nearest to the margin of all, so
    // the strip starts there, with 0.035 mm of the fold on either side.
    const angles = foldedAngles(0.07);
    const halfway = RING_STEPS / 4 + 2;
    const patch = fan(angles);
    patch.positions[halfway * 3] = (RING_RADIUS_MM + 0.01) * detCos(angles[halfway]!);
    patch.positions[halfway * 3 + 1] = (RING_RADIUS_MM + 0.01) * detSin(angles[halfway]!);
    expect(caught(() => skirtOnCone(patch, circle)).reason).toBe('ringRunsBackwards');
  });

  it('accepts 0.049 mm backwards and refuses 0.051 mm', () => {
    const { mesh } = skirtOnCircle(foldedAngles(0.049));
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, circle);
    expect(caught(() => skirtOnCircle(foldedAngles(0.051))).reason).toBe('ringRunsBackwards');
  });

  it('joins a small backward step to margin points that do not run back', () => {
    const backMm = 0.04;
    const angles = foldedAngles(backMm);
    const { mesh, skirtTriangleCount } = skirtOnCircle(angles);
    const firstMargin = angles.length + 1; // after the ring and the fan's tip
    const joined = angles.map(() => new Set<number>());
    for (let base = mesh.indices.length - 3 * skirtTriangleCount; base < mesh.indices.length; base += 3) {
      const corners = [...mesh.indices.subarray(base, base + 3)];
      for (const v of corners) if (v < firstMargin) for (const m of corners) if (m >= firstMargin) joined[v]!.add(m - firstMargin);
    }
    const stepMm = (6 * Math.PI) / 360;
    let previous = 0;
    for (let i = RING_STEPS / 4 - 3; i < RING_STEPS / 4 + 12; i++) {
      const [lowest, highest] = [Math.min(...joined[i]!), Math.max(...joined[i]!)];
      expect(lowest).toBeGreaterThanOrEqual(previous);
      for (const m of [lowest, highest]) expect(Math.abs(m * stepMm - angles[i]! * 3)).toBeLessThan(backMm / 2 + stepMm);
      previous = highest;
    }
  });

  /** A kite of margin, 3 mm along each side of its corner at the origin, which
   * opens by `degrees` around +X; and points 0.05 mm inside its sides. */
  function kite(degrees: number): { loop: Vec3[]; inside: (p: Vec3) => Vec3; half: number } {
    const half = (degrees * Math.PI) / 360;
    const [left, far, right]: Vec3[] = [
      [3 * Math.cos(half), 3 * Math.sin(half), 0], [3 / Math.cos(half), 0, 0], [3 * Math.cos(half), -3 * Math.sin(half), 0],
    ];
    const inradius = 3 * Math.tan(half);
    const centre = inradius / Math.sin(half);
    const inside = (p: Vec3): Vec3 => lerp([centre, 0, RING_HEIGHT_MM], [p[0], p[1], RING_HEIGHT_MM], 1 - 0.05 / inradius);
    const side = (a: Vec3, b: Vec3): Vec3[] => Array.from({ length: 60 }, (_, k) => lerp(a, b, k / 60));
    const tip: Vec3 = [0, 0, 0];
    return { loop: [...side(tip, right!), ...side(right!, far!), ...side(far!, left!), ...side(left!, tip)], inside, half };
  }

  it.each([35, 45, 60, 90, 120])('follows a corner of %d° where the ring wavers across its bisector', (degrees) => {
    // The ring runs forward, but near its tip two of its vertices lie a
    // micrometre on the wrong side: their nearest margin points jump back.
    const { loop, inside, half } = kite(degrees);
    const outline = marginOutline(loop);
    const ring = loop.map(inside);
    const tip = ring[0]!;
    const waver = [[0.004, -0.002], [0.002, 0.001]].map(([x, y]): Vec3 => [tip[0] + x!, y! * Math.tan(half), tip[2]]);
    const points = [...ring.slice(1), ...waver, tip];
    const arcs = [...waver, tip].map((p) => outline.foot(p[0], p[1]).arc);
    expect(arcs[0]).toBeLessThan(0.1);
    expect(arcs[1]).toBeGreaterThan(0.9);

    const patch = toMesh([...points, [1.5 / Math.cos(half), 0, 2]], points.map((_, i) => [i, (i + 1) % points.length, points.length] as const));
    const { mesh } = skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
  });

  it('joins ring and margin the same way wherever the ring starts', () => {
    // The ring of the 45° corner above, on its way in along the left side. The
    // vertex that strays across the bisector is a bad place to begin the strip:
    // its nearest margin point is on the right side, behind the corner.
    const { loop, inside, half } = kite(45);
    const outline = marginOutline(loop);
    const ring = loop.map(inside);
    const tip = ring[0]!;
    const stray: Vec3 = [tip[0] + 0.004, -0.002 * Math.tan(half), tip[2]];
    const points = [stray, tip, ...ring.slice(1)];
    expect(outline.foot(stray[0], stray[1]).arc).toBeLessThan(0.1);

    const joinsFrom = (start: number): string[] => {
      const turned = [...points.slice(start), ...points.slice(0, start)];
      const patch = toMesh([...turned, [1.5 / Math.cos(half), 0, 2]], turned.map((_, i) => [i, (i + 1) % turned.length, turned.length] as const));
      const { mesh, skirtTriangleCount } = skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
      const joins = new Set<string>();
      for (let base = mesh.indices.length - 3 * skirtTriangleCount; base < mesh.indices.length; base += 3) {
        const corners = [...mesh.indices.subarray(base, base + 3)];
        for (const v of corners) for (const m of corners) if (v < turned.length && m > turned.length) joins.add(`${vertexOf(mesh, v).join()} ${m}`);
      }
      return [...joins].sort();
    };
    const joins = joinsFrom(100);
    expect(joins).toHaveLength(points.length + outline.loop.length);
    for (const start of [0, 1, 2]) expect(joinsFrom(start)).toEqual(joins);
  });

  it('judges a fold by the way the margin runs, not by its teeth', () => {
    // Fourteen teeth, 0.03 mm high and 0.06 mm apart. The ring wavers by 0.04 mm
    // against them: forward along the margin, backward along each flank.
    const flanks = 28;
    const step = 0.03 / 3;
    const toothed = (radius: number, z: number, height: number): Vec3[] => {
      const from = Math.PI / 2 - (step * flanks) / 2;
      const teeth = Array.from({ length: flanks + 1 }, (_, i) => ({ a: from + step * i, z: z + (i % 2) * height }));
      const rest = Array.from({ length: 399 }, (_, i) => ({ a: from + step * flanks + ((2 * Math.PI - step * flanks) * (i + 1)) / 400, z }));
      return [...teeth, ...rest].map((p) => [radius * detCos(p.a), radius * detSin(p.a), p.z]);
    };
    const outline = marginOutline(toothed(3, 0, 0.03));
    const ring = toothed(RING_RADIUS_MM, RING_HEIGHT_MM, -0.04);
    const patch = toMesh([...ring, [0, 0, 3]], ring.map((_, i) => [i, (i + 1) % ring.length, ring.length] as const));
    const { mesh } = skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
  });

  it.each([
    { degrees: 45, slope: -1.2 },
    { degrees: 60, slope: 1.2 },
  ])('does not cross itself beside a notch of $degrees° in a margin that climbs by $slope', ({ degrees, slope }) => {
    const w = 1.2 * Math.tan((degrees * Math.PI) / 360);
    const corners = [[0, 0], [1.2, w], [1.2, w + 0.8], [-0.8, w + 0.8], [-0.8, -w - 0.8], [1.2, -w - 0.8], [1.2, -w]]
      .map(([x, y]): Vec3 => [x!, y!, slope * x!]);
    const outline = marginOutline(corners.flatMap((a, i) =>
      Array.from({ length: 24 }, (_, k) => lerp(a, corners[(i + 1) % corners.length]!, k / 24))));
    const half = Math.max(w + 1, 1.4);
    const surface = heightField(half, Math.ceil((2 * half) / 0.03), (x, y) => {
      const { insideMm, heightMm } = outline.foot(x, y);
      return (insideMm < 0 ? heightMm : slope * x) + GAP_MM + insideMm;
    });
    const patch = clipAtMargin(surface, outline, CUT_MM);
    const { mesh } = skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
  });

  it('refuses a short edge that passes over more than 1 mm of the margin', () => {
    // A slot 0.12 mm wide leaves the circle; the ring runs past its mouth.
    const slotted = (lengthMm: number): MarginOutline => {
      const mouth = Math.asin(0.06 / 3);
      const arc = Array.from({ length: 359 }, (_, i): Vec3 => {
        const a = mouth + ((2 * Math.PI - 2 * mouth) * i) / 358;
        return [3 * Math.cos(a), 3 * Math.sin(a), 0];
      });
      const x = 3 * Math.cos(mouth) + lengthMm;
      return marginOutline([...arc, [x, -0.06, 0], [x, 0.06, 0]]);
    };
    const run = (lengthMm: number) => (): unknown =>
      skirtAlongMargin(fan(evenAngles), slotted(lengthMm), { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    expect(run(0.3)).not.toThrow();
    const error = caught(run(0.6));
    expect(error.reason).toBe('notAtTheCut');
    expect(error.message).toContain('passes over');
    expect(distance(error.pointMm, [RING_RADIUS_MM, 0, RING_HEIGHT_MM])).toBeLessThan(0.1);
  });

  it('allows a ring on a steep margin the height that the margin climbs nearby', () => {
    // A bump of 0.06 mm on the ring: above the limit for a level margin, and
    // within it where the margin climbs by 2.
    const run = (slope: number) => (): unknown => {
      const outline = marginOutline(polarLoop(360, () => 3, (a) => slope * 3 * detCos(a)));
      const ring = Array.from({ length: 900 }, (_, i): Vec3 => {
        const a = (2 * Math.PI * i) / 900;
        const [x, y] = [RING_RADIUS_MM * detCos(a), RING_RADIUS_MM * detSin(a)];
        return [x, y, outline.foot(x, y).heightMm + RING_HEIGHT_MM + 0.06 * Math.max(0, 1 - Math.abs(i - 225) / 5)];
      });
      const patch = toMesh([...ring, [0, 0, 8]], ring.map((_, i) => [i, (i + 1) % ring.length, ring.length] as const));
      return skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    };
    expect(run(2)).not.toThrow();
    const error = caught(run(0));
    expect(error.reason).toBe('notAtTheCut');
    expect(error.message).toContain('instead of');
  });

  it.each([1 / 3, 2 / 3])('sees a bead that only the curve at height %d meets', (height) => {
    // The other curve is CUT_MM / 3 away, more than twice the bead's radius.
    expect(skirtOnCircle(evenAngles, bead(height, 0.01)).intermediateRings).toBe(2);
  });

  // Seen on a real tooth at a 0.02 mm pitch: the nearest die point jumps across
  // the valley between two vertices of the cut, and each is pushed over the other.
  it.each([0.1, 0.3, 1, 3])('keeps the skirt in order where the cut has vertices %d µm apart in a valley of the die', (apartUm) => {
    const half = apartUm / 2000 / RING_RADIUS_MM;
    const spread = 0.015 / RING_RADIUS_MM;
    const [left, right] = [bead(0.5, 0.018, Math.PI / 2 + spread), bead(0.5, 0.018, Math.PI / 2 - spread)];
    const valley: SignedDistance = (p) => {
      const [a, b] = [left(p), right(p)];
      return a.distanceMm <= b.distanceMm ? a : b;
    };
    const angles = evenAngles.flatMap((a, i) => (i === RING_STEPS / 4 ? [a - half, a + half] : [a]));
    const { mesh, intermediateRings } = skirtOnCircle(angles, valley);
    expect(intermediateRings).toBe(2);
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, circle);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
  });

  it('leaves a penetration between the two curves of the intermediate rings', () => {
    // Between the two curves, so the skirt stays plain and goes through it.
    const die = bead(1 / 2, 0.01);
    const { mesh, skirtTriangleCount, intermediateRings } = skirtOnCircle(evenAngles, die);
    const lowestSampleMm = lowestInsideSkirtMm(mesh, skirtTriangleCount, CUT_MM / 3, die);
    expect(intermediateRings).toBe(0);
    expect(lowestSampleMm).toBeLessThan(-0.001); // samples need not hit the deepest point
    expect(lowestSampleMm).toBeGreaterThanOrEqual(-0.01);
  });

  it.each([0.5, 1.5, 4.5])('refuses a ring that skips %d mm of the margin', (skippedMm) => {
    const angles = evenAngles.filter((a) => Math.abs(a - Math.PI / 2) > skippedMm / 6);
    const error = caught(() => skirtOnCircle(angles));
    expect(error.reason).toBe('notAtTheCut');
    expect(Math.abs(distance(error.pointMm, FOLD) - skippedMm / 2)).toBeLessThan(0.3);
  });

  it('refuses a ring that lies above the cut', () => {
    const patch = fan(evenAngles);
    for (let i = 0; i < 40; i++) patch.positions[i * 3 + 2]! += 0.5 * Math.sin((Math.PI * i) / 40);
    const error = caught(() => skirtOnCone(patch, circle));
    expect(error.reason).toBe('notAtTheCut');
    expect(error.pointMm[2]).toBeCloseTo(RING_HEIGHT_MM + 0.5, 6);
  });

  it.each([
    { name: 'convex corners', corners: 4, inner: 1, lift: 0 },
    { name: 'convex corners, steps in height', corners: 4, inner: 1, lift: 0.6 },
    { name: 'sharp convex and concave corners', corners: 5, inner: 0.6, lift: 0 },
    { name: 'sharp convex and concave corners, wavy', corners: 5, inner: 0.6, lift: 0.6 },
  ])('follows a margin with $name', ({ corners, inner, lift }) => {
    // A regular polygon, or a star whose notches lie at `inner` of its radius.
    const tips = Array.from({ length: inner === 1 ? corners : 2 * corners }, (_, i, all = inner === 1 ? corners : 2 * corners): Vec3 => {
      const a = (2 * Math.PI * i) / all + 0.1;
      const r = i % 2 === 1 ? 2.8 * inner : 2.8;
      return [r * detCos(a), r * detSin(a), i % 2 === 1 ? lift : 0];
    });
    const loop = tips.flatMap((a, i) => Array.from({ length: 60 }, (_, k) => lerp(a, tips[(i + 1) % tips.length]!, k / 60)));
    const outline = marginOutline(loop);
    // A dome over the margin, so gentle that its mesh edges stay in one cell.
    const dome = heightField(3.2, 128, (x, y) => {
      const { insideMm, heightMm } = outline.foot(x, y);
      return heightMm + GAP_MM + 0.5 * insideMm;
    });
    const patch = clipAtMargin(dome, outline, CUT_MM);
    const { mesh, skirtTriangleCount } = skirtAlongMargin(patch, outline, { cutMm: CUT_MM, signedDistance: farDie, marginalGapMm: GAP_MM });
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(longestSkirtSpanMm(mesh, skirtTriangleCount, outline)).toBeLessThan(1);
  });

  it('refuses two rings, no ring, and a ring that does not go round the margin', () => {
    const outline = marginOutline(wavyConeMargin(0.5));
    const patch = clipAtMargin(coneIntaglio(), outline, CUT_MM);
    // Take one triangle out at the top.
    const heights = Array.from(patch.indices, (v) => vertexOf(patch, v)[2]);
    const base = 3 * Math.floor(heights.indexOf(Math.max(...heights)) / 3);
    const lost = vertexOf(patch, patch.indices[base]!);
    const holed: IndexedMesh = {
      positions: patch.positions,
      indices: patch.indices.filter((_, corner) => corner < base || corner >= base + 3),
    };
    expect(boundaryRings(holed)).toHaveLength(2);
    const two = caught(() => skirtOnCone(holed, outline));
    expect(two.reason).toBe('notOneRing');
    expect(distance(two.pointMm, lost)).toBeLessThan(0.2); // at the hole, not at the margin

    const closed = toMesh([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]]);
    expect(caught(() => skirtOnCone(closed, outline)).reason).toBe('notOneRing');

    const beside = toMesh([[2, 0, 5], [2.2, 0, 5], [2, 0.2, 5]], [[0, 1, 2]]);
    expect(caught(() => skirtOnCone(beside, outline)).reason).toBe('notOneRing');
  });

  it('throws emptyPatch for a patch without triangles', () => {
    expect(caught(() => skirtOnCone(toMesh([], []), circle)).reason).toBe('emptyPatch');
  });

  it('refuses lengths that are none', () => {
    const patch = fan(evenAngles);
    const run = (cutMm: number, marginalGapMm: number) => () =>
      skirtAlongMargin(patch, circle, { cutMm, marginalGapMm, signedDistance: coneDistance });
    expect(run(0, GAP_MM)).toThrow(RangeError);
    expect(run(NaN, GAP_MM)).toThrow(RangeError);
    expect(run(CUT_MM, -0.01)).toThrow(RangeError);
    expect(run(CUT_MM, NaN)).toThrow(RangeError);
  });

  it('stays manifold with the margin as its boundary on random smooth margins', () => {
    const surface = coneIntaglio(75); // pitch 0.1
    const harmonic = fc.record({
      amplitude: fc.double({ min: 0, max: 1, noNaN: true }),
      phase: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
    });
    fc.assert(
      fc.property(
        fc.tuple(harmonic, harmonic, harmonic),
        fc.double({ min: 0, max: 2, noNaN: true }),
        fc.integer({ min: 120, max: 500 }),
        fc.boolean(),
        (harmonics, dropMm, count, reversed) => {
          const wave = (a: number): number =>
            harmonics.reduce((sum, { amplitude, phase }, k) => sum + (amplitude / (k + 1)) * detSin((k + 1) * a + phase), 0);
          const values = Array.from({ length: 360 }, (_, i) => wave((2 * Math.PI * i) / 360));
          const [low, high] = [Math.min(...values), Math.max(...values)];
          const scale = high - low > 1e-3 ? dropMm / CONE_SLOPE / (high - low) : 0;
          const loop = coneMargin((a) => 2.4 + scale * (wave(a) - low), count);
          const outline = marginOutline(reversed ? loop.reverse() : loop);
          const cutMm = marginCutLengthMm(0.1);
          const { mesh, skirtTriangleCount } = skirtOnCone(clipAtMargin(surface, outline, cutMm), outline, cutMm);
          expectCleanDisc(mesh);
          expectBoundaryIsMargin(mesh, outline);
          expect(longestSkirtSpanMm(mesh, skirtTriangleCount, outline)).toBeLessThan(1);
        },
      ),
      { seed: 29, numRuns: 25 },
    );
  }, 60_000);
});

// ── Wavy dies, with the kernel's own distances ─────────────────────────────

describe('cut and skirt on a wavy die', () => {
  const PITCH_MM = 0.05;

  /** The die's surface moved out by the gap and draft-closed along +Z, from
   * marching cubes, reaching past the margin. Each column is walked down from
   * the top; the distance tells how many samples can be skipped, and those get
   * a lower bound, which moves no vertex. */
  function dieIntaglio(signedDistance: SignedDistance, die: IndexedMesh, outline: MarginOutline): IndexedMesh {
    const { bbox } = analyzeMesh(die);
    const pad = 5 * PITCH_MM;
    const origin: Vec3 = [bbox.min[0] - pad, bbox.min[1] - pad, Math.min(...outline.loop.map((p) => p[2])) - pad];
    const dims = [0, 1, 2].map((d) => Math.ceil((bbox.max[d]! + pad - origin[d]!) / PITCH_MM) + 1) as [number, number, number];
    const slice = dims[0] * dims[1];
    const grid = new Float32Array(slice * dims[2]).fill(Infinity);
    for (let i = 0; i < slice; i++) {
      const x = origin[0] + (i % dims[0]) * PITCH_MM;
      const y = origin[1] + Math.floor(i / dims[0]) * PITCH_MM;
      const margin = outline.foot(x, y);
      if (margin.insideMm < -4 * PITCH_MM) continue;
      const bottom = margin.insideMm < 0 ? margin.heightMm - 4 * PITCH_MM : -Infinity;
      let lowest = Infinity;
      for (let z = dims[2] - 1; z >= 0; ) {
        const height = origin[2] + z * PITCH_MM;
        if (height < bottom) break;
        if (lowest < -3 * PITCH_MM) {
          grid[z-- * slice + i] = lowest;
          continue;
        }
        const value = signedDistance([x, y, height]).distanceMm - GAP_MM;
        lowest = Math.min(lowest, value);
        grid[z-- * slice + i] = lowest;
        for (let k = 1; value - k * PITCH_MM > 2 * PITCH_MM && lowest === value && z >= 0; k++) {
          if (origin[2] + z * PITCH_MM < bottom) break;
          grid[z-- * slice + i] = value - k * PITCH_MM;
        }
      }
    }
    const soup = marchingCubes({ grid, dims, origin, pitchMm: PITCH_MM }, 0);
    return weldVertices({ positions: soup.positions, normals: null, triangleCount: soup.triangleCount });
  }

  it.each<{ name: string; die: WavyDieMeshOptions; rings: 0 | 2; lowestMm: number }>([
    { name: 'chamfer', die: {}, rings: 0, lowestMm: -1e-3 },
    { name: 'sharp edges', die: { edgeRadiusMm: 0 }, rings: 0, lowestMm: -1e-3 },
    { name: 'flat shoulder', die: { foot: 'shoulder' }, rings: 0, lowestMm: -1e-3 },
    { name: 'undercut wall', die: { foot: 'bulge', marginDropMm: 0.5, chamferWidthMm: 0.2 }, rings: 0, lowestMm: -1e-3 },
  ])('$name', ({ die: options, rings, lowestMm }) => {
    const { mesh: die, marginLoop } = wavyDieMesh(options);
    const signedDistance = kernelDistance(die);
    const outline = marginOutline(marginLoop);
    const cutMm = marginCutLengthMm(PITCH_MM);
    const patch = clipAtMargin(dieIntaglio(signedDistance, die, outline), outline, cutMm);
    const { mesh, skirtTriangleCount, intermediateRings } = skirtAlongMargin(patch, outline, {
      cutMm,
      signedDistance,
      marginalGapMm: GAP_MM,
    });
    expectCleanDisc(mesh);
    expectBoundaryIsMargin(mesh, outline);
    expect(findSelfIntersections(mesh).intersectingPairCount).toBe(0);
    expect(longestSkirtSpanMm(mesh, skirtTriangleCount, outline)).toBeLessThan(1);
    expect(intermediateRings).toBe(rings);
    expect(lowestSkirtDistanceMm(mesh, skirtTriangleCount, signedDistance)).toBeGreaterThan(lowestMm);
  }, 60_000);
});

describe('MarginCutError', () => {
  const reasons: Record<MarginCutErrorReason, true> = { ringRunsBackwards: true, notOneRing: true, emptyPatch: true, notAtTheCut: true };

  // Only the text survives the way from the worker; the client reads the reason
  // from it (apps/client/src/engine/errorHint.ts).
  it.each(Object.keys(reasons) as MarginCutErrorReason[])('names its reason and its place in the message: %s', (reason) => {
    const error = new MarginCutError(reason, [1, 2.5, -3], 'what went wrong');
    expect(`${error.name}: ${error.message}`).toBe(`MarginCutError: marginCut: what went wrong (${reason}) at [1.000, 2.500, -3.000] mm`);
  });
});
