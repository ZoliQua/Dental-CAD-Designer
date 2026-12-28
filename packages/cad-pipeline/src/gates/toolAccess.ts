// packages/cad-pipeline/src/gates/toolAccess.ts
//
// ADR-028 section 4: the toolAccess gate. How deep is the material the milling
// tool would leave on the finished intaglio? The measurement is the kernel's
// `measureToolAccess`: from the intaglio mesh and the tool radius, independent
// of the compensation in `buildInnerSurface`.
//
// ## Fails if
//
// - the measured depth PLUS the measurement's own error bound is above the
//   threshold, or some place has no position for the tool at all;
// - for some place no way in for the tool was found. The kernel proves a way or
//   says that it has none; "not found" fails;
// - the relief was clipped at the margin zone (`marginReliefClipped`): the
//   cavity may then hold a ledge that the measured region does not show;
// - a ledge blocks the shank of an `axisParallel` tool;
// - nothing was measured. "No sample" is a failed measurement, not a pass;
// - the measurement hit its work limit (`TOOL_ACCESS_WORK_LIMIT`), which counts
//   steps, not time, so that client and server stop at the same place.
//
// A soft gate: it may be acknowledged (runner.ts).
import {
  measureToolAccessCooperatively,
  type IndexedMesh,
  type StepHooks,
  type ToolAccessMeasurement,
  type ToolApproach,
  type Vec3,
} from '@dqcad/kernel';
import type { QcGateResult } from '@dqcad/shared-types';

/** The gate name (stable — used in the QcReport, acknowledgment lookup, UI). */
export const TOOL_ACCESS_GATE_NAME = 'toolAccess';

/** Largest depth of material left, mm: half of the 0.05 mm cement gap. A QC gate
 * tolerance set on engineering judgement (ADR-028), not a clinical design value.
 * Not overridable. */
export const TOOL_ACCESS_GATE_THRESHOLD_MM = 0.025;

/** Two causes the message names, which the panel explains in the user's language. */
const SHANK_BLOCKED_TEXT = 'a ledge blocks the shank of an axis-parallel tool';
const RELIEF_CLIPPED_TEXT = 'the relief for the tool was clipped at the margin zone';

/** The causes a failed toolAccess gate names. The report has no field for them,
 * so they are read from the message this module wrote. */
export function toolAccessGateCauses(gate: QcGateResult): { shankBlocked: boolean; reliefClipped: boolean } {
  const failed = gate.gate === TOOL_ACCESS_GATE_NAME && !gate.passed;
  return {
    shankBlocked: failed && gate.message.includes(SHANK_BLOCKED_TEXT),
    reliefClipped: failed && gate.message.includes(RELIEF_CLIPPED_TEXT),
  };
}

export interface ToolAccessInput {
  /** The crown's inner (intaglio) surface. */
  readonly innerSurfaceMesh: IndexedMesh;
  /** The confirmed margin's dense on-surface polyline (`resampledPoints`). */
  readonly marginResampledPoints: readonly Vec3[];
  readonly insertionAxis: Vec3;
  /** Nothing within this distance of the margin is measured, mm. Default 0. */
  readonly marginExclusionMm?: number;
  /** Effective tool radius in the finished crown, mm. */
  readonly radiusMm: number;
  readonly approach: ToolApproach;
  /** The compensation was cut off at the margin zone (`InnerSurfaceToolRelief`). */
  readonly marginReliefClipped: boolean;
}

/** The measurement the gate judges. It can take many seconds, so it is taken up
 * front, in steps (report.ts).
 *
 * @throws {ToolAccessInputError} for an invalid radius, exclusion, axis or margin loop. */
export function measureToolAccessForGate(input: ToolAccessInput, hooks?: StepHooks): Promise<ToolAccessMeasurement> {
  return measureToolAccessCooperatively(
    input.innerSurfaceMesh,
    {
      radiusMm: input.radiusMm,
      approach: input.approach,
      insertionAxis: input.insertionAxis,
      marginLoop: input.marginResampledPoints,
      marginExclusionMm: input.marginExclusionMm ?? 0,
    },
    hooks,
  );
}

export interface ToolAccessGateInput
  extends Pick<ToolAccessInput, 'radiusMm' | 'approach' | 'marginReliefClipped' | 'marginExclusionMm'> {
  /** From `measureToolAccessForGate` with the same input. */
  readonly measurement: ToolAccessMeasurement;
}

/**
 * The toolAccess QC gate. `value` is the measured depth plus the error bound,
 * null if nothing could be measured. Pure and deterministic; Node- and
 * worker-callable. */
export function toolAccessGate(input: ToolAccessGateInput): QcGateResult {
  const { measurement: m, radiusMm, approach, marginReliefClipped, marginExclusionMm = 0 } = input;
  const measured = m.sampleCount > 0 && !m.workLimitReached;
  // Without a position the miss reads r or more, also for a tiny r.
  const positionEverywhere = m.maxMissMm < radiusMm;
  const depthMm = m.maxMissMm + m.errorBoundMm;
  const withinThreshold = positionEverywhere && depthMm <= TOOL_ACCESS_GATE_THRESHOLD_MM;

  const um = (mm: number, digits = 1): string => `${(mm * 1000).toFixed(digits)} µm`;
  const reasons: string[] = [];
  if (m.workLimitReached) {
    reasons.push(
      `MEASUREMENT STOPPED at its limit of ${m.workCount} steps, so nothing is proven — ` +
        'this happens where the preparation is about as narrow as the tool',
    );
  } else if (!measured) {
    reasons.push('MEASUREMENT FAILED — no part of the intaglio lies outside the excluded zone');
  } else if (!withinThreshold) {
    const place = m.worstPointMm ? ` at (${m.worstPointMm.map((c) => c.toFixed(2)).join(', ')})` : '';
    reasons.push(
      `the tool leaves up to ${um(depthMm)} of material${place}, more than ${um(TOOL_ACCESS_GATE_THRESHOLD_MM)}` +
        (positionEverywhere ? '' : ' (the preparation is narrower than the tool there)'),
    );
  }
  if (measured && m.noEntryAtMm) {
    reasons.push(`no way in for the tool was found to the surface at (${m.noEntryAtMm.map((c) => c.toFixed(2)).join(', ')})`);
  }
  if (measured && m.shankBlocked) reasons.push(SHANK_BLOCKED_TEXT);
  if (marginReliefClipped) reasons.push(RELIEF_CLIPPED_TEXT);
  const passed = reasons.length === 0;

  const scope =
    `ball radius ${radiusMm.toFixed(3)} mm, ${measured ? `error bound ${um(m.errorBoundMm)} included; ` : ''}not checked: ` +
    `the zone within ${um(marginExclusionMm, 0)} of the margin` +
    (approach === 'tilting' ? '; shank clearance is left to the CAM' : '');
  const message = passed
    ? `the tool leaves at most ${um(depthMm)} of material <= ${um(TOOL_ACCESS_GATE_THRESHOLD_MM)} (${scope})`
    : `${reasons.join('; ')} — round the preparation's edge, choose a smaller tool, or acknowledge (${scope})`;
  return {
    gate: TOOL_ACCESS_GATE_NAME,
    passed,
    acknowledged: false,
    value: measured ? depthMm : null,
    threshold: TOOL_ACCESS_GATE_THRESHOLD_MM,
    unit: 'mm',
    message,
  };
}
