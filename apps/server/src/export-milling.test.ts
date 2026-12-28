// apps/server/src/export-milling.test.ts
//
// What the export checks about the milling tool of a crown (ADR-028 section 4,
// export-milling.ts), on plain documents. export-endpoint.test.ts covers the
// wiring into the route.
import { describe, expect, it } from 'vitest';
import {
  EMAX_LITHIUM_DISILICATE_PROFILE,
  KNOWN_MILLING_PROFILES,
  STANDARD_ZIRCONIA_PROFILE,
} from '@dqcad/clinical-profiles';
import {
  CROWN_INNER_SURFACE_OP,
  CROWN_MANUFACTURING_OP,
  type CaseDocument,
  type Manufacturing,
  type Operation,
  type Restoration,
} from '@dqcad/shared-types';
import { verifyCrownExportTool, type RidingToolAccess } from './export-milling.js';
import { ExportRejectionError } from './export-validation.js';

const [TILTING, AXIS_PARALLEL] = KNOWN_MILLING_PROFILES;
const identity = ({ id, version, checksum } = TILTING!) => ({ id, version, checksum });
const MILLED: Manufacturing = { method: 'milled', millingProfile: identity(), enlargementFactor: 1.25 };
const NOT_MILLED: Manufacturing = { method: 'notMilled' };
const TOOL_ACCESS: RidingToolAccess = { radiusMm: 0.4, approach: 'tilting', marginReliefClipped: false };
const RELIEF = {
  millingProfileId: TILTING!.id,
  millingProfileVersion: TILTING!.version,
  enlargementFactor: 1.25,
  radiusMm: 0.4,
  marginReliefClipped: false,
};

function op(name: string, params: Record<string, unknown>, outputHashes: string[] = [], kernelVersion = '0.46.0'): Operation {
  return { id: `${name}-op`, name, params: { restorationId: 'r', ...params }, inputHashes: [], outputHashes, kernelVersion, timestamp: '' };
}
const chose = (manufacturing: Manufacturing) => op(CROWN_MANUFACTURING_OP, { manufacturing });
const built = (relief: object = {}, hash = 'intaglio') => op(CROWN_INNER_SURFACE_OP, { pitchMm: 0.02, ...relief }, [hash]);
const created = (kernelVersion: string) => op('restoration-create', { type: 'crown' }, [], kernelVersion);

function verify(
  manufacturing: Manufacturing | undefined,
  history: Operation[],
  riding: RidingToolAccess | undefined,
  material = STANDARD_ZIRCONIA_PROFILE,
): string {
  const restoration = { id: 'r', type: 'crown', stages: { innerSurface: 'intaglio' }, ...(manufacturing ? { manufacturing } : {}) } as Restoration;
  try {
    verifyCrownExportTool({ history } as unknown as CaseDocument, restoration, material, riding);
    return 'accepted';
  } catch (error) {
    if (!(error instanceof ExportRejectionError)) throw error;
    expect(error.httpStatus).toBe(409);
    return error.code;
  }
}

const milledHistory = [created('0.46.0'), chose(MILLED), built(RELIEF)];

describe('a milled crown', () => {
  it('is accepted when context, case and journal agree', () => {
    expect(verify(MILLED, milledHistory, TOOL_ACCESS)).toBe('accepted');
  });

  it.each([
    ['no toolAccess', undefined],
    ['another radius', { ...TOOL_ACCESS, radiusMm: 0.3 }],
    ['a radius one step of Float64 away', { ...TOOL_ACCESS, radiusMm: 0.4 + 2 ** -54 }],
    ['another approach', { ...TOOL_ACCESS, approach: 'axisParallel' as const }],
    ['another clip flag', { ...TOOL_ACCESS, marginReliefClipped: true }],
  ])('is refused with %s in the context', (_, riding) => {
    expect(verify(MILLED, milledHistory, riding)).toBe('export-tool-mismatch');
  });

  it.each([
    ['another factor', { ...RELIEF, enlargementFactor: 1.2 }],
    ['another tool', { ...RELIEF, millingProfileId: AXIS_PARALLEL!.id }],
    ['another radius', { ...RELIEF, radiusMm: 0.3 }],
    ['a clipped relief', { ...RELIEF, marginReliefClipped: true }],
    ['no relief', {}],
  ])('is refused when the intaglio was journaled with %s', (_, relief) => {
    expect(verify(MILLED, [chose(MILLED), built(relief)], TOOL_ACCESS)).toBe('export-tool-mismatch');
  });

  it('is refused when its latest intaglio op did not make the saved intaglio, or there is none', () => {
    expect(verify(MILLED, [chose(MILLED), built(RELIEF), built(RELIEF, 'other')], TOOL_ACCESS)).toBe('export-tool-mismatch');
    expect(verify(MILLED, [chose(MILLED)], TOOL_ACCESS)).toBe('export-tool-mismatch');
  });

  it('is refused when the journal does not hold the choice', () => {
    expect(verify(MILLED, [built(RELIEF)], TOOL_ACCESS)).toBe('export-tool-mismatch');
    expect(verify(MILLED, [chose(MILLED), chose(NOT_MILLED), built(RELIEF)], TOOL_ACCESS)).toBe('export-tool-mismatch');
  });

  it('is refused for a tool this server does not know, or knows with other values', () => {
    const with_ = (millingProfile: { id: string; version: string; checksum: string }): Manufacturing => ({ ...MILLED, millingProfile }) as Manufacturing;
    expect(verify(with_({ ...identity(), id: 'other' }), milledHistory, TOOL_ACCESS)).toBe('export-milling-profile-unknown');
    expect(verify(with_({ ...identity(), version: '9.0.0' }), milledHistory, TOOL_ACCESS)).toBe('export-milling-profile-unknown');
    expect(verify(with_({ ...identity(), checksum: '0'.repeat(64) }), milledHistory, TOOL_ACCESS)).toBe('export-milling-profile-checksum-mismatch');
  });

  it('is refused for a factor outside the range of the material', () => {
    const factor = (enlargementFactor: number): Manufacturing => ({ ...MILLED, enlargementFactor }) as Manufacturing;
    expect(verify(factor(1.41), milledHistory, TOOL_ACCESS)).toBe('export-enlargement-factor-out-of-range');
    expect(verify(factor(1), milledHistory, TOOL_ACCESS)).toBe('export-enlargement-factor-out-of-range');
    expect(verify(MILLED, milledHistory, TOOL_ACCESS, EMAX_LITHIUM_DISILICATE_PROFILE)).toBe('export-enlargement-factor-out-of-range');
  });
});

describe('a crown that is not milled', () => {
  it('is accepted without toolAccess and refused with it', () => {
    expect(verify(NOT_MILLED, [chose(NOT_MILLED), built()], undefined)).toBe('accepted');
    expect(verify(NOT_MILLED, [chose(NOT_MILLED), built()], TOOL_ACCESS)).toBe('export-tool-mismatch');
  });

  it('is refused when its intaglio was built for a tool', () => {
    expect(verify(NOT_MILLED, [chose(NOT_MILLED), built(RELIEF)], undefined)).toBe('export-tool-mismatch');
  });

  it('is refused when its latest intaglio op did not make the saved intaglio, or there is none (r1 minor 3)', () => {
    expect(verify(NOT_MILLED, [chose(NOT_MILLED), built(), built({}, 'other')], undefined)).toBe('export-tool-mismatch');
    expect(verify(NOT_MILLED, [chose(NOT_MILLED)], undefined)).toBe('export-tool-mismatch');
  });
});

describe('a crown without a choice', () => {
  it('is accepted when it was created before the choice existed, also if its intaglio was rebuilt since', () => {
    expect(verify(undefined, [created('0.45.0'), built()], undefined)).toBe('accepted');
    expect(verify(undefined, [], undefined)).toBe('accepted');
  });

  it.each(['0.46.0', '0.46.1', '0.100.0', '1.0.0', 'test'])('is refused when it was created on kernel %s', (kernelVersion) => {
    expect(verify(undefined, [created(kernelVersion), built()], undefined)).toBe('export-manufacturing-missing');
  });

  it('is refused when the journal shows that a choice was made, or a tool used', () => {
    expect(verify(undefined, [created('0.45.0'), chose(NOT_MILLED), built()], undefined)).toBe('export-manufacturing-missing');
    expect(verify(undefined, [created('0.45.0'), built(RELIEF)], undefined)).toBe('export-tool-mismatch');
  });

  it('is refused with toolAccess: that would change its report', () => {
    expect(verify(undefined, [created('0.45.0'), built()], TOOL_ACCESS)).toBe('export-tool-mismatch');
  });

  it('ops of other restorations do not count', () => {
    const other = { ...chose(MILLED), params: { restorationId: 'x', manufacturing: MILLED } };
    expect(verify(undefined, [other], undefined)).toBe('accepted');
  });
});
