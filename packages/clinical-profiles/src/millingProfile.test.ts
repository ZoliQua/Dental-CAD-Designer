import { describe, expect, it } from 'vitest';
import {
  KNOWN_MILLING_PROFILES,
  MillingProfileValidationError,
  computeMillingProfileChecksum,
  loadMillingProfile,
  type MillingProfile,
} from './index.ts';
import axisParallelJson from './profiles/milling-ball-1.0-axis-parallel.json';
import tiltingJson from './profiles/milling-ball-1.0-tilting.json';

/** The shipped tilting profile with some fields replaced and the checksum
 * derived again, so that only the replaced field can be the reason to refuse. */
function changed(fields: Record<string, unknown>): Record<string, unknown> {
  const { checksum, ...rest } = { ...tiltingJson, ...fields };
  void checksum;
  return { ...rest, checksum: computeMillingProfileChecksum(rest as unknown as Omit<MillingProfile, 'checksum'>) };
}

describe('the shipped milling profiles', () => {
  it.each([
    [tiltingJson, 'tilting'],
    [axisParallelJson, 'axisParallel'],
  ])('%# loads: a 1.0 mm ball without allowance', (raw, approach) => {
    expect(loadMillingProfile(raw)).toEqual(raw);
    expect(raw).toMatchObject({ version: '1.0.0', toolDiameterMm: 1, tipShape: 'ball', allowanceMm: 0, approach });
  });

  it('are all known, each under its own id', () => {
    expect(KNOWN_MILLING_PROFILES).toEqual([tiltingJson, axisParallelJson]);
    expect(new Set(KNOWN_MILLING_PROFILES.map((p) => p.id)).size).toBe(KNOWN_MILLING_PROFILES.length);
  });

  it('cannot be changed after loading', () => {
    for (const profile of KNOWN_MILLING_PROFILES) expect(Object.isFrozen(profile)).toBe(true);
  });
});

describe('loadMillingProfile', () => {
  it('accepts the limits of the diameter and of the allowance', () => {
    for (const toolDiameterMm of [0.3, 3]) expect(loadMillingProfile(changed({ toolDiameterMm })).toolDiameterMm).toBe(toolDiameterMm);
    for (const allowanceMm of [0, 0.5]) expect(loadMillingProfile(changed({ allowanceMm })).allowanceMm).toBe(allowanceMm);
  });

  it.each([
    ['toolDiameterMm', 0.29],
    ['toolDiameterMm', 3.01],
    ['toolDiameterMm', '1'],
    ['toolDiameterMm', null],
    ['tipShape', 'flat'],
    ['tipShape', 'bullNose'],
    ['allowanceMm', -0.01],
    ['allowanceMm', 0.51],
    ['approach', 'sideways'],
    ['id', ''],
    ['version', 1],
    ['label', undefined],
    ['shankDiameterMm', 3],
  ])('rejects %s = %j, and names the field', (field, value) => {
    const load = () => loadMillingProfile(changed({ [field]: value }));
    expect(load).toThrow(MillingProfileValidationError);
    expect(load).toThrow(new RegExp(field));
  });

  it('rejects a value changed without a new checksum', () => {
    const load = () => loadMillingProfile({ ...tiltingJson, toolDiameterMm: 1.2 });
    expect(load).toThrow(MillingProfileValidationError);
    expect(load).toThrow(/checksum/);
  });

  it('rejects a wrong or malformed checksum', () => {
    for (const checksum of ['0'.repeat(64), 'nope', undefined]) {
      expect(() => loadMillingProfile({ ...tiltingJson, checksum })).toThrow(/checksum/);
    }
  });

  it('rejects what is not an object', () => {
    for (const raw of [null, undefined, 'ball', 1, []]) {
      expect(() => loadMillingProfile(raw)).toThrow(MillingProfileValidationError);
    }
  });
});
