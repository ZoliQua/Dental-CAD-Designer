// packages/cad-pipeline/src/gates/cementGap.ts
//
// ADR-029: the cementGap gate. Does the finished intaglio follow the preparation
// with the gap that was asked for? The measurement is the kernel's
// `measureCementGapDeviation`: from the die, the gaps, the axis and the margin,
// independent of `buildInnerSurface`. 0 is the intended surface, draft-closed along
// the axis; positive is too wide.
//
// ## Fails if
//
// - a sample is more than `CEMENT_GAP_GATE_THRESHOLD_MM` too tight;
// - a sample is more than that plus the overcut too wide. The overcut is what the
//   relief for the milling tool opened on purpose (ADR-028); 0 without a tool. It
//   applies to the whole surface: where the relief is, the gate is not told. A
//   surface that is too wide elsewhere by less than that is not found;
// - nothing was measured. "No sample" is a failed measurement, not a pass;
// - the measurement hit its work limit (`CEMENT_GAP_WORK_LIMIT`), which counts
//   steps, not time, so that client and server stop at the same place.
//
// The result holds for the samples. What lies between them is not proven, and the
// message says so. Nothing within `CEMENT_GAP_MARGIN_EXCLUSION_MM` of the margin is
// measured: there the surface runs from the margin line, where the gap is 0, up to
// the intended gap.
//
// A soft gate: it may be acknowledged (runner.ts). Crowns only: a bridge's report
// has no such gate.
import {
  CementGapInputError,
  measureCementGapDeviation,
  type CementGapDeviation,
  type IndexedMesh,
  type InnerSurfaceGapParams,
  type StepHooks,
  type Vec3,
} from '@dqcad/kernel';
import type { QcGateResult } from '@dqcad/shared-types';

/** The gate name (stable — used in the QcReport, acknowledgment lookup, UI). */
export const CEMENT_GAP_GATE_NAME = 'cementGap';

/** Largest deviation from the intended gap, mm: half of the 0.05 mm cement gap. A
 * QC gate tolerance set on engineering judgement (ADR-029), not a clinical design
 * value. Not overridable. */
export const CEMENT_GAP_GATE_THRESHOLD_MM = 0.025;

/** Nothing within this distance of the margin is measured, mm (ADR-029). */
export const CEMENT_GAP_MARGIN_EXCLUSION_MM = 0.2;

/** What the crown's intaglio was asked to be. */
export type CementGapTarget = InnerSurfaceGapParams & {
  /** Largest overcut the relief for the milling tool reports, mm; 0 when the crown
   * is not milled. */
  readonly overcutMm: number;
};

export interface CementGapInput extends CementGapTarget {
  /** The crown's inner (intaglio) surface. */
  readonly innerSurfaceMesh: IndexedMesh;
  /** The prepared die, a closed solid. */
  readonly dieSolid: IndexedMesh;
  /** The confirmed margin's dense on-surface polyline (`resampledPoints`). */
  readonly marginResampledPoints: readonly Vec3[];
  readonly insertionAxis: Vec3;
}

/** The measurement the gate judges. It can take many seconds, so it is taken up
 * front, in steps (report.ts).
 *
 * @throws {CementGapInputError} for invalid gaps, overcut, axis or margin loop.
 * @throws {NonWatertightMeshError} if the die is open. */
export async function measureCementGapForGate(input: CementGapInput, hooks?: StepHooks): Promise<CementGapDeviation> {
  const { marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm, overcutMm } = input;
  if (!(Number.isFinite(overcutMm) && overcutMm >= 0)) {
    throw new CementGapInputError(`overcutMm must be finite and >= 0, got ${overcutMm}`);
  }
  return measureCementGapDeviation(
    input.innerSurfaceMesh,
    input.dieSolid,
    {
      marginalGapMm,
      cementGapMm,
      spacerStartMm,
      blendWidthMm,
      insertionAxis: input.insertionAxis,
      marginLoop: input.marginResampledPoints,
      marginExclusionMm: CEMENT_GAP_MARGIN_EXCLUSION_MM,
    },
    hooks,
  );
}

export interface CementGapGateInput {
  /** From `measureCementGapForGate` with the same overcut. */
  readonly measurement: CementGapDeviation;
  readonly overcutMm: number;
}

/**
 * The cementGap QC gate. `value` is the end that is nearer to its limit, or
 * farther past it: signed, negative = too tight; `threshold` is the limit of that
 * end. `value` is null if the measurement failed. Pure and deterministic; Node- and
 * worker-callable. */
export function cementGapGate({ measurement: m, overcutMm }: CementGapGateInput): QcGateResult {
  const measured = m.sampleCount > 0 && !m.workLimitReached;
  const tightLimitMm = -CEMENT_GAP_GATE_THRESHOLD_MM;
  const wideLimitMm = CEMENT_GAP_GATE_THRESHOLD_MM + overcutMm;
  const passed = measured && m.minMm >= tightLimitMm && m.maxMm <= wideLimitMm;
  const tightIsWorse = tightLimitMm - m.minMm > m.maxMm - wideLimitMm;
  const threshold = measured && tightIsWorse ? tightLimitMm : wideLimitMm;

  const um = (mm: number, digits = 1): string => `${(mm * 1000).toFixed(digits)} µm`;
  const signed = (mm: number): string => `${mm > 0 ? '+' : ''}${um(mm)}`;
  let finding: string;
  if (m.workLimitReached) {
    finding = `MEASUREMENT STOPPED at its limit of ${m.workCount} steps, so nothing is proven`;
  } else if (!measured) {
    finding = 'MEASUREMENT FAILED — no part of the intaglio lies outside the excluded zone';
  } else {
    const place = tightIsWorse ? m.tightestAtMm : m.widestAtMm;
    finding =
      `the inner surface lies ${signed(m.minMm)} to ${signed(m.maxMm)} from the intended gap ` +
      `(+ = too wide; allowed ${signed(tightLimitMm)} to ${signed(wideLimitMm)}), worst ` +
      `${tightIsWorse ? 'on the tight side' : 'on the wide side'}` +
      (place ? ` at (${place.map((c) => c.toFixed(2)).join(', ')})` : '');
  }
  const scope =
    `not checked: the zone within ${um(CEMENT_GAP_MARGIN_EXCLUSION_MM, 0)} of the margin` +
    (measured
      ? `; sampled, every measured point within ${um(m.sampleSpacingMm, 0)} of a sample, so this is no proven bound`
      : '') +
    (overcutMm > 0 ? `; the wide side includes ${um(overcutMm)} of overcut for the milling tool` : '');
  return {
    gate: CEMENT_GAP_GATE_NAME,
    passed,
    acknowledged: false,
    value: measured ? (tightIsWorse ? m.minMm : m.maxMm) : null,
    threshold,
    unit: 'mm',
    message: `${finding}${passed ? '' : ' — build the inner surface again, or acknowledge'} (${scope})`,
  };
}
