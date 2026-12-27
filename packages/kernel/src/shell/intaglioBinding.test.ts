// packages/kernel/src/shell/intaglioBinding.test.ts
//
// Phase 15 Task 1 — is a given intaglio the one inside this crown? Built on
// the analytic frustum crown of shell.test.ts: the real intaglio is bound
// (plain, auto-thickened and sculpted with the fit surface locked), and one
// vertex off by 0.01 mm is not.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applySculptGesture,
  autoThickenOuter,
  buildInnerSurface,
  computeShellLock,
  constructShell,
  detCos,
  detSin,
  INTAGLIO_BINDING_TOLERANCE_MM,
  IntaglioBindingError,
  measureIntaglioBinding,
  type IndexedMesh,
  type Vec3,
} from '../index.ts';

const AXIS: Vec3 = [0, 0, 1];
const MARGIN_R = 1.2;
const TOP_R = 0.8;
const MARGIN_Z = 0.5;
const TOP_Z = 2.0;
const SEGMENTS = 96;

function ring(radius: number, z: number, count: number): Vec3[] {
  return Array.from({ length: count }, (_, s): Vec3 => {
    const th = (2 * Math.PI * s) / count;
    return [radius * detCos(th), radius * detSin(th), z];
  });
}

/** A cone frustum with a top cap; the bottom rim is open unless `closed`. */
function frustum(bottomR: number, topR: number, topZ: number, closed: boolean): IndexedMesh {
  const n = SEGMENTS;
  const points = [...ring(bottomR, MARGIN_Z, n), ...ring(topR, topZ, n), [0, 0, topZ] as Vec3, ...(closed ? [[0, 0, MARGIN_Z] as Vec3] : [])];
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

/** `mesh` with vertex `v` moved by `delta` mm along the insertion axis. */
function moveVertex(mesh: IndexedMesh, v: number, delta: number): IndexedMesh {
  const positions = mesh.positions.slice();
  positions[v * 3 + 2] = positions[v * 3 + 2]! + delta;
  return { positions, indices: mesh.indices };
}

/** The most occlusal vertex: on the intaglio's flat occlusal cap. */
function topVertex(mesh: IndexedMesh): number {
  let top = 0;
  for (let v = 1; v < mesh.positions.length / 3; v++) {
    if (mesh.positions[v * 3 + 2]! > mesh.positions[top * 3 + 2]!) top = v;
  }
  return top;
}

describe('measureIntaglioBinding', () => {
  let inner: IndexedMesh;
  let crown: IndexedMesh;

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
    crown = (await constructShell(frustum(MARGIN_R + 0.7, TOP_R + 0.7, TOP_Z + 0.7, false), inner, shellParams)).mesh;
  }, 120_000);

  it('a constructed shell is bound to its own intaglio', () => {
    const binding = measureIntaglioBinding(crown, inner);
    expect(binding.bound).toBe(true);
    // Only the Float32 step of the manifold round trip: far below 1 µm.
    expect(binding.innerToCrownMm).toBeLessThan(INTAGLIO_BINDING_TOLERANCE_MM / 100);
  });

  it('an auto-thickened shell is bound: only its outer surface moved', async () => {
    const thin = frustum(MARGIN_R + 0.3, TOP_R + 0.3, TOP_Z + 0.9, false);
    const thickened = autoThickenOuter(thin, inner, { minThicknessMm: 0.5, maxDisplacementMm: 1.5 });
    expect(thickened.displacedVertexCount).toBeGreaterThan(0);
    const shell = await constructShell(thickened.mesh, inner, shellParams);
    expect(measureIntaglioBinding(shell.mesh, inner).bound).toBe(true);
  }, 60_000);

  it('a stroke with the fit surface locked keeps the binding; the same tool on the unlocked fit surface breaks it', () => {
    const stroke = { center: [0, 0, TOP_Z + 0.7] as Vec3, radiusMm: 1.5, strength: 0.3, brush: 'add' as const };
    const lock = computeShellLock(crown, { innerMesh: inner, marginLoop: margin });
    const locked = applySculptGesture(crown, [stroke], lock.locked);
    expect(locked.movedVertexCount).toBeGreaterThan(0);
    expect(measureIntaglioBinding(locked.mesh, inner).bound).toBe(true);

    const onFitSurface = { ...stroke, center: [0, 0, TOP_Z + 0.05] as Vec3, radiusMm: 0.5, strength: 0.05 };
    const unlocked = applySculptGesture(crown, [onFitSurface], new Uint8Array(crown.positions.length / 3));
    expect(unlocked.movedVertexCount).toBeGreaterThan(0);
    expect(measureIntaglioBinding(unlocked.mesh, inner).bound).toBe(false);
  });

  it('one intaglio vertex moved by 0.01 mm is not bound', () => {
    const binding = measureIntaglioBinding(crown, moveVertex(inner, topVertex(inner), 0.01));
    expect(binding.bound).toBe(false);
    expect(Math.abs(binding.innerToCrownMm - 0.01)).toBeLessThan(1e-3);
  });

  it('an empty intaglio, or one with a non-finite vertex, is never bound', () => {
    const empty: IndexedMesh = { positions: new Float64Array(0), indices: new Uint32Array(0) };
    expect(measureIntaglioBinding(crown, empty)).toEqual({ innerToCrownMm: Infinity, bound: false });
    expect(measureIntaglioBinding(crown, moveVertex(inner, 0, NaN))).toEqual({ innerToCrownMm: Infinity, bound: false });
  });

  it('IntaglioBindingError carries the binding and names itself (the name crosses the worker boundary)', () => {
    const binding = { innerToCrownMm: 0.01, bound: false };
    const error = new IntaglioBindingError(binding);
    expect(error.name).toBe('IntaglioBindingError');
    expect(error.binding).toEqual(binding);
    expect(error.message).toContain('10.000 µm');
  });
});
