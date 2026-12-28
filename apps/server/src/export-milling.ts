// apps/server/src/export-milling.ts
//
// The server half of the crown's milling choice (ADR-028 sections 4 and 5,
// invariant 6). The toolAccess gate needs three things that are not in the
// delivered bytes: the tool's radius, its approach, and whether the relief was
// clipped at the margin. They ride in `qcContext.toolAccess`. This module checks
// them before the gate uses them, else a smaller radius would pass any crown.
//
// ## Where the authority is
//
// - Tool: this server's own registry, by the id, version and checksum the saved
//   restoration names. Radius and approach are derived from it here, with the
//   kernel function the client's worker used, so they are equal to the last bit.
// - Factor: the saved restoration, within the range of the material profile the
//   server resolved.
// - Clip flag: the journal. It is a fact of the construction, which the
//   intaglio's mesh does not show.
//
// The saved restoration must also agree with the journal: the latest
// `CROWN_MANUFACTURING_OP` holds the same choice, and the latest
// `CROWN_INNER_SURFACE_OP` made the saved intaglio, with this tool and factor or
// with none.
//
// ## A crown without a choice
//
// is a case from before the choice existed; its report has no toolAccess gate. A
// newer crown must not pass as one by leaving the field out. The journal tells
// them apart: `restoration-create` carries the kernel version of the client that
// created the crown. An op that shows a choice or a tool is refused as well.
//
// ## Limit
//
// The case and its journal are written by the client. A consistently forged
// journal (an older kernel version, a missing op, a false clip flag, a factor
// that is not the blank's) is not found. What is proven is that the export agrees
// with the saved case, as for the acknowledgments (export-validation.ts).
import type { MaterialProfile } from '@dqcad/clinical-profiles';
import { effectiveToolRadiusMm, type ToolApproach } from '@dqcad/kernel';
import {
  CROWN_INNER_SURFACE_OP,
  CROWN_MANUFACTURING_OP,
  type CaseDocument,
  type Manufacturing,
  type Operation,
  type Restoration,
} from '@dqcad/shared-types';
import { resolveExportMillingProfile, verifyEnlargementFactor } from './export-profile.js';
import { ExportRejectionError } from './export-validation.js';

/** `qcContext.toolAccess`, as schemas.ts validates it. */
export interface RidingToolAccess {
  readonly radiusMm: number;
  readonly approach: ToolApproach;
  readonly marginReliefClipped: boolean;
}

/** The first kernel version that compensates for the tool. Clients on it or a
 * later one ask for the choice. */
const FIRST_KERNEL_WITH_CHOICE = [0, 46, 0] as const;

/** False for anything that is not a plain version: it cannot prove an old case. */
function isBeforeChoice(kernelVersion: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(kernelVersion);
  if (!match) return false;
  const difference = FIRST_KERNEL_WITH_CHOICE.map((first, i) => Number(match[i + 1]) - first).find((d) => d !== 0);
  return difference !== undefined && difference < 0;
}

function toolMismatch(reason: string, details: Record<string, unknown>): ExportRejectionError {
  return new ExportRejectionError(
    'export-tool-mismatch',
    409,
    `the milling tool of this export does not agree with the saved case: ${reason} — rebuild the inner surface, ` +
      're-run QC, save, and export again. Nothing was released (invariant 6).',
    details,
  );
}

function sameChoice(a: unknown, b: Manufacturing): boolean {
  const choice = a as Manufacturing | null | undefined;
  if (choice?.method !== 'milled' || b.method !== 'milled') return choice?.method === b.method;
  const [p, q] = [choice.millingProfile, b.millingProfile];
  return (
    p?.id === q.id && p.version === q.version && p.checksum === q.checksum && choice.enlargementFactor === b.enlargementFactor
  );
}

/**
 * Checks the tool of a crown export — see the module doc.
 *
 * @throws {ExportRejectionError} 409 `export-tool-mismatch`,
 * `export-manufacturing-missing`, `export-milling-profile-unknown`,
 * `export-milling-profile-checksum-mismatch` or
 * `export-enlargement-factor-out-of-range`.
 */
export function verifyCrownExportTool(
  document: CaseDocument,
  restoration: Restoration,
  material: MaterialProfile,
  riding: RidingToolAccess | undefined,
): void {
  const { manufacturing } = restoration;
  const ops = (name: string): Operation[] =>
    (document.history ?? []).filter((op) => op.name === name && op.params['restorationId'] === restoration.id);
  const choiceOp = ops(CROWN_MANUFACTURING_OP).at(-1);
  const intaglioOp = ops(CROWN_INNER_SURFACE_OP).at(-1);

  // The most specific answer first: an unknown tool, a factor out of range.
  const tool = manufacturing?.method === 'milled' ? resolveExportMillingProfile(manufacturing.millingProfile) : null;
  if (manufacturing?.method === 'milled') verifyEnlargementFactor(manufacturing.enlargementFactor, material);
  if (manufacturing && !sameChoice(choiceOp?.params['manufacturing'], manufacturing)) {
    throw toolMismatch('the latest milling choice in the journal is not the saved one', {
      saved: manufacturing,
      journaled: choiceOp?.params['manufacturing'] ?? null,
    });
  }
  if (!manufacturing) {
    const newer = ops('restoration-create').find((op) => !isBeforeChoice(op.kernelVersion));
    if (choiceOp || newer) {
      throw new ExportRejectionError(
        'export-manufacturing-missing',
        409,
        'the saved crown does not say whether it is milled, but it is not a case from before that choice existed — ' +
          'choose it in the crown panel, rebuild the inner surface and re-run QC. Nothing was released (invariant 6).',
        { createdOnKernel: newer?.kernelVersion ?? null, journaledChoice: choiceOp?.params['manufacturing'] ?? null },
      );
    }
  }

  // Whatever the choice, the op that says how the intaglio was built must be the
  // one that made it. A case without a choice may be older than that rule.
  if (manufacturing && (!intaglioOp || intaglioOp.outputHashes[0] !== restoration.stages.innerSurface)) {
    throw toolMismatch('the latest journaled inner surface is not the saved one', {
      savedIntaglioHash: restoration.stages.innerSurface ?? null,
      journaledIntaglioHash: intaglioOp?.outputHashes[0] ?? null,
    });
  }

  if (manufacturing?.method !== 'milled' || !tool) {
    if (riding) throw toolMismatch('qcContext.toolAccess is present, but the crown is not milled', { riding });
    if (intaglioOp?.params['radiusMm'] !== undefined) {
      throw toolMismatch('the inner surface was built for a tool, but the crown is not milled', {
        journaledRadiusMm: intaglioOp.params['radiusMm'],
      });
    }
    return;
  }

  if (!riding) throw toolMismatch('the crown is milled, but qcContext.toolAccess is missing', {});
  const { enlargementFactor } = manufacturing;
  const radiusMm = effectiveToolRadiusMm({ ...tool, enlargementFactor });
  const journal = intaglioOp?.params ?? {};
  // [field, what was sent or journaled, what it must be]
  const checks: readonly (readonly [string, unknown, unknown])[] = [
    ['toolAccess.radiusMm', riding.radiusMm, radiusMm],
    ['toolAccess.approach', riding.approach, tool.approach],
    ['toolAccess.marginReliefClipped', riding.marginReliefClipped, journal['marginReliefClipped']],
    ['journal millingProfileId', journal['millingProfileId'], tool.id],
    ['journal millingProfileVersion', journal['millingProfileVersion'], tool.version],
    ['journal enlargementFactor', journal['enlargementFactor'], enlargementFactor],
    ['journal radiusMm', journal['radiusMm'], radiusMm],
  ];
  const mismatches = checks
    .filter(([, actual, expected]) => actual !== expected)
    .map(([field, actual, expected]) => ({ field, actual: actual ?? null, expected: expected ?? null }));
  if (mismatches.length > 0) throw toolMismatch(mismatches.map((m) => m.field).join(', '), { mismatches });
}
