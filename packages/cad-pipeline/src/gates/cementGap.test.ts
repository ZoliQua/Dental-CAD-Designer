// packages/cad-pipeline/src/gates/cementGap.test.ts
//
// The cementGap gate (ADR-029). The measurement is tested in the kernel, on every
// die of the ADR; here: the two limits, the reasons to fail that are not a number,
// the message, and a compensated intaglio with and without its overcut.
// report.test.ts covers the wiring into `runCrownQc`.
import { describe, expect, it } from 'vitest';
import {
  buildInnerSurface,
  CementGapInputError,
  type CementGapDeviation,
  type IndexedMesh,
  type Vec3,
} from '@dqcad/kernel';
import {
  CEMENT_GAP_GATE_NAME,
  CEMENT_GAP_GATE_THRESHOLD_MM,
  CEMENT_GAP_MARGIN_EXCLUSION_MM,
  cementGapGate,
  measureCementGapForGate,
} from './cementGap.ts';
import { runQcGates } from './runner.ts';

const GAP = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
const AXIS: Vec3 = [0, 0, 1];

function measured(minMm: number, maxMm: number, extra: Partial<CementGapDeviation> = {}): CementGapDeviation {
  return {
    minMm, maxMm, tightestAtMm: [1, 2, 3], widestAtMm: [4, 5, 6],
    sampleCount: 1000, sampleSpacingMm: 0.09, workCount: 5000, workLimitReached: false, ...extra,
  };
}
const gate = (measurement: CementGapDeviation, overcutMm = 0) => cementGapGate({ measurement, overcutMm });

describe('cementGapGate', () => {
  it('has the name, threshold and zone of ADR-029', () => {
    expect(CEMENT_GAP_GATE_NAME).toBe('cementGap');
    expect(CEMENT_GAP_GATE_THRESHOLD_MM).toBe(0.025);
    expect(CEMENT_GAP_MARGIN_EXCLUSION_MM).toBe(0.2);
  });

  it.each([
    [-0.025, 0.025, 0, true],
    [-0.0251, 0, 0, false],
    [-0.03, 0.01, 0, false],
    [0, 0.0251, 0, false],
    [0, 0.12, 0.1, true],
    [0, 0.1251, 0.1, false],
    [-0.03, 0, 0.1, false], // the overcut only widens
  ])('%f to %f mm with an overcut of %f mm: %s', (minMm, maxMm, overcutMm, passed) => {
    expect(gate(measured(minMm, maxMm), overcutMm)).toMatchObject({ gate: 'cementGap', passed, acknowledged: false, unit: 'mm' });
  });

  it('value and threshold are those of the end nearer to its limit, or farther past it', () => {
    expect(gate(measured(-0.03, 0.01))).toMatchObject({ value: -0.03, threshold: -0.025 });
    expect(gate(measured(-0.01, 0.02))).toMatchObject({ value: 0.02, threshold: 0.025 });
    expect(gate(measured(-0.02, 0.06), 0.1)).toMatchObject({ value: -0.02, threshold: -0.025 });
    expect(gate(measured(-0.01, 0.2), 0.1)).toMatchObject({ value: 0.2, threshold: 0.125 });
  });

  it('the message gives both ends, the worse one\'s place, the zone, the spacing, and that it samples', () => {
    const { message } = gate(measured(-0.0071, 0.4213));
    for (const part of ['-7.1', '+421.3', '(4.00, 5.00, 6.00)', '200 µm', '90 µm', 'sampled', 'no proven bound']) expect(message).toContain(part);
    expect(message).not.toContain('overcut');
    expect(gate(measured(-0.04, 0.01)).message).toContain('(1.00, 2.00, 3.00)');
    const milled = gate(measured(0, 0.1), 0.103);
    expect(milled.passed).toBe(true);
    expect(milled.message).toContain('103.0 µm');
    expect(milled.message).toContain('overcut');
  });

  it('nothing measured, or the work limit: fails without a value', () => {
    const none = gate(measured(NaN, NaN, { sampleCount: 0, tightestAtMm: null, widestAtMm: null }));
    expect(none).toMatchObject({ passed: false, value: null });
    expect(none.message).toContain('MEASUREMENT FAILED');
    const stopped = gate(measured(0, 0, { workLimitReached: true, workCount: 77 }));
    expect(stopped).toMatchObject({ passed: false, value: null });
    expect(stopped.message).toContain('77 steps');
  });

  it('can be acknowledged, and then still reads as failed', () => {
    const report = runQcGates({}, [() => gate(measured(-0.03, 0))], {
      kernelVersion: 'k', profileVersion: 'p', journalHash: 'j', acknowledgedGates: ['cementGap'],
    });
    expect(report.passed).toBe(true);
    expect(report.gates[0]).toMatchObject({ passed: false, acknowledged: true });
  });
});

/** A sharp-edged square frustum, 2 mm at its margin z = 0, on a block. */
function sharpDie(): { mesh: IndexedMesh; marginLoop: Vec3[] } {
  const square = (half: number, z: number): Vec3[] => [[half, half, z], [-half, half, z], [-half, -half, z], [half, -half, z]];
  const rings = [square(1.4, -1), square(1.4, 0), square(0.9, 0.5), square(0.8, 1.8)];
  const indices = [0, 2, 1, 0, 3, 2];
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k < 4; k++) {
      const [a, b] = [r * 4 + k, r * 4 + ((k + 1) % 4)];
      indices.push(a, b, b + 4, a, b + 4, a + 4);
    }
  }
  indices.push(12, 13, 14, 12, 14, 15);
  const marginLoop = rings[1]!.flatMap((a, k) => {
    const b = rings[1]![(k + 1) % 4]!;
    return Array.from({ length: 56 }, (_, i): Vec3 => [a[0] + ((b[0] - a[0]) * i) / 56, a[1] + ((b[1] - a[1]) * i) / 56, 0]);
  });
  return { mesh: { positions: Float64Array.from(rings.flat(2)), indices: Uint32Array.from(indices) }, marginLoop };
}

describe('measureCementGapForGate', () => {
  it('a sharp die milled with a 1.0 mm tool passes with its overcut and fails without', { timeout: 120_000 }, async () => {
    const { mesh: dieSolid, marginLoop } = sharpDie();
    const { mesh: innerSurfaceMesh, toolRelief } = await buildInnerSurface(dieSolid, {
      ...GAP, pitchMm: 0.05, marginLoop, insertionAxis: AXIS,
      milling: { tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: 'tilting' }, marginExclusionMm: 0.2 },
    });
    const { maxOvercutMm: overcutMm } = toolRelief!;
    const measurement = await measureCementGapForGate({ innerSurfaceMesh, dieSolid, marginResampledPoints: marginLoop, insertionAxis: AXIS, ...GAP, overcutMm });
    const withOvercut = cementGapGate({ measurement, overcutMm });
    console.log(`[CEMENT GAP gate] ${withOvercut.message}`);
    expect(withOvercut.passed).toBe(true);
    expect(cementGapGate({ measurement, overcutMm: 0 }).passed).toBe(false);
  });

  it.each([-0.01, NaN, Infinity])('refuses an overcut of %f mm: it would move the limit', async (overcutMm) => {
    const { mesh, marginLoop } = sharpDie();
    const input = { innerSurfaceMesh: mesh, dieSolid: mesh, marginResampledPoints: marginLoop, insertionAxis: AXIS, ...GAP, overcutMm };
    await expect(measureCementGapForGate(input)).rejects.toBeInstanceOf(CementGapInputError);
  });
});
