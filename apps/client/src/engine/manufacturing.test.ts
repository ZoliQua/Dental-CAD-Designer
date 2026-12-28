// apps/client/src/engine/manufacturing.test.ts
//
// The milling choice of a crown (ADR-028 section 5): resolving it into a tool,
// and storing it without a design session. What it does to a running session is
// tested in crownDesign.test.ts, where the fake pool lives.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  EMAX_LITHIUM_DISILICATE_PROFILE,
  KNOWN_MILLING_PROFILES,
  STANDARD_ZIRCONIA_PROFILE,
} from '@dqcad/clinical-profiles';
import { effectiveToolRadiusMm } from '@dqcad/kernel-workers';
import { CROWN_MANUFACTURING_OP, type Manufacturing, type Restoration } from '@dqcad/shared-types';
import { caseStore } from './caseStore';
import { ManufacturingInvalidError, resolveMillingTool, setManufacturing } from './manufacturing';
import { createRestoration, updateRestoration } from './restorations';

const [TILTING] = KNOWN_MILLING_PROFILES;
const { id, version, checksum } = TILTING!;
const milled = (enlargementFactor: number, profile = { id, version, checksum }): Manufacturing => ({
  method: 'milled',
  millingProfile: profile,
  enlargementFactor,
});

let restorationId: string;
const current = (): Restoration => caseStore.getDocument().restorations.find((r) => r.id === restorationId)!;
const withChoice = (manufacturing?: Manufacturing, stages: Restoration['stages'] = {}): Restoration => ({
  ...current(),
  stages,
  ...(manufacturing ? { manufacturing } : {}),
});

beforeEach(() => {
  caseStore.resetForTests();
  restorationId = createRestoration({ type: 'crown', teeth: [11], targetNodeId: null }).id;
});

describe('resolveMillingTool', () => {
  it('takes the tool from the registry and the factor from the case', () => {
    const tool = resolveMillingTool(withChoice(milled(1.25)), STANDARD_ZIRCONIA_PROFILE)!;
    expect(tool).toEqual({ toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: 'tilting' });
    expect(effectiveToolRadiusMm(tool)).toBe(0.4);
  });

  it('gives no tool for "not milled" and for a crown from before the choice existed', () => {
    expect(resolveMillingTool(withChoice({ method: 'notMilled' }), STANDARD_ZIRCONIA_PROFILE)).toBeNull();
    expect(resolveMillingTool(withChoice(undefined, { innerSurface: 'h' }), STANDARD_ZIRCONIA_PROFILE)).toBeNull();
  });

  it.each([
    ['no choice on a new crown', undefined, STANDARD_ZIRCONIA_PROFILE, 'manufacturingNotChosen'],
    ['a factor above the material range', milled(1.41), STANDARD_ZIRCONIA_PROFILE, 'enlargementFactorOutOfRange'],
    ['a factor below the material range', milled(1), STANDARD_ZIRCONIA_PROFILE, 'enlargementFactorOutOfRange'],
    ['any enlargement of e.max', milled(1.25), EMAX_LITHIUM_DISILICATE_PROFILE, 'enlargementFactorOutOfRange'],
    ['another version of the tool', milled(1.25, { id, version: '0.9.0', checksum }), STANDARD_ZIRCONIA_PROFILE, 'millingProfileUnknown'],
    ['another checksum', milled(1.25, { id, version, checksum: '0'.repeat(64) }), STANDARD_ZIRCONIA_PROFILE, 'millingProfileUnknown'],
  ] as const)('refuses %s', (_, choice, material, code) => {
    const resolve = () => resolveMillingTool(withChoice(choice), material);
    expect(resolve).toThrow(ManufacturingInvalidError);
    expect(resolve).toThrow(expect.objectContaining({ code }));
  });
});

describe('setManufacturing without a design session', () => {
  const ops = () => caseStore.getDocument().history.filter((op) => op.name === CROWN_MANUFACTURING_OP);

  it('stores the choice with one op, and clears what was built before it', () => {
    caseStore.updateRestoration(
      withChoice(undefined, { prepDie: 'd', innerSurface: 'i', anatomyPlacement: 'a', morphState: 'm', finalMesh: 'f' }),
      ops()[0] ?? { id: 'x', name: 'test', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: '' },
    );
    setManufacturing(restorationId, milled(1.25));
    expect(current()).toMatchObject({ manufacturing: milled(1.25), stages: { prepDie: 'd' }, qc: null });
    expect(Object.keys(current().stages)).toEqual(['prepDie']);
    expect(ops()).toHaveLength(1);
    expect(ops()[0]!.params).toEqual({ restorationId, manufacturing: milled(1.25) });
  });

  it('writes nothing when the choice is the same', () => {
    setManufacturing(restorationId, milled(1.25));
    setManufacturing(restorationId, milled(1.25));
    expect(ops()).toHaveLength(1);
  });

  it.each([Number.NaN, Infinity, 0.99])('refuses the factor %s and stores nothing', (factor) => {
    expect(() => setManufacturing(restorationId, milled(factor))).toThrow(ManufacturingInvalidError);
    expect(current().manufacturing).toBeUndefined();
    expect(ops()).toHaveLength(0);
  });

  it('refuses an unknown tool, an unknown restoration, and anything but a crown', () => {
    expect(() => setManufacturing(restorationId, milled(1.25, { id: 'other', version, checksum }))).toThrow(ManufacturingInvalidError);
    expect(() => setManufacturing('missing', { method: 'notMilled' })).toThrow(/missing/);
    const inlay = createRestoration({ type: 'inlay', teeth: [16], targetNodeId: null });
    expect(() => setManufacturing(inlay.id, { method: 'notMilled' })).toThrow(/crown/);
  });

  it('an edit in the wizard keeps the choice', () => {
    setManufacturing(restorationId, milled(1.25));
    updateRestoration(restorationId, { teeth: [21] });
    expect(current().manufacturing).toEqual(milled(1.25));
  });
});
