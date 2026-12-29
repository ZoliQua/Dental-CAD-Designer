// apps/client/src/engine/errorHint.test.ts
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import { errorHintKey } from './errorHint';

describe('errorHintKey', () => {
  // The kernel's marginCut.test.ts pins this form of the message.
  it.each(['ringRunsBackwards', 'notOneRing', 'emptyPatch', 'notAtTheCut'] as const)('explains a MarginCutError: %s', (reason) => {
    const error = `MarginCutError: marginCut: what went wrong (${reason}) at [1.000, 2.000, 3.000] mm`;
    expect(errorHintKey(error)).toBe(`crown.errorHint.MarginCutError.${reason}`);
    expect(en.crown.errorHint.MarginCutError[reason]).toMatch(/\w/);
  });

  it('explains the errors known by name, and no others', () => {
    expect(errorHintKey('ToolCannotEnterError: too wide')).toBe('crown.errorHint.ToolCannotEnterError');
    expect(errorHintKey('TypeError: x is undefined')).toBeNull();
    expect(errorHintKey('MarginCutError: something new')).toBeNull();
    expect(errorHintKey('no name at all')).toBeNull();
  });
});
