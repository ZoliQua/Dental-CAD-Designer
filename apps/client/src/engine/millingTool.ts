// apps/client/src/engine/millingTool.ts
//
// What a crown's milling choice (`Restoration.manufacturing`, ADR-028 section 5)
// means for a material: the tool to compensate for, or why there is none. Pure,
// so that crownWorkflow.ts can gate on it; manufacturing.ts stores the choice.
//
// The tool always comes from the registry, never from the case. A tool whose
// version or checksum changed since is unknown: the user must choose again.
import { KNOWN_MILLING_PROFILES, type MaterialProfile, type MillingProfile } from '@dqcad/clinical-profiles';
import type { MillingToolParams } from '@dqcad/kernel-workers';
import type { Manufacturing, Restoration } from '@dqcad/shared-types';

/** Why the intaglio cannot be built for this choice. */
export type ManufacturingProblem = 'manufacturingNotChosen' | 'millingProfileUnknown' | 'enlargementFactorOutOfRange';

const PROBLEM_TEXT: Record<ManufacturingProblem, string> = {
  manufacturingNotChosen: 'it is not chosen yet whether the crown is milled',
  millingProfileUnknown: 'the milling tool is not in the registry, or its values changed; choose it again',
  enlargementFactorOutOfRange: 'the enlargement factor is outside the range of the material',
};

export class ManufacturingInvalidError extends Error {
  constructor(readonly code: ManufacturingProblem) {
    super(`manufacturing: ${PROBLEM_TEXT[code]}`);
    this.name = 'ManufacturingInvalidError';
  }
}

/** The registry's tool with exactly this id, version and checksum. */
export function findMillingProfile(identity: Pick<MillingProfile, 'id' | 'version' | 'checksum'>): MillingProfile | undefined {
  const { id, version, checksum } = identity;
  return KNOWN_MILLING_PROFILES.find((p) => p.id === id && p.version === version && p.checksum === checksum);
}

/** Null if the choice is usable. A crown without a choice whose intaglio exists
 * is a case from before Phase 15: it stays as it is. */
export function manufacturingProblem(
  { manufacturing, stages }: Pick<Restoration, 'manufacturing' | 'stages'>,
  material: MaterialProfile,
): ManufacturingProblem | null {
  if (!manufacturing) return stages.innerSurface === undefined ? 'manufacturingNotChosen' : null;
  if (manufacturing.method === 'notMilled') return null;
  if (!findMillingProfile(manufacturing.millingProfile)) return 'millingProfileUnknown';
  const { min, max } = material.enlargementFactorRange;
  const { enlargementFactor } = manufacturing;
  return enlargementFactor >= min && enlargementFactor <= max ? null : 'enlargementFactorOutOfRange';
}

/**
 * The tool the intaglio is compensated for; null if the crown is not milled, or
 * is from before Phase 15.
 *
 * @throws {ManufacturingInvalidError} if the choice is missing or unusable.
 */
export function resolveMillingTool(
  restoration: Pick<Restoration, 'manufacturing' | 'stages'>,
  material: MaterialProfile,
): MillingToolParams | null {
  const problem = manufacturingProblem(restoration, material);
  if (problem) throw new ManufacturingInvalidError(problem);
  const { manufacturing } = restoration;
  if (manufacturing?.method !== 'milled') return null;
  const { toolDiameterMm, allowanceMm, approach } = findMillingProfile(manufacturing.millingProfile)!;
  return { toolDiameterMm, allowanceMm, enlargementFactor: manufacturing.enlargementFactor, approach };
}

/** Do both say the same? */
export function sameManufacturing(a: Manufacturing | undefined, b: Manufacturing): boolean {
  if (a?.method === 'milled' && b.method === 'milled') {
    const [p, q] = [a.millingProfile, b.millingProfile];
    return (
      p.id === q.id && p.version === q.version && p.checksum === q.checksum && a.enlargementFactor === b.enlargementFactor
    );
  }
  return a?.method === b.method;
}
