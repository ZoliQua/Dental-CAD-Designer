// packages/kernel/src/shell/crownOuterSurface.test.ts
//
// The outer surface taken out of a finished crown is the one the shell stitched,
// triangle for triangle, and follows what is done to the crown afterwards.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applySculptGesture,
  buildInnerSurface,
  computeShellLock,
  constructShell,
  detCos,
  detSin,
  extractCrownOuterSurface,
  measureWallThickness,
  type ConstructShellResult,
  type IndexedMesh,
  type Vec3,
} from '../index.ts';

const AXIS: Vec3 = [0, 0, 1];
const MARGIN_R = 1.2;
const TOP_R = 0.8;
const MARGIN_Z = 0.5;
const TOP_Z = 2.0;

function ring(radius: number, z: number, count: number): Vec3[] {
  return Array.from({ length: count }, (_, s): Vec3 => {
    const th = (2 * Math.PI * s) / count;
    return [radius * detCos(th), radius * detSin(th), z];
  });
}

/** A cone frustum from `bottomZ` with a top cap; the bottom rim is open unless `closed`. */
function frustum(bottomR: number, topR: number, topZ: number, closed: boolean, bottomZ = MARGIN_Z): IndexedMesh {
  const n = 96;
  const points = [...ring(bottomR, bottomZ, n), ...ring(topR, topZ, n), [0, 0, topZ] as Vec3, ...(closed ? [[0, 0, bottomZ] as Vec3] : [])];
  const tris: number[] = [];
  for (let s = 0; s < n; s++) {
    const next = (s + 1) % n;
    tris.push(s, next, n + next, s, n + next, n + s, 2 * n, n + s, n + next);
    if (closed) tris.push(2 * n + 1, next, s);
  }
  return { positions: Float64Array.from(points.flat()), indices: Uint32Array.from(tris) };
}

const margin = ring(MARGIN_R, MARGIN_Z, 240);
const shellParams = { insertionAxis: AXIS, marginLoop: margin };

/** The triangles as Float32 corner positions, free of numbering, order and start corner. */
function triangles(mesh: IndexedMesh): string[] {
  const corner = (v: number): string => Array.from(mesh.positions.subarray(v * 3, v * 3 + 3), Math.fround).join(' ');
  const out: string[] = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => corner(mesh.indices[t + k]!));
    const first = c.indexOf([...c].sort()[0]!);
    out.push([c[first], c[(first + 1) % 3], c[(first + 2) % 3]].join(' | '));
  }
  return out.sort();
}

const wall = (inner: IndexedMesh, outer: IndexedMesh): number =>
  measureWallThickness(inner, outer, { insertionAxis: AXIS, marginLoop: margin, marginExclusionMm: 0.2 }).minThicknessMm;

describe('extractCrownOuterSurface', () => {
  let inner: IndexedMesh;
  let shell: ConstructShellResult;

  beforeAll(async () => {
    inner = (
      await buildInnerSurface(frustum(MARGIN_R, TOP_R, TOP_Z, true), {
        pitchMm: 0.08,
        marginalGapMm: 0.02,
        cementGapMm: 0.05,
        spacerStartMm: 0.8,
        blendWidthMm: 0.3,
        marginLoop: margin,
        insertionAxis: AXIS,
      })
    ).mesh;
    shell = await constructShell(frustum(MARGIN_R + 0.7, TOP_R + 0.7, TOP_Z + 0.7, false), inner, shellParams);
  }, 120_000);

  it('is the surface the shell stitched, for an open dome and for a closed tooth cut at the margin', async () => {
    expect(triangles(extractCrownOuterSurface(shell.mesh, inner, 'omitted'))).toEqual(triangles(shell.outerUsedMesh));
    const tooth = await constructShell(frustum(MARGIN_R + 0.7, TOP_R + 0.7, TOP_Z + 0.7, true, -1), inner, shellParams);
    expect(triangles(extractCrownOuterSurface(tooth.mesh, inner, 'omitted'))).toEqual(triangles(tooth.outerUsedMesh));
  }, 60_000);

  it('with the seam: every triangle of the crown that is not the intaglio, and a wall below the margin band\'s width', () => {
    const outer = extractCrownOuterSurface(shell.mesh, inner, 'included');
    expect(outer.indices.length / 3).toBe((shell.mesh.indices.length - inner.indices.length) / 3);
    expect(outer.indices.length).toBeGreaterThan(shell.outerUsedMesh.indices.length);
    expect(wall(inner, outer)).toBeLessThan(0.3);
    expect(wall(inner, shell.outerUsedMesh)).toBeGreaterThan(0.6);
  });

  it('gives the wall of an unsculpted crown to within the Float32 step', () => {
    const fromCrown = wall(inner, extractCrownOuterSurface(shell.mesh, inner, 'omitted'));
    expect(Math.abs(fromCrown - wall(inner, shell.outerUsedMesh))).toBeLessThan(1e-6);
  });

  it('follows a sculpt stroke, and gives the same bytes for the crown and for its Float32 copy', () => {
    const { locked } = computeShellLock(shell.mesh, { innerMesh: inner, marginLoop: margin });
    const stroke = { center: [0, 0, TOP_Z + 0.7] as Vec3, radiusMm: 1, strength: 0.6, brush: 'remove' as const };
    const crown = applySculptGesture(shell.mesh, [stroke], locked).mesh;
    const outer = extractCrownOuterSurface(crown, inner, 'omitted');
    expect(outer.indices.length).toBe(shell.outerUsedMesh.indices.length);
    expect(wall(inner, outer)).toBeLessThan(0.06);
    expect(extractCrownOuterSurface({ positions: crown.positions.map(Math.fround), indices: crown.indices }, inner, 'omitted')).toEqual(outer);
  });

  it('does not depend on how the crown numbers its vertices', () => {
    const count = shell.mesh.positions.length / 3;
    const positions = new Float64Array(shell.mesh.positions.length);
    for (let v = 0; v < count; v++) positions.set(shell.mesh.positions.subarray(v * 3, v * 3 + 3), (count - 1 - v) * 3);
    const renumbered = { positions, indices: shell.mesh.indices.map((v) => count - 1 - v) };
    expect(extractCrownOuterSurface(renumbered, inner, 'omitted')).toEqual(extractCrownOuterSurface(shell.mesh, inner, 'omitted'));
  });

  it('keeps an outer vertex that was pushed exactly onto the intaglio: the wall there is 0', () => {
    const positions = shell.mesh.positions.slice();
    const highest = (mesh: IndexedMesh): number => {
      let top = 0;
      for (let v = 1; v < mesh.positions.length / 3; v++) if (mesh.positions[v * 3 + 2]! > mesh.positions[top * 3 + 2]!) top = v;
      return top;
    };
    const target = highest(inner) * 3;
    positions.set(inner.positions.subarray(target, target + 3), highest(shell.mesh) * 3);
    expect(wall(inner, extractCrownOuterSurface({ positions, indices: shell.mesh.indices }, inner, 'omitted'))).toBeLessThan(1e-6);
  });

  it('with an intaglio that is not the crown\'s, the wall reads 0 and not a passing value', () => {
    const shifted = { positions: inner.positions.map((c, i) => (i % 3 === 2 ? c + 0.0005 : c)), indices: inner.indices };
    expect(wall(shifted, extractCrownOuterSurface(shell.mesh, shifted, 'omitted'))).toBeLessThan(0.001);
  });
});
