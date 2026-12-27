// packages/kernel/src/offset/toolEntry.test.ts
//
// The swept-ball query against dense sampling of the sweep. The entry graph built
// on it is covered by the necked chambers in toolAccess.test.ts.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { isSweepFree } from './toolEntry.ts';

/** Evenly spread, which `fc.double` is not. */
const coordinate = fc.integer({ min: -1000, max: 1000 }).map((i) => i / 1000);
const point = fc.tuple(coordinate, coordinate, coordinate);

describe('isSweepFree', () => {
  it('agrees with the smallest clearance along the sweep', () => {
    let [free, blocked] = [0, 0];
    fc.assert(
      fc.property(fc.array(fc.tuple(point, point, point), { minLength: 1, maxLength: 3 }), point, point, fc.integer({ min: 10, max: 600 }).map((i) => i / 1000), (triangles, p, q, radius) => {
        const mesh: IndexedMesh = {
          positions: new Float64Array(triangles.flat(2)),
          indices: Uint32Array.from({ length: triangles.length * 3 }, (_, i) => i),
        };
        const bvh = buildBvh(mesh);
        const steps = 400;
        let clearance = Infinity;
        for (let i = 0; i <= steps; i++) {
          const at = p.map((c, k) => c + ((q[k]! - c) * i) / steps) as unknown as Vec3;
          clearance = Math.min(clearance, closestPoint(mesh, bvh, at).distance);
        }
        const length = Math.sqrt(p.reduce((sum, c, k) => sum + (q[k]! - c) ** 2, 0));
        const result = isSweepFree(mesh, bvh, p, q, radius);
        // Between two samples the clearance falls by at most half a step.
        if (clearance < radius - 1e-9) expect(result).toBe(false);
        else if (clearance - length / steps / 2 > radius + 1e-9) expect(result).toBe(true);
        if (result) free++;
        else blocked++;
      }),
      { numRuns: 400, seed: 28 },
    );
    expect(Math.min(free, blocked)).toBeGreaterThan(40);
  });

  it('a sweep through the middle of a large triangle is not free', () => {
    const mesh: IndexedMesh = { positions: new Float64Array([-50, -50, 0, 50, -50, 0, 0, 50, 0]), indices: Uint32Array.from([0, 1, 2]) };
    const bvh = buildBvh(mesh);
    expect(isSweepFree(mesh, bvh, [0, 0, 2], [0, 0, -2], 0.01)).toBe(false);
    expect(isSweepFree(mesh, bvh, [0, 0, 2], [0, 0, 0.4], 0.4 - 1e-9)).toBe(true);
  });
});
