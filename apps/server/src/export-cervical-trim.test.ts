// apps/server/src/export-cervical-trim.test.ts
//
// The claim that lets minWallThickness leave out the margin-band seam must be in
// the crown's latest shell op. export-sculpted-wall.test.ts covers the route.
import { describe, expect, it } from 'vitest';
import { CROWN_SHELL_OP, type CaseDocument, type Restoration } from '@dqcad/shared-types';
import { verifyCrownExportCervicalTrim } from './export-cervical-trim.js';

const shell = (cervicalRingTrim?: unknown, restorationId = 'r') => ({ name: CROWN_SHELL_OP, params: { restorationId, cervicalRingTrim } });
const verify = (history: object[], riding?: boolean) => () =>
  verifyCrownExportCervicalTrim({ history } as unknown as CaseDocument, { id: 'r' } as Restoration, riding);

describe('verifyCrownExportCervicalTrim', () => {
  it('accepts a claim that the latest shell op of this crown makes', () => {
    expect(verify([shell(), shell(true), shell(undefined, 'other')], true)).not.toThrow();
  });

  it.each([
    ['there is no shell op', []],
    ['the shell was not cut along a ring', [shell()]],
    ['only an earlier shell was', [shell(true), shell()]],
    ['only another crown was', [shell(true, 'other')]],
    ['the journaled value is not true', [shell('true')]],
  ])('refuses the claim when %s', (_, history) => {
    expect(verify(history, true)).toThrow(expect.objectContaining({ code: 'export-cervical-trim-mismatch', httpStatus: 409 }));
  });

  it('needs no proof for the stricter measurement', () => {
    expect(verify([], false)).not.toThrow();
    expect(verify([shell(true)])).not.toThrow();
  });
});
