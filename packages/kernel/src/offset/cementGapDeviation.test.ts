// packages/kernel/src/offset/cementGapDeviation.test.ts
//
// The measurement on surfaces whose deviation is known in closed form, on the
// intaglios of ADR-029's dies, and on the surface kernel 0.46.0 built, which is
// rebuilt here (planeCutSurface, pinned by its golden hash in
// innerSurfaceSolid.follow.test.ts). The gate is tested in cad-pipeline.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBvh } from '../bvh/build.ts';
import type { Vec3 } from '../bvh/geometry.ts';
import { wavyDieMesh } from '../margin/marginRidge.test-fixtures.ts';
import { detCos, detSin } from '../math/detMath.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import {
  buildInnerSurface,
  CementGapInputError,
  measureCementGapDeviation,
  twoZoneGapField,
  type CementGapDeviation,
  type CementGapDeviationParams,
} from './index.ts';
import { distanceToClosedPolyline } from './innerSurfaceOffset.ts';
import { GAP, planeCutSurface, UP, vertexOf, WAVY_DIES, type Die } from './innerSurfaceSolid.test-fixtures.ts';

/** Lets the worker report between long tests. */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** The gate's limit; here only to show which side of it a surface falls on. */
const LIMIT_MM = 0.025;
const EXCLUSION_MM = 0.2;

function measure(inner: IndexedMesh, die: Die, extra: Partial<CementGapDeviationParams> = {}): Promise<CementGapDeviation> {
  return measureCementGapDeviation(inner, die.mesh, {
    ...GAP, insertionAxis: UP, marginLoop: die.marginLoop, marginExclusionMm: EXCLUSION_MM, ...extra,
  });
}

const RING = 96;
/** A surface of revolution about z through `profile`, points (radius, height)
 * from the bottom up. `closed` caps both ends. */
function revolved(profile: readonly (readonly [number, number])[], closed: boolean): IndexedMesh {
  const positions = profile.flatMap(([r, z]) =>
    Array.from({ length: RING }, (_, k) => [r * detCos((2 * Math.PI * k) / RING), r * detSin((2 * Math.PI * k) / RING), z]).flat(),
  );
  const indices: number[] = [];
  for (let ring = 0; ring + 1 < profile.length; ring++) {
    for (let k = 0; k < RING; k++) {
      const [a, b] = [ring * RING + k, ring * RING + ((k + 1) % RING)];
      indices.push(a, b, b + RING, a, b + RING, a + RING);
    }
  }
  if (closed) {
    const bottom = profile.length * RING;
    positions.push(0, 0, profile[0]![1], 0, 0, profile.at(-1)![1]);
    const last = (profile.length - 1) * RING;
    for (let k = 0; k < RING; k++) {
      const next = (k + 1) % RING;
      indices.push(bottom, next, k, bottom + 1, last + k, last + next);
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

const circle = (radius: number): Vec3[] =>
  Array.from({ length: RING }, (_, k) => [radius * detCos((2 * Math.PI * k) / RING), radius * detSin((2 * Math.PI * k) / RING), 0]);

const RADIUS = 1.5;
const LATITUDES = Array.from({ length: 48 }, (_, i) => (i / 48) * (Math.PI / 2));
/** A hemisphere on a block, margin at its equator, z = 0. */
const dome = (): Die => ({
  mesh: revolved([[RADIUS, -1], ...LATITUDES.map((a) => [RADIUS * detCos(a), RADIUS * detSin(a)] as const)], true),
  marginLoop: circle(RADIUS),
});
/** The dome's surface moved out by the two-zone gap plus `extraMm`. The nearest
 * margin point is a chord of 2 R sin(latitude / 2) away. */
const aroundDome = (extraMm: (latitude: number) => number): IndexedMesh =>
  revolved(LATITUDES.map((a) => {
    const r = RADIUS + twoZoneGapField(2 * RADIUS * detSin(a / 2), GAP) + extraMm(a);
    return [r * detCos(a), r * detSin(a)];
  }), false);

describe('measureCementGapDeviation, closed form', { timeout: 60_000 }, () => {
  it.each([0, 0.05, -0.03])('a surface at the gap plus %f mm reads that', async (extraMm) => {
    const m = await measure(aroundDome(() => extraMm), dome());
    expect(m.sampleCount).toBeGreaterThan(5000);
    expect(m.workLimitReached).toBe(false);
    expect(Math.abs(m.minMm - extraMm)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(m.maxMm - extraMm)).toBeLessThanOrEqual(0.002);
  });

  it('gives both ends and their places', async () => {
    const m = await measure(aroundDome((a) => (a > 0.9 && a < 1 ? 0.04 : a > 1.2 && a < 1.3 ? -0.03 : 0)), dome());
    expect(m.maxMm).toBeCloseTo(0.04, 2);
    expect(m.minMm).toBeCloseTo(-0.03, 2);
    const latitude = ([x, y, z]: Vec3): number => Math.atan2(z, Math.sqrt(x * x + y * y));
    expect(Math.abs(latitude(m.widestAtMm!) - 0.95)).toBeLessThan(0.06);
    expect(Math.abs(latitude(m.tightestAtMm!) - 1.25)).toBeLessThan(0.06);
  });

  // Upright walls: the slowest case, since no height is ruled out from afar. Hence
  // a small post, radius 0.5 mm, height 1 mm, with a groove 0.2 mm deep around it.
  const post = (): Die => ({
    mesh: revolved([[0.5, -0.5], [0.5, 0.4], [0.3, 0.5], [0.3, 0.7], [0.5, 0.8], [0.5, 1]], true),
    marginLoop: circle(0.5),
  });
  const sleeve = (radius: number): IndexedMesh => revolved(Array.from({ length: 11 }, (_, i) => [radius, i * 0.1]), false);
  const EVEN = { marginalGapMm: 0.05, cementGapMm: 0.05 };

  it('the space over an undercut, filled along the axis, is part of the target', async () => {
    const m = await measure(sleeve(0.55), post(), EVEN);
    expect(Math.abs(m.minMm)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(m.maxMm)).toBeLessThanOrEqual(0.002);
  });

  it('a surface that steps into the groove is too tight: the crown would catch on the post', async () => {
    const intoGroove = revolved([[0.55, 0.3], [0.55, 0.5], [0.45, 0.55], [0.45, 0.65], [0.55, 0.7], [0.55, 1]], false);
    expect((await measure(intoGroove, post(), EVEN)).minMm).toBeCloseTo(-0.1, 2);
  });

  it('looks up from the sample, not down: the axis has a direction', async () => {
    // Narrow above, wide below: only seen from the top is the sleeve too wide.
    const stump: Die = { mesh: revolved([[0.5, -0.5], [0.5, 0.4], [0.3, 0.5], [0.3, 1]], true), marginLoop: circle(0.5) };
    expect((await measure(sleeve(0.55), stump, EVEN)).maxMm).toBeCloseTo(0.2, 2);
    expect((await measure(sleeve(0.55), stump, { ...EVEN, insertionAxis: [0, 0, -7] })).maxMm).toBeLessThanOrEqual(0.002);
  });

  it('a marginal gap wider than the cement gap, which the case schema allows: still the least value of the column', async () => {
    // Bulges in the zone of the marginal gap and above the blend: from above it, the
    // wider gap below must not be overlooked.
    const bumpy: Die = {
      mesh: revolved([[0.5, -0.5], [0.5, 0.02], [0.16, 0.17], [0.62, 0.32], [0.18, 0.5], [0.43, 0.62], [0.72, 0.96], [0.74, 1.08], [0.2, 1.4]], true),
      marginLoop: circle(0.5),
    };
    const gaps = { marginalGapMm: 0.27, cementGapMm: 0.05, spacerStartMm: 0.49, blendWidthMm: 0.14 };
    const m = await measure(revolved([[0.46, 0.23], [0.49, 0.29]], false), bumpy, { ...gaps, marginExclusionMm: 0 });
    const [bvh, normals] = [buildBvh(bumpy.mesh), computePseudonormals(bumpy.mesh)];
    const [x, y, z] = m.widestAtMm!;
    const column = Array.from({ length: 1000 }, (_, i) => {
      const { signedDistance, point } = signedClosestPoint(bumpy.mesh, bvh, normals, [x, y, z + i * 0.002]);
      return signedDistance - twoZoneGapField(distanceToClosedPolyline(point, bumpy.marginLoop), gaps);
    });
    expect(m.maxMm).toBeLessThanOrEqual(Math.min(...column) + 0.0015);
  });

  it('the result turns with the scene', async () => {
    const turn = ([x, y, z]: Vec3): Vec3 => [z + 10, x, y];
    const turned = (mesh: IndexedMesh): IndexedMesh => ({
      positions: Float64Array.from(Array.from({ length: mesh.positions.length / 3 }, (_, v) => turn(vertexOf(mesh, v))).flat()),
      indices: mesh.indices,
    });
    const [inner, die] = [aroundDome((a) => (a > 1 ? 0.04 : -0.01)), dome()];
    const upright = await measure(inner, die);
    const m = await measure(turned(inner), { mesh: turned(die.mesh), marginLoop: die.marginLoop.map(turn) }, { insertionAxis: [3, 0, 0] });
    expect(m.minMm).toBeCloseTo(upright.minMm, 5);
    expect(m.maxMm).toBeCloseTo(upright.maxMm, 5);
  });
});

describe('measureCementGapDeviation, what it covers', { timeout: 60_000 }, () => {
  it('nothing nearer to the margin than the exclusion', async () => {
    const wideAtMargin = aroundDome((a) => (2 * RADIUS * detSin(a / 2) < 0.1 ? 0.1 : 0));
    expect((await measure(wideAtMargin, dome())).maxMm).toBeLessThan(0.002);
    expect((await measure(wideAtMargin, dome(), { marginExclusionMm: 0 })).maxMm).toBeGreaterThan(0.08);
  });

  it('no sample: the ends are not numbers, and no place is given', async () => {
    const m = await measure(aroundDome(() => 0), dome(), { marginExclusionMm: 50 });
    expect(m).toMatchObject({ minMm: NaN, maxMm: NaN, tightestAtMm: null, widestAtMm: null, sampleCount: 0, workLimitReached: false });
  });

  it('large triangles are split: a sag between the vertices is found', async () => {
    // Eight-sided dome: its faces cut in by R (1 - cos 22.5°) = 114 µm.
    const step = RING / 8;
    const fine = aroundDome(() => 0);
    const coarse: IndexedMesh = {
      positions: fine.positions.map((_, i) => {
        const [v, k] = [Math.floor(i / 3), i % 3];
        const [ring, s] = [v - (v % RING), v % RING];
        const from = s - (s % step);
        const t = (s % step) / step;
        return (1 - t) * fine.positions[(ring + from) * 3 + k]! + t * fine.positions[(ring + ((from + step) % RING)) * 3 + k]!;
      }),
      indices: fine.indices,
    };
    expect((await measure(coarse, dome())).minMm).toBeLessThan(-0.1);
    const { sampleSpacingMm } = await measure(revolved([[1.55, 0.5], [1.55, 2.9]], false), dome());
    expect(sampleSpacingMm).toBeGreaterThan(0);
    expect(sampleSpacingMm).toBeLessThanOrEqual(0.1);
  });

  it('stops at the work limit and says so', async () => {
    const m = await measure(aroundDome(() => 0), dome(), { workLimit: 1000 });
    expect(m.workLimitReached).toBe(true);
    expect(m.sampleCount).toBeLessThanOrEqual(1000);
  });

  it('a huge triangle runs into the limit too, and can be cancelled before', async () => {
    const huge = { positions: Float64Array.from([0, 0, 5, 1e5, 0, 5, 0, 1e5, 5]), indices: Uint32Array.from([0, 1, 2]) };
    expect((await measure(huge, dome(), { workLimit: 100_000 })).workLimitReached).toBe(true);
    const cancelled = measureCementGapDeviation(huge, dome().mesh, { ...GAP, insertionAxis: UP, marginLoop: dome().marginLoop, marginExclusionMm: EXCLUSION_MM }, {
      checkCancel: () => Promise.reject(new Error('stop')),
    });
    await expect(cancelled).rejects.toThrow('stop');
  });

  it('progress rises to 1 at most, changes nothing, and a cancel stops it', async () => {
    const [inner, die] = [aroundDome((a) => a / 100), dome()];
    const params = { ...GAP, insertionAxis: UP, marginLoop: die.marginLoop, marginExclusionMm: EXCLUSION_MM };
    const progress: number[] = [];
    const m = await measureCementGapDeviation(inner, die.mesh, params, { onProgress: (f) => progress.push(f) });
    expect(progress.length).toBeGreaterThan(2);
    // A pause costs a call to the page and back, so there must not be thousands.
    expect(progress.length).toBeLessThanOrEqual(m.workCount / 65_536);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBeLessThanOrEqual(1);
    expect(await measureCementGapDeviation(inner, die.mesh, params)).toEqual(m);
    let calls = 0;
    const cancelled = measureCementGapDeviation(inner, die.mesh, params, {
      checkCancel: () => (++calls === 2 ? Promise.reject(new Error('stop')) : Promise.resolve()),
    });
    await expect(cancelled).rejects.toThrow('stop');
    expect(calls).toBe(2);
  });

  it.each([
    { insertionAxis: [0, 0, 0] as Vec3 }, { insertionAxis: [0, NaN, 1] as Vec3 }, { marginExclusionMm: -1 }, { marginLoop: [] },
    { marginalGapMm: -0.01 }, { cementGapMm: NaN }, { spacerStartMm: 0 }, { blendWidthMm: 0 }, { workLimit: 0 },
  ])('refuses %o', async (bad) => {
    await expect(measure(aroundDome(() => 0), dome(), bad)).rejects.toBeInstanceOf(CementGapInputError);
  });

  it('does not reach the construction it judges, through any import', () => {
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, 'utf8');
      for (const [, path] of source.matchAll(/from '(\.[^']+\.ts)'/g)) visit(resolve(dirname(file), path!));
    };
    visit(resolve(dirname(fileURLToPath(import.meta.url)), 'cementGapDeviation.ts'));
    const names = [...seen].map((file) => file.split('/').at(-1));
    expect(names).toContain('signedDistance.ts');
    expect(names.filter((name) => ['innerSurfaceSolid.ts', 'marginCut.ts', 'toolRelief.ts', 'cavityField.ts'].includes(name!))).toEqual([]);
  });
});

function report(name: string, m: CementGapDeviation): void {
  const um = (mm: number): string => (mm * 1000).toFixed(1);
  console.log(`[CEMENT GAP ${name}] ${um(m.minMm)}..${um(m.maxMm)} µm | ${m.sampleCount} samples, spacing ${um(m.sampleSpacingMm)} µm | work ${m.workCount}`);
}

describe('measureCementGapDeviation on intaglios', () => {
  const PITCH_MM = 0.05;
  const build = (die: Die, extra: object = {}) =>
    buildInnerSurface(die.mesh, { ...GAP, pitchMm: PITCH_MM, marginLoop: die.marginLoop, insertionAxis: UP, ...extra });

  it.each(WAVY_DIES)('$name: within the limit', { timeout: 180_000 }, async ({ name, options }) => {
    const die = wavyDieMesh(options);
    const m = await measure((await build(die)).mesh, die);
    report(name, m);
    expect(m.minMm).toBeGreaterThanOrEqual(-LIMIT_MM);
    expect(m.maxMm).toBeLessThanOrEqual(LIMIT_MM);
  });

  it.each(WAVY_DIES.filter(({ options }) => options.marginDropMm === 1.5))(
    '$name: the surface of kernel 0.46.0 is outside it', { timeout: 180_000 }, async ({ name, options }) => {
      const die = wavyDieMesh(options);
      const m = await measure(planeCutSurface(die, PITCH_MM), die);
      report(`0.46.0, ${name}`, m);
      expect(m.maxMm).toBeGreaterThan(0.1);
    });

  it('an intaglio built 0.35 mm too wide reads that', { timeout: 180_000 }, async () => {
    const die = wavyDieMesh();
    const wide = await build(die, { marginalGapMm: GAP.marginalGapMm + 0.35, cementGapMm: GAP.cementGapMm + 0.35 });
    const m = await measure(wide.mesh, die);
    report('0.35 mm too wide', m);
    expect(m.maxMm).toBeGreaterThan(0.3);
  });

  it.each(['tilting', 'axisParallel'] as const)('sharp die milled %s: too wide by at most the reported overcut', { timeout: 300_000 }, async (approach) => {
    const die = wavyDieMesh({ edgeRadiusMm: 0 });
    const { mesh, toolRelief } = await build(die, {
      milling: { tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach }, marginExclusionMm: EXCLUSION_MM },
    });
    const m = await measure(mesh, die);
    report(`sharp, milled ${approach}, overcut ${(toolRelief!.maxOvercutMm * 1000).toFixed(1)} µm`, m);
    expect(m.minMm).toBeGreaterThanOrEqual(-LIMIT_MM);
    expect(m.maxMm).toBeGreaterThan(LIMIT_MM);
    expect(m.maxMm).toBeLessThanOrEqual(LIMIT_MM + toolRelief!.maxOvercutMm);
  });
});
