// packages/kernel/src/offset/toolAccess.test.ts
//
// The measurement on cavities whose answer is known in closed form, and on real
// intaglios with and without the milling compensation (ADR-028 section 4). The
// gate and the clinical pitch are covered in cad-pipeline's toolAccess.test.ts.
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import { taperedBoxPrepMesh } from '../margin/marginRidge.test-fixtures.ts';
import { detCos, detSin } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import {
  buildInnerSurface,
  measureToolAccess,
  measureToolAccessCooperatively,
  TOOL_ACCESS_WORK_LIMIT,
  type ToolAccessParams,
  type ToolApproach,
} from './index.ts';

afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const RADIUS_MM = 0.4;
/** The gate's limit; here only to show which side of it a die falls on. */
const LIMIT_MM = 0.025;

interface Cup {
  readonly mesh: IndexedMesh;
  readonly marginLoop: Vec3[];
}

/** A cup open at z = 0 from `rings` (each a closed ring of equally many points,
 * the margin first) and an apex. Wound like an intaglio: away from the cavity. */
function cupFromRings(rings: readonly (readonly Vec3[])[], apex: Vec3): Cup {
  const count = rings[0]!.length;
  const indices: number[] = [];
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let k = 0; k < count; k++) {
      const [a, b] = [r * count + k, r * count + ((k + 1) % count)];
      indices.push(a, b, b + count, a, b + count, a + count);
    }
  }
  const last = (rings.length - 1) * count;
  for (let k = 0; k < count; k++) indices.push(last + k, last + ((k + 1) % count), rings.length * count);
  const positions = new Float64Array([...rings.flat(), apex].flat());
  return { mesh: { positions, indices: Uint32Array.from(indices) }, marginLoop: [...rings[0]!] };
}

function hemisphere(radiusMm: number, steps: number): Cup {
  const rings = Array.from({ length: steps }, (_, i) => {
    const latitude = (i / steps) * (Math.PI / 2);
    return Array.from({ length: 4 * steps }, (_, k): Vec3 => {
      const angle = (k / (4 * steps)) * 2 * Math.PI;
      return [radiusMm * detCos(latitude) * detCos(angle), radiusMm * detCos(latitude) * detSin(angle), radiusMm * detSin(latitude)];
    });
  });
  return cupFromRings(rings, [0, 0, radiusMm]);
}

/** A square hole with a flat end; walls and end in steps of about 0.1 mm. */
function squareHole(widthMm: number, depthMm: number): Cup {
  const perSide = Math.max(2, Math.ceil(widthMm / 0.1));
  const square = (half: number, z: number): Vec3[] => {
    const corners: readonly [number, number][] = [[half, -half], [half, half], [-half, half], [-half, -half]];
    return corners.flatMap(([x, y], c) => {
      const [nx, ny] = corners[(c + 1) % 4]!;
      return Array.from({ length: perSide }, (_, i): Vec3 => [x + ((nx - x) * i) / perSide, y + ((ny - y) * i) / perSide, z]);
    });
  };
  const levels = Math.ceil(depthMm / 0.1);
  const walls = Array.from({ length: levels + 1 }, (_, i) => square(widthMm / 2, (depthMm * i) / levels));
  const rounds = Math.max(1, Math.floor(perSide / 2));
  const end = Array.from({ length: rounds - 1 }, (_, i) => square((widthMm / 2) * (1 - (i + 1) / rounds), depthMm));
  return cupFromRings([...walls, ...end], [0, 0, depthMm]);
}

/** A body of revolution from (radius, height) points, the margin first and the
 * apex last; edges of at most `stepMm` along the profile. */
function revolved(profile: readonly (readonly [number, number])[], stepMm = 0.05, around = 96): Cup {
  const points = profile.slice(0, -1).flatMap(([r, z], i) => {
    const [nextR, nextZ] = profile[i + 1]!;
    const pieces = Math.ceil(Math.sqrt((nextR - r) ** 2 + (nextZ - z) ** 2) / stepMm);
    return Array.from({ length: pieces }, (_, k) => [r + ((nextR - r) * k) / pieces, z + ((nextZ - z) * k) / pieces] as const);
  });
  const rings = points.map(([r, z]) =>
    Array.from({ length: around }, (_, k): Vec3 => {
      const angle = (k / around) * 2 * Math.PI;
      return [r * detCos(angle), r * detSin(angle), z];
    }),
  );
  return cupFromRings(rings, [0, 0, profile.at(-1)![1]]);
}

/** A round chamber of radius 1 mm behind a neck; it flares to the margin. */
function neckedChamber(neckRadiusMm: number): Cup {
  const centre = 0.5 + Math.sqrt(1 - neckRadiusMm ** 2);
  const start = Math.asin(0.5 - centre);
  const arc = Array.from({ length: 39 }, (_, i) => {
    const latitude = start + ((Math.PI / 2 - start) * (i + 1)) / 40;
    return [detCos(latitude), centre + detSin(latitude)] as const;
  });
  return revolved([[1.2, 0], [neckRadiusMm, 0.5], ...arc, [0, centre + 1]], 0.1, 48);
}

/** A square cavity, rounded wider than the tool except in its lowest 1.5 mm:
 * there the vertical edges sharpen towards the margin. That part is one band of
 * tall triangles, or two bands with the same shape. */
function sharpSkirt(bands: 1 | 2): Cup {
  const ring = (half: number, cornerRadius: number, z: number): Vec3[] =>
    Array.from({ length: 96 }, (_, k): Vec3 => {
      const corner = Math.floor(k / 24);
      const angle = (k / 24) * (Math.PI / 2);
      const inset = half - cornerRadius;
      const [sx, sy] = ([[1, 1], [-1, 1], [-1, -1], [1, -1]] as const)[corner]!;
      return [sx * inset + cornerRadius * detCos(angle), sy * inset + cornerRadius * detSin(angle), z];
    });
  const [margin, top] = [ring(1.3, 0.02, 0), ring(1, 0.5, 1.5)];
  const middle = margin.map((p, k): Vec3 => [(p[0] + top[k]![0]) / 2, (p[1] + top[k]![1]) / 2, 0.75]);
  const walls = Array.from({ length: 20 }, (_, i) => ring(1, 0.5, 1.5 + (i + 1) * 0.05));
  const roof = Array.from({ length: 9 }, (_, i) => {
    const angle = ((i + 1) / 9) * (Math.PI / 2);
    const inset = 0.45 * (1 - detCos(angle));
    return ring(1 - inset, 0.5 - inset, 2.5 + 0.45 * detSin(angle));
  });
  return cupFromRings([margin, ...(bands === 2 ? [middle] : []), top, ...walls, ...roof], [0, 0, 2.95]);
}

/** Turned about y and moved, so that nothing lines up with the axes. */
function moved({ mesh, marginLoop }: Cup, angle: number): Cup & { axis: Vec3 } {
  const [s, c] = [detSin(angle), detCos(angle)];
  const place = ([x, y, z]: Vec3): Vec3 => [c * x + s * z + 20, y - 7, -s * x + c * z + 4];
  const positions = new Float64Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    positions.set(place([mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]), i);
  }
  return { mesh: { positions, indices: mesh.indices }, marginLoop: marginLoop.map(place), axis: [s, 0, c] };
}

function paramsFor({ marginLoop }: Cup, overrides: Partial<ToolAccessParams> = {}): ToolAccessParams {
  return { radiusMm: RADIUS_MM, approach: 'tilting', insertionAxis: [0, 0, 1], marginLoop, marginExclusionMm: 0.2, ...overrides };
}

function measure(cup: Cup, overrides: Partial<ToolAccessParams> = {}) {
  return measureToolAccess(cup.mesh, paramsFor(cup, overrides));
}

/** The nearest free position leaves (√3 − 1) r in a corner of three walls. */
const CORNER_MISS = Math.sqrt(3) - 1;

describe('measureToolAccess — closed-form cavities', () => {
  it('hemisphere wider than the tool: nothing left beyond the error bound', { timeout: 60_000 }, () => {
    for (const approach of ['tilting', 'axisParallel'] as const) {
      const result = measure(hemisphere(1, 64), { approach });
      expect(result.maxMissMm).toBeLessThan(result.errorBoundMm);
      expect(result.errorBoundMm).toBeLessThan(0.002);
      expect(result.shankBlocked).toBe(false);
      expect(result.sampleCount).toBeGreaterThan(0);
      expect(result.excludedCount).toBeGreaterThan(0);
    }
  });

  it('hemisphere narrower than the tool: the ball rests on the rim, the apex keeps the rest', () => {
    const result = measure(hemisphere(0.3, 48), { marginExclusionMm: 0.05 });
    const expected = 0.3 + Math.sqrt(RADIUS_MM ** 2 - 0.3 ** 2) - RADIUS_MM;
    // The rim is a polygon, up to 0.2 µm inside the circle.
    expect(result.maxMissMm + result.errorBoundMm).toBeGreaterThanOrEqual(expected);
    expect(result.maxMissMm).toBeLessThan(expected + 0.002);
    expect(result.worstPointMm![2]).toBeGreaterThan(0.29);
  });

  it('square hole: (√3 − 1) r in the corner, in any pose and winding', { timeout: 120_000 }, () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.2, max: 0.6, noNaN: true }),
        fc.double({ min: 0.1, max: 0.8, noNaN: true }),
        fc.double({ min: -1.5, max: 1.5, noNaN: true }),
        fc.boolean(),
        (radiusMm, spareMm, angle, flipped) => {
          const { mesh, marginLoop, axis } = moved(squareHole(2 * radiusMm + spareMm, 2 * radiusMm + 0.5), angle);
          const indices = flipped ? mesh.indices.slice().reverse() : mesh.indices;
          const result = measure({ mesh: { positions: mesh.positions, indices }, marginLoop }, { radiusMm, insertionAxis: axis, approach: 'axisParallel' });
          const expected = CORNER_MISS * radiusMm;
          expect(result.maxMissMm + result.errorBoundMm).toBeGreaterThanOrEqual(expected);
          expect(result.maxMissMm).toBeLessThan(expected + 0.001);
          expect(result.errorBoundMm).toBeLessThan(0.015);
          expect(result.shankBlocked).toBe(false);
        },
      ),
      { numRuns: 12, seed: 28 },
    );
  });

  it('a hole narrower than the tool: a position beyond the wall does not count', () => {
    // Outside the hole a ball could touch every wall: the surface has no
    // thickness here.
    expect(measure(squareHole(0.5, 2)).maxMissMm).toBeGreaterThanOrEqual(RADIUS_MM);
  });

  it('nothing outside the excluded zone: no samples', () => {
    const cup = squareHole(1, 1);
    const result = measure(cup, { marginExclusionMm: 5 });
    expect(result).toMatchObject({ sampleCount: 0, maxMissMm: 0, worstPointMm: null, shankBlocked: false });
    expect(result.excludedCount).toBe(cup.mesh.indices.length / 3);
  });

  it('names the place: one of the four corners', () => {
    const [x, y, z] = measure(squareHole(1.1, 1.2)).worstPointMm!;
    expect(Math.abs(x)).toBeCloseTo(0.55, 1);
    expect(Math.abs(y)).toBeCloseTo(0.55, 1);
    expect(z).toBeCloseTo(1.2, 1);
  });

  it.each([
    [0.1, 'axisParallel'],
    [0.39, 'tilting'],
  ] as const)('a chamber behind a neck of radius %s mm (%s): the tool cannot enter', { timeout: 150_000 }, (neckRadiusMm, approach) => {
    expect(measure(neckedChamber(neckRadiusMm), { approach }).noEntryAtMm).toHaveLength(3);
  });

  it('a chamber behind a neck wider than the tool: it can', { timeout: 150_000 }, () => {
    expect(measure(neckedChamber(0.41))).toMatchObject({ noEntryAtMm: null });
  });

  it('a tall skirt is measured above the zone, however it is triangulated', { timeout: 60_000 }, () => {
    const [tall, split] = [measure(sharpSkirt(1)), measure(sharpSkirt(2))];
    for (const result of [tall, split]) {
      expect(result.maxMissMm + result.errorBoundMm).toBeGreaterThan(0.05);
      expect(result.worstPointMm![2]).toBeLessThan(1.5);
      expect(result.excludedCount).toBeGreaterThan(0);
    }
    // The two bands meet in the same planes, up to the triangles' diagonals.
    expect(Math.abs(tall.maxMissMm - split.maxMissMm)).toBeLessThan(0.02);
  });

  it('a pocket behind a thin fin is not served from the other side of the fin', { timeout: 60_000 }, () => {
    // A pocket of radius 50 µm inside a ring groove wider than the tool, with a
    // wall of 10 µm between them.
    const [inner, outer] = [0.06, 1.3];
    const [middle, half] = [(inner + outer) / 2, (outer - inner) / 2];
    const groove = Array.from({ length: 24 }, (_, i) => {
      const angle = ((i + 1) / 24) * Math.PI;
      return [middle + half * detCos(angle), 1.3 + half * detSin(angle)] as const;
    });
    const cup = revolved([[1.6, 0], [outer, 0.3], [outer, 1.3], ...groove, [inner, 0.4], [0.05, 0.4], [0.05, 1.3], [0, 1.3]], 0.06, 48);
    const result = measure(cup);
    expect(result.maxMissMm).toBeGreaterThan(LIMIT_MM);
    expect(Math.sqrt(result.worstPointMm![0] ** 2 + result.worstPointMm![1] ** 2)).toBeLessThan(0.055);
  });

  it('a place under a small fold reads the depth of the fold', { timeout: 60_000 }, () => {
    // A dome of radius 1 mm with a lip that rises 20 µm and folds back over
    // 40 µm of the wall. A ball on the lip is 20 µm from the wall under it, but
    // the lip is between them. Taken as "not reachable from there" it read 49.
    const at = (latitude: number, lift: number) => [(1 - lift) * detCos(latitude), (1 - lift) * detSin(latitude)] as const;
    const below = Array.from({ length: 17 }, (_, i) => at((i / 16) * 0.8, 0));
    const above = Array.from({ length: 16 }, (_, i) => at(0.9 + (i / 16) * (Math.PI / 2 - 0.9), 0));
    const result = measure(revolved([...below, at(0.86, 0.02), at(0.82, 0), ...above, [0, 1]], 0.03, 128));
    expect(result.maxMissMm).toBeGreaterThan(0.015);
    expect(result.maxMissMm + result.errorBoundMm).toBeLessThan(0.025);
    expect(result.noEntryAtMm).toBeNull();
  });

  it('the same input gives the same result', () => {
    const cup = squareHole(1.1, 1.2);
    expect(measure(cup)).toEqual(measure(cup));
  });

  it.each([
    ['radiusMm', { radiusMm: 0 }],
    ['radiusMm', { radiusMm: Number.NaN }],
    ['marginExclusionMm', { marginExclusionMm: -1 }],
    ['insertionAxis', { insertionAxis: [0, 0, 0] as Vec3 }],
    ['marginLoop', { marginLoop: [] }],
  ])('rejects an invalid %s', (name, overrides) => {
    expect(() => measure(squareHole(1, 1), overrides)).toThrow(RangeError);
    expect(() => measure(squareHole(1, 1), overrides)).toThrow(name);
  });
});

describe('measureToolAccess — in steps', () => {
  it('with progress and pauses: the same result, progress never falls', { timeout: 150_000 }, async () => {
    const cup = neckedChamber(0.41);
    const progress: number[] = [];
    let pauses = 0;
    const result = await measureToolAccessCooperatively(cup.mesh, paramsFor(cup), {
      onProgress: (fraction) => progress.push(fraction),
      checkCancel: async () => void pauses++,
    });
    expect(result).toEqual(measure(cup));
    expect(pauses).toBeGreaterThan(10);
    expect(progress).toHaveLength(pauses);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBeLessThanOrEqual(1);
  });

  it('can be cancelled in the middle', async () => {
    const cup = neckedChamber(0.41);
    let pauses = 0;
    const checkCancel = async (): Promise<void> => {
      if (++pauses === 3) throw new Error('cancelled');
    };
    await expect(measureToolAccessCooperatively(cup.mesh, paramsFor(cup), { checkCancel })).rejects.toThrow('cancelled');
    expect(pauses).toBe(3);
  });
});

describe('measureToolAccess — the work limit', () => {
  it('stops at exactly the limit, at the same place each time, also in steps', async () => {
    const cup = squareHole(1.1, 1.2);
    const { workCount, workLimitReached } = measure(cup);
    expect(workLimitReached).toBe(false);
    expect(workCount).toBeGreaterThan(100);
    // Exactly enough is enough.
    expect(measure(cup, { workLimit: workCount })).toEqual(measure(cup));
    for (const workLimit of [0, 1, Math.floor(workCount / 2), workCount - 1]) {
      const stopped = measure(cup, { workLimit });
      expect(stopped).toMatchObject({ workLimitReached: true, workCount: workLimit });
      expect(await measureToolAccessCooperatively(cup.mesh, paramsFor(cup, { workLimit }))).toEqual(stopped);
    }
  });

  it('stops while it looks for the way in, too', { timeout: 150_000 }, () => {
    const cup = neckedChamber(0.39);
    const { workCount } = measure(cup);
    expect(measure(cup, { workLimit: workCount - 1 })).toMatchObject({ workLimitReached: true, noEntryAtMm: null });
  });

  it('is far above what a cavity takes whose neck is nearly as narrow as the tool', { timeout: 150_000 }, () => {
    for (const neckRadiusMm of [0.402, 0.41]) {
      expect(measure(neckedChamber(neckRadiusMm)).workCount).toBeLessThan(TOOL_ACCESS_WORK_LIMIT / 5);
    }
  });
});

describe('measureToolAccess — intaglios', () => {
  async function intaglio(milledFor: ToolApproach | null, options: { edgeRadiusMm?: number; chamferWidthMm?: number } = {}): Promise<Cup> {
    const { mesh, marginLoop } = taperedBoxPrepMesh({ widthMm: 2, depthMm: 2, heightMm: 2, chamferWidthMm: 0.6, ...options });
    const result = await buildInnerSurface(mesh, {
      marginalGapMm: 0.02,
      cementGapMm: 0.05,
      spacerStartMm: 0.8,
      blendWidthMm: 0.3,
      pitchMm: 0.05,
      marginLoop,
      insertionAxis: [0, 0, 1],
      ...(milledFor
        ? { milling: { tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: milledFor }, marginExclusionMm: 0.2 } }
        : {}),
    });
    return { mesh: result.mesh, marginLoop };
  }

  it('sharp die, not compensated: the corner keeps what ADR-028 says', { timeout: 120_000 }, async () => {
    const result = measure(await intaglio(null));
    // The faces lean by 6°; the gap rounds the corner by 0.05 mm, and marching
    // cubes cuts up to a pitch off its tip.
    const lateral = (1 - detSin(Math.PI / 30)) / detCos(Math.PI / 30);
    const expected = (Math.sqrt(1 + 2 * lateral * lateral) - 1) * (RADIUS_MM - 0.05);
    expect(result.maxMissMm).toBeLessThan(expected + 0.001);
    expect(result.maxMissMm).toBeGreaterThan(expected - 0.05);
    expect(result.shankBlocked).toBe(false);
  });

  it('sharp die, compensated: within the limit; a tilting relief blocks an axis-parallel shank', { timeout: 120_000 }, async () => {
    const [tilting, axisParallel] = [await intaglio('tilting'), await intaglio('axisParallel')];
    for (const cup of [tilting, axisParallel]) {
      const result = measure(cup);
      expect(result.maxMissMm + result.errorBoundMm).toBeLessThanOrEqual(LIMIT_MM);
      expect(result.shankBlocked).toBe(false); // not checked for `tilting`
    }
    expect(measure(tilting, { approach: 'axisParallel' }).shankBlocked).toBe(true);
    expect(measure(axisParallel, { approach: 'axisParallel' }).shankBlocked).toBe(false);
  });

  it('rounded die, not compensated: within the limit', { timeout: 120_000 }, async () => {
    const result = measure(await intaglio(null, { edgeRadiusMm: 0.45 }), { approach: 'axisParallel' });
    expect(result.maxMissMm + result.errorBoundMm).toBeLessThan(0.005);
    expect(result.shankBlocked).toBe(false);
  });

  it('a relief clipped at the margin zone leaves material above it', { timeout: 120_000 }, async () => {
    expect(measure(await intaglio('tilting', { chamferWidthMm: 0 })).maxMissMm).toBeGreaterThan(LIMIT_MM);
  });

  it('never imports the compensation it checks', async () => {
    const { readFile } = await import('node:fs/promises');
    const seen = new Set<string>();
    const visit = async (url: URL): Promise<void> => {
      if (seen.has(url.pathname)) return;
      seen.add(url.pathname);
      const source = await readFile(url, 'utf8');
      for (const [, path] of source.matchAll(/^(?:import|export|\}) .*?from '(\..*?)';/gm)) await visit(new URL(path!, url));
    };
    await visit(new URL('./toolAccess.ts', import.meta.url));
    const files = [...seen].map((path) => path.split('/').at(-1));
    expect(files).toContain('innerSurfaceOffset.ts'); // the walk does follow imports
    expect(files).not.toContain('toolRelief.ts');
  });
});
