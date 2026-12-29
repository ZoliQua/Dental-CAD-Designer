// packages/kernel/src/anatomy/intaglioCoverage.test.ts
//
// ADR-027 Decision 2 (amended in Phase 15): does the fitted outer surface
// cover every intaglio vertex along the insertion axis? Closed-form cases.
import { describe, expect, it } from 'vitest';
import { measureIntaglioCoverage, type IndexedMesh, type Vec3 } from '../index.ts';

/** A closed square pyramid: base [-2, 2]² at z = 0, apex (0, 0, 4), so its
 * top surface over (x, y) is 2·(2 − max(|x|, |y|)). */
const PYRAMID: IndexedMesh = {
  positions: new Float64Array([-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0, 0, 0, 4]),
  indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
};
const measure = (points: readonly Vec3[], origin: Vec3 = [0, 0, 0], insertionAxis: Vec3 = [0, 0, 1], outer: IndexedMesh = PYRAMID) =>
  measureIntaglioCoverage({ outer, intaglioPositions: new Float64Array(points.flat()), insertionAxis, origin });

describe('measureIntaglioCoverage', () => {
  it('reports nothing when every vertex lies below the surface', () => {
    expect(measure([[0, 0, 3.9], [1, 0, 1.9], [1.9, 1.9, 0.1], [0, 0, -5]])).toEqual({
      uncoveredVertexCount: 0,
      highestUncoveredMm: null,
      highestUncoveredPoint: null,
    });
  });

  it('counts a vertex above the surface, ON it, and beside the footprint; names the highest', () => {
    const above: Vec3 = [1, 0, 2.5]; // surface 2
    const on: Vec3 = [0, 1, 2]; // surface 2, exactly
    const beside: Vec3 = [3, 0, 1];
    expect(measure([[0, 0, 1], on, above, beside])).toEqual({
      uncoveredVertexCount: 3,
      highestUncoveredMm: 2.5,
      highestUncoveredPoint: above,
    });
  });

  it('an exact tie for the highest goes to the lowest vertex index', () => {
    expect(measure([[3, 0, 1], [-3, 0, 1]]).highestUncoveredPoint).toEqual([3, 0, 1]);
  });

  it('measures along the axis, from the origin, whatever the axis length', () => {
    // The same scene turned about y by 90° (z → x, x → −z) and moved.
    const at = (p: Vec3): Vec3 => [p[2] + 10, p[1] + 20, -p[0] + 30];
    const outer: IndexedMesh = {
      positions: new Float64Array(Array.from({ length: 5 }, (_, i) => at([PYRAMID.positions[i * 3]!, PYRAMID.positions[i * 3 + 1]!, PYRAMID.positions[i * 3 + 2]!])).flat()),
      indices: PYRAMID.indices,
    };
    const r = measure([at([0, 0.25, 1]), at([1, 0.25, 2.5])], [10, 20, 30], [7, 0, 0], outer);
    expect(r.uncoveredVertexCount).toBe(1);
    expect(r.highestUncoveredMm!).toBeCloseTo(2.5, 12);
  });

  it('rejects malformed input', () => {
    expect(() => measure([])).toThrow(RangeError);
    expect(() => measure([[0, 0, Number.NaN]])).toThrow(RangeError);
    expect(() => measure([[0, 0, 0]], [0, 0, 0], [0, 0, 0])).toThrow(RangeError);
  });
});
