// apps/server/src/export-cement-gap.ts
//
// The server half of the cementGap gate (ADR-029, invariant 6). The gate compares
// the intaglio with the gap it was asked for, and widens its limit by the overcut
// for the milling tool. Both ride in `qcContext.cementGap`. This module checks them
// before the gate uses them, else a wider gap or a larger overcut would pass an
// intaglio that is too wide.
//
// ## Where the authority is
//
// - The three gaps: the saved restoration's params, as at every other place.
// - Blend width: the kernel's default. No case stores another; the client builds
//   with this one.
// - Overcut: the journal, `maxOvercutMm` of the op that made the saved intaglio.
//   0 if the crown is not milled.
//
// The journal must also show that this intaglio was built with those gaps. The op
// is the latest `CROWN_INNER_SURFACE_OP` whose output is the saved intaglio.
//
// ## An old case
//
// may have no such op, or one that lacks a gap. Its intaglio is then measured with
// the saved gaps. That proves that the surface follows the preparation with the
// gaps the case holds now. It does not prove that it was built with them; if it
// was built with others, the gate finds the difference where it is over its limit.
// A milled crown has no such exception: the overcut is journaled since kernel
// 0.46.0, the first that mills.
//
// ## Limit
//
// The case and its journal are written by the client. A consistently forged one (a
// larger overcut in the op) is not found. What is proven is that the export agrees
// with the saved case.
import { INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM, type InnerSurfaceGapParams } from '@dqcad/kernel';
import { CROWN_INNER_SURFACE_OP, type CaseDocument, type Restoration } from '@dqcad/shared-types';
import { ExportRejectionError } from './export-validation.js';

/** `qcContext.cementGap`, as schemas.ts validates it. */
export type RidingCementGap = InnerSurfaceGapParams & { readonly overcutMm: number };

/**
 * Checks the intended gap and the overcut of a crown export — see the module doc.
 *
 * @throws {ExportRejectionError} 409 `export-cement-gap-mismatch`.
 */
export function verifyCrownExportCementGap(document: CaseDocument, restoration: Restoration, riding: RidingCementGap): void {
  const { params, stages, manufacturing } = restoration;
  const journal =
    (document.history ?? []).filter(
      (op) =>
        op.name === CROWN_INNER_SURFACE_OP &&
        op.params['restorationId'] === restoration.id &&
        op.outputHashes[0] === stages.innerSurface,
    ).at(-1)?.params ?? {};
  const saved: InnerSurfaceGapParams = {
    marginalGapMm: params.marginalGapMm,
    cementGapMm: params.cementGapMm,
    spacerStartMm: params.spacerStartMm,
    blendWidthMm: INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM,
  };
  const milled = manufacturing?.method === 'milled';
  const journaledOvercut = journal['maxOvercutMm'];
  const overcutKnown = typeof journaledOvercut === 'number' && journaledOvercut >= 0;

  // [field, what was sent or journaled, what it must be]
  const checks: (readonly [string, unknown, unknown])[] = [];
  for (const field of ['marginalGapMm', 'cementGapMm', 'spacerStartMm', 'blendWidthMm'] as const) {
    checks.push([`cementGap.${field}`, riding[field], saved[field]]);
    if (journal[field] !== undefined) checks.push([`journal ${field}`, journal[field], saved[field]]);
  }
  if (milled && !overcutKnown) checks.push(['journal maxOvercutMm', journaledOvercut, 'a number >= 0']);
  else checks.push(['cementGap.overcutMm', riding.overcutMm, milled ? journaledOvercut : 0]);

  const mismatches = checks
    .filter(([, actual, expected]) => actual !== expected)
    .map(([field, actual, expected]) => ({ field, actual: actual ?? null, expected: expected ?? null }));
  if (mismatches.length === 0) return;
  throw new ExportRejectionError(
    'export-cement-gap-mismatch',
    409,
    `the intended cement gap of this export does not agree with the saved case: ${mismatches.map((m) => m.field).join(', ')} — ` +
      'rebuild the inner surface, re-run QC, save, and export again. Nothing was released (invariant 6).',
    { mismatches },
  );
}
