// apps/server/src/export-cervical-trim.ts
//
// The server half of one choice in the minWallThickness gate (invariant 6). For a
// crown cut along a fitted cervical ring the gate leaves out the margin-band seam
// (kernel `extractCrownOuterSurface`), so a request that claims it for another crown
// would hide that crown's collar. The claim must be in the journal: the crown's
// latest shell op.
//
// A request that does NOT claim it is measured more strictly and needs no check.
//
// Limit: the journal is written by the client. What is proven is that the export
// agrees with the saved case.
import { CROWN_SHELL_OP, type CaseDocument, type Restoration } from '@dqcad/shared-types';
import { ExportRejectionError } from './export-validation.js';

/** @throws {ExportRejectionError} 409 `export-cervical-trim-mismatch`. */
export function verifyCrownExportCervicalTrim(document: CaseDocument, restoration: Restoration, riding: boolean | undefined): void {
  if (riding !== true) return;
  const shell = (document.history ?? [])
    .filter((op) => op.name === CROWN_SHELL_OP && op.params['restorationId'] === restoration.id)
    .at(-1);
  if (shell?.params['cervicalRingTrim'] === true) return;
  throw new ExportRejectionError(
    'export-cervical-trim-mismatch',
    409,
    'the export says that the crown was cut along a fitted cervical ring, but its saved shell step does not — ' +
      'rebuild the shell, re-run QC, save, and export again. Nothing was released (invariant 6).',
    { journaled: shell?.params['cervicalRingTrim'] ?? null },
  );
}
