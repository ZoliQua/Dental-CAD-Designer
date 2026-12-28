// apps/client/src/engine/manufacturing.ts
//
// Stores whether a crown is milled, and with what (ADR-028 section 5).
import { effectiveToolRadiusMm, KERNEL_VERSION } from '@dqcad/kernel-workers';
import { CROWN_MANUFACTURING_OP, type Manufacturing, type Restoration } from '@dqcad/shared-types';
import { caseStore } from './caseStore';
import { crownDesignEngine } from './crownDesign';
import { downstreamInvalidations } from './crownWorkflow';
import type { MillingProfile } from '@dqcad/clinical-profiles';
import { findMillingProfile, ManufacturingInvalidError, sameManufacturing } from './millingTool';

export { KNOWN_MILLING_PROFILES } from '@dqcad/clinical-profiles';
export { TOOL_ACCESS_GATE_NAME, TOOL_ACCESS_GATE_THRESHOLD_MM, toolAccessGateCauses } from '@dqcad/kernel-workers';
export { findMillingProfile, ManufacturingInvalidError, resolveMillingTool, type ManufacturingProblem } from './millingTool';

/** The tool's diameter in the finished crown, mm: the blank shrinks by the
 * enlargement factor when it is sintered. */
export function finishedToolDiameterMm(profile: MillingProfile, enlargementFactor: number): number {
  return 2 * effectiveToolRadiusMm({ ...profile, enlargementFactor });
}

/**
 * Stores the choice as one `CROWN_MANUFACTURING_OP` and drops what was built for
 * the old one: the intaglio, every later stage, and the QC report with its
 * acknowledgments. The prepared die stays. The same choice again does nothing.
 *
 * A factor outside the material's range is stored, since the material can still
 * change; it blocks the intaglio (crownWorkflow.ts).
 *
 * @throws {ManufacturingInvalidError} for a tool that is not in the registry, or
 * a factor that is no enlargement at all (not finite, or below 1).
 * @throws {Error} for an unknown restoration, one that is not a crown, or while
 * a stage of this crown runs: its result would belong to the old choice.
 */
export function setManufacturing(restorationId: string, value: Manufacturing): void {
  const restoration = caseStore.getDocument().restorations.find((r) => r.id === restorationId);
  if (!restoration) throw new Error(`setManufacturing: no restoration ${restorationId}`);
  if (restoration.type !== 'crown') {
    throw new Error(`setManufacturing: only a crown has a milling choice, ${restorationId} is of type ${restoration.type}`);
  }
  if (value.method === 'milled') {
    if (!findMillingProfile(value.millingProfile)) throw new ManufacturingInvalidError('millingProfileUnknown');
    if (!(Number.isFinite(value.enlargementFactor) && value.enlargementFactor >= 1)) {
      throw new ManufacturingInvalidError('enlargementFactorOutOfRange');
    }
  }
  if (sameManufacturing(restoration.manufacturing, value)) return;
  if (crownDesignEngine.isBusy(restorationId)) {
    throw new Error('setManufacturing: a stage of this crown is running; wait until it ends');
  }

  // What a new die invalidates is exactly the intaglio and all that follows.
  const invalidation = downstreamInvalidations('prepDie');
  const stages: Restoration['stages'] = { ...restoration.stages };
  for (const field of invalidation.stageFields) delete stages[field];
  caseStore.updateRestoration(
    { ...restoration, manufacturing: value, stages, qc: null },
    {
      id: crypto.randomUUID(),
      name: CROWN_MANUFACTURING_OP,
      params: { restorationId, manufacturing: value },
      inputHashes: [],
      outputHashes: [],
      kernelVersion: KERNEL_VERSION,
      timestamp: new Date().toISOString(),
    },
  );
  crownDesignEngine.manufacturingChanged(restorationId);
}
