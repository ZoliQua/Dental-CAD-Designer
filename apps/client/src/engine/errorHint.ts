// apps/client/src/engine/errorHint.ts
//
// Engine errors whose cause and remedy the crown and bridge panels explain in the
// user's language. The banner still shows the engine's own message.

const HINT_NAMES = new Set([
  'PrepDieClearanceError',
  'PrepDieRegionError',
  'PrepDieInvalidError',
  'PrepDieCoverageError',
  'CrownDieReplayMismatchError',
  'IntaglioBindingError',
  'CrownDesignChangedError',
  'ToolReliefTooLargeError',
  'ToolCannotEnterError',
  'InconsistentCavityFieldError',
]);

/** The reasons of the kernel's `MarginCutError`, each with a hint of its own. */
const MARGIN_CUT_REASONS = ['ringRunsBackwards', 'notOneRing', 'emptyPatch', 'notAtTheCut'] as const;

/** The i18n key of the hint for an engine error (`Name: message`), or null if
 * there is none. Only the text of an error survives the way from the worker, so
 * the reason of a `MarginCutError` is read from its message. */
export function errorHintKey(error: string): string | null {
  const name = error.slice(0, Math.max(0, error.indexOf(':')));
  if (HINT_NAMES.has(name)) return `crown.errorHint.${name}`;
  if (name !== 'MarginCutError') return null;
  const reason = MARGIN_CUT_REASONS.find((r) => error.includes(`(${r})`));
  return reason ? `crown.errorHint.MarginCutError.${reason}` : null;
}
