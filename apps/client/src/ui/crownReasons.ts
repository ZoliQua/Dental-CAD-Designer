// apps/client/src/ui/crownReasons.ts
//
// The i18n key of every reason why a crown stage cannot start.
import type { CrownPrerequisiteCode } from '../state/crownStore';

export const REASON_KEY: Record<CrownPrerequisiteCode, string> = {
  noTargetScan: 'crown.reasonNoTargetScan',
  noMarginLine: 'crown.reasonNoMarginLine',
  prepDieIncomplete: 'crown.reasonPrepDieIncomplete',
  manufacturingNotChosen: 'crown.reasonManufacturingNotChosen',
  millingProfileUnknown: 'crown.reasonMillingProfileUnknown',
  enlargementFactorOutOfRange: 'crown.reasonEnlargementFactorOutOfRange',
  innerSurfaceIncomplete: 'crown.reasonInnerSurfaceIncomplete',
  anatomyIncomplete: 'crown.reasonAnatomyIncomplete',
  morphIncomplete: 'crown.reasonMorphIncomplete',
  shellIncomplete: 'crown.reasonShellIncomplete',
};
