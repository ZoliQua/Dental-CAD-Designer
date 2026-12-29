// packages/kernel/src/anatomy/placement.neighbourDatum.test.ts
//
// Phase 14 Task 1 (ADR-027 Decisions 1–2): with no antagonist, the crown's
// height comes from the neighbours' occlusal level, interpolated at the site,
// raised to the intaglio floor when the floor is higher. Closed-form
// scenarios: every expected value is derived in the test's comment.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  solveAnatomyPlacement,
  buildPlacementTransform,
  placeMesh,
  type AnatomyPlacementInput,
  type CanonicalFrameAxes,
  type IndexedMesh,
  type NeighbourOcclusalDatum,
  type Vec3,
} from '../index.ts';

const IDENTITY_CANONICAL: CanonicalFrameAxes = {
  origin: [0, 0, 0],
  mesialDistal: [1, 0, 0],
  buccoLingual: [0, 1, 0],
  occlusoGingival: [0, 0, 1],
};

/** Axis-aligned box [min..max], 12 triangles. */
function box(min: Vec3, max: Vec3): IndexedMesh {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const v = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { positions: new Float64Array(v), indices: Uint32Array.from(idx) };
}

function marginCircle(c: Vec3, r: number, n = 64): Vec3[] {
  const loop: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const th = (2 * Math.PI * i) / n;
    loop.push([c[0] + r * Math.cos(th), c[1] + r * Math.sin(th), c[2]]);
  }
  return loop;
}

/** A neighbour's positions: a low block (z ∈ [1, 2]) spanning x ∈ [x0, x1]
 * plus one peak vertex, then optional extra (closure) vertices. The block's
 * y-centre is 5, like the peak's, so md stays exactly +x. */
function neighbour(x0: number, x1: number, peak: Vec3, extra: readonly Vec3[] = []): Float64Array {
  const block = box([x0, 4, 1], [x1, 6, 2]).positions;
  const out = new Float64Array(block.length + 3 + extra.length * 3);
  out.set(block, 0);
  out.set(peak, block.length);
  extra.forEach((p, i) => out.set(p, block.length + 3 + i * 3));
  return out;
}

// ---------------------------------------------------------------------------
// The analytic scenario:
//   origin (margin centroid) O = [10, 5, 2], axis +Z, so og = +Z
//   library box Z ∈ [0, 4], canonical origin 0 ⇒ nativeTop = 4
//   mesial: block x ∈ [4, 8], peak Pm = [7, 5, 5]   ⇒ hm = 3, um = −3
//   distal: block x ∈ [12, 16], peak Pd = [13, 5, 6] ⇒ hd = 4, ud = +3
//   md = +x (centroids differ along x only)
//   level = hm + (hd − hm)·(0 − um)/(ud − um) = 3 + 1·0.5 = 3.5
//   ⇒ scaleOG = 3.5 / 4 = 0.875; the placed top is at z = 2 + 3.5 = 5.5
// ---------------------------------------------------------------------------
const O: Vec3 = [10, 5, 2];
const PM: Vec3 = [7, 5, 5];
const PD: Vec3 = [13, 5, 6];
const BLOCK_VERTS = 8;

/** The datum; `floor` (default 0) is realised as a one-point intaglio at
 * `O + (floor − t)·og` with the occlusal minimum t = 0.5, so the kernel's
 * floor is `floor` (to the margin centroid's rounding). */
function datum(
  overrides: Partial<NeighbourOcclusalDatum> & { floor?: number } = {},
): NeighbourOcclusalDatum {
  const { floor = 0, ...rest } = overrides;
  return {
    mesial: { seedMm: PM, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
    distal: { seedMm: PD, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
    intaglioPositions: new Float64Array([O[0], O[1], O[2] + floor - 0.5]),
    occlusalMinWallThicknessMm: 0.5,
    ...rest,
  };
}

function input(overrides: Partial<AnatomyPlacementInput> = {}): AnatomyPlacementInput {
  return {
    canonicalFrame: IDENTITY_CANONICAL,
    libraryMesh: box([-1, -1, 0], [1, 1, 4]),
    marginLoop: marginCircle(O, 1.5),
    insertionAxis: [0, 0, 1],
    mesialNeighborPositions: neighbour(4, 8, PM),
    distalNeighborPositions: neighbour(12, 16, PD),
    antagonistPositions: null,
    neighbourOcclusalDatum: datum(),
    ...overrides,
  };
}

/** The placed library mesh's highest point above O along +Z. */
function placedTop(inp: AnatomyPlacementInput): number {
  const { frame } = solveAnatomyPlacement(inp);
  const placed = placeMesh(inp.libraryMesh, buildPlacementTransform(frame, inp.canonicalFrame));
  let top = -Infinity;
  for (let i = 2; i < placed.positions.length; i += 3) top = Math.max(top, placed.positions[i]!);
  return top - O[2];
}

describe("solveAnatomyPlacement — the neighbours' occlusal level (ADR-027 Decision 1)", () => {
  it('scales the crown so its top is at the interpolated level (closed form)', () => {
    const { frame, measurements } = solveAnatomyPlacement(input());
    // The 64-gon margin's centroid is O to rounding, hence toBeCloseTo.
    const d = measurements.occlusoGingivalDatum;
    expect(d).toMatchObject({ source: 'neighbours', occlusalReductionShortfallMm: 0 });
    expect(d.floorHeightMm!).toBeCloseTo(0, 12);
    expect(d.reason).toBeUndefined();
    expect(d.neighbourLevelMm!).toBeCloseTo(3.5, 12);
    expect(frame.scaleOcclusoGingival).toBeCloseTo(0.875, 12);
    expect(measurements.targetOcclusoGingivalHeightMm).toBeCloseTo(3.5, 12);
    expect(placedTop(input())).toBeCloseTo(3.5, 12);
    // The M-D scale is untouched by the datum.
    expect(frame.scaleMesialDistal).toBe(solveAnatomyPlacement(input({ neighbourOcclusalDatum: undefined })).frame.scaleMesialDistal);
  });

  it('clamps the interpolation when the site lies outside the peaks (level = the nearer peak)', () => {
    // Distal peak at u = −1 (x = 9): t = (0 − (−3)) / (−1 − (−3)) = 1.5 → 1 ⇒ level = hd = 4.
    const pd: Vec3 = [9, 5, 6];
    const inp = input({
      distalNeighborPositions: neighbour(12, 16, pd),
      neighbourOcclusalDatum: datum({ distal: { seedMm: pd, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 } }),
    });
    expect(solveAnatomyPlacement(inp).measurements.occlusoGingivalDatum.neighbourLevelMm).toBeCloseTo(4, 12);
    expect(placedTop(inp)).toBeCloseTo(4, 12);
  });

  it("ignores the capture's closure vertices (after realVertexCount)", () => {
    const high: Vec3 = [6, 5, 20];
    const inp = input({ mesialNeighborPositions: neighbour(4, 8, PM, [high]) });
    expect(solveAnatomyPlacement(inp).measurements.occlusoGingivalDatum.neighbourLevelMm).toBeCloseTo(3.5, 12);
  });

  it('a peak the window may have cut (beyond radius − band from the seed) falls back to the uniform scale', () => {
    // |Pm − seed| = 6 > 6.2 − 0.5 = 5.7 ⇒ truncated.
    const inp = input({
      neighbourOcclusalDatum: datum({ mesial: { seedMm: [7, 5, -1], radiusMm: 6.2, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 } }),
    });
    const { frame, measurements } = solveAnatomyPlacement(inp);
    expect(measurements.occlusoGingivalDatum).toMatchObject({
      source: 'uniform',
      reason: 'neighbourPeakTruncated',
      neighbourLevelMm: null,
      occlusalReductionShortfallMm: 0,
    });
    expect(frame.scaleOcclusoGingival).toBe(frame.scaleMesialDistal);
    expect(measurements.targetOcclusoGingivalHeightMm).toBeNull();
  });

  it('a level not above the origin falls back to the uniform scale', () => {
    const pm: Vec3 = [7, 5, 1.5];
    const pd: Vec3 = [13, 5, 1.8];
    const inp = input({
      mesialNeighborPositions: neighbourLow(4, 8, pm),
      distalNeighborPositions: neighbourLow(12, 16, pd),
      neighbourOcclusalDatum: datum({
        mesial: { seedMm: pm, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
        distal: { seedMm: pd, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
      }),
    });
    const m = solveAnatomyPlacement(inp).measurements.occlusoGingivalDatum;
    expect(m.source).toBe('uniform');
    expect(m.reason).toBe('levelNotAbove');
  });

  it('the antagonist takes precedence: the datum is ignored and the source is antagonist', () => {
    const inp = input({ antagonistPositions: box([9, 4.5, 8], [11, 5.5, 10]).positions });
    const { frame, measurements } = solveAnatomyPlacement(inp);
    expect(measurements.occlusoGingivalDatum.source).toBe('antagonist');
    expect(measurements.occlusoGingivalDatum.neighbourLevelMm).toBeNull();
    expect(frame.scaleOcclusoGingival).toBeCloseTo(6 / 4, 12);
  });

  it('an absent datum gives the pre-ADR-027 frame bit for bit (source uniform, no reason)', () => {
    const without = solveAnatomyPlacement(input({ neighbourOcclusalDatum: undefined }));
    expect(without.frame.scaleOcclusoGingival).toBe(without.frame.scaleMesialDistal);
    expect(without.measurements.occlusoGingivalDatum).toEqual({
      source: 'uniform',
      neighbourLevelMm: null,
      floorHeightMm: null,
      occlusalReductionShortfallMm: 0,
    });
  });

  it('rejects an invalid datum', () => {
    const bad = (d: Partial<NeighbourOcclusalDatum>) => () => solveAnatomyPlacement(input({ neighbourOcclusalDatum: datum(d) }));
    const w = { seedMm: PM, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 };
    expect(bad({ mesial: { ...w, radiusMm: 0 } })).toThrow(RangeError);
    expect(bad({ mesial: { ...w, windowBoundaryBandMm: -0.1 } })).toThrow(RangeError);
    expect(bad({ mesial: { ...w, realVertexCount: 0 } })).toThrow(RangeError);
    expect(bad({ mesial: { ...w, realVertexCount: 10 } })).toThrow(RangeError); // 9 vertices
    expect(bad({ mesial: { ...w, realVertexCount: 2.5 } })).toThrow(RangeError);
    expect(bad({ mesial: { ...w, seedMm: [Number.NaN, 0, 0] } })).toThrow(RangeError);
    expect(bad({ occlusalMinWallThicknessMm: -0.1 })).toThrow(RangeError);
    expect(bad({ occlusalMinWallThicknessMm: Number.NaN })).toThrow(RangeError);
    expect(bad({ intaglioPositions: new Float64Array(0) })).toThrow(RangeError);
    expect(bad({ intaglioPositions: new Float64Array([1, 2]) })).toThrow(RangeError);
    expect(bad({ intaglioPositions: new Float64Array([1, 2, Number.POSITIVE_INFINITY]) })).toThrow(RangeError);
  });
});

/** Like `neighbour`, with the block below the origin (z ∈ [0, 1]). */
function neighbourLow(x0: number, x1: number, peak: Vec3): Float64Array {
  const block = box([x0, 4, 0], [x1, 6, 1]).positions;
  const out = new Float64Array(block.length + 3);
  out.set(block, 0);
  out.set(peak, block.length);
  return out;
}

describe('solveAnatomyPlacement — the intaglio floor (ADR-027 Decision 2)', () => {
  it('lifts the top to the floor when the floor is above the level, and reports the shortfall exactly', () => {
    const inp = input({ neighbourOcclusalDatum: datum({ floor: 4.5 }) });
    const { frame, measurements } = solveAnatomyPlacement(inp);
    const d = measurements.occlusoGingivalDatum;
    expect(d.source).toBe('neighbours');
    expect(d.floorHeightMm!).toBeCloseTo(4.5, 12);
    expect(d.neighbourLevelMm!).toBeCloseTo(3.5, 12);
    expect(d.occlusalReductionShortfallMm).toBeCloseTo(1, 12);
    expect(d.occlusalReductionShortfallMm).toBe(d.floorHeightMm! - d.neighbourLevelMm!);
    expect(frame.scaleOcclusoGingival).toBeCloseTo(4.5 / 4, 12);
    // The floor is the intaglio's highest point above O plus the occlusal minimum.
    expect(placedTop(inp)).toBeCloseTo(4.5, 12);
  });

  it('the floor covers every intaglio point along the axis, not only the apex (a pyramid library)', () => {
    // Library: a square pyramid, base [-1, 1]² at z = 0, apex (0, 0, 4). Its
    // top surface over canonical (x, y) is 4·(1 − max(|x|, |y|)).
    // scaleMD = scaleBL = proximal gap / native width: the blocks' facing
    // faces are at x = 8 and x = 12, so the gap is 4 and the native width 2,
    // so scale 2. An intaglio point at O + (1, 0, h): canonical x = 0.5, so the
    // unit-scale surface height there is 2.
    // Floor: s = (h + t) / 2 with h = 3, t = 0.5, so s = 1.75 and the top is
    // s·4 = 7.0, not the apex-only (h + t) = 3.5.
    const pyramid: IndexedMesh = {
      positions: new Float64Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, 0, 4]),
      indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
    };
    const inp = input({
      libraryMesh: pyramid,
      neighbourOcclusalDatum: { ...datum(), intaglioPositions: new Float64Array([O[0] + 1, O[1], O[2] + 3]) },
    });
    const d = solveAnatomyPlacement(inp).measurements.occlusoGingivalDatum;
    expect(d.floorHeightMm!).toBeCloseTo(7, 9);
    expect(d.occlusalReductionShortfallMm).toBeCloseTo(7 - 3.5, 9);
    expect(placedTop(inp)).toBeCloseTo(7, 9);
    // An intaglio point outside the library's footprint constrains nothing.
    const outside = input({
      libraryMesh: pyramid,
      neighbourOcclusalDatum: { ...datum(), intaglioPositions: new Float64Array([O[0] + 5, O[1], O[2] + 3]) },
    });
    expect(solveAnatomyPlacement(outside).measurements.occlusoGingivalDatum.occlusalReductionShortfallMm).toBe(0);
  });

  it('a floor below the level leaves the level and a zero shortfall', () => {
    const m = solveAnatomyPlacement(input({ neighbourOcclusalDatum: datum({ floor: 2 }) })).measurements.occlusoGingivalDatum;
    expect(m.occlusalReductionShortfallMm).toBe(0);
    expect(m.floorHeightMm!).toBeCloseTo(2, 12);
    expect(placedTop(input({ neighbourOcclusalDatum: datum({ floor: 2 }) }))).toBeCloseTo(3.5, 12);
  });

  it('property: the top is at max(level, floor), the shortfall is max(0, floor − level)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 8, noNaN: true }),
        fc.double({ min: 0.5, max: 8, noNaN: true }),
        fc.double({ min: -8, max: -1, noNaN: true }),
        fc.double({ min: 1, max: 8, noNaN: true }),
        fc.double({ min: 0, max: 9, noNaN: true }),
        (hm, hd, um, ud, prepFloor) => {
          // The placed box is as wide as the gap between the blocks' facing
          // faces (their centroids' distance if there is none). The point is
          // at its centre: under a box narrower than the disc of radius
          // t = 0.5 (its 32-ray polygon) no height gives the point t beside
          // it, and there is no floor (the reachable-point clause).
          const gap = ud - 1 - (um + 1);
          const halfWidth = (gap > 1e-9 ? gap : ud - um) / 2;
          const floor = halfWidth >= 0.5 / Math.cos(Math.PI / 32) ? prepFloor : 0;
          const pm: Vec3 = [O[0] + um, 5, O[2] + hm];
          const pd: Vec3 = [O[0] + ud, 5, O[2] + hd];
          const inp = input({
            mesialNeighborPositions: neighbour(O[0] + um - 1, O[0] + um + 1, pm),
            distalNeighborPositions: neighbour(O[0] + ud - 1, O[0] + ud + 1, pd),
            neighbourOcclusalDatum: datum({
              mesial: { seedMm: pm, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
              distal: { seedMm: pd, radiusMm: 6, windowBoundaryBandMm: 0.5, realVertexCount: BLOCK_VERTS + 1 },
              floor: prepFloor,
            }),
          });
          const level = hm + ((hd - hm) * (0 - um)) / (ud - um);
          const m = solveAnatomyPlacement(inp).measurements.occlusoGingivalDatum;
          expect(m.source).toBe('neighbours');
          expect(m.neighbourLevelMm!).toBeCloseTo(level, 9);
          expect(m.occlusalReductionShortfallMm).toBeCloseTo(Math.max(0, floor - level), 9);
          expect(m.occlusalReductionShortfallMm >= 0).toBe(true);
          expect(m.occlusalReductionShortfallMm === 0).toBe(level >= floor);
          expect(Math.abs(placedTop(inp) - Math.max(level, floor))).toBeLessThanOrEqual(1e-9);
        },
      ),
      { numRuns: 200, seed: 1427 },
    );
  });
});

// ---------------------------------------------------------------------------
// The reachable-point clause (ADR-027 Decision 2, amended in Phase 15): a
// point sets the floor only if the disc of radius t around its lateral
// position lies in the template's footprint.
//
// All templates below are given at native width 2 and placed at scale 2 (the
// proximal gap is 4), with canonical origin at O. Coordinates here are
// relative to O at that placement, O-G scale 1.
// ---------------------------------------------------------------------------
const T = 0.5;
/** Base [-2, 2]² at height 0, apex 4: H₁(x, y) = 2·(2 − max(|x|, |y|)), and
 * the distance to the footprint's outline is d = 2 − max(|x|, |y|). */
const PYRAMID: IndexedMesh = {
  positions: new Float64Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, 0, 4]),
  indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
};
const pyramidH1 = (x: number, y: number): number => 2 * (2 - Math.max(Math.abs(x), Math.abs(y)));

function solveWithIntaglio(libraryMesh: IndexedMesh, points: readonly Vec3[]) {
  const intaglioPositions = new Float64Array(points.flatMap((p) => [O[0] + p[0], O[1] + p[1], O[2] + p[2]]));
  return solveAnatomyPlacement(
    input({ libraryMesh, neighbourOcclusalDatum: { ...datum(), intaglioPositions, occlusalMinWallThicknessMm: T } }),
  );
}
const floorOf = (libraryMesh: IndexedMesh, points: readonly Vec3[]): number =>
  solveWithIntaglio(libraryMesh, points).measurements.occlusoGingivalDatum.floorHeightMm!;

describe('solveAnatomyPlacement — the floor counts only points height can cover (ADR-027 Decision 2)', () => {
  it('a point just over t inside the outline sets the floor; just under t it does not', () => {
    // d = 0.51: H₁ = 1.02, so the floor is 4·(3 + 0.5)/1.02.
    expect(floorOf(PYRAMID, [[1.49, 0, 3]])).toBeCloseTo((4 * 3.5) / 1.02, 9);
    // d = 0.49: the wall there is at most 0.49 mm at every height. No point
    // is left, so the floor is 0 and the neighbours' level decides.
    const { measurements } = solveWithIntaglio(PYRAMID, [[1.51, 0, 3]]);
    expect(measurements.occlusoGingivalDatum.floorHeightMm).toBe(0);
    expect(measurements.occlusoGingivalDatum.occlusalReductionShortfallMm).toBe(0);
    expect(measurements.targetOcclusoGingivalHeightMm!).toBeCloseTo(3.5, 12);
  });

  it('a point a hair inside the outline does not blow the crown up', () => {
    const covered: Vec3 = [1, 0, 3]; // H₁ = 2 ⇒ floor 7
    // d = 0.001 mm: H₁ = 0.002 mm, a quotient of 500 (a 2 m crown).
    expect(floorOf(PYRAMID, [covered, [1.999, 0, 0.5]])).toBe(floorOf(PYRAMID, [covered]));
    expect(floorOf(PYRAMID, [covered])).toBeCloseTo(7, 9);
  });

  it('a steep fossa inside the footprint still sets the floor (wall normal 65° from the axis)', () => {
    // A bar along y with a V-groove along its middle: ridges at x = ±1,
    // height 4, the groove's floor 4 − tan 65° at x = 0. The outside slopes
    // from the ridge line's outer edge (±1.5, 4) to the base (±2, 0).
    const slope = 2.1445069205095586; // tan 65°
    const profile: [number, number][] = [[0, 4 - slope], [-1, 4], [-1.5, 4], [-2, 0], [2, 0], [1.5, 4], [1, 4]];
    const n = profile.length;
    const positions: number[] = [];
    for (const y of [-1, 1]) for (const [x, z] of profile) positions.push(x / 2, y, z);
    const indices: number[] = [];
    for (let i = 1; i + 1 < n; i++) indices.push(0, i, i + 1, n, n + i + 1, n + i); // both ends, fans from the groove
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      indices.push(i, i + n, j, j, i + n, j + n);
    }
    const grooved: IndexedMesh = { positions: new Float64Array(positions), indices: Uint32Array.from(indices) };
    const inFossa: Vec3 = [0.5, 0, 3];
    const atTheEdge: Vec3 = [1.999, 0, 0];
    const expected = (4 * 3.5) / (4 - 0.5 * slope);
    expect(floorOf(grooved, [inFossa])).toBeCloseTo(expected, 9);
    expect(floorOf(grooved, [inFossa, atTheEdge])).toBeCloseTo(expected, 9);
  });

  // Reachable: d clear of the probe polygon's circumradius t / cos(π/32).
  const reachable = fc
    .tuple(fc.double({ min: -1.49, max: 1.49, noNaN: true }), fc.double({ min: -1.49, max: 1.49, noNaN: true }), fc.double({ min: -2, max: 6, noNaN: true }))
    .map(([x, y, h]): Vec3 => [x, y, h]);
  const unreachable = fc
    .tuple(
      fc.double({ min: 1.501, max: 1.9999, noNaN: true }),
      fc.double({ min: -1.9999, max: 1.9999, noNaN: true }),
      fc.double({ min: -2, max: 6, noNaN: true }),
      fc.nat({ max: 3 }),
    )
    .map(([a, b, h, side]): Vec3 => (side === 0 ? [a, b, h] : side === 1 ? [-a, b, h] : side === 2 ? [b, a, h] : [b, -a, h]));

  it('property: points nearer than t to the outline never change the floor; reachable points never lower it', () => {
    fc.assert(
      fc.property(fc.array(reachable, { minLength: 1, maxLength: 12 }), fc.array(unreachable, { maxLength: 12 }), reachable, (points, edge, extra) => {
        const floor = floorOf(PYRAMID, points);
        expect(floorOf(PYRAMID, [...points, ...edge])).toBe(floor);
        expect(floorOf(PYRAMID, [...edge, ...points])).toBe(floor);
        expect(floorOf(PYRAMID, [...points, extra])).toBeGreaterThanOrEqual(floor);
      }),
      { numRuns: 200, seed: 1510 },
    );
  });

  it('property: at the floor every reachable point has at least t above it, and one has exactly t', () => {
    fc.assert(
      fc.property(fc.array(reachable, { minLength: 1, maxLength: 20 }), (points) => {
        fc.pre(points.some((p) => p[2] + T > 1e-6));
        const s = floorOf(PYRAMID, points) / 4;
        const walls = points.map(([x, y, h]) => s * pyramidH1(x, y) - h);
        for (const w of walls) expect(w).toBeGreaterThanOrEqual(T - 1e-9);
        expect(Math.min(...walls)).toBeCloseTo(T, 9);
      }),
      { numRuns: 200, seed: 1511 },
    );
  });
});
