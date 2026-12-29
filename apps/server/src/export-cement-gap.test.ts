// apps/server/src/export-cement-gap.test.ts
//
// What the export checks about the gap a crown was built with (ADR-029,
// export-cement-gap.ts), on plain documents. export-endpoint.test.ts covers the
// wiring into the route.
import { describe, expect, it } from 'vitest';
import { INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM } from '@dqcad/kernel';
import { CROWN_INNER_SURFACE_OP, type CaseDocument, type Operation, type Restoration } from '@dqcad/shared-types';
import { verifyCrownExportCementGap, type RidingCementGap } from './export-cement-gap.js';
import { ExportRejectionError } from './export-validation.js';

const SAVED = {
  cementGapMm: 0.05, marginalGapMm: 0.02, spacerStartMm: 0.8,
  minWallThicknessMm: 0.5, proximalContactPenetrationMm: 0.02, occlusalContactMm: 0,
};
const GAPS = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
const RIDING: RidingCementGap = { ...GAPS, overcutMm: 0 };
const MILLED_RIDING: RidingCementGap = { ...GAPS, overcutMm: 0.103 };

const built = (params: object, hash = 'intaglio', restorationId = 'r'): Operation => ({
  id: 'op', name: CROWN_INNER_SURFACE_OP, params: { restorationId, ...params },
  inputHashes: [], outputHashes: [hash], kernelVersion: '0.47.0', timestamp: '',
});

function verify(history: Operation[], riding: RidingCementGap, method?: 'milled' | 'notMilled'): string[] | 'accepted' {
  const restoration = {
    id: 'r', type: 'crown', params: SAVED, stages: { innerSurface: 'intaglio' }, ...(method ? { manufacturing: { method } } : {}),
  } as unknown as Restoration;
  try {
    verifyCrownExportCementGap({ history } as unknown as CaseDocument, restoration, riding);
    return 'accepted';
  } catch (error) {
    if (!(error instanceof ExportRejectionError)) throw error;
    expect(error).toMatchObject({ code: 'export-cement-gap-mismatch', httpStatus: 409 });
    return (error.details['mismatches'] as { field: string }[]).map((m) => m.field);
  }
}

describe('verifyCrownExportCementGap', () => {
  it('the kernel\'s blend width is the one the client builds with', () => {
    expect(INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM).toBe(GAPS.blendWidthMm);
  });

  it('accepts context, case and journal that agree', () => {
    expect(verify([built(GAPS)], RIDING, 'notMilled')).toBe('accepted');
    expect(verify([built({ ...GAPS, maxOvercutMm: 0.103 })], MILLED_RIDING, 'milled')).toBe('accepted');
  });

  it.each(['marginalGapMm', 'cementGapMm', 'spacerStartMm', 'blendWidthMm'] as const)('refuses another %s in the context, or in the journal', (field) => {
    const other = GAPS[field] + 2 ** -50;
    expect(verify([built(GAPS)], { ...RIDING, [field]: other })).toEqual([`cementGap.${field}`]);
    expect(verify([built({ ...GAPS, [field]: other })], RIDING)).toEqual([`journal ${field}`]);
  });

  it('refuses a gap changed after the build, though context and journal agree', () => {
    const wide = { ...GAPS, cementGapMm: 0.4 };
    expect(verify([built(wide)], { ...wide, overcutMm: 0 })).toEqual(['cementGap.cementGapMm', 'journal cementGapMm']);
  });

  it('refuses another overcut than the journaled one, and any for a crown that is not milled', () => {
    const milled = [built({ ...GAPS, maxOvercutMm: 0.103 })];
    expect(verify(milled, { ...GAPS, overcutMm: 0.3 }, 'milled')).toEqual(['cementGap.overcutMm']);
    expect(verify(milled, RIDING, 'milled')).toEqual(['cementGap.overcutMm']);
    expect(verify([built(GAPS)], MILLED_RIDING, 'notMilled')).toEqual(['cementGap.overcutMm']);
    expect(verify(milled, MILLED_RIDING)).toEqual(['cementGap.overcutMm']);
  });

  it.each([undefined, null, '0.103', -0.1])('refuses a milled crown whose journaled overcut is %s', (maxOvercutMm) => {
    expect(verify([built({ ...GAPS, maxOvercutMm })], MILLED_RIDING, 'milled')).toContain('journal maxOvercutMm');
  });

  it('reads the latest op that made the saved intaglio', () => {
    const wide = { ...GAPS, cementGapMm: 0.4 };
    expect(verify([built(wide), built(GAPS), built(wide, 'other'), built(wide, 'intaglio', 'r2')], RIDING)).toBe('accepted');
    expect(verify([built(GAPS), built(wide)], RIDING)).toEqual(['journal cementGapMm']);
  });

  it('an old case without the op, or with an op that lacks a parameter, is measured with the saved ones', () => {
    expect(verify([], RIDING)).toBe('accepted');
    // As JSON leaves a parameter that was never journaled: not there.
    expect(verify([built({ ...GAPS, blendWidthMm: undefined })], RIDING)).toBe('accepted');
    expect(verify([], { ...RIDING, cementGapMm: 0.4 })).toEqual(['cementGap.cementGapMm']);
  });
});
